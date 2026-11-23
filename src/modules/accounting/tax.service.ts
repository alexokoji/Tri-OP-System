import { FilesService } from '../../platform/files/files.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { LedgerService } from '../finance/ledger.service';
import { ACC, AccountingSetupService, vatInside } from './setup.service';

const monthStart = (m: string) => `${m}-01`;
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
/** Statutory remittance is due on the 21st of the month after the transaction month. */
export const dueDateFor = (m: string) => { const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7)); const d = new Date(Date.UTC(y, mo, 21)); return d.toISOString().slice(0, 10); };
const monthsBack = (n: number, from = today().slice(0, 7)) => {
  const out: string[] = []; let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7));
  for (let i = 0; i < n; i++) { out.push(`${y}-${String(m).padStart(2, '0')}`); m--; if (m === 0) { m = 12; y--; } }
  return out;
};

/** VAT and WHT (ACC-06): computed from the company's transactions at the company's rates, scheduled by month, and tracked through remittance. */
@Injectable()
export class TaxService implements OnModuleInit {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService, private setup: AccountingSetupService, private files: FilesService, private policy: PolicyService) {}

  onModuleInit() { this.files.registerOwner('tax_remittance', async (u) => this.policy.can(u, 'accounting', 'view')); }

  async settings() {
    const r = await this.setup.rates();
    return { ...r, remittance_due_day: 21, basis: 'Output VAT comes from issued invoices, input VAT and withholding tax from approved vendor bills.' };
  }

  private async invoiceShape() {
    const reg = await this.db.one<{ t: string | null }>(`SELECT to_regclass('invoices')::text AS t`);
    if (!reg?.t) return { available: false, hasVat: false };
    const col = await this.db.one(`SELECT 1 FROM information_schema.columns WHERE table_name = 'invoices' AND column_name = 'vat_kobo'`);
    return { available: true, hasVat: !!col };
  }

  /** One month's VAT and WHT figures. */
  async figures(month: string) {
    const rates = await this.setup.rates();
    const shape = await this.invoiceShape();
    let outputVat = 0, invoiceCount = 0, invoiceBase = 0;
    if (shape.available) {
      const invs = await this.db.rows(
        `SELECT id, invoice_no, total_kobo${shape.hasVat ? ', vat_kobo' : ''} FROM invoices WHERE status IN ('issued','part_paid','paid') AND issue_date BETWEEN $1 AND $2`, [monthStart(month), monthEnd(month)]);
      for (const i of invs) {
        const v = shape.hasVat ? Number(i.vat_kobo) : vatInside(i.total_kobo, rates.vat_rate);
        outputVat += v; invoiceBase += i.total_kobo - v; invoiceCount++;
      }
    }
    const b = await this.db.one(
      `SELECT coalesce(sum(vat_kobo),0)::bigint AS input_vat, coalesce(sum(wht_kobo),0)::bigint AS wht, count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS base,
              count(*) FILTER (WHERE vat_kobo > 0)::int AS vat_bills, count(*) FILTER (WHERE wht_kobo > 0)::int AS wht_bills
         FROM bills WHERE status IN ('approved','paid') AND bill_date BETWEEN $1 AND $2`, [monthStart(month), monthEnd(month)]);
    return {
      month, output_vat_kobo: outputVat, input_vat_kobo: b!.input_vat, net_vat_kobo: outputVat - b!.input_vat, wht_kobo: b!.wht,
      invoices: invoiceCount, invoice_base_kobo: invoiceBase, bills: b!.n, bills_base_kobo: b!.base, bills_with_vat: b!.vat_bills, bills_with_wht: b!.wht_bills,
      due_date: dueDateFor(month), vat_rate: rates.vat_rate, wht_rate: rates.wht_rate, invoice_vat_recorded: shape.hasVat, invoices_available: shape.available,
    };
  }

  /** The schedule: the last months of VAT and WHT, with what has been put on the remittance list or remitted. */
  async schedule(months = 6) {
    const list = monthsBack(Math.min(Math.max(months, 1), 24));
    const rem = await this.db.rows(`SELECT * FROM tax_remittances WHERE period_month = ANY($1::text[])`, [list]);
    const out: any[] = [];
    for (const m of list) {
      const f = await this.figures(m);
      const find = (t: string) => rem.find((r: any) => r.tax_type === t && r.period_month === m);
      const vat = find('VAT'), wht = find('WHT');
      out.push({ ...f, vat_remittance: vat ? { id: vat.id, status: vat.status, amount_kobo: vat.amount_kobo } : null, wht_remittance: wht ? { id: wht.id, status: wht.status, amount_kobo: wht.amount_kobo } : null });
    }
    return { rates: await this.setup.rates(), months: out };
  }

  async listRemittances(q: { status?: string; tax_type?: string } = {}) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.status) { p.push(q.status); w.push(`r.status = $${p.length}`); }
    if (q.tax_type) { p.push(q.tax_type); w.push(`r.tax_type = $${p.length}`); }
    const rows = await this.db.rows(
      `SELECT r.*, b.name AS bank_account_name, j.journal_no, u.full_name AS remitted_by_name FROM tax_remittances r LEFT JOIN bank_accounts b ON b.id = r.bank_account_id LEFT JOIN journals j ON j.id = r.journal_id LEFT JOIN users u ON u.id = r.remitted_by
        WHERE ${w.join(' AND ')} ORDER BY r.period_month DESC, r.tax_type`, p);
    return rows.map((r: any) => ({ ...r, overdue: r.status === 'pending' && r.due_date < today() }));
  }

  /** Adds a month's VAT or WHT to the remittance list (or refreshes the amount of one that is still pending). */
  async compute(taxType: 'VAT' | 'WHT', month: string, user: AuthUser) {
    if (month > today().slice(0, 7)) throw new UnprocessableEntityException('That month has not started yet');
    const f = await this.figures(month);
    const amount = taxType === 'VAT' ? f.net_vat_kobo : f.wht_kobo;
    if (amount <= 0) {
      throw new UnprocessableEntityException(taxType === 'VAT'
        ? (f.net_vat_kobo < 0 ? `Input VAT is more than output VAT for ${month}, so nothing is payable. The credit carries forward.` : `There is no VAT to remit for ${month}`)
        : `No withholding tax was deducted in ${month}`);
    }
    const existing = await this.db.one(`SELECT * FROM tax_remittances WHERE tax_type = $1 AND period_month = $2 FOR UPDATE`, [taxType, month]);
    if (existing?.status === 'remitted') throw new ConflictException(`${taxType} for ${month} has already been remitted`);
    const details = { output_vat_kobo: f.output_vat_kobo, input_vat_kobo: f.input_vat_kobo, wht_kobo: f.wht_kobo, vat_rate: f.vat_rate, wht_rate: f.wht_rate, invoices: f.invoices, bills: f.bills, invoice_vat_recorded: f.invoice_vat_recorded, computed_on: today() };
    const row = existing
      ? await this.db.one(`UPDATE tax_remittances SET amount_kobo = $2, details = $3 WHERE id = $1 RETURNING *`, [existing.id, amount, JSON.stringify(details)])
      : await this.db.one(
        `INSERT INTO tax_remittances (company_id, tax_type, period_month, amount_kobo, details, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [this.db.companyId, taxType, month, amount, JSON.stringify(details), f.due_date, user.id]);
    await this.audit.record({ action: existing ? 'tax_remittance.recomputed' : 'tax_remittance.created', entity: 'tax_remittance', entityId: row!.id, after: { tax_type: taxType, month, amount_kobo: amount } });
    return row;
  }

  /**
   * Records the payment to the tax authority and posts it.
   * WHT: the withholding tax payable is cleared against the bank.
   * VAT: input VAT is cleared (credited), output VAT is cleared, and the net goes to the bank. When the invoices do not carry a VAT amount, their income was
   * posted including VAT, so the output VAT is taken out of other income (4100) here; when they do, finance has already put it in the VAT payable account.
   */
  async remit(id: string, input: { reference: string; remitted_on: string; bank_account_id: string; receipt_file?: string }, user: AuthUser) {
    const r = await this.db.one(`SELECT * FROM tax_remittances WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Remittance not found');
    if (r.status === 'remitted') throw new ConflictException('This remittance has already been recorded');
    const bank = await this.db.one(`SELECT * FROM bank_accounts WHERE id = $1 AND active`, [input.bank_account_id]);
    if (!bank) throw new NotFoundException('Bank account not found');
    if (input.remitted_on < monthStart(r.period_month)) throw new UnprocessableEntityException('The payment date cannot be before the month the tax relates to');
    const receiptId = input.receipt_file ? (await this.files.attach(input.receipt_file, 'tax_remittance', id, user)).id : null;          // the filing receipt stays with the record
    const d = r.details ?? {};
    const lines: any[] = [];
    if (r.tax_type === 'WHT') {
      lines.push({ account_code: ACC.WHT_PAYABLE, debit_kobo: r.amount_kobo, memo: `WHT ${r.period_month}` }, { account_code: bank.ledger_account_code, credit_kobo: r.amount_kobo, memo: input.reference });
    } else {
      const outputAccount = d.invoice_vat_recorded ? ACC.VAT_PAYABLE : ACC.INCOME_OTHER;
      lines.push({ account_code: outputAccount, debit_kobo: d.output_vat_kobo, memo: `Output VAT ${r.period_month}` });
      if (d.input_vat_kobo) lines.push({ account_code: ACC.VAT_INPUT, credit_kobo: d.input_vat_kobo, memo: `Input VAT ${r.period_month}` });
      lines.push({ account_code: bank.ledger_account_code, credit_kobo: r.amount_kobo, memo: input.reference });
    }
    const { journal } = await this.ledger.post({ date: input.remitted_on, memo: `${r.tax_type} remittance for ${r.period_month} (${input.reference})`, sourceType: 'tax_remittance', sourceId: id, lines });
    const row = await this.db.one(
      `UPDATE tax_remittances SET status = 'remitted', reference = $2, remitted_on = $3, bank_account_id = $4, journal_id = $5, remitted_by = $6, receipt_file_id = $7 WHERE id = $1 RETURNING *`,
      [id, input.reference, input.remitted_on, bank.id, journal.id, user.id, receiptId]);
    await this.audit.record({ action: 'tax_remittance.remitted', entity: 'tax_remittance', entityId: id, after: { tax_type: r.tax_type, month: r.period_month, amount_kobo: r.amount_kobo, reference: input.reference, journal_no: journal.journal_no } });
    return { ...row, journal_no: journal.journal_no };
  }
}
