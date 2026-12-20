import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { decryptJson } from '../../common/crypto';
import { today } from '../../common/util';
import { DbService } from '../../db/db.service';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { EmploymentService } from './employment.service';
import { Sensitive } from './hr.service';

/** Loans that still count against an employee's one-loan-at-a-time rule. */
const OPEN = ['in_review', 'returned', 'approved', 'confirmed', 'disbursed', 'repaying'];
export const LOAN_DEFAULTS = { salary_multiple: 3, max_months: 12, max_deduction_pct: 50, min_service_months: 0, one_at_a_time: true, processing_days: 7, overdue_grace_days: 14 };
export type LoanSettings = typeof LOAN_DEFAULTS;
const KEYS: Record<keyof LoanSettings, string> = {
  salary_multiple: 'loan_salary_multiple', max_months: 'loan_max_months', max_deduction_pct: 'loan_max_deduction_pct', min_service_months: 'loan_min_service_months',
  one_at_a_time: 'loan_one_at_a_time', processing_days: 'loan_processing_days', overdue_grace_days: 'loan_overdue_grace_days',
};
const STAGE: Record<string, string> = {
  returned: 'Returned for changes', rejected: 'Rejected', approved: 'Approved, waiting for Finance to confirm', confirmed: 'Confirmed for disbursement',
  disbursed: 'Disbursed, waiting for the employee to acknowledge', repaying: 'Repayment in progress', repaid: 'Fully repaid', cancelled: 'Cancelled',
};
const REVIEW_STAGE = ['Under HR review', 'Escalated to Finance', 'Pending Management approval'];

const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const nextMonth = (date: string) => { const d = new Date(date.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
const addMonthsTo = (month: string, n: number) => { const d = new Date(month + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const wholeNaira = (kobo: number) => Math.floor(kobo / 100) * 100;
const naira = (kobo: number) => '₦' + (kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 });

/**
 * Staff loans. The employee applies (the maximum they can ask for comes from the salary on their record and the company's limits);
 * HR, Finance and Management review it; Finance confirms and disburses; the employee acknowledges; repayment runs monthly,
 * normally as a deduction in the payroll inputs, and Finance can record any other repayment.
 */
@Injectable()
export class LoansService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private approvals: ApprovalsService, private notifications: NotificationsService,
    private numbering: NumberingService, private policy: PolicyService, private employment: EmploymentService) {}

  onModuleInit() {
    this.approvals.register('employee_loan', {
      onApproved: (req) => this.decided(req, 'approved'),
      onRejected: (req, c) => this.decided(req, 'rejected', c),
      onReturned: (req, c) => this.decided(req, 'returned', c),
    });
  }

  // ───────── Settings (Management sets the limits) ─────────

  async settings(): Promise<LoanSettings> {
    const co = await this.db.one<any>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = co?.settings ?? {};
    const num = (k: keyof LoanSettings) => { const v = Number(s[KEYS[k]]); return s[KEYS[k]] !== undefined && s[KEYS[k]] !== null && Number.isFinite(v) ? v : (LOAN_DEFAULTS[k] as number); };
    return { salary_multiple: num('salary_multiple'), max_months: num('max_months'), max_deduction_pct: num('max_deduction_pct'), min_service_months: num('min_service_months'),
      one_at_a_time: s[KEYS.one_at_a_time] === undefined ? LOAN_DEFAULTS.one_at_a_time : !!s[KEYS.one_at_a_time], processing_days: num('processing_days'), overdue_grace_days: num('overdue_grace_days') };
  }

  async setSettings(input: Partial<LoanSettings>, user: AuthUser) {
    const before = await this.settings();
    const patch: Record<string, unknown> = {};
    for (const k of Object.keys(KEYS) as (keyof LoanSettings)[]) if (input[k] !== undefined) patch[KEYS[k]] = input[k];
    if (!Object.keys(patch).length) return before;
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify(patch)]);
    const after = await this.settings();
    await this.audit.record({ action: 'hr.loan_settings_changed', entity: 'company', entityId: this.db.companyId, before, after, meta: { by: user.email } });
    return after;
  }

  // ───────── Eligibility ─────────

  private async employeeOf(userId: string) {
    const e = await this.db.one<any>(
      `SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.user_id = $1 AND e.removed_at IS NULL`, [userId]);
    if (!e) throw new NotFoundException('There is no employee record linked to your login. Ask HR to link it.');
    return e;
  }

  private async salaryOf(employeeId: string): Promise<number | null> {
    const row = await this.db.one<any>(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [employeeId]);
    const k = row ? decryptJson<Sensitive>(row.ciphertext).salary_kobo : null;
    return k && k > 0 ? Number(k) : null;
  }

  /** What this employee may ask for, and why not when they cannot. `ignoreLoanId` lets a returned loan be resubmitted. */
  async eligibility(emp: any, ignoreLoanId?: string) {
    const s = await this.settings();
    const salary = await this.salaryOf(emp.id);
    const maxMonthly = salary ? Math.floor(salary * s.max_deduction_pct / 100) : 0;
    const max = salary ? wholeNaira(Math.min(salary * s.salary_multiple, maxMonthly * s.max_months)) : 0;
    let reason: string | null = null;
    if (!(await this.employment.allowed(emp, 'staff_loans'))) {
      try { await this.employment.assertBenefit(emp, 'staff_loans'); } catch (e: any) { reason = e.message; }
    } else if (emp.status !== 'active') reason = 'Loans are not available while you are leaving the company.';
    else if (!salary) reason = 'There is no salary on your record yet. Ask HR to add it.';
    else if (s.min_service_months > 0 && Date.parse(emp.start_date + 'T00:00:00Z') > Date.parse(today() + 'T00:00:00Z') - s.min_service_months * 30.4375 * 864e5) reason = `Loans open after ${s.min_service_months} months of service.`;
    else if (max <= 0) reason = 'Your salary does not allow a loan under the current limits.';
    const open = await this.db.one<any>(`SELECT id, loan_no, status FROM staff_loans WHERE employee_id = $1 AND status = ANY($2::text[]) AND ($3::uuid IS NULL OR id <> $3) LIMIT 1`, [emp.id, OPEN, ignoreLoanId ?? null]);
    if (!reason && s.one_at_a_time && open) reason = `You already have an open loan (${open.loan_no}). It must be fully repaid or closed first.`;
    const earliest = new Date(Date.now() + s.processing_days * 864e5).toISOString().slice(0, 10);
    return { eligible: !reason, reason, salary_kobo: salary, max_kobo: max, max_months: s.max_months, max_monthly_kobo: maxMonthly, salary_multiple: s.salary_multiple, max_deduction_pct: s.max_deduction_pct,
      processing_days: s.processing_days, earliest_payout_date: earliest, open_loan: open ?? null };
  }

  async myEligibility(user: AuthUser) {
    const emp = await this.employeeOf(user.id);
    return { employee_id: emp.id, full_name: emp.full_name, employment_status: emp.employment_status, ...(await this.eligibility(emp)) };
  }

  // ───────── Applying ─────────

  private checkRequest(el: Awaited<ReturnType<LoansService['eligibility']>>, amount: number, months: number) {
    if (!el.eligible) throw new ForbiddenException(el.reason!);
    if (amount > el.max_kobo) throw new UnprocessableEntityException(`The most you can borrow is ${naira(el.max_kobo)}. You asked for ${naira(amount)}.`);
    if (months > el.max_months) throw new UnprocessableEntityException(`Repayment can run for at most ${el.max_months} months.`);
    const monthly = Math.ceil(amount / months);
    if (monthly > el.max_monthly_kobo) {
      const need = Math.ceil(amount / Math.max(1, el.max_monthly_kobo));
      throw new UnprocessableEntityException(`That would deduct ${naira(monthly)} a month, above the limit of ${naira(el.max_monthly_kobo)} (${el.max_deduction_pct}% of salary). ${need <= el.max_months ? `Choose at least ${need} months, or ask for less.` : 'Ask for a smaller amount.'}`);
    }
    return monthly;
  }

  async apply(user: AuthUser, input: { amount_kobo: number; months: number; reason: string; supporting_info?: string }) {
    const emp = await this.employeeOf(user.id);
    await this.db.one(`SELECT id FROM employees WHERE id = $1 FOR UPDATE`, [emp.id]);      // serialise this employee's applications
    const el = await this.eligibility(emp);
    const monthly = this.checkRequest(el, input.amount_kobo, input.months);
    const no = await this.numbering.next('staff_loan', 'LN', { pad: 4 });
    const loan: any = await this.db.one(
      `INSERT INTO staff_loans (company_id, loan_no, employee_id, designation, department, monthly_salary_kobo, max_eligible_kobo, amount_kobo, proposed_months, reason, supporting_info,
                                 deduction_mode, deduction_value, monthly_repayment_kobo, repayment_months)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'fixed',$12,$13,$9) RETURNING *`,
      [this.db.companyId, no, emp.id, emp.job_title ?? null, emp.department_name ?? null, el.salary_kobo, el.max_kobo, input.amount_kobo, input.months, input.reason, input.supporting_info ?? null, monthly, monthly]);
    await this.submitForApproval(loan, emp, user);
    await this.audit.record({ action: 'loan.applied', entity: 'staff_loan', entityId: loan.id, after: { loan_no: no, employee: emp.full_name, amount_kobo: input.amount_kobo, months: input.months } });
    return this.get(loan.id, user);
  }

  private async submitForApproval(loan: any, emp: any, user: AuthUser) {
    const req = await this.approvals.submit({ docType: 'employee_loan', docId: loan.id, title: `Staff loan ${loan.loan_no}: ${emp.full_name}, ${naira(Number(loan.amount_kobo))}`, amountKobo: Number(loan.amount_kobo), payload: { employee_id: emp.id } }, user);
    await this.db.query(`UPDATE staff_loans SET approval_request_id = $2, status = 'in_review', submitted_at = now(), decision_note = NULL, updated_at = now() WHERE id = $1`, [loan.id, req.id]);
  }

  /** After a loan is returned, the employee fixes it and sends it again. */
  async resubmit(id: string, user: AuthUser, input: { amount_kobo?: number; months?: number; reason?: string; supporting_info?: string }) {
    const loan = await this.mine(id, user, 'returned');
    const emp = await this.employeeOf(user.id);
    const amount = input.amount_kobo ?? Number(loan.amount_kobo), months = input.months ?? loan.proposed_months;
    const el = await this.eligibility(emp, id);
    const monthly = this.checkRequest(el, amount, months);
    await this.db.query(
      `UPDATE staff_loans SET amount_kobo = $2, proposed_months = $3, reason = coalesce($4, reason), supporting_info = coalesce($5, supporting_info), monthly_salary_kobo = $6, max_eligible_kobo = $7,
              deduction_mode = 'fixed', deduction_value = $8, monthly_repayment_kobo = $9, repayment_months = $3, first_deduction_month = NULL WHERE id = $1`,
      [id, amount, months, input.reason ?? null, input.supporting_info ?? null, el.salary_kobo, el.max_kobo, monthly, monthly]);
    await this.submitForApproval({ ...loan, amount_kobo: amount }, emp, user);
    await this.audit.record({ action: 'loan.resubmitted', entity: 'staff_loan', entityId: id, after: { amount_kobo: amount, months } });
    return this.get(id, user);
  }

  /** The applicant (or HR) withdraws a loan that has not been paid out. */
  async cancel(id: string, user: AuthUser) {
    const loan: any = await this.db.one(`SELECT l.*, e.user_id FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 FOR UPDATE OF l`, [id]);
    if (!loan) throw new NotFoundException('Loan not found');
    if (loan.user_id !== user.id && !this.policy.can(user, 'hr', 'edit')) throw new ForbiddenException('Only the employee or HR can cancel this loan');
    if (!['in_review', 'returned', 'approved', 'confirmed'].includes(loan.status)) throw new ConflictException('This loan has already been paid out or closed, so it cannot be cancelled');
    if (loan.status === 'in_review') await this.db.query(`UPDATE approval_requests SET status = 'returned', decided_at = now() WHERE id = $1 AND status = 'pending'`, [loan.approval_request_id]);
    await this.db.query(`UPDATE staff_loans SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'loan.cancelled', entity: 'staff_loan', entityId: id, meta: { by: user.email, was: loan.status } });
    if (loan.user_id !== user.id) await this.notifications.notify([loan.user_id], { type: 'loan.cancelled', title: `Your loan ${loan.loan_no} was cancelled`, link: { loan_id: id } });
    return this.get(id, user);
  }

  private async mine(id: string, user: AuthUser, status: string) {
    const loan: any = await this.db.one(`SELECT l.*, e.user_id FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 FOR UPDATE OF l`, [id]);
    if (!loan) throw new NotFoundException('Loan not found');
    if (loan.user_id !== user.id) throw new ForbiddenException('This is not your loan');
    if (loan.status !== status) throw new ConflictException(`This loan is ${STAGE[loan.status]?.toLowerCase() ?? loan.status}`);
    return loan;
  }

  // ───────── The approval chain's outcome ─────────

  private async decided(req: ApprovalRequest, how: 'approved' | 'rejected' | 'returned', comment?: string) {
    const loan: any = await this.db.one(`SELECT l.*, e.user_id, e.full_name FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 FOR UPDATE OF l`, [req.doc_id]);
    if (!loan || loan.approval_request_id !== req.id || loan.status !== 'in_review') return;
    await this.db.query(`UPDATE staff_loans SET status = $2, decision_note = $3, approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE approved_at END, updated_at = now() WHERE id = $1`, [loan.id, how, comment ?? null]);
    await this.audit.record({ action: `loan.${how}`, entity: 'staff_loan', entityId: loan.id, meta: { request_id: req.id, comment } });
    const link = { loan_id: loan.id };
    if (how === 'approved') {
      await this.notifications.notifyRole('finance_officer', { type: 'loan.approved', title: `Staff loan approved: ${loan.loan_no} (${loan.full_name})`, body: `${naira(Number(loan.amount_kobo))} is approved. Confirm it for disbursement.`, critical: true, link });
      await this.notifications.notifyRole('hr_officer', { type: 'loan.approved', title: `Staff loan approved: ${loan.loan_no} (${loan.full_name})`, link });
    } else {
      await this.notifications.notify([loan.user_id], { type: `loan.${how}`, title: `Your loan ${loan.loan_no} was ${how}`, body: comment, critical: true, link });
    }
  }

  // ───────── Repayment terms (HR) ─────────

  /** HR sets how the loan is repaid: a percentage of salary or a fixed monthly amount. Checked against Management's limits. */
  async setTerms(id: string, input: { mode: 'percent' | 'fixed'; value: number; first_deduction_month?: string }, user: AuthUser) {
    const loan: any = await this.db.one(`SELECT l.*, e.user_id FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 FOR UPDATE OF l`, [id]);
    if (!loan) throw new NotFoundException('Loan not found');
    if (loan.user_id === user.id) throw new ForbiddenException('You cannot set the terms of your own loan');
    if (!['in_review', 'approved', 'confirmed'].includes(loan.status)) throw new ConflictException('Repayment terms can be set until the loan is paid out');
    const s = await this.settings();
    const salary = Number(loan.monthly_salary_kobo), amount = Number(loan.amount_kobo);
    const monthly = input.mode === 'percent' ? Math.round(salary * input.value / 100) : Math.round(input.value);
    if (!(monthly > 0)) throw new BadRequestException('The monthly repayment must be more than zero');
    const cap = Math.floor(salary * s.max_deduction_pct / 100);
    if (monthly > cap) throw new UnprocessableEntityException(`A monthly repayment of ${naira(monthly)} is above the limit of ${naira(cap)} (${s.max_deduction_pct}% of salary)`);
    const months = Math.ceil(amount / Math.min(monthly, amount));
    if (months > s.max_months) throw new UnprocessableEntityException(`That takes ${months} months to repay. The longest allowed is ${s.max_months} months. Raise the monthly amount.`);
    if (input.first_deduction_month && input.first_deduction_month < today().slice(0, 7)) throw new BadRequestException('The first deduction month cannot be in the past');
    await this.db.query(
      `UPDATE staff_loans SET deduction_mode = $2, deduction_value = $3, monthly_repayment_kobo = $4, repayment_months = $5, first_deduction_month = $6, terms_set_by = $7, terms_set_at = now(), updated_at = now() WHERE id = $1`,
      [id, input.mode, input.value, Math.min(monthly, amount), months, input.first_deduction_month ?? null, user.id]);
    await this.audit.record({ action: 'loan.terms_set', entity: 'staff_loan', entityId: id, after: { mode: input.mode, value: input.value, monthly_kobo: Math.min(monthly, amount), months, first_deduction_month: input.first_deduction_month ?? null }, meta: { by: user.email } });
    await this.notifications.notify([loan.user_id], { type: 'loan.terms_set', title: `Repayment terms for ${loan.loan_no}`, body: `${naira(Math.min(monthly, amount))} a month for ${months} months.`, link: { loan_id: id } });
    return this.get(id, user);
  }

  // ───────── Finance: confirm, disburse; employee: acknowledge ─────────

  private async financeLoan(id: string, user: AuthUser, status: string) {
    if (!this.policy.can(user, 'finance', 'confirm')) throw new ForbiddenException('Only Finance can do this');
    const loan: any = await this.db.one(`SELECT l.*, e.user_id, e.full_name FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 FOR UPDATE OF l`, [id]);
    if (!loan) throw new NotFoundException('Loan not found');
    if (loan.user_id === user.id) throw new ForbiddenException('You cannot handle your own loan as Finance');
    if (loan.status !== status) throw new ConflictException(`This loan is ${STAGE[loan.status]?.toLowerCase() ?? loan.status}`);
    return loan;
  }

  async confirm(id: string, user: AuthUser) {
    const loan = await this.financeLoan(id, user, 'approved');
    await this.db.query(`UPDATE staff_loans SET status = 'confirmed', confirmed_by = $2, confirmed_at = now(), updated_at = now() WHERE id = $1`, [id, user.id]);
    await this.audit.record({ action: 'loan.confirmed', entity: 'staff_loan', entityId: id, meta: { by: user.email } });
    await this.notifications.notifyRole('hr_officer', { type: 'loan.confirmed', title: `Loan confirmed for disbursement: ${loan.loan_no} (${loan.full_name})`, body: 'Finance has confirmed it. Payout is next.', link: { loan_id: id } });
    await this.notifications.notify([loan.user_id], { type: 'loan.confirmed', title: `Your loan ${loan.loan_no} is confirmed for disbursement`, link: { loan_id: id } });
    return this.get(id, user);
  }

  async disburse(id: string, input: { method: 'transfer' | 'cash' | 'other'; reference?: string; disbursed_on?: string }, user: AuthUser) {
    const loan = await this.financeLoan(id, user, 'confirmed');
    const on = input.disbursed_on ?? today();
    if (on > today()) throw new BadRequestException('The disbursement date cannot be in the future');
    await this.db.query(`UPDATE staff_loans SET status = 'disbursed', disbursed_by = $2, disbursed_at = now(), disbursed_on = $3, disbursement_method = $4, disbursement_reference = $5, updated_at = now() WHERE id = $1`, [id, user.id, on, input.method, input.reference ?? null]);
    await this.audit.record({ action: 'loan.disbursed', entity: 'staff_loan', entityId: id, meta: { by: user.email, method: input.method, reference: input.reference ?? null, amount_kobo: Number(loan.amount_kobo) } });
    await this.notifications.notify([loan.user_id], { type: 'loan.disbursed', title: `Your loan ${loan.loan_no} has been paid out`, body: 'Open it and acknowledge that you received it. Repayment starts after that.', critical: true, link: { loan_id: id } });
    await this.notifications.notifyRole('hr_officer', { type: 'loan.disbursed', title: `Loan disbursed: ${loan.loan_no} (${loan.full_name})`, link: { loan_id: id } });
    return this.get(id, user);
  }

  /** The employee confirms they received the money. The repayment schedule is created from the agreed terms. */
  async acknowledge(id: string, user: AuthUser) {
    const loan = await this.mine(id, user, 'disbursed');
    const first = loan.first_deduction_month && loan.first_deduction_month >= nextMonth(today()) ? loan.first_deduction_month : nextMonth(today());
    const amount = Number(loan.amount_kobo), monthly = Math.min(Number(loan.monthly_repayment_kobo), amount);
    const months = Math.ceil(amount / monthly);
    for (let i = 0; i < months; i++) {
      const month = addMonthsTo(first, i);
      const amt = i === months - 1 ? amount - monthly * (months - 1) : monthly;
      await this.db.query(`INSERT INTO staff_loan_installments (company_id, loan_id, seq, due_month, due_date, amount_kobo) VALUES ($1,$2,$3,$4,$5,$6)`, [this.db.companyId, id, i + 1, month, monthEnd(month), amt]);
    }
    await this.db.query(`UPDATE staff_loans SET status = 'repaying', acknowledged_at = now(), first_deduction_month = $2, repayment_months = $3, monthly_repayment_kobo = $4, updated_at = now() WHERE id = $1`, [id, first, months, monthly]);
    await this.audit.record({ action: 'loan.acknowledged', entity: 'staff_loan', entityId: id, meta: { first_deduction_month: first, months, monthly_kobo: monthly } });
    await this.notifications.notifyRole('hr_officer', { type: 'loan.acknowledged', title: `Loan acknowledged: ${loan.loan_no}`, body: `Repayment starts ${first}.`, link: { loan_id: id } });
    await this.notifications.notifyRole('finance_officer', { type: 'loan.acknowledged', title: `Loan acknowledged: ${loan.loan_no}`, body: `Repayment starts ${first}.`, link: { loan_id: id } });
    return this.get(id, user);
  }

  // ───────── Repayments ─────────

  /** Puts an amount against the oldest unpaid instalments (limited to `onlyInstallments` when given) and closes the loan when nothing is left. */
  private async allocate(loanId: string, amount: number, o: { method: string; paid_on: string; payroll_month?: string; reference?: string; note?: string; by: string | null; onlyInstallments?: string[] }) {
    const inst = await this.db.rows<any>(`SELECT * FROM staff_loan_installments WHERE loan_id = $1 AND paid_kobo < amount_kobo ${o.onlyInstallments ? 'AND id = ANY($2::uuid[])' : ''} ORDER BY seq FOR UPDATE`, o.onlyInstallments ? [loanId, o.onlyInstallments] : [loanId]);
    const batch = randomUUID(); let left = amount;
    for (const i of inst) {
      if (left <= 0) break;
      const part = Math.min(left, Number(i.amount_kobo) - Number(i.paid_kobo));
      await this.db.query(`UPDATE staff_loan_installments SET paid_kobo = paid_kobo + $2 WHERE id = $1`, [i.id, part]);
      await this.db.query(`INSERT INTO staff_loan_payments (company_id, loan_id, installment_id, batch_id, amount_kobo, paid_on, method, payroll_month, reference, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [this.db.companyId, loanId, i.id, batch, part, o.paid_on, o.method, o.payroll_month ?? null, o.reference ?? null, o.note ?? null, o.by]);
      left -= part;
    }
    await this.settle(loanId);
    return amount - left;
  }

  /** Marks the loan fully repaid once every instalment is paid (or back to repaying if a payment was reversed). */
  private async settle(loanId: string) {
    const r: any = await this.db.one(`SELECT coalesce(sum(amount_kobo - paid_kobo), 0) AS left FROM staff_loan_installments WHERE loan_id = $1`, [loanId]);
    const loan: any = await this.db.one(`SELECT l.loan_no, l.status, l.employee_id, e.user_id FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1`, [loanId]);
    if (Number(r.left) === 0 && loan.status === 'repaying') {
      await this.db.query(`UPDATE staff_loans SET status = 'repaid', repaid_at = now(), updated_at = now() WHERE id = $1`, [loanId]);
      await this.audit.record({ action: 'loan.repaid', entity: 'staff_loan', entityId: loanId });
      await this.notifications.notify([loan.user_id], { type: 'loan.repaid', title: `Your loan ${loan.loan_no} is fully repaid`, link: { loan_id: loanId } });
      await this.notifications.notifyRole('hr_officer', { type: 'loan.repaid', title: `Loan fully repaid: ${loan.loan_no}`, link: { loan_id: loanId } });
    } else if (Number(r.left) > 0 && loan.status === 'repaid') {
      await this.db.query(`UPDATE staff_loans SET status = 'repaying', repaid_at = NULL, updated_at = now() WHERE id = $1`, [loanId]);
    }
  }

  /** Finance records a repayment made outside payroll (cash, transfer). */
  async recordPayment(id: string, input: { amount_kobo: number; paid_on?: string; method: 'cash' | 'transfer' | 'other'; reference?: string; note?: string }, user: AuthUser) {
    const loan = await this.financeLoan(id, user, 'repaying');
    const paidOn = input.paid_on ?? today();
    if (paidOn > today()) throw new BadRequestException('The payment date cannot be in the future');
    const left: any = await this.db.one(`SELECT coalesce(sum(amount_kobo - paid_kobo), 0) AS left FROM staff_loan_installments WHERE loan_id = $1`, [id]);
    if (input.amount_kobo > Number(left.left)) throw new UnprocessableEntityException(`Only ${naira(Number(left.left))} is still owed on this loan`);
    await this.allocate(id, input.amount_kobo, { method: input.method, paid_on: paidOn, reference: input.reference, note: input.note, by: user.id });
    await this.audit.record({ action: 'loan.repayment_recorded', entity: 'staff_loan', entityId: id, meta: { by: user.email, amount_kobo: input.amount_kobo, method: input.method, reference: input.reference ?? null } });
    await this.notifications.notify([loan.user_id], { type: 'loan.repayment', title: `Repayment recorded on ${loan.loan_no}`, body: naira(input.amount_kobo), link: { loan_id: id } });
    return this.get(id, user);
  }

  // ───────── Payroll ─────────

  /** What each employee owes for this month: every unpaid instalment due up to the month (earlier ones are arrears). */
  async payrollDeductions(month: string): Promise<Map<string, { loan_id: string; loan_no: string; installment_ids: string[]; amount_kobo: number }[]>> {
    const rows = await this.db.rows<any>(
      `SELECT l.id AS loan_id, l.loan_no, l.employee_id, array_agg(i.id ORDER BY i.seq) AS ids, sum(i.amount_kobo - i.paid_kobo)::bigint AS owed
         FROM staff_loans l JOIN staff_loan_installments i ON i.loan_id = l.id
        WHERE l.status = 'repaying' AND i.due_month <= $1 AND i.paid_kobo < i.amount_kobo GROUP BY l.id, l.loan_no, l.employee_id ORDER BY l.loan_no`, [month]);
    const out = new Map<string, any[]>();
    for (const r of rows) { const list = out.get(r.employee_id) ?? []; list.push({ loan_id: r.loan_id, loan_no: r.loan_no, installment_ids: r.ids, amount_kobo: Number(r.owed) }); out.set(r.employee_id, list); }
    return out;
  }

  /** When a payroll is approved, its loan deductions count as repayments. Safe to run twice. */
  async recordPayrollRepayments(month: string, rows: any[]) {
    for (const r of rows) {
      for (const it of (r.loan_items ?? []) as { loan_id: string; installment_ids: string[]; amount_kobo: number }[]) {
        if (await this.db.one(`SELECT 1 FROM staff_loan_payments WHERE loan_id = $1 AND method = 'payroll' AND payroll_month = $2 LIMIT 1`, [it.loan_id, month])) continue;
        await this.allocate(it.loan_id, it.amount_kobo, { method: 'payroll', paid_on: today(), payroll_month: month, reference: `Payroll ${month}`, by: null, onlyInstallments: it.installment_ids });
        await this.audit.record({ action: 'loan.repayment_recorded', entity: 'staff_loan', entityId: it.loan_id, meta: { via: 'payroll', month, amount_kobo: it.amount_kobo } });
      }
    }
  }

  /** A reopened payroll takes its loan repayments back, so the next approval records them again. */
  async reversePayrollRepayments(month: string) {
    const pays = await this.db.rows<any>(`SELECT id, loan_id, installment_id, amount_kobo FROM staff_loan_payments WHERE method = 'payroll' AND payroll_month = $1`, [month]);
    for (const p of pays) { await this.db.query(`UPDATE staff_loan_installments SET paid_kobo = paid_kobo - $2 WHERE id = $1`, [p.installment_id, p.amount_kobo]); }
    await this.db.query(`DELETE FROM staff_loan_payments WHERE method = 'payroll' AND payroll_month = $1`, [month]);
    for (const loanId of new Set(pays.map((p: any) => p.loan_id))) await this.settle(loanId as string);
  }

  /** Tells Finance and HR (once) about instalments that are still unpaid after the grace period. */
  async runJobs(): Promise<{ loans_overdue: number }> {
    const { overdue_grace_days } = await this.settings();
    const late = await this.db.rows<any>(
      `SELECT i.id, i.seq, i.due_date, i.amount_kobo, i.paid_kobo, l.id AS loan_id, l.loan_no, e.full_name, e.user_id
         FROM staff_loan_installments i JOIN staff_loans l ON l.id = i.loan_id JOIN employees e ON e.id = l.employee_id
        WHERE l.status = 'repaying' AND i.paid_kobo < i.amount_kobo AND i.overdue_alerted_at IS NULL AND i.due_date + $1::int < current_date FOR UPDATE OF i`, [overdue_grace_days]);
    for (const i of late) {
      const n = { type: 'loan.overdue', title: `Loan repayment overdue: ${i.loan_no} (${i.full_name})`, body: `Instalment ${i.seq} of ${naira(Number(i.amount_kobo) - Number(i.paid_kobo))} was due ${i.due_date}.`, critical: true, link: { loan_id: i.loan_id } };
      await this.notifications.notifyRole('finance_officer', n); await this.notifications.notifyRole('hr_officer', n); await this.notifications.notify([i.user_id], n);
      await this.db.query(`UPDATE staff_loan_installments SET overdue_alerted_at = now() WHERE id = $1`, [i.id]);
    }
    return { loans_overdue: late.length };
  }

  // ───────── Reading ─────────

  /** HR, Finance, Management and administrators see every loan; everyone else sees their own. */
  private privileged(user: AuthUser) {
    return this.policy.can(user, 'hr', 'edit') || this.policy.can(user, 'finance', 'confirm') || this.policy.can(user, 'admin', 'manage_settings') || user.roles.includes('company_executive') || user.roles.includes('group_executive');
  }

  private shape(l: any, req: any, installments: any[]) {
    const left = installments.reduce((n, i) => n + Number(i.amount_kobo) - Number(i.paid_kobo), 0);
    const repaid = installments.reduce((n, i) => n + Number(i.paid_kobo), 0);
    const t = today();
    const overdue = installments.filter((i) => Number(i.paid_kobo) < Number(i.amount_kobo) && i.due_date < t);
    const stage = l.status === 'in_review' ? (REVIEW_STAGE[req?.current_step ?? 0] ?? 'Submitted') : STAGE[l.status];
    const next = installments.find((i) => Number(i.paid_kobo) < Number(i.amount_kobo));
    return { stage_label: stage, outstanding_kobo: l.status === 'repaying' || l.status === 'repaid' ? left : Number(l.amount_kobo), repaid_kobo: repaid, overdue_kobo: overdue.reduce((n, i) => n + Number(i.amount_kobo) - Number(i.paid_kobo), 0), overdue_count: overdue.length,
      next_due: next ? { seq: next.seq, due_date: next.due_date, due_month: next.due_month, amount_kobo: Number(next.amount_kobo) - Number(next.paid_kobo) } : null };
  }

  async list(user: AuthUser, q: { employee_id?: string; status?: string; mine?: string }) {
    const all = this.privileged(user) && q.mine !== 'true';
    const p: any[] = []; const w: string[] = [];
    if (!all) { p.push(user.id); w.push(`e.user_id = $${p.length}`); }
    if (q.employee_id) { p.push(q.employee_id); w.push(`l.employee_id = $${p.length}`); }
    if (q.status) { p.push(q.status); w.push(`l.status = $${p.length}`); }
    const rows = await this.db.rows<any>(
      `SELECT l.*, e.full_name, e.employee_no, e.user_id, r.current_step FROM staff_loans l JOIN employees e ON e.id = l.employee_id LEFT JOIN approval_requests r ON r.id = l.approval_request_id
        ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY l.created_at DESC LIMIT 500`, p);
    const ids = rows.map((r: any) => r.id);
    const inst = ids.length ? await this.db.rows<any>(`SELECT * FROM staff_loan_installments WHERE loan_id = ANY($1::uuid[]) ORDER BY seq`, [ids]) : [];
    return rows.map((r: any) => ({ ...r, ...this.shape(r, { current_step: r.current_step }, inst.filter((i: any) => i.loan_id === r.id)) }));
  }

  async get(id: string, user: AuthUser) {
    const l: any = await this.db.one(`SELECT l.*, e.full_name, e.employee_no, e.user_id, e.employment_status FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1`, [id]);
    if (!l) throw new NotFoundException('Loan not found');
    if (l.user_id !== user.id && !this.privileged(user)) throw new ForbiddenException('You cannot view this loan');
    const [req, installments, payments, settings] = await Promise.all([
      l.approval_request_id ? this.db.one<any>(`SELECT id, status, current_step, steps FROM approval_requests WHERE id = $1`, [l.approval_request_id]) : null,
      this.db.rows<any>(`SELECT * FROM staff_loan_installments WHERE loan_id = $1 ORDER BY seq`, [id]),
      this.db.rows<any>(`SELECT p.*, u.full_name AS recorded_by_name FROM staff_loan_payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.loan_id = $1 ORDER BY p.paid_on DESC, p.created_at DESC`, [id]),
      this.settings(),
    ]);
    const trail = l.approval_request_id ? await this.db.rows<any>(`SELECT a.step, a.decision, a.comment, a.at, u.full_name AS actor FROM approval_actions a LEFT JOIN users u ON u.id = a.actor_id WHERE a.request_id = $1 ORDER BY a.at`, [l.approval_request_id]) : [];
    const own = l.user_id === user.id; const hr = this.policy.can(user, 'hr', 'edit') && !own; const fin = this.policy.can(user, 'finance', 'confirm') && !own;
    const can = {
      set_terms: hr && ['in_review', 'approved', 'confirmed'].includes(l.status), confirm: fin && l.status === 'approved', disburse: fin && l.status === 'confirmed', acknowledge: own && l.status === 'disbursed',
      record_payment: fin && l.status === 'repaying', resubmit: own && l.status === 'returned', cancel: (own || hr) && ['in_review', 'returned', 'approved', 'confirmed'].includes(l.status),
    };
    let payout_account: { bank_name: string; account_number: string; account_name: string } | null = null;
    if (own || hr || fin || this.privileged(user)) {
      const sr = await this.db.one<any>(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [l.employee_id]);
      const b = sr ? decryptJson<Sensitive>(sr.ciphertext) : {};
      payout_account = { bank_name: b.bank_name ?? '', account_number: b.account_number ?? '', account_name: b.account_name ?? '' };
    }
    return { ...l, ...this.shape(l, req, installments), payout_account, approval: req ? { id: req.id, status: req.status, current_step: req.current_step, steps: req.steps } : null, trail, installments, payments, can, settings };
  }
}
