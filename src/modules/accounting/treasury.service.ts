import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { FinanceService } from '../finance/finance.service';
import { LedgerService } from '../finance/ledger.service';
import { AccountingSetupService, vatInside } from './setup.service';

const DEV_WIP = '1210', LANDLORD = '2070', BANK_CHARGES = '6800', WHT_PAYABLE = '2110', INPUT_VAT = '1320';
export type PayMethod = 'transfer' | 'cheque' | 'pos' | 'cash_withdrawal';
/** The proof that must be on a payment before it can be approved (specification 11.5): any one of these labels. */
export const REQUIRED_PROOF: Record<PayMethod, { labels: string[]; text: string }> = {
  transfer: { labels: ['invoice', 'receipt'], text: 'the supplier invoice or receipt' },
  cheque: { labels: ['invoice', 'receipt'], text: 'the supplier invoice or receipt' },
  pos: { labels: ['pos_slip', 'receipt'], text: 'the POS slip or shop receipt' },
  cash_withdrawal: { labels: ['receipt', 'other'], text: 'the withdrawal slip or cheque stub' },
};
const TRANSFER_PROOF = { labels: ['transfer_confirmation'], text: 'the transfer confirmation' };
const RECEIPT_LIKE = ['cash_deposit', 'cheque', 'transfer', 'pos'] as const;

interface PayLine { account_code: string; description?: string; amount_kobo: number; vat_included?: boolean; estate_id?: string | null; department_id?: string | null }

/**
 * Banks and cash (specification section 11): every payment, receipt and transfer names the bank it went through and carries its proof. Development banks are
 * for development only. A payment is posted when it is approved, and not before its required proof is on it.
 */
@Injectable()
export class TreasuryService implements OnModuleInit {
  constructor(
    private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService, private policy: PolicyService, private notifications: NotificationsService,
    private numbering: NumberingService, private setup: AccountingSetupService, private finance: FinanceService,
  ) {}

  onModuleInit() {
    for (const t of ['bank_payment', 'bank_payment_md']) {
      this.approvals.register(t, {
        onApproved: async (req) => { await this.postPayment(req.doc_id); },
        onRejected: async (req) => { await this.db.query(`UPDATE bank_payments SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
        onReturned: async (req) => { await this.db.query(`UPDATE bank_payments SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
      });
    }
    this.approvals.register('bank_transfer', {
      onApproved: async (req) => { await this.postTransfer(req.doc_id); },
      onRejected: async (req) => { await this.db.query(`UPDATE bank_transfers SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE bank_transfers SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
    });
  }

  private n = (k: number) => '₦' + Math.round(k / 100).toLocaleString('en-NG');

  // ───────── the setting: what a development bank may be used for ─────────

  async developmentRule(): Promise<'block' | 'md_approval'> {
    const s = await this.setup.settings();
    return s.development_bank_rule === 'md_approval' ? 'md_approval' : 'block';
  }

  async setDevelopmentRule(rule: 'block' | 'md_approval', userId: string) {
    const before = await this.developmentRule();
    await this.db.query(`UPDATE companies SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{development_bank_rule}', to_jsonb($2::text)) WHERE id = $1`, [this.db.companyId, rule]);
    await this.audit.record({ action: 'bank.development_rule_changed', entity: 'company', entityId: this.db.companyId, before: { rule: before }, after: { rule }, meta: { by: userId } });
    return { development_bank_rule: rule };
  }

  /** A bank or cash account in the chart. The bank is always chosen: there is no default. */
  private async cashAccount(code: string | undefined | null) {
    if (!code) throw new BadRequestException('Choose the bank this went through');
    const a = await this.db.one<any>(`SELECT code, name, sub_type, bank_group FROM accounts WHERE code = $1 AND active`, [code]);
    if (!a || !['bank', 'cash'].includes(a.sub_type)) throw new UnprocessableEntityException(`${code} is not a bank or cash account in the chart`);
    return a;
  }

  // ───────── balances at a glance (11.2) ─────────

  async balances(asAt = today()) {
    const rows = await this.db.rows<any>(
      `SELECT a.code, a.name, a.sub_type, a.bank_group,
              coalesce((SELECT sum(l.debit_kobo - l.credit_kobo) FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.account_id = a.id AND j.entry_date <= $1), 0)::bigint AS ledger_kobo,
              coalesce((SELECT sum(l.debit_kobo) FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.account_id = a.id AND j.entry_date BETWEEN date_trunc('month', $1::date) AND $1), 0)::bigint AS in_kobo,
              coalesce((SELECT sum(l.credit_kobo) FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.account_id = a.id AND j.entry_date BETWEEN date_trunc('month', $1::date) AND $1), 0)::bigint AS out_kobo,
              ba.id AS bank_account_id,
              (SELECT t.balance_kobo FROM bank_transactions t WHERE t.bank_account_id = ba.id AND t.balance_kobo IS NOT NULL ORDER BY t.txn_date DESC, t.created_at DESC LIMIT 1) AS statement_kobo,
              (SELECT count(*)::int FROM bank_transactions t WHERE t.bank_account_id = ba.id AND t.status = 'unmatched') AS unmatched,
              (SELECT max(r.as_of)::text FROM bank_reconciliations r WHERE r.bank_account_id = ba.id AND r.voided_at IS NULL) AS last_reconciled
         FROM accounts a LEFT JOIN bank_accounts ba ON ba.ledger_account_code = a.code AND ba.active
        WHERE a.active AND a.sub_type IN ('bank', 'cash') ORDER BY a.code`, [asAt]);
    const map = (r: any) => ({ code: r.code, name: r.name, kind: r.sub_type, group: r.sub_type === 'cash' ? 'cash' : (r.bank_group ?? 'operations'), ledger_kobo: Number(r.ledger_kobo), money_in_kobo: Number(r.in_kobo), money_out_kobo: Number(r.out_kobo),
      statement_kobo: r.statement_kobo == null ? null : Number(r.statement_kobo), unmatched: r.unmatched ?? 0, last_reconciled: r.last_reconciled ?? null, bank_account_id: r.bank_account_id ?? null, wrong_side: Number(r.ledger_kobo) < 0 });
    const accounts = rows.map(map);
    const total = (g: string) => accounts.filter((a) => a.group === g).reduce((s, a) => s + a.ledger_kobo, 0);
    return { as_at: asAt, accounts, totals: { operations_kobo: total('operations'), sub_operations_kobo: total('sub_operations'), savings_kobo: total('savings'), investments_kobo: total('investments'), development_kobo: total('development'), cash_kobo: total('cash'), all_kobo: accounts.reduce((s, a) => s + a.ledger_kobo, 0) }, development_bank_rule: await this.developmentRule() };
  }

  // ───────── proof ─────────

  private async proofOf(docType: string, docId: string) {
    return this.db.rows<any>(`SELECT label FROM acc_attachments WHERE doc_type = $1 AND doc_id = $2`, [docType, docId]);
  }

  private async proofState(docType: 'bank_payment' | 'bank_transfer', row: any) {
    const need = docType === 'bank_transfer' ? TRANSFER_PROOF : REQUIRED_PROOF[row.method as PayMethod];
    const have = (await this.proofOf(docType, row.id)).map((x) => x.label);
    return { required_text: need.text, required_labels: need.labels, attached: have.length, missing: !have.some((l) => need.labels.includes(l)) };
  }

  // ───────── a payment (11.4) ─────────

  async recordPayment(input: { paid_from_code: string; pay_date?: string; payee: string; method: PayMethod; bank_reference?: string; lines: PayLine[]; bank_charge_kobo?: number; wht_pct?: number; note?: string }, user: AuthUser) {
    await this.setup.ensure();
    const bank = await this.cashAccount(input.paid_from_code);
    const date = input.pay_date ?? today();
    if (date > today()) throw new UnprocessableEntityException('The payment date is in the future');
    if (bank.sub_type === 'cash' && input.method !== 'cash_withdrawal') throw new UnprocessableEntityException('Petty cash is paid out with vouchers. A bank payment comes from a bank.');
    for (const l of input.lines) {
      const a = await this.db.one<any>(`SELECT code, type FROM accounts WHERE code = $1 AND active`, [l.account_code]);
      if (!a) throw new UnprocessableEntityException(`Account ${l.account_code} does not exist`);
      if (!(['expense', 'asset'].includes(a.type) || a.code === LANDLORD) || ['1010', '1011', '1012', '1013', '1014', '1050'].includes(a.code)) throw new UnprocessableEntityException(`${l.account_code} is not an account a payment can be charged to. Moving money between our own banks is a transfer.`);
    }
    if (input.lines.some((l) => l.account_code === LANDLORD && !l.estate_id)) throw new UnprocessableEntityException('A land remittance must say which estate it is for');
    // development banks are for development only
    let exception = false;
    if (bank.bank_group === 'development') {
      const bad = input.lines.filter((l) => l.account_code !== DEV_WIP || !l.estate_id);
      if (bad.length) {
        if ((await this.developmentRule()) === 'block') throw new UnprocessableEntityException(`${bank.name} is for estate development only. Charge it to ${DEV_WIP} Estate Development in Progress and tag the estate or project; anything else must be paid from an operations bank.`);
        exception = true;
      }
    }
    const total = input.lines.reduce((s, l) => s + l.amount_kobo, 0);
    const wht = input.wht_pct ? Math.round(total * input.wht_pct / 100) : 0;
    const no = await this.numbering.next('payment_voucher', 'PV', { date, pad: 4 });
    const p = await this.db.one<any>(
      `INSERT INTO bank_payments (company_id, payment_no, paid_from_code, pay_date, payee, method, bank_reference, total_kobo, wht_kobo, bank_charge_kobo, md_exception, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [this.db.companyId, no, bank.code, date, input.payee, input.method, input.bank_reference ?? null, total, wht, input.bank_charge_kobo ?? 0, exception, input.note ?? null, user.id]);
    for (const l of input.lines) {
      await this.db.query(`INSERT INTO bank_payment_lines (company_id, payment_id, account_code, description, amount_kobo, vat_included, estate_id, department_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [this.db.companyId, p.id, l.account_code, l.description ?? null, l.amount_kobo, l.vat_included ?? false, l.estate_id ?? null, l.department_id ?? user.departmentId ?? null]);
    }
    const docType = exception ? 'bank_payment_md' : 'bank_payment';
    const req = await this.approvals.submit({ docType, docId: p.id, title: `${no}: pay ${input.payee} ${this.n(total)} from ${bank.name}`, amountKobo: total }, user);
    await this.audit.record({ action: 'bank_payment.recorded', entity: 'bank_payment', entityId: p.id, after: { payment_no: no, bank: bank.code, total_kobo: total, wht_kobo: wht, md_exception: exception } });
    return { ...(await this.payment(p.id)), approval_request_id: req.id };
  }

  /** Posts an approved payment, unless its required proof is missing. */
  private async postPayment(id: string) {
    const p = await this.db.one<any>(`SELECT * FROM bank_payments WHERE id = $1 FOR UPDATE`, [id]);
    if (!p) throw new NotFoundException('Payment not found');
    const proof = await this.proofState('bank_payment', p);
    if (proof.missing) throw new UnprocessableEntityException(`Upload ${proof.required_text} before this payment can be approved`);
    const lines = await this.db.rows<any>(`SELECT * FROM bank_payment_lines WHERE payment_id = $1 ORDER BY id`, [id]);
    const { vat_rate } = await this.setup.rates();
    const out: any[] = []; let credit = 0;
    for (const l of lines) {
      const amount = Number(l.amount_kobo); const vat = l.vat_included ? vatInside(amount, vat_rate) : 0;
      out.push({ account_code: l.account_code, debit_kobo: amount - vat, memo: l.description ?? p.payee, estate_id: l.estate_id, department_id: l.department_id });
      if (vat) out.push({ account_code: INPUT_VAT, debit_kobo: vat, memo: `${p.payee}: VAT` });
      credit += amount;
    }
    const wht = Number(p.wht_kobo), charge = Number(p.bank_charge_kobo);
    if (charge) out.push({ account_code: BANK_CHARGES, debit_kobo: charge, memo: `Bank charge: ${p.payment_no}` });
    if (wht) out.push({ account_code: WHT_PAYABLE, credit_kobo: wht, memo: `WHT on ${p.payment_no}` });
    out.push({ account_code: p.paid_from_code, credit_kobo: credit - wht + charge, memo: `${p.payment_no}: ${p.payee}` });
    await this.ledger.post({ date: p.pay_date, memo: `${p.payment_no}: ${p.payee}`, sourceType: 'bank_payment', sourceId: id, lines: out });
    await this.db.query(`UPDATE bank_payments SET status = 'approved' WHERE id = $1`, [id]);
    await this.notifications.notify([p.created_by], { type: 'bank_payment.approved', title: `Payment ${p.payment_no} was approved and posted`, link: { payment_id: id } });
  }

  async payment(id: string) {
    const p = await this.db.one<any>(
      `SELECT p.*, a.name AS bank_name, a.bank_group, u.full_name AS created_by_name, (SELECT r.id FROM approval_requests r WHERE r.doc_type IN ('bank_payment', 'bank_payment_md') AND r.doc_id = p.id::text ORDER BY r.created_at DESC LIMIT 1) AS approval_id
         FROM bank_payments p JOIN accounts a ON a.code = p.paid_from_code JOIN users u ON u.id = p.created_by WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('Payment not found');
    const lines = await this.db.rows<any>(`SELECT l.*, a.name AS account_name, e.name AS estate FROM bank_payment_lines l JOIN accounts a ON a.code = l.account_code LEFT JOIN estates e ON e.id = l.estate_id WHERE l.payment_id = $1 ORDER BY l.id`, [id]);
    const attachments = await this.db.rows<any>(`SELECT a.id, a.label, a.created_at, f.id AS file_id, f.name FROM acc_attachments a JOIN files f ON f.id = a.file_id WHERE a.doc_type = 'bank_payment' AND a.doc_id = $1 ORDER BY a.created_at`, [id]);
    return { ...p, lines, attachments: attachments.map((a) => ({ ...a, download_url: `/files/${a.file_id}/download` })), proof: await this.proofState('bank_payment', p) };
  }

  async payments(status?: string) {
    const rows = await this.db.rows<any>(
      `SELECT p.*, a.name AS bank_name, a.bank_group, u.full_name AS created_by_name, (SELECT r.id FROM approval_requests r WHERE r.doc_type IN ('bank_payment', 'bank_payment_md') AND r.doc_id = p.id::text ORDER BY r.created_at DESC LIMIT 1) AS approval_id
         FROM bank_payments p JOIN accounts a ON a.code = p.paid_from_code JOIN users u ON u.id = p.created_by WHERE ($1::text IS NULL OR p.status = $1) ORDER BY p.created_at DESC LIMIT 300`, [status ?? null]);
    const out: any[] = [];
    for (const r of rows) out.push({ ...r, proof: await this.proofState('bank_payment', r) });
    return out;
  }

  // ───────── a transfer between our own banks ─────────

  async recordTransfer(input: { from_code: string; to_code: string; amount_kobo: number; transfer_date?: string; bank_reference?: string; note?: string }, user: AuthUser) {
    await this.setup.ensure();
    const from = await this.cashAccount(input.from_code), to = await this.cashAccount(input.to_code);
    if (from.code === to.code) throw new UnprocessableEntityException('Choose two different accounts');
    const date = input.transfer_date ?? today();
    if (date > today()) throw new UnprocessableEntityException('The date is in the future');
    const no = await this.numbering.next('bank_transfer', 'TRF', { date });
    const t = await this.db.one<any>(`INSERT INTO bank_transfers (company_id, transfer_no, from_code, to_code, transfer_date, amount_kobo, bank_reference, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, no, from.code, to.code, date, input.amount_kobo, input.bank_reference ?? null, input.note ?? null, user.id]);
    const req = await this.approvals.submit({ docType: 'bank_transfer', docId: t.id, title: `${no}: ${this.n(input.amount_kobo)} from ${from.name} to ${to.name}`, amountKobo: input.amount_kobo }, user);
    await this.audit.record({ action: 'bank_transfer.recorded', entity: 'bank_transfer', entityId: t.id, after: { transfer_no: no, from: from.code, to: to.code, amount_kobo: input.amount_kobo } });
    return { ...t, approval_request_id: req.id };
  }

  private async postTransfer(id: string) {
    const t = await this.db.one<any>(`SELECT * FROM bank_transfers WHERE id = $1 FOR UPDATE`, [id]);
    if (!t) throw new NotFoundException('Transfer not found');
    const proof = await this.proofState('bank_transfer', t);
    if (proof.missing) throw new UnprocessableEntityException(`Upload ${proof.required_text} before this transfer can be approved`);
    const amt = Number(t.amount_kobo);
    await this.ledger.post({ date: t.transfer_date, memo: `${t.transfer_no}: transfer ${t.from_code} to ${t.to_code}`, sourceType: 'bank_transfer', sourceId: id,
      lines: [{ account_code: t.to_code, debit_kobo: amt, memo: t.transfer_no }, { account_code: t.from_code, credit_kobo: amt, memo: t.transfer_no }] });
    await this.db.query(`UPDATE bank_transfers SET status = 'approved' WHERE id = $1`, [id]);
    await this.notifications.notify([t.created_by], { type: 'bank_transfer.approved', title: `Transfer ${t.transfer_no} was approved and posted`, link: { transfer_id: id } });
  }

  async transfers() {
    const rows = await this.db.rows<any>(
      `SELECT t.*, f.name AS from_name, d.name AS to_name, u.full_name AS created_by_name, (SELECT r.id FROM approval_requests r WHERE r.doc_type = 'bank_transfer' AND r.doc_id = t.id::text ORDER BY r.created_at DESC LIMIT 1) AS approval_id
         FROM bank_transfers t JOIN accounts f ON f.code = t.from_code JOIN accounts d ON d.code = t.to_code JOIN users u ON u.id = t.created_by ORDER BY t.created_at DESC LIMIT 200`);
    const out: any[] = [];
    for (const r of rows) out.push({ ...r, proof: await this.proofState('bank_transfer', r) });
    return out;
  }

  // ───────── money received (11.6) ─────────

  /** A client's money into a named bank. Cash and cheques need the bank's teller. A second officer approves it, then the receipt number is issued. */
  async recordReceipt(input: { sale_id: string; amount_kobo: number; method: (typeof RECEIPT_LIKE)[number]; bank_code: string; bank_reference?: string; paid_on?: string; proof_file?: string; note?: string }, user: AuthUser) {
    const bank = await this.cashAccount(input.bank_code);
    if (bank.sub_type !== 'bank') throw new UnprocessableEntityException('Money paid into the bank goes into a bank account');
    if (['cash_deposit', 'cheque'].includes(input.method) && !input.proof_file) throw new UnprocessableEntityException('Upload the stamped bank teller for a cash or cheque deposit');
    return this.finance.recordOffline({ sale_id: input.sale_id, amount_kobo: input.amount_kobo, channel: 'bank_lodgement', paid_on: input.paid_on, note: input.note ?? input.method.replace('_', ' '), proof_file: input.proof_file, bank_code: bank.code, bank_reference: input.bank_reference }, user);
  }

  // ───────── missing proof (11.5) ─────────

  /** Payments and transfers that still lack the proof they need, and paid requisitions and claims with no file at all, by bank, staff and month. */
  async missingProof(from?: string, to?: string) {
    const rows: any[] = [];
    for (const p of await this.payments()) {
      if (p.status === 'rejected') continue;
      if (!p.proof.missing) continue;
      rows.push({ doc_type: 'bank_payment', doc_id: p.id, ref: p.payment_no, on_date: String(p.pay_date).slice(0, 10), bank: p.bank_name, bank_code: p.paid_from_code, staff_id: p.created_by, staff: p.created_by_name, what: p.payee, amount_kobo: Number(p.total_kobo), needs: p.proof.required_text, status: p.status });
    }
    for (const t of await this.transfers()) {
      if (t.status === 'rejected' || !t.proof.missing) continue;
      rows.push({ doc_type: 'bank_transfer', doc_id: t.id, ref: t.transfer_no, on_date: String(t.transfer_date).slice(0, 10), bank: t.from_name, bank_code: t.from_code, staff_id: t.created_by, staff: t.created_by_name, what: `Transfer to ${t.to_name}`, amount_kobo: Number(t.amount_kobo), needs: t.proof.required_text, status: t.status });
    }
    const req = await this.db.rows<any>(
      `SELECT r.id, r.req_no, r.title, r.amount_kobo, r.paid_at::date AS on_date, r.paid_from_code, a.name AS bank, u.id AS staff_id, u.full_name AS staff FROM expense_requisitions r JOIN users u ON u.id = r.requested_by LEFT JOIN accounts a ON a.code = r.paid_from_code
        WHERE r.status IN ('paid', 'retired') AND jsonb_array_length(coalesce(r.attachments, '[]'::jsonb)) = 0 AND NOT EXISTS (SELECT 1 FROM acc_attachments x WHERE x.doc_type = 'requisition' AND x.doc_id = r.id::text)`);
    for (const r of req) rows.push({ doc_type: 'requisition', doc_id: r.id, ref: r.req_no, on_date: String(r.on_date).slice(0, 10), bank: r.bank ?? 'Not recorded', bank_code: r.paid_from_code, staff_id: r.staff_id, staff: r.staff, what: r.title, amount_kobo: Number(r.amount_kobo), needs: 'the supplier invoice or receipt', status: 'paid' });
    const data = rows.filter((r) => (!from || r.on_date >= from) && (!to || r.on_date <= to)).sort((a, b) => (a.on_date < b.on_date ? 1 : -1)).map((r) => ({ ...r, month: r.on_date.slice(0, 7) }));
    const group = (key: (r: any) => string, label: (r: any) => any) => { const m = new Map<string, any>(); for (const r of data) { const k = key(r); const x = m.get(k) ?? { ...label(r), items: 0, amount_kobo: 0 }; x.items++; x.amount_kobo += r.amount_kobo; m.set(k, x); } return [...m.values()]; };
    return { data, by_bank: group((r) => r.bank, (r) => ({ bank: r.bank })), by_staff: group((r) => r.staff_id, (r) => ({ staff: r.staff })), by_month: group((r) => r.month, (r) => ({ month: r.month })).sort((a, b) => (a.month < b.month ? 1 : -1)) };
  }
}
