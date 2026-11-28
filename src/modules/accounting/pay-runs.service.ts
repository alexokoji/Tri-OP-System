import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NumberingService } from '../../platform/numbering.service';
import { PayablesService } from './payables.service';

/**
 * Pay several approved bills at once (the QuickBooks "Pay bills" screen). A run schedules the whole balance of each bill against one bank account,
 * gives Finance a file to upload to the bank, and when the bank has paid, one action marks every payment paid and posts the ledger entries.
 */
@Injectable()
export class PayRunsService {
  constructor(private db: DbService, private audit: AuditService, private numbering: NumberingService, private payables: PayablesService) {}

  private async bank(id: string) {
    const b = await this.db.one<any>(`SELECT * FROM bank_accounts WHERE id = $1`, [id]);
    if (!b) throw new NotFoundException('Bank account not found');
    if (!b.active) throw new UnprocessableEntityException('That bank account is not active');
    return b;
  }

  /** Approved bills that still owe money and are not already in a prepared run, oldest due date first. */
  async payableBills() {
    return this.db.rows(
      `SELECT b.id, b.bill_no, b.vendor_invoice_no, b.description, b.due_date, b.net_kobo, b.paid_kobo, v.id AS vendor_id, v.name AS vendor_name, v.status AS vendor_status,
              v.bank_name, v.bank_account_no, v.bank_account_name,
              (b.net_kobo - b.paid_kobo - coalesce((SELECT sum(p.amount_kobo) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'scheduled'), 0))::bigint AS open_kobo
         FROM bills b JOIN vendors v ON v.id = b.vendor_id
        WHERE b.status = 'approved' AND b.net_kobo - b.paid_kobo - coalesce((SELECT sum(p.amount_kobo) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'scheduled'), 0) > 0
        ORDER BY b.due_date, b.bill_no LIMIT 500`);
  }

  async create(input: { bank_account_id: string; bill_ids: string[]; pay_date?: string; note?: string }, user: AuthUser) {
    const ids = [...new Set(input.bill_ids)];
    if (!ids.length) throw new UnprocessableEntityException('Choose at least one bill');
    const ba = await this.bank(input.bank_account_id);
    const open = new Map((await this.payableBills()).map((b: any) => [b.id, b]));
    const chosen = ids.map((id) => open.get(id));
    const missing = ids.filter((_, i) => !chosen[i]);
    if (missing.length) throw new ConflictException(`${missing.length} of the chosen bills cannot be paid now: each must be approved, with a balance that is not already in another run`);
    const unready = chosen.filter((b: any) => b.vendor_status !== 'approved' || !b.bank_account_no || !b.bank_name);
    if (unready.length) throw new UnprocessableEntityException(`These suppliers have no approved bank details, so the bank file cannot be made: ${[...new Set(unready.map((b: any) => b.vendor_name))].join(', ')}`);
    const payDate = input.pay_date ?? today();
    const total = chosen.reduce((s: number, b: any) => s + Number(b.open_kobo), 0);
    const runNo = await this.numbering.next('pay_run', 'PR', { date: payDate });
    const run = await this.db.one<any>(`INSERT INTO pay_runs (company_id, run_no, bank_account_id, pay_date, total_kobo, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, runNo, ba.id, payDate, total, input.note?.trim() || null, user.id]);
    for (const b of chosen as any[]) {
      const p = await this.payables.schedulePayment(b.id, { scheduled_for: payDate, amount_kobo: Number(b.open_kobo), bank_account_id: ba.id }, user);
      await this.db.query(`UPDATE bill_payments SET pay_run_id = $2 WHERE id = $1`, [(p as any).id, run.id]);
    }
    await this.audit.record({ action: 'pay_run.created', entity: 'pay_run', entityId: run.id, after: { run_no: runNo, bills: ids.length, total_kobo: total, bank: ba.name } });
    return this.get(run.id);
  }

  async list() {
    return this.db.rows(
      `SELECT r.*, ba.name AS bank_account_name, u.full_name AS created_by_name, (SELECT count(*)::int FROM bill_payments p WHERE p.pay_run_id = r.id AND p.status <> 'cancelled') AS bills
         FROM pay_runs r JOIN bank_accounts ba ON ba.id = r.bank_account_id LEFT JOIN users u ON u.id = r.created_by ORDER BY r.created_at DESC LIMIT 100`);
  }

  async get(id: string) {
    const run = await this.db.one<any>(`SELECT r.*, ba.name AS bank_account_name FROM pay_runs r JOIN bank_accounts ba ON ba.id = r.bank_account_id WHERE r.id = $1`, [id]);
    if (!run) throw new NotFoundException('Pay run not found');
    const lines = await this.db.rows(
      `SELECT p.id AS payment_id, p.amount_kobo, p.status, b.id AS bill_id, b.bill_no, b.vendor_invoice_no, b.description, v.name AS vendor_name, v.bank_name, v.bank_account_no, v.bank_account_name
         FROM bill_payments p JOIN bills b ON b.id = p.bill_id JOIN vendors v ON v.id = b.vendor_id WHERE p.pay_run_id = $1 ORDER BY v.name, b.bill_no`, [id]);
    return { ...run, lines };
  }

  /** The file Finance uploads to the bank: one row for each supplier payment. */
  async bankFile(id: string): Promise<{ name: string; csv: string }> {
    const run = await this.get(id);
    if (run.status === 'cancelled') throw new ConflictException('This run was cancelled');
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Beneficiary name', 'Bank', 'Account number', 'Amount (NGN)', 'Narration', 'Reference']];
    for (const l of run.lines.filter((x: any) => x.status !== 'cancelled')) {
      rows.push([l.bank_account_name || l.vendor_name, l.bank_name, l.bank_account_no, (Number(l.amount_kobo) / 100).toFixed(2), `${l.bill_no}${l.vendor_invoice_no ? ' ' + l.vendor_invoice_no : ''}`.slice(0, 60), run.run_no]);
    }
    return { name: `${run.run_no}.csv`, csv: rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n' };
  }

  /** The bank has paid: every payment in the run is marked paid and posted. */
  async markPaid(id: string, input: { paid_on?: string; reference?: string }, user: AuthUser) {
    const run = await this.db.one<any>(`SELECT * FROM pay_runs WHERE id = $1 FOR UPDATE`, [id]);
    if (!run) throw new NotFoundException('Pay run not found');
    if (run.status !== 'prepared') throw new ConflictException(`This run is already ${run.status}`);
    const paidOn = input.paid_on ?? run.pay_date;
    const pays = await this.db.rows<any>(`SELECT id FROM bill_payments WHERE pay_run_id = $1 AND status = 'scheduled' ORDER BY created_at`, [id]);
    for (const p of pays) await this.payables.markPaid(p.id, { paid_on: paidOn, reference: input.reference ?? run.run_no, bank_account_id: run.bank_account_id }, user);
    await this.db.query(`UPDATE pay_runs SET status = 'paid', paid_by = $2, paid_at = now(), reference = $3, pay_date = $4 WHERE id = $1`, [id, user.id, input.reference ?? null, paidOn]);
    await this.audit.record({ action: 'pay_run.paid', entity: 'pay_run', entityId: id, meta: { run_no: run.run_no, payments: pays.length, total_kobo: run.total_kobo } });
    return this.get(id);
  }

  async cancel(id: string) {
    const run = await this.db.one<any>(`SELECT * FROM pay_runs WHERE id = $1 FOR UPDATE`, [id]);
    if (!run) throw new NotFoundException('Pay run not found');
    if (run.status !== 'prepared') throw new ConflictException(`A run that is ${run.status} cannot be cancelled`);
    const pays = await this.db.rows<any>(`SELECT id FROM bill_payments WHERE pay_run_id = $1 AND status = 'scheduled'`, [id]);
    for (const p of pays) await this.payables.cancelPayment(p.id);
    await this.db.query(`UPDATE pay_runs SET status = 'cancelled' WHERE id = $1`, [id]);
    await this.audit.record({ action: 'pay_run.cancelled', entity: 'pay_run', entityId: id, meta: { run_no: run.run_no } });
    return this.get(id);
  }
}
