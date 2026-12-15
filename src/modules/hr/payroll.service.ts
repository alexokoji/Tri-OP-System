import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { decryptJson } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { ensureChain } from '../finance/finance.support';
import { LoansService } from './loans.service';
import { Sensitive } from './hr.service';
import { eachDay, isWeekend } from './leave.service';

/** The columns of the file for the payroll provider, in this order (the frozen rows are stored as JSON, which does not keep key order). */
const PAYROLL_COLUMNS = ['employee_no', 'name', 'department', 'bank_name', 'account_number', 'base_salary_kobo', 'working_days', 'days_present', 'late_count', 'unpaid_leave_days', 'allowances_kobo', 'deductions_kobo', 'allowance_items', 'deduction_items'];

/** Payroll inputs for the payroll provider (HR-07). Tri-OP does not run payroll: no tax, pension or payslips. */
@Injectable()
export class PayrollService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private approvals: ApprovalsService, private notifications: NotificationsService, private loans: LoansService) {}

  onModuleInit() {
    this.approvals.register('payroll_run', {
      onApproved: (req) => this.approved(req),
      onRejected: (req, c) => this.sentBack(req, 'rejected', c),
      onReturned: (req, c) => this.sentBack(req, 'returned', c),
    });
  }

  private checkMonth(month: string) { if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('month must be YYYY-MM'); }

  async getRun(month: string) { this.checkMonth(month); return this.db.one(`SELECT * FROM payroll_runs WHERE month = $1`, [month]); }

  /** The month's run, created as a draft the first time anyone works on it. */
  private async ensureRun(month: string, actorId: string | null) {
    this.checkMonth(month);
    return (await this.db.one(`INSERT INTO payroll_runs (company_id, month, created_by) VALUES ($1,$2,$3) ON CONFLICT (company_id, month) DO UPDATE SET month = EXCLUDED.month RETURNING *`, [this.db.companyId, month, actorId]))!;
  }

  private async requireDraft(month: string, actorId: string | null) {
    const run: any = await this.ensureRun(month, actorId);
    if (run.status === 'pending_approval') throw new ConflictException('This payroll is waiting for approval. Withdraw it to change it.');
    if (run.status === 'approved') throw new ConflictException('This payroll is approved. Reopen it to change it (it will need approving again).');
    return run;
  }

  private runView(run: any) {
    if (!run) return { status: 'draft', id: null };
    const { snapshot, ...rest } = run; return rest;
  }

  /** What HR works with: the live figures while the run is a draft, the frozen figures once it has been sent for approval. */
  async inputs(month: string) {
    this.checkMonth(month);
    const run: any = await this.getRun(month);
    const frozen = run && run.status !== 'draft' && run.snapshot;
    const rows = frozen ? run.snapshot : await this.compute(month);
    const total = rows.reduce((n: number, r: any) => n + (r.base_salary_kobo ?? 0) + r.allowances_kobo - r.deductions_kobo, 0);
    const missing = rows.filter((r: any) => r.base_salary_kobo == null || !r.account_number).length;
    return { month, status: run?.status ?? 'draft', run: this.runView(run), source: frozen ? 'approved-snapshot' : 'live', employees: rows.length, total_kobo: total, missing_details: missing, rows };
  }

  async adjustments(month: string) {
    this.checkMonth(month);
    return this.db.rows(`SELECT a.id, a.employee_id, e.full_name, e.employee_no, a.kind, a.label, a.amount_kobo, a.created_at FROM payroll_adjustments a JOIN employees e ON e.id = a.employee_id WHERE a.month = $1 ORDER BY e.full_name, a.created_at`, [month]);
  }

  async addAdjustment(a: { employee_id: string; month: string; kind: 'allowance' | 'deduction'; label: string; amount_kobo: number }, actorId: string) {
    await this.requireDraft(a.month, actorId);
    const row = await this.db.one(`INSERT INTO payroll_adjustments (company_id, employee_id, month, kind, label, amount_kobo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, a.employee_id, a.month, a.kind, a.label, a.amount_kobo, actorId]);
    await this.audit.record({ action: 'payroll.adjustment_added', entity: 'employee', entityId: a.employee_id, meta: { month: a.month, kind: a.kind, label: a.label } });
    return row;
  }

  async updateAdjustment(id: string, patch: { kind?: 'allowance' | 'deduction'; label?: string; amount_kobo?: number }, actorId: string) {
    const before: any = await this.db.one(`SELECT * FROM payroll_adjustments WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Adjustment not found');
    await this.requireDraft(before.month, actorId);
    const after = await this.db.one(`UPDATE payroll_adjustments SET kind = $2, label = $3, amount_kobo = $4 WHERE id = $1 RETURNING *`, [id, patch.kind ?? before.kind, patch.label ?? before.label, patch.amount_kobo ?? before.amount_kobo]);
    await this.audit.record({ action: 'payroll.adjustment_changed', entity: 'employee', entityId: before.employee_id, before: { kind: before.kind, label: before.label, amount_kobo: before.amount_kobo }, after: { kind: after!.kind, label: after!.label, amount_kobo: after!.amount_kobo }, meta: { month: before.month } });
    return after;
  }

  async removeAdjustment(id: string, actorId: string) {
    const before: any = await this.db.one(`SELECT * FROM payroll_adjustments WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Adjustment not found');
    await this.requireDraft(before.month, actorId);
    await this.db.query(`DELETE FROM payroll_adjustments WHERE id = $1`, [id]);
    await this.audit.record({ action: 'payroll.adjustment_removed', entity: 'employee', entityId: before.employee_id, meta: { month: before.month, kind: before.kind, label: before.label, amount_kobo: before.amount_kobo } });
    return { id, removed: true };
  }

  /** Sends the month's payroll for approval (Finance review, then Executive). The figures are frozen at this moment. */
  async submit(month: string, user: AuthUser) {
    const run: any = await this.requireDraft(month, user.id);
    const rows = await this.compute(month);
    if (!rows.length) throw new BadRequestException('There is no one on the payroll for this month');
    const total = rows.reduce((n: number, r: any) => n + (r.base_salary_kobo ?? 0) + r.allowances_kobo - r.deductions_kobo, 0);
    await ensureChain(this.db, 'payroll_run', [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }]);
    const req = await this.approvals.submit({ docType: 'payroll_run', docId: run.id, title: `Payroll for ${month}: ${rows.length} staff`, amountKobo: Math.max(0, total), payload: { month } }, user);
    await this.db.query(`UPDATE payroll_runs SET status = 'pending_approval', snapshot = $2::jsonb, total_kobo = $3, employee_count = $4, approval_request_id = $5, submitted_by = $6, submitted_at = now(), note = NULL, approved_at = NULL, updated_at = now() WHERE id = $1`,
      [run.id, JSON.stringify(rows), Math.max(0, total), rows.length, req.id, user.id]);
    await this.audit.record({ action: 'payroll.submitted', entity: 'payroll', entityId: month, meta: { employees: rows.length, total_kobo: total, request_id: req.id } });
    return this.inputs(month);
  }

  /** Takes a payroll back from approval so it can be edited again. */
  async withdraw(month: string, user: AuthUser) {
    const run: any = await this.getRun(month);
    if (!run || run.status !== 'pending_approval') throw new ConflictException('This payroll is not waiting for approval');
    await this.db.query(`UPDATE approval_requests SET status = 'returned', decided_at = now() WHERE id = $1 AND status = 'pending'`, [run.approval_request_id]);
    await this.db.query(`UPDATE payroll_runs SET status = 'draft', snapshot = NULL, note = 'Withdrawn by HR', updated_at = now() WHERE id = $1`, [run.id]);
    await this.audit.record({ action: 'payroll.withdrawn', entity: 'payroll', entityId: month, meta: { by: user.email } });
    return this.inputs(month);
  }

  /** An approved payroll can be changed only by reopening it, which cancels the approval: it must be approved again before it can be exported. */
  async reopen(month: string, reason: string, user: AuthUser) {
    const run: any = await this.getRun(month);
    if (!run || run.status !== 'approved') throw new ConflictException('Only an approved payroll can be reopened');
    await this.db.query(`UPDATE payroll_runs SET status = 'draft', snapshot = NULL, approved_at = NULL, approval_request_id = NULL, note = $2, updated_at = now() WHERE id = $1`, [run.id, `Reopened: ${reason}`]);
    await this.loans.reversePayrollRepayments(month);
    await this.audit.record({ action: 'payroll.reopened', entity: 'payroll', entityId: month, meta: { reason, was_exported: !!run.exported_at, by: user.email } });
    return this.inputs(month);
  }

  private async approved(req: ApprovalRequest) {
    const run: any = await this.db.one(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [req.doc_id]);
    if (!run || run.approval_request_id !== req.id) return;
    await this.db.query(`UPDATE payroll_runs SET status = 'approved', approved_at = now(), updated_at = now() WHERE id = $1`, [run.id]);
    await this.loans.recordPayrollRepayments(run.month, run.snapshot ?? []);
    await this.audit.record({ action: 'payroll.approved', entity: 'payroll', entityId: run.month, meta: { request_id: req.id, total_kobo: run.total_kobo } });
  }

  private async sentBack(req: ApprovalRequest, how: 'rejected' | 'returned', comment?: string) {
    const run: any = await this.db.one(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [req.doc_id]);
    if (!run || run.approval_request_id !== req.id) return;
    await this.db.query(`UPDATE payroll_runs SET status = 'draft', snapshot = NULL, note = $2, updated_at = now() WHERE id = $1`, [run.id, `${how === 'rejected' ? 'Rejected' : 'Returned'}${comment ? ': ' + comment : ''}`]);
    await this.audit.record({ action: `payroll.${how}`, entity: 'payroll', entityId: run.month, meta: { request_id: req.id, comment } });
  }

  /** The CSV for the payroll provider. Only an approved payroll can be exported, and the file is the approved (frozen) figures. */
  async exportApproved(month: string, user: AuthUser) {
    const run: any = await this.getRun(month);
    if (!run || run.status !== 'approved' || !run.snapshot) throw new ConflictException('Payroll can be exported only after it has been approved');
    await this.db.query(`UPDATE payroll_runs SET exported_at = now(), exported_by = $2, export_count = export_count + 1 WHERE id = $1`, [run.id, user.id]);
    await this.audit.record({ action: 'payroll.inputs_exported', entity: 'payroll', entityId: month, meta: { employees: run.snapshot.length, by: user.email, approved_at: run.approved_at } });
    return this.toCsv(run.snapshot, PAYROLL_COLUMNS);
  }

  private async compute(month: string) {
    this.checkMonth(month);
    const start = `${month}-01`;
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const emps = await this.db.rows(
      `SELECT e.id, e.employee_no, e.full_name, e.start_date, e.end_date, d.name AS department, s.ciphertext
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employee_sensitive s ON s.employee_id = e.id
        WHERE e.start_date <= $2::date AND (e.end_date IS NULL OR e.end_date >= $1::date) ORDER BY e.employee_no`, [start, end]);
    const hol = new Set((await this.db.rows<{ holiday_date: string }>(`SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [start, end])).map((h) => h.holiday_date));
    const att = await this.db.rows(`SELECT employee_id, count(*)::int AS present, count(*) FILTER (WHERE late_minutes > 0)::int AS late FROM attendance_entries WHERE work_date BETWEEN $1 AND $2 GROUP BY employee_id`, [start, end]);
    const unpaid = await this.db.rows(
      `SELECT r.employee_id, r.start_date, r.end_date, r.half_day FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
        WHERE r.status = 'approved' AND NOT t.paid AND r.start_date <= $2::date AND r.end_date >= $1::date`, [start, end]);
    const adj = await this.db.rows(`SELECT employee_id, kind, label, amount_kobo FROM payroll_adjustments WHERE month = $1`, [month]);
    const loanDue = await this.loans.payrollDeductions(month);
    const rows = emps.map((e: any) => {
      const sens = e.ciphertext ? decryptJson<Sensitive>(e.ciphertext) : {};
      const from = e.start_date > start ? e.start_date : start, to = e.end_date && e.end_date < end ? e.end_date : end;
      const workingDays = eachDay(from, to).filter((d) => !isWeekend(d) && !hol.has(d)).length;
      const unpaidDays = unpaid.filter((u: any) => u.employee_id === e.id).reduce((n: number, u: any) => {
        if (u.half_day) return n + 0.5;
        return n + eachDay(u.start_date < from ? from : u.start_date, u.end_date > to ? to : u.end_date).filter((d) => !isWeekend(d) && !hol.has(d)).length;
      }, 0);
      const a = att.find((x: any) => x.employee_id === e.id);
      const mine = adj.filter((x: any) => x.employee_id === e.id);
      const allowances = mine.filter((x: any) => x.kind === 'allowance').reduce((n: number, x: any) => n + x.amount_kobo, 0);
      const loanItems = loanDue.get(e.id) ?? [];
      const deductions = mine.filter((x: any) => x.kind === 'deduction').reduce((n: number, x: any) => n + x.amount_kobo, 0) + loanItems.reduce((n, x) => n + x.amount_kobo, 0);
      return {
        employee_no: e.employee_no, name: e.full_name, department: e.department, bank_name: sens.bank_name ?? null, account_number: sens.account_number ?? null,
        base_salary_kobo: sens.salary_kobo ?? null, working_days: workingDays, days_present: a?.present ?? 0, late_count: a?.late ?? 0, unpaid_leave_days: unpaidDays,
        allowances_kobo: allowances, deductions_kobo: deductions, allowance_items: mine.filter((x: any) => x.kind === 'allowance').map((x: any) => x.label),
        deduction_items: mine.filter((x: any) => x.kind === 'deduction').map((x: any) => x.label).concat(loanItems.map((x) => `Staff loan ${x.loan_no}`)), loan_items: loanItems,
      };
    });
    return rows;
  }

  toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
    if (!rows.length) return '';
    const cols = columns ?? Object.keys(rows[0]);
    const cell = (v: unknown) => { const s = Array.isArray(v) ? v.join('; ') : v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
  }
}
