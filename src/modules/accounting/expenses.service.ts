import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { LedgerService } from '../finance/ledger.service';
import { AccountingFoundationService } from './foundation.service';
import { AccountingSetupService, vatInside } from './setup.service';

/** Other documents that carry labelled attachments (specification rule 8: every document has an Attach button). The value is the table that holds them. */
const ATTACHABLE: Record<string, string> = { manual_journal: 'manual_journals', bill: 'bills', invoice: 'invoices', client_receipt: 'client_payments', fixed_asset: 'fixed_assets' };
const EXPENSE_SOURCE: Record<string, string> = { requisition: 'Requisition', expense_claim: 'Expense claim', petty_cash_voucher: 'Petty cash', petty_cash_topup: 'Petty cash top-up', bill: 'Supplier bill', bill_payment: 'Supplier payment', bank_payment: 'Bank payment', payroll_journal: 'Payroll', commission_paid: 'Commission', manual_journal: 'Manual journal', asset_depreciation: 'Depreciation', depreciation: 'Depreciation', advance_retirement: 'Advance retired', requisition_retirement: 'Advance retired' };
export const ATTACH_LABELS = ['receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'pos_slip', 'payment_proof', 'photo', 'other'] as const;
export const ATTACH_DOCS = ['requisition', 'claim', 'voucher', 'bank_payment', 'bank_transfer', 'manual_journal', 'bill', 'invoice', 'client_receipt', 'fixed_asset'] as const;
const ADVANCE = '1110', REIMBURSE = '2050', DEV_WIP = '1210', INPUT_VAT = '1320';
const FILE = /^file:[0-9a-f-]{36}$/i;

interface ClaimLineIn { spent_on: string; merchant: string; account_code: string; amount_kobo: number; vat_included?: boolean; estate_id?: string | null; department_id?: string | null; description?: string; receipt?: string; receipt_id?: string }

/**
 * Expenses (specification section 8): cash advances and their retirement, expense claims, petty cash, the receipt inbox and proof with a label.
 * Every posting goes through the ledger service, so it balances, respects closed periods and carries the estate and department tags.
 */
@Injectable()
export class ExpensesService implements OnModuleInit {
  constructor(
    private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService, private files: FilesService, private policy: PolicyService,
    private notifications: NotificationsService, private numbering: NumberingService, private setup: AccountingSetupService, private foundation: AccountingFoundationService,
  ) {}

  onModuleInit() {
    this.files.registerOwner('claim', (u, id) => this.canSeeClaim(u, id));
    this.files.registerOwner('voucher', async (u) => this.policy.can(u, 'accounting', 'view'));
    for (const t of ['bank_payment', 'bank_transfer', ...Object.keys(ATTACHABLE)]) this.files.registerOwner(t, async (u) => this.policy.can(u, 'accounting', 'view'));
    this.approvals.register('expense_claim', {
      onApproved: async (req) => { await this.postClaim(req.doc_id); },
      onRejected: async (req) => { await this.db.query(`UPDATE expense_claims SET status = 'rejected' WHERE id = $1`, [req.doc_id]); await this.tell(req.doc_id, 'rejected'); },
      onReturned: async (req) => { await this.db.query(`UPDATE expense_claims SET status = 'returned' WHERE id = $1`, [req.doc_id]); await this.tell(req.doc_id, 'returned'); },
    });
    this.approvals.register('petty_cash_topup', {
      onApproved: async (req) => { await this.postTopup(req.doc_id); },
      onRejected: async (req) => { await this.releaseTopup(req.doc_id, 'rejected'); },
      onReturned: async (req) => { await this.releaseTopup(req.doc_id, 'returned'); },
    });
  }

  /** The accounts a claim or voucher line can be charged to, for staff who cannot see the whole chart. */
  async expenseAccounts() {
    return this.db.rows<any>(`SELECT code, name FROM accounts WHERE active AND ((type = 'expense' AND sub_type = 'operating_expense' AND NOT is_control) OR code = $1) ORDER BY code`, [DEV_WIP]);
  }

  // ───────── settings and small helpers ─────────

  /** The company's rules: a receipt is needed for any amount (nothing is too small), and how long an advance may stay open. */
  async rules() {
    const s = await this.setup.settings();
    return { receipt_required_above_kobo: 0, advance_retire_days: Number(s.advance_retire_days ?? 14) };
  }

  /** A new expense category: an expense account the system numbers itself. Staff can add one when raising a requisition or a claim. */
  async addCategory(name: string, user: AuthUser) {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (clean.length < 2) throw new BadRequestException('Type the name of the category');
    const have = await this.db.one<any>(`SELECT code, name FROM accounts WHERE lower(name) = lower($1) AND type = 'expense'`, [clean]);
    if (have) return { code: have.code, name: have.name, created: false };
    const a = await this.foundation.createAccount({ name: clean, kind: 'expense', description: `Added by ${user.fullName ?? 'staff'} when raising an expense` });
    return { code: a.code, name: a.name, created: true };
  }

  /** A bank or cash account in the chart that money can leave from or come back to. */
  private async cashAccount(code: string | undefined | null, fallback: string) {
    const c = code || fallback;
    const a = await this.db.one<any>(`SELECT code, name, sub_type, bank_group FROM accounts WHERE code = $1 AND active`, [c]);
    if (!a || !['bank', 'cash'].includes(a.sub_type)) throw new UnprocessableEntityException(`${c} is not a bank or cash account in the chart`);
    return a;
  }

  private async expenseAccount(code: string) {
    const a = await this.db.one<any>(`SELECT code, type, sub_type FROM accounts WHERE code = $1 AND active`, [code]);
    if (!a) throw new UnprocessableEntityException(`Account ${code} does not exist`);
    if (a.type !== 'expense' && a.code !== DEV_WIP) throw new UnprocessableEntityException(`${code} is not an expense account`);
    return a;
  }

  private async tell(claimId: string, what: string) {
    const c = await this.db.one<any>(`SELECT claim_no, staff_id FROM expense_claims WHERE id = $1`, [claimId]);
    if (c) await this.notifications.notify([c.staff_id], { type: `claim.${what}`, title: `Expense claim ${c.claim_no} was ${what}`, link: { claim_id: claimId } });
  }

  private canUser = (u: AuthUser, m: string, a: string) => this.policy.can(u, m, a);
  private isFinance = (u: AuthUser) => this.canUser(u, 'accounting', 'view') || this.canUser(u, 'requisitions', 'pay');

  // ───────── proof with a label ─────────

  /** Files that belong to a document, with their labels. Files can be added; they are never removed. */
  async attachments(docType: string, docId: string) {
    const rows = await this.db.rows<any>(
      `SELECT a.id, a.label, a.note, a.created_at, f.id AS file_id, f.name, f.content_type, f.size_bytes, u.full_name AS added_by
         FROM acc_attachments a JOIN files f ON f.id = a.file_id JOIN users u ON u.id = a.created_by WHERE a.doc_type = $1 AND a.doc_id = $2 ORDER BY a.created_at`, [docType, docId]);
    return rows.map((r) => ({ ...r, size_bytes: Number(r.size_bytes), download_url: `/files/${r.file_id}/download` }));
  }

  private async assertCanTouch(docType: string, docId: string, user: AuthUser) {
    if (docType === 'requisition') {
      const r = await this.db.one<any>(`SELECT requested_by FROM expense_requisitions WHERE id = $1`, [docId]);
      if (!r) throw new NotFoundException('Requisition not found');
      if (r.requested_by !== user.id && !this.isFinance(user)) throw new ForbiddenException('Only the person who raised the requisition, or Finance, can add proof to it');
    } else if (docType === 'claim') {
      const c = await this.db.one<any>(`SELECT staff_id FROM expense_claims WHERE id = $1`, [docId]);
      if (!c) throw new NotFoundException('Claim not found');
      if (c.staff_id !== user.id && !this.isFinance(user)) throw new ForbiddenException('Only the person who made the claim, or Finance, can add proof to it');
    } else if (docType === 'voucher') {
      if (!this.canUser(user, 'accounting', 'post')) throw new ForbiddenException('Only Finance can add proof to a petty cash voucher');
      if (!(await this.db.one(`SELECT 1 FROM petty_cash_vouchers WHERE id = $1`, [docId]))) throw new NotFoundException('Voucher not found');
    } else if (docType === 'bank_payment' || docType === 'bank_transfer') {
      if (!this.canUser(user, 'accounting', 'post')) throw new ForbiddenException('Only Finance can add proof to a bank payment');
      const t = docType === 'bank_payment' ? 'bank_payments' : 'bank_transfers';
      if (!(await this.db.one(`SELECT 1 FROM ${t} WHERE id = $1`, [docId]))) throw new NotFoundException('Not found');
    } else if (ATTACHABLE[docType]) {
      if (!this.canUser(user, 'accounting', 'create') && !this.canUser(user, 'accounting', 'post')) throw new ForbiddenException('Only Finance can attach files to this document');
      if (!(await this.db.one(`SELECT 1 FROM ${ATTACHABLE[docType]} WHERE id = $1`, [docId]))) throw new NotFoundException('Document not found');
    } else throw new BadRequestException('Files can be attached to a requisition, a claim, a petty cash voucher, a bank payment, a journal, a bill, an invoice, a receipt or an asset');
  }

  async addAttachment(input: { doc_type: string; doc_id: string; file: string; label: string; note?: string }, user: AuthUser) {
    await this.assertCanTouch(input.doc_type, input.doc_id, user);
    if (['receipt', 'invoice'].includes(input.label) && ['requisition', 'claim', 'voucher'].includes(input.doc_type) && (input.note ?? '').trim().length < 3) throw new UnprocessableEntityException('Say what the expense or purchase on the receipt was');
    const f = await this.files.attach(input.file, input.doc_type, input.doc_id, user);
    const row = await this.db.one(`INSERT INTO acc_attachments (company_id, doc_type, doc_id, file_id, label, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, input.doc_type, input.doc_id, f.id, input.label, input.note ?? null, user.id]);
    await this.audit.record({ action: 'accounting.proof_added', entity: input.doc_type, entityId: input.doc_id, meta: { label: input.label, file: f.name, by: user.id } });
    return { ...row, name: f.name, download_url: `/files/${f.id}/download` };
  }

  async listAttachments(docType: string, docId: string, user: AuthUser) {
    if (docType === 'requisition') { if (!(await this.db.one(`SELECT 1 FROM expense_requisitions WHERE id = $1`, [docId]))) throw new NotFoundException('Requisition not found'); }
    else if (docType === 'claim') { if (!(await this.canSeeClaim(user, docId))) throw new NotFoundException('Claim not found'); }
    else if (['voucher', 'bank_payment', 'bank_transfer', ...Object.keys(ATTACHABLE)].includes(docType)) { if (!this.canUser(user, 'accounting', 'view')) throw new ForbiddenException('Missing permission accounting.view'); }
    return { data: await this.attachments(docType, docId) };
  }

  private async hasProof(docType: string, docId: string, labels?: string[]) {
    return !!(await this.db.one(`SELECT 1 FROM acc_attachments WHERE doc_type = $1 AND doc_id = $2 ${labels ? 'AND label = ANY($3::text[])' : ''} LIMIT 1`, labels ? [docType, docId, labels] : [docType, docId]));
  }

  // ───────── cash advances: retirement ─────────

  /** Staff with an advance that is still open after the allowed days. */
  async unretiredAdvances(user: AuthUser) {
    const rules = await this.rules();
    const p: any[] = [rules.advance_retire_days]; const w = [`r.kind = 'cash_advance'`, `r.status = 'paid'`];
    if (!this.isFinance(user)) { p.push(user.id); w.push(`r.requested_by = $${p.length}`); }
    const rows = await this.db.rows<any>(
      `SELECT r.id, r.req_no, r.title, r.amount_kobo, r.paid_at, r.requested_by, u.full_name AS staff, d.name AS department, e.name AS estate,
              (current_date - r.paid_at::date)::int AS days_open, ((current_date - r.paid_at::date) > $1) AS overdue
         FROM expense_requisitions r JOIN users u ON u.id = r.requested_by LEFT JOIN departments d ON d.id = r.department_id LEFT JOIN estates e ON e.id = r.estate_id
        WHERE ${w.join(' AND ')} ORDER BY r.paid_at`, p);
    const byStaff = new Map<string, any>();
    for (const r of rows) { const s = byStaff.get(r.requested_by) ?? { staff_id: r.requested_by, staff: r.staff, advances: 0, amount_kobo: 0, overdue: 0 }; s.advances++; s.amount_kobo += Number(r.amount_kobo); if (r.overdue) s.overdue++; byStaff.set(r.requested_by, s); }
    return { retire_within_days: rules.advance_retire_days, data: rows.map((r) => ({ ...r, amount_kobo: Number(r.amount_kobo) })), by_staff: [...byStaff.values()] };
  }

  /**
   * Closes an advance. The cost goes to the estate's development account when the requisition is for a site, or to the expense account otherwise;
   * cash handed back goes to the bank; anything spent beyond the advance becomes owed to the staff member (2050).
   */
  async retire(id: string, input: { spent_kobo: number; returned_kobo?: number; cost_account_code?: string; estate_id?: string | null; note?: string; returned_to_code?: string }, user: AuthUser) {
    const r = await this.db.one<any>(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (r.kind !== 'cash_advance') throw new ConflictException('Only a cash advance is retired');
    if (r.status !== 'paid') throw new ConflictException(`Only a paid advance can be retired (this one is ${r.status})`);
    const spent = input.spent_kobo, returned = input.returned_kobo ?? 0, advance = Number(r.amount_kobo);
    if (returned > advance) throw new UnprocessableEntityException('The cash returned cannot be more than the advance');
    if (spent + returned < advance) throw new UnprocessableEntityException(`Account for the whole advance: ${this.n(advance)} was paid, but spent plus returned is only ${this.n(spent + returned)}. Return the rest, or record what it was spent on.`);
    const rules = await this.rules();
    if (spent > rules.receipt_required_above_kobo && !(await this.hasProof('requisition', id, ['receipt', 'invoice']))) throw new UnprocessableEntityException('Upload the receipt or invoice for what was spent before retiring this advance');
    const estateId = input.estate_id ?? r.estate_id ?? null;
    const costCode = input.cost_account_code ?? (estateId ? DEV_WIP : r.expense_account_code);
    await this.expenseAccount(costCode);
    const back = returned ? await this.cashAccount(input.returned_to_code ?? r.paid_from_code, '1010') : null;
    const excess = spent + returned - advance;
    const lines: any[] = [];
    if (spent) lines.push({ account_code: costCode, debit_kobo: spent, memo: `${r.req_no}: ${r.title}`, estate_id: estateId });
    if (returned) lines.push({ account_code: back!.code, debit_kobo: returned, memo: `${r.req_no}: cash returned` });
    lines.push({ account_code: ADVANCE, credit_kobo: advance, memo: `${r.req_no}: advance retired` });
    if (excess > 0) lines.push({ account_code: REIMBURSE, credit_kobo: excess, memo: `${r.req_no}: spent more than the advance` });
    await this.ledger.post({ memo: `Retire ${r.req_no}: ${r.title}`, sourceType: 'requisition_retire', sourceId: r.id, lines });
    await this.db.query(`UPDATE expense_requisitions SET status = 'retired', spent_kobo = $2, returned_kobo = $3, retired_at = now(), retired_by = $4, retirement_note = $5 WHERE id = $1`, [id, spent, returned, user.id, input.note ?? null]);
    await this.audit.record({ action: 'requisition.retired', entity: 'requisition', entityId: id, meta: { spent_kobo: spent, returned_kobo: returned, excess_kobo: Math.max(excess, 0), by: user.id } });
    await this.notifications.notify([r.requested_by], { type: 'requisition.retired', title: `Advance ${r.req_no} has been retired`, link: { requisition_id: id } });
    return { id, status: 'retired', spent_kobo: spent, returned_kobo: returned, owed_to_staff_kobo: Math.max(excess, 0), cost_account: costCode };
  }

  private n = (k: number) => '₦' + Math.round(k / 100).toLocaleString('en-NG');

  // ───────── expense claims ─────────

  private async canSeeClaim(user: AuthUser, id: string): Promise<boolean> {
    const c = await this.db.one<any>(`SELECT staff_id FROM expense_claims WHERE id = $1`, [id]);
    if (!c) return false;
    if (c.staff_id === user.id || this.isFinance(user)) return true;
    const reqs = await this.db.rows<any>(`SELECT steps FROM approval_requests WHERE doc_type = 'expense_claim' AND doc_id = $1`, [id]);
    const mgr = (await this.db.one<any>(`SELECT line_manager_id FROM users WHERE id = $1`, [c.staff_id]))?.line_manager_id;
    return reqs.some((q: any) => q.steps.some((s: any) => (s.role && user.roles.includes(s.role)) || (s.line_manager && mgr === user.id)));
  }

  async createClaim(input: { note?: string; lines: ClaimLineIn[] }, user: AuthUser & { departmentId?: string | null }) {
    await this.setup.ensure();
    if (!input.lines.length) throw new BadRequestException('Add at least one line to the claim');
    const rules = await this.rules(); const bad: string[] = [];
    for (const [i, l] of input.lines.entries()) {
      await this.expenseAccount(l.account_code);
      if (l.spent_on > today()) throw new UnprocessableEntityException(`Line ${i + 1}: the date spent is in the future`);
      if (l.estate_id && l.department_id) throw new UnprocessableEntityException(`Line ${i + 1}: charge it to an estate or to a department, not both`);
      if (!(l.description ?? '').trim() || (l.description ?? '').trim().length < 3) throw new UnprocessableEntityException(`Line ${i + 1} (${l.merchant}): say what the expense or purchase was`);
      if (!l.receipt) bad.push(`line ${i + 1} (${l.merchant})`);
    }
    if (bad.length) throw new UnprocessableEntityException(`A receipt is required for every line, whatever the amount: add one to ${bad.join(', ')}`);
    for (const l of input.lines) {
      if (l.receipt) await this.files.assertUsable(l.receipt, user);
    }
    const total = input.lines.reduce((s, l) => s + l.amount_kobo, 0);
    const claimNo = await this.numbering.next('expense_claim', 'EXP', { pad: 4 });
    const claim = await this.db.one<any>(`INSERT INTO expense_claims (company_id, claim_no, staff_id, department_id, note, total_kobo) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, claimNo, user.id, user.departmentId ?? null, input.note ?? null, total]);
    for (const l of input.lines) {
      await this.db.query(
        `INSERT INTO expense_claim_lines (company_id, claim_id, spent_on, merchant, account_code, amount_kobo, vat_included, estate_id, department_id, description, has_receipt) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [this.db.companyId, claim.id, l.spent_on, l.merchant, l.account_code, l.amount_kobo, l.vat_included ?? false, l.estate_id ?? null, l.department_id ?? user.departmentId ?? null, l.description ?? null, !!l.receipt]);
      if (l.receipt) { const f = await this.files.attach(l.receipt, 'claim', claim.id, user); await this.db.query(`INSERT INTO acc_attachments (company_id, doc_type, doc_id, file_id, label, note, created_by) VALUES ($1,'claim',$2,$3,'receipt',$4,$5)`, [this.db.companyId, claim.id, f.id, `${l.merchant}: ${l.description}`, user.id]); }
    }
    const approval = await this.approvals.submit({ docType: 'expense_claim', docId: claim.id, title: `${claimNo}: expense claim from ${user.fullName ?? 'staff'}`, amountKobo: total }, user);
    await this.audit.record({ action: 'claim.submitted', entity: 'expense_claim', entityId: claim.id, after: { claim_no: claimNo, total_kobo: total, lines: input.lines.length } });
    return { ...(await this.claim(claim.id, user)), approval_request_id: approval.id };
  }

  /** Posts an approved claim: the cost lines against what the company now owes the staff member. */
  private async postClaim(id: string) {
    const c = await this.db.one<any>(`SELECT * FROM expense_claims WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Claim not found');
    const lines = await this.db.rows<any>(`SELECT * FROM expense_claim_lines WHERE claim_id = $1 ORDER BY id`, [id]);
    const { vat_rate } = await this.setup.rates();
    const out: any[] = [];
    for (const l of lines) {
      const amount = Number(l.amount_kobo); const vat = l.vat_included ? vatInside(amount, vat_rate) : 0;
      out.push({ account_code: l.account_code, debit_kobo: amount - vat, memo: `${l.merchant}${l.description ? ': ' + l.description : ''}`, estate_id: l.estate_id, department_id: l.department_id });
      if (vat) out.push({ account_code: INPUT_VAT, debit_kobo: vat, memo: `${l.merchant}: VAT in the receipt` });
    }
    out.push({ account_code: REIMBURSE, credit_kobo: Number(c.total_kobo), memo: `${c.claim_no}: owed to staff` });
    await this.ledger.post({ date: today(), memo: `Expense claim ${c.claim_no}`, sourceType: 'expense_claim', sourceId: id, lines: out });
    await this.db.query(`UPDATE expense_claims SET status = 'approved' WHERE id = $1`, [id]);
    await this.notifications.notifyRole('finance_officer', { type: 'claim.approved', title: `Claim ${c.claim_no} is approved and ready to pay`, link: { claim_id: id } });
    await this.tell(id, 'approved');
  }

  async payClaim(id: string, input: { paid_from_code?: string }, user: AuthUser) {
    const c = await this.db.one<any>(`SELECT * FROM expense_claims WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Claim not found');
    if (!['approved', 'in_progress'].includes(c.status)) throw new ConflictException(`Only an approved claim can be paid (this one is ${c.status})`);
    const bank = await this.cashAccount(input.paid_from_code, '1010');
    await this.ledger.post({ memo: `Expense claim ${c.claim_no} paid`, sourceType: 'expense_claim_payment', sourceId: id,
      lines: [{ account_code: REIMBURSE, debit_kobo: Number(c.total_kobo), memo: c.claim_no }, { account_code: bank.code, credit_kobo: Number(c.total_kobo), memo: c.claim_no }] });
    await this.db.query(`UPDATE expense_claims SET status = 'paid', paid_from_code = $2, paid_at = now(), paid_by = $3 WHERE id = $1`, [id, bank.code, user.id]);
    await this.audit.record({ action: 'claim.paid', entity: 'expense_claim', entityId: id, meta: { total_kobo: Number(c.total_kobo), from: bank.code } });
    await this.tell(id, 'paid');
    return this.claim(id, user);
  }

  /** The accountant marks an approved claim In Progress (being worked on), or puts it back to Approved. */
  async claimProgress(id: string, on: boolean, user: AuthUser) {
    const c = await this.db.one<any>(`SELECT * FROM expense_claims WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Claim not found');
    if (on && c.status !== 'approved') throw new ConflictException(`Only an approved claim can be put in progress (this one is ${c.status})`);
    if (!on && c.status !== 'in_progress') throw new ConflictException(`This claim is not in progress (it is ${c.status})`);
    await this.db.query(`UPDATE expense_claims SET status = $2 WHERE id = $1`, [id, on ? 'in_progress' : 'approved']);
    await this.audit.record({ action: on ? 'claim.in_progress' : 'claim.back_to_approved', entity: 'expense_claim', entityId: id, meta: { by: user.id } });
    if (on) await this.tell(id, 'in progress');
    return this.claim(id, user);
  }

  /** The accountant rejects a claim that was approved but not yet paid. What was posted when it was approved is reversed. */
  async rejectClaim(id: string, reason: string, user: AuthUser) {
    const c = await this.db.one<any>(`SELECT * FROM expense_claims WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Claim not found');
    if (!['approved', 'in_progress'].includes(c.status)) throw new ConflictException(`Only an approved claim that is not yet paid can be rejected here (this one is ${c.status})`);
    const j = await this.db.one<any>(`SELECT id FROM journals WHERE source_type = 'expense_claim' AND source_id = $1 AND reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM journals r WHERE r.reverses_id = journals.id) ORDER BY created_at DESC LIMIT 1`, [id]);
    if (j) await this.ledger.reverse(j.id, `claim ${c.claim_no} rejected: ${reason}`);
    await this.db.query(`UPDATE expense_claims SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [id, reason]);
    await this.audit.record({ action: 'claim.rejected_after_approval', entity: 'expense_claim', entityId: id, meta: { reason, by: user.id } });
    await this.tell(id, 'rejected');
    return this.claim(id, user);
  }

  /** The accountant marks an approved requisition In Progress, or back to Approved. */
  async requisitionProgress(id: string, on: boolean, user: AuthUser) {
    const r = await this.db.one<any>(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (on && r.status !== 'approved') throw new ConflictException(`Only an approved requisition can be put in progress (this one is ${r.status})`);
    if (!on && r.status !== 'in_progress') throw new ConflictException(`This requisition is not in progress (it is ${r.status})`);
    await this.db.query(`UPDATE expense_requisitions SET status = $2 WHERE id = $1`, [id, on ? 'in_progress' : 'approved']);
    await this.audit.record({ action: on ? 'requisition.in_progress' : 'requisition.back_to_approved', entity: 'requisition', entityId: id, meta: { by: user.id } });
    if (on) await this.notifications.notify([r.requested_by], { type: 'requisition.in_progress', title: `Requisition ${r.req_no} is in progress`, link: { requisition_id: id } });
    return { id, status: on ? 'in_progress' : 'approved' };
  }

  /** The accountant rejects a requisition that was approved but not yet disbursed. Nothing had been posted, so nothing is reversed. */
  async rejectRequisition(id: string, reason: string, user: AuthUser) {
    const r = await this.db.one<any>(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (!['approved', 'in_progress'].includes(r.status)) throw new ConflictException(`Only an approved requisition that is not yet disbursed can be rejected here (this one is ${r.status})`);
    await this.db.query(`UPDATE expense_requisitions SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [id, reason]);
    await this.audit.record({ action: 'requisition.rejected_after_approval', entity: 'requisition', entityId: id, meta: { reason, by: user.id } });
    await this.notifications.notify([r.requested_by], { type: 'requisition.rejected', title: `Requisition ${r.req_no} was rejected: ${reason}`, link: { requisition_id: id } });
    return { id, status: 'rejected' };
  }

  async claims(user: AuthUser, status?: string) {
    const p: any[] = []; const w = ['TRUE'];
    if (!this.isFinance(user)) { p.push(user.id); w.push(`c.staff_id = $${p.length}`); }
    if (status) { p.push(status); w.push(`c.status = $${p.length}`); }
    return this.db.rows<any>(
      `SELECT c.*, u.full_name AS staff_name, d.name AS department_name, (SELECT count(*)::int FROM expense_claim_lines l WHERE l.claim_id = c.id) AS line_count,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'expense_claim' AND a.doc_id = c.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM expense_claims c JOIN users u ON u.id = c.staff_id LEFT JOIN departments d ON d.id = c.department_id WHERE ${w.join(' AND ')} ORDER BY c.created_at DESC LIMIT 300`, p);
  }

  async claim(id: string, user: AuthUser) {
    if (!(await this.canSeeClaim(user, id))) throw new NotFoundException('Claim not found');
    const c = await this.db.one<any>(
      `SELECT c.*, u.full_name AS staff_name, d.name AS department_name, (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'expense_claim' AND a.doc_id = c.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM expense_claims c JOIN users u ON u.id = c.staff_id LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = $1`, [id]);
    const lines = await this.db.rows<any>(`SELECT l.*, a.name AS account_name, e.name AS estate, dd.name AS department FROM expense_claim_lines l JOIN accounts a ON a.code = l.account_code LEFT JOIN estates e ON e.id = l.estate_id LEFT JOIN departments dd ON dd.id = l.department_id WHERE l.claim_id = $1 ORDER BY l.id`, [id]);
    return { ...c, lines, attachments: await this.attachments('claim', id) };
  }

  // ───────── petty cash ─────────

  async createBox(input: { name: string; account_code: string; float_kobo: number; custodian_id?: string }) {
    const a = await this.cashAccount(input.account_code, input.account_code);
    if (a.sub_type !== 'cash') throw new UnprocessableEntityException('A petty cash box is kept in a cash account, not a bank account');
    try {
      return await this.db.one(`INSERT INTO petty_cash_boxes (company_id, name, account_code, float_kobo, custodian_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, input.name, a.code, input.float_kobo, input.custodian_id ?? null]);
    } catch (e: any) { if (/petty_cash_boxes_company_id_account_code_key|duplicate/i.test(String(e?.message))) throw new ConflictException(`${a.code} already has a petty cash box`); throw e; }
  }

  /** Each box: its float, what has been spent since the last top-up, and the cash that should be in it. */
  async boxes() {
    const rows = await this.db.rows<any>(
      `SELECT b.*, u.full_name AS custodian,
              coalesce((SELECT sum(v.amount_kobo) FROM petty_cash_vouchers v LEFT JOIN petty_cash_topups t ON t.id = v.topup_id WHERE v.box_id = b.id AND (v.topup_id IS NULL OR t.status = 'pending')), 0)::bigint AS unreimbursed_kobo,
              coalesce((SELECT sum(v.amount_kobo) FROM petty_cash_vouchers v WHERE v.box_id = b.id AND v.topup_id IS NULL), 0)::bigint AS not_requested_kobo,
              (SELECT count(*)::int FROM petty_cash_vouchers v WHERE v.box_id = b.id AND v.topup_id IS NULL) AS open_vouchers,
              (SELECT row_to_json(c) FROM (SELECT counted_kobo, expected_kobo, counted_kobo - expected_kobo AS difference_kobo, counted_at FROM petty_cash_counts c WHERE c.box_id = b.id ORDER BY counted_at DESC LIMIT 1) c) AS last_count,
              (SELECT t.id FROM petty_cash_topups t WHERE t.box_id = b.id AND t.status = 'pending' LIMIT 1) AS pending_topup_id
         FROM petty_cash_boxes b LEFT JOIN users u ON u.id = b.custodian_id WHERE b.active ORDER BY b.account_code`);
    const out: any[] = [];
    for (const b of rows) {
      const ledger = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = $1`, [b.account_code]);
      out.push({ ...b, float_kobo: Number(b.float_kobo), spent_since_topup_kobo: Number(b.unreimbursed_kobo), expected_cash_kobo: Number(b.float_kobo) - Number(b.unreimbursed_kobo), ledger_balance_kobo: Number(ledger!.n), not_requested_kobo: Number(b.not_requested_kobo) });
    }
    return out;
  }

  private async box(id: string) {
    const b = (await this.boxes()).find((x) => x.id === id);
    if (!b) throw new NotFoundException('Petty cash box not found');
    return b;
  }

  async addVoucher(input: { box_id: string; spent_on: string; payee: string; account_code: string; amount_kobo: number; description?: string; estate_id?: string | null; department_id?: string | null; receipt?: string }, user: AuthUser) {
    const b = await this.box(input.box_id);
    await this.expenseAccount(input.account_code);
    if (input.spent_on > today()) throw new UnprocessableEntityException('The date spent is in the future');
    if (input.amount_kobo > b.expected_cash_kobo) throw new UnprocessableEntityException(`There is only ${this.n(b.expected_cash_kobo)} in the box. Request a top-up first.`);
    const rules = await this.rules();
    if (!input.receipt) throw new UnprocessableEntityException('A receipt is required for every petty cash voucher, whatever the amount');
    if ((input.description ?? '').trim().length < 3) throw new UnprocessableEntityException('Say what was bought or paid for');
    if (input.receipt) await this.files.assertUsable(input.receipt, user);
    const no = await this.numbering.next('petty_voucher', 'PCV', { date: input.spent_on });
    const v = await this.db.one<any>(
      `INSERT INTO petty_cash_vouchers (company_id, voucher_no, box_id, spent_on, payee, account_code, amount_kobo, description, estate_id, department_id, has_receipt, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, no, b.id, input.spent_on, input.payee, input.account_code, input.amount_kobo, input.description ?? null, input.estate_id ?? null, input.department_id ?? null, !!input.receipt, user.id]);
    if (input.receipt) { const f = await this.files.attach(input.receipt, 'voucher', v.id, user); await this.db.query(`INSERT INTO acc_attachments (company_id, doc_type, doc_id, file_id, label, note, created_by) VALUES ($1,'voucher',$2,$3,'receipt',$4,$5)`, [this.db.companyId, v.id, f.id, input.payee, user.id]); }
    await this.ledger.post({ date: input.spent_on, memo: `${no}: ${input.payee}`, sourceType: 'petty_voucher', sourceId: v.id,
      lines: [{ account_code: input.account_code, debit_kobo: input.amount_kobo, memo: input.description ?? input.payee, estate_id: input.estate_id ?? null, department_id: input.department_id ?? null }, { account_code: b.account_code, credit_kobo: input.amount_kobo, memo: no }] });
    await this.audit.record({ action: 'petty_cash.voucher', entity: 'petty_cash_voucher', entityId: v.id, after: { voucher_no: no, amount_kobo: input.amount_kobo, box: b.name } });
    return v;
  }

  async vouchers(boxId?: string) {
    const p: any[] = []; const w = ['TRUE'];
    if (boxId) { p.push(boxId); w.push(`v.box_id = $${p.length}`); }
    return this.db.rows<any>(
      `SELECT v.*, a.name AS account_name, b.name AS box_name, t.topup_no, t.status AS topup_status, e.name AS estate FROM petty_cash_vouchers v JOIN accounts a ON a.code = v.account_code JOIN petty_cash_boxes b ON b.id = v.box_id
         LEFT JOIN petty_cash_topups t ON t.id = v.topup_id LEFT JOIN estates e ON e.id = v.estate_id WHERE ${w.join(' AND ')} ORDER BY v.spent_on DESC, v.created_at DESC LIMIT 300`, p);
  }

  async recordCount(input: { box_id: string; counted_kobo: number; note?: string }, user: AuthUser) {
    const b = await this.box(input.box_id);
    const row = await this.db.one<any>(`INSERT INTO petty_cash_counts (company_id, box_id, counted_kobo, expected_kobo, note, counted_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [this.db.companyId, b.id, input.counted_kobo, b.expected_cash_kobo, input.note ?? null, user.id]);
    const diff = input.counted_kobo - b.expected_cash_kobo;
    if (diff !== 0) await this.notifications.notifyRole('finance_officer', { type: 'petty_cash.count_difference', title: `${b.name}: cash count is ${diff < 0 ? 'short' : 'over'} by ${this.n(Math.abs(diff))}`, link: { box_id: b.id } });
    await this.audit.record({ action: 'petty_cash.counted', entity: 'petty_cash_box', entityId: b.id, meta: { counted_kobo: input.counted_kobo, expected_kobo: b.expected_cash_kobo, difference_kobo: diff } });
    return { ...row, difference_kobo: diff };
  }

  /** Asks for the money spent from the box to be paid back. Every voucher not yet covered goes into the request. */
  async requestTopup(input: { box_id: string; paid_from_code?: string }, user: AuthUser) {
    await this.setup.ensure();
    const b = await this.box(input.box_id);
    if (b.pending_topup_id) throw new ConflictException('A top-up for this box is already waiting for approval');
    const open = await this.db.rows<any>(`SELECT id, amount_kobo FROM petty_cash_vouchers WHERE box_id = $1 AND topup_id IS NULL`, [b.id]);
    if (!open.length) throw new ConflictException('There are no vouchers to pay back since the last top-up');
    const amount = open.reduce((s, v) => s + Number(v.amount_kobo), 0);
    const bank = await this.cashAccount(input.paid_from_code, '1010');
    if (bank.sub_type !== 'bank') throw new UnprocessableEntityException('A top-up is paid from a bank account');
    const no = await this.numbering.next('petty_topup', 'PCT');
    const t = await this.db.one<any>(`INSERT INTO petty_cash_topups (company_id, topup_no, box_id, amount_kobo, paid_from_code, requested_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [this.db.companyId, no, b.id, amount, bank.code, user.id]);
    await this.db.query(`UPDATE petty_cash_vouchers SET topup_id = $2 WHERE box_id = $1 AND topup_id IS NULL`, [b.id, t.id]);
    const approval = await this.approvals.submit({ docType: 'petty_cash_topup', docId: t.id, title: `${no}: top up ${b.name} by ${this.n(amount)}`, amountKobo: amount }, user);
    return { ...t, vouchers: open.length, approval_request_id: approval.id };
  }

  private async postTopup(id: string) {
    const t = await this.db.one<any>(`SELECT t.*, b.account_code, b.name FROM petty_cash_topups t JOIN petty_cash_boxes b ON b.id = t.box_id WHERE t.id = $1 FOR UPDATE`, [id]);
    if (!t) throw new NotFoundException('Top-up not found');
    await this.ledger.post({ memo: `${t.topup_no}: top up ${t.name}`, sourceType: 'petty_topup', sourceId: id,
      lines: [{ account_code: t.account_code, debit_kobo: Number(t.amount_kobo), memo: t.topup_no }, { account_code: t.paid_from_code, credit_kobo: Number(t.amount_kobo), memo: t.topup_no }] });
    await this.db.query(`UPDATE petty_cash_topups SET status = 'approved' WHERE id = $1`, [id]);
    await this.notifications.notify([t.requested_by], { type: 'petty_cash.topped_up', title: `${t.name} has been topped up with ${this.n(Number(t.amount_kobo))}`, link: { box_id: t.box_id } });
  }

  private async releaseTopup(id: string, status: 'rejected' | 'returned') {
    await this.db.query(`UPDATE petty_cash_topups SET status = $2 WHERE id = $1`, [id, status]);
    await this.db.query(`UPDATE petty_cash_vouchers SET topup_id = NULL WHERE topup_id = $1`, [id]);          // those vouchers can go into a new request
  }

  async topups() {
    return this.db.rows<any>(`SELECT t.*, b.name AS box_name, u.full_name AS requested_by_name, (SELECT count(*)::int FROM petty_cash_vouchers v WHERE v.topup_id = t.id) AS vouchers,
        (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'petty_cash_topup' AND a.doc_id = t.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
      FROM petty_cash_topups t JOIN petty_cash_boxes b ON b.id = t.box_id JOIN users u ON u.id = t.requested_by ORDER BY t.created_at DESC LIMIT 100`);
  }

  // ───────── reports and the page's numbers ─────────

  /**
   * Every expense in a period, filled in by itself: whatever any screen posted to an expense account (requisitions, claims, petty cash, bills, payroll,
   * commissions, bank payments) appears here with where it came from, the estate and department, and how many files are attached. Nothing is typed twice.
   */
  async allExpenses(from: string, to: string) {
    const rows = await this.db.rows<any>(
      `SELECT j.id AS journal_id, j.journal_no, j.entry_date::text AS on_date, coalesce(l.memo, j.memo) AS what, j.memo, j.source_type, j.source_id, a.code, a.name AS account_name,
              (l.debit_kobo - l.credit_kobo)::bigint AS amount_kobo, e.name AS estate, d.name AS department, u.full_name AS posted_by,
              (SELECT count(*)::int FROM acc_attachments x WHERE x.doc_id = j.source_id) AS files
         FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id
         LEFT JOIN estates e ON e.id = l.estate_id LEFT JOIN departments d ON d.id = l.department_id LEFT JOIN users u ON u.id = j.created_by
        WHERE a.type = 'expense' AND j.source_type <> 'year_end_close' AND j.entry_date BETWEEN $1 AND $2
        ORDER BY j.entry_date DESC, j.journal_no DESC, l.id LIMIT 1500`, [from, to]);
    const data = rows.map((r) => ({ ...r, amount_kobo: Number(r.amount_kobo), source_label: EXPENSE_SOURCE[r.source_type] ?? r.source_type.replace(/_/g, ' ') }));
    const byAccount = new Map<string, { code: string; name: string; amount_kobo: number; items: number }>();
    for (const r of data) { const x = byAccount.get(r.code) ?? { code: r.code, name: r.account_name, amount_kobo: 0, items: 0 }; x.amount_kobo += r.amount_kobo; x.items++; byAccount.set(r.code, x); }
    return { from, to, total_kobo: data.reduce((t, r) => t + r.amount_kobo, 0), data, by_account: [...byAccount.values()].sort((a, b) => b.amount_kobo - a.amount_kobo) };
  }

  /** The receipt arrives later: attach it to the item that was listed as missing, which takes it off the list. */
  async addMissingReceipt(input: { doc_type: 'claim' | 'voucher' | 'requisition'; doc_id: string; line_id?: string | null; file: string; label?: string }, user: AuthUser) {
    if (!['claim', 'voucher', 'requisition'].includes(input.doc_type)) throw new UnprocessableEntityException('That kind of item does not need a receipt');
    await this.assertCanTouch(input.doc_type, input.doc_id, user);
    if (input.doc_type === 'claim') {
      if (!input.line_id) throw new UnprocessableEntityException('Say which line of the claim this receipt is for');
      const line = await this.db.one<any>(`SELECT id, merchant FROM expense_claim_lines WHERE id = $1 AND claim_id = $2 FOR UPDATE`, [input.line_id, input.doc_id]);
      if (!line) throw new NotFoundException('Claim line not found');
      await this.db.query(`UPDATE expense_claim_lines SET has_receipt = true WHERE id = $1`, [line.id]);
    } else if (input.doc_type === 'voucher') {
      const v = await this.db.one<any>(`SELECT id FROM petty_cash_vouchers WHERE id = $1 FOR UPDATE`, [input.doc_id]);
      if (!v) throw new NotFoundException('Voucher not found');
      await this.db.query(`UPDATE petty_cash_vouchers SET has_receipt = true WHERE id = $1`, [v.id]);
    }
    const f = await this.files.attach(input.file, input.doc_type, input.doc_id, user);
    const row = await this.db.one(`INSERT INTO acc_attachments (company_id, doc_type, doc_id, file_id, label, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, input.doc_type, input.doc_id, f.id, input.label ?? 'receipt', input.line_id ? `line ${input.line_id}` : null, user.id]);
    await this.audit.record({ action: 'receipt.added_later', entity: input.doc_type, entityId: input.doc_id, meta: { line_id: input.line_id ?? null, file: f.name } });
    return { ...row, name: f.name, download_url: `/files/${f.id}/download` };
  }

  /** Every expense above the threshold with no file behind it, by staff and month (specification 8.4). */
  async missingReceipts(from?: string, to?: string) {
    const { receipt_required_above_kobo: t } = await this.rules();
    const rows = await this.db.rows<any>(
      `SELECT * FROM (
         SELECT 'claim' AS doc_type, c.id AS doc_id, l.id::text AS line_id, c.claim_no AS ref, l.spent_on AS on_date, l.merchant AS what, l.amount_kobo, u.id AS staff_id, u.full_name AS staff
           FROM expense_claim_lines l JOIN expense_claims c ON c.id = l.claim_id JOIN users u ON u.id = c.staff_id WHERE NOT l.has_receipt AND l.amount_kobo > $1
         UNION ALL
         SELECT 'voucher', v.id, NULL::text, v.voucher_no, v.spent_on, v.payee, v.amount_kobo, u.id, u.full_name FROM petty_cash_vouchers v JOIN users u ON u.id = v.created_by WHERE NOT v.has_receipt AND v.amount_kobo > $1
         UNION ALL
         SELECT 'requisition', r.id, NULL::text, r.req_no, coalesce(r.paid_at, r.created_at)::date, r.title, r.amount_kobo, u.id, u.full_name
           FROM expense_requisitions r JOIN users u ON u.id = r.requested_by
          WHERE r.status IN ('paid', 'retired') AND r.amount_kobo > $1 AND jsonb_array_length(coalesce(r.attachments, '[]'::jsonb)) = 0
            AND NOT EXISTS (SELECT 1 FROM acc_attachments a WHERE a.doc_type = 'requisition' AND a.doc_id = r.id::text)
       ) x WHERE ($2::date IS NULL OR on_date >= $2) AND ($3::date IS NULL OR on_date <= $3) ORDER BY on_date DESC`, [t, from ?? null, to ?? null]);
    const data = rows.map((r) => ({ ...r, amount_kobo: Number(r.amount_kobo), on_date: String(r.on_date).slice(0, 10), month: String(r.on_date).slice(0, 7) }));
    const by = new Map<string, any>();
    for (const r of data) { const k = r.staff_id + ':' + r.month; const x = by.get(k) ?? { staff_id: r.staff_id, staff: r.staff, month: r.month, items: 0, amount_kobo: 0 }; x.items++; x.amount_kobo += r.amount_kobo; by.set(k, x); }
    return { receipt_required_above_kobo: t, data, by_staff_month: [...by.values()].sort((a, b) => (a.month === b.month ? a.staff.localeCompare(b.staff) : a.month < b.month ? 1 : -1)) };
  }

  /** The three cards of the Expenses tab: what was raised this month (requisitions and claims), how much of it is approved, and how much was rejected. */
  private async periodFigures(user: AuthUser, fin: boolean) {
    const month = today().slice(0, 7);
    const agg = async (table: string, who: string, amt: string) => this.db.rows<any>(`SELECT status, count(*)::int AS n, coalesce(sum(${amt}),0)::bigint AS kobo FROM ${table} WHERE to_char(created_at, 'YYYY-MM') = $1 AND ($2::boolean OR ${who} = $3) GROUP BY status`, [month, fin, user.id]);
    const rows = [...(await agg('expense_requisitions', 'requested_by', 'amount_kobo')), ...(await agg('expense_claims', 'staff_id', 'total_kobo'))];
    const pick = (f: (s: string) => boolean) => rows.filter((r) => f(r.status)).reduce((a, r) => ({ n: a.n + r.n, kobo: a.kobo + Number(r.kobo) }), { n: 0, kobo: 0 });
    return { month, expenses: pick((s) => !['rejected', 'returned'].includes(s)), approved: pick((s) => ['approved', 'in_progress', 'paid', 'retired'].includes(s)), rejected: pick((s) => ['rejected', 'returned'].includes(s)) };
  }

  async summary(user: AuthUser) {
    const rules = await this.rules(); const fin = this.isFinance(user);
    const claims = await this.db.rows<any>(`SELECT status, count(*)::int AS n, coalesce(sum(total_kobo),0)::bigint AS kobo FROM expense_claims WHERE ($1::boolean OR staff_id = $2) GROUP BY status`, [fin, user.id]);
    const adv = await this.unretiredAdvances(user);
    const boxes = fin ? await this.boxes() : [];
    const missing = fin ? (await this.missingReceipts()).data.length : 0;
    const c = (s: string) => claims.find((x) => x.status === s) ?? { n: 0, kobo: 0 };
    return {
      period: await this.periodFigures(user, fin),
      rules, claims_pending: c('pending').n, claims_pending_kobo: Number(c('pending').kobo), claims_to_pay: c('approved').n, claims_to_pay_kobo: Number(c('approved').kobo),
      advances_open: adv.data.length, advances_open_kobo: adv.data.reduce((s: number, a: any) => s + a.amount_kobo, 0), advances_overdue: adv.data.filter((a: any) => a.overdue).length,
      petty_cash_boxes: boxes.length, petty_cash_expected_kobo: boxes.reduce((s, b) => s + b.expected_cash_kobo, 0), missing_receipts: missing,
    };
  }
}
