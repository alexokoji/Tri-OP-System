import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { addMonths } from '../inventory/plans';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';

export const STATUSES = ['probationary', 'confirmed', 'intern'] as const;
export type EmploymentStatus = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<EmploymentStatus, string> = { probationary: 'Probationary', confirmed: 'Confirmed', intern: 'Intern' };

/** The benefits an administrator can switch on or off for each status. More are added here as features arrive (staff loans use `staff_loans`). */
export const BENEFITS: { key: string; label: string; description: string }[] = [
  { key: 'leave', label: 'Leave', description: 'May apply for leave at all. Each leave type can also limit who qualifies.' },
  { key: 'staff_loans', label: 'Staff loans', description: 'May apply for a loan from the company.' },
];
const DEFAULT_BENEFITS: Record<string, Record<EmploymentStatus, boolean>> = {
  leave: { probationary: true, confirmed: true, intern: true },
  staff_loans: { probationary: false, confirmed: true, intern: false },
};
export const DEFAULT_PROBATION_MONTHS = 6;
export const DEFAULT_PROBATION_ALERT_DAYS = 30;

/** Employment status, probation and what each status may use. Status is kept apart from the system role. */
@Injectable()
export class EmploymentService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private approvals: ApprovalsService) {}

  onModuleInit() {
    this.approvals.register('employee_confirmation', {
      onApproved: async (req) => {
        const r: any = await this.db.one(`UPDATE probation_reviews SET status = 'approved' WHERE id = $1 RETURNING *`, [req.doc_id]);
        const e: any = r && await this.db.one(`SELECT id, full_name FROM employees WHERE id = $1`, [r.employee_id]);
        if (e) await this.notifications.notifyRole('hr_officer', { type: 'hr.confirmation_approved', title: `Confirmation approved: ${e.full_name}`, body: 'Open their record and confirm the employee.', critical: true, link: { employee_id: e.id } });
      },
      onRejected: (req, c) => this.confirmationDeclined(req, 'rejected', c),
      onReturned: (req, c) => this.confirmationDeclined(req, 'returned', c),
    });
  }

  private async confirmationDeclined(req: ApprovalRequest, status: 'rejected' | 'returned', comment?: string) {
    const r: any = await this.db.one(`UPDATE probation_reviews SET status = $2 WHERE id = $1 RETURNING employee_id`, [req.doc_id, status]);
    const e: any = r && await this.db.one(`SELECT id, full_name FROM employees WHERE id = $1`, [r.employee_id]);
    if (e) await this.notifications.notifyRole('hr_officer', { type: 'hr.confirmation_declined', title: `Confirmation ${status}: ${e.full_name}`, body: comment, critical: true, link: { employee_id: e.id } });
  }

  // ───────── Company settings and the benefit matrix ─────────

  async settings() {
    const co = await this.db.one<any>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = co?.settings ?? {};
    return { probation_months: Number(s.probation_months ?? DEFAULT_PROBATION_MONTHS), probation_alert_days: Number(s.probation_alert_days ?? DEFAULT_PROBATION_ALERT_DAYS) };
  }

  async setSettings(input: { probation_months?: number; probation_alert_days?: number }, user: AuthUser) {
    const before = await this.settings();
    const patch: Record<string, number> = {};
    if (input.probation_months !== undefined) patch.probation_months = input.probation_months;
    if (input.probation_alert_days !== undefined) patch.probation_alert_days = input.probation_alert_days;
    if (!Object.keys(patch).length) return before;
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify(patch)]);
    const after = await this.settings();
    await this.audit.record({ action: 'hr.probation_settings_changed', entity: 'company', entityId: this.db.companyId, before, after, meta: { by: user.email } });
    return after;
  }

  async matrix(): Promise<Record<string, Record<string, boolean>>> {
    const rows = await this.db.rows<{ status: string; benefit: string; allowed: boolean }>(`SELECT status, benefit, allowed FROM employment_status_benefits`);
    const out: Record<string, Record<string, boolean>> = {};
    for (const b of BENEFITS) {
      out[b.key] = {};
      for (const s of STATUSES) out[b.key][s] = rows.find((r) => r.status === s && r.benefit === b.key)?.allowed ?? DEFAULT_BENEFITS[b.key]?.[s] ?? false;
    }
    return out;
  }

  async policy() {
    return { statuses: STATUSES.map((s) => ({ key: s, label: STATUS_LABEL[s] })), benefits: BENEFITS, matrix: await this.matrix(), ...(await this.settings()) };
  }

  async setBenefit(status: string, benefit: string, allowed: boolean, user: AuthUser) {
    if (!(STATUSES as readonly string[]).includes(status)) throw new BadRequestException('Unknown employment status');
    if (!BENEFITS.some((b) => b.key === benefit)) throw new BadRequestException('Unknown benefit');
    const was = (await this.matrix())[benefit][status];
    await this.db.query(
      `INSERT INTO employment_status_benefits (company_id, status, benefit, allowed, updated_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, status, benefit) DO UPDATE SET allowed = EXCLUDED.allowed, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [this.db.companyId, status, benefit, allowed, user.id]);
    await this.audit.record({ action: 'hr.status_benefit_changed', entity: 'employment_status', entityId: status, before: { [benefit]: was }, after: { [benefit]: allowed }, meta: { by: user.email } });
    return this.policy();
  }

  /** Enforced inside the features themselves: leave and loans call this before they do anything. */
  async allowed(employee: { employment_status: string }, benefit: string): Promise<boolean> {
    return !!(await this.matrix())[benefit]?.[employee.employment_status];
  }

  async assertBenefit(employee: { employment_status: string }, benefit: string) {
    if (await this.allowed(employee, benefit)) return;
    const b = BENEFITS.find((x) => x.key === benefit);
    throw new ForbiddenException(`${b?.label ?? benefit} is not available to ${STATUS_LABEL[employee.employment_status as EmploymentStatus]?.toLowerCase() ?? employee.employment_status} staff. It opens once HR confirms the employee.`);
  }

  // ───────── Probation clock ─────────

  /** The confirmation due date: resumption date plus the probation period (the employee's own, else the company's). */
  async probationEnd(startDate: string, months?: number | null) {
    return addMonths(startDate, months ?? (await this.settings()).probation_months);
  }

  /** Recomputes the due date after the start date or period changes (an extension is only kept until one of those changes). */
  async refreshProbationEnd(employeeId: string) {
    const e: any = await this.db.one(`SELECT id, start_date, probation_months, employment_status FROM employees WHERE id = $1`, [employeeId]);
    if (!e || e.employment_status !== 'probationary') return;
    await this.db.query(`UPDATE employees SET probation_end = $2, probation_alerted_at = NULL, probation_due_alerted_at = NULL WHERE id = $1`, [employeeId, await this.probationEnd(e.start_date, e.probation_months)]);
  }

  /** Staff on probation with how far along they are, and any appraisal in progress. */
  async probationList() {
    const rows = await this.db.rows<any>(
      `SELECT e.id, e.employee_no, e.full_name, e.job_title, e.start_date, e.probation_months, e.probation_end, e.employment_status, e.user_id, d.name AS department, m.full_name AS line_manager,
              (SELECT row_to_json(r) FROM (SELECT id, status, recommendation, rating, review_date, approval_request_id FROM probation_reviews p WHERE p.employee_id = e.id ORDER BY p.created_at DESC LIMIT 1) r) AS latest_review
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.line_manager_id
        WHERE e.employment_status IN ('probationary', 'intern') AND e.status = 'active' AND e.removed_at IS NULL ORDER BY e.probation_end NULLS LAST, e.full_name`);
    const { probation_alert_days } = await this.settings();
    const t = today();
    return rows.map((r: any) => {
      const days_left = r.probation_end ? Math.round((Date.parse(r.probation_end + 'T00:00:00Z') - Date.parse(t + 'T00:00:00Z')) / 864e5) : null;
      const stage = r.employment_status === 'intern' ? 'intern' : days_left === null ? 'unknown' : days_left < 0 ? 'overdue' : days_left === 0 ? 'due' : days_left <= probation_alert_days ? 'approaching' : 'on_track';
      return { ...r, days_left, stage };
    });
  }

  async detail(employeeId: string) {
    const e: any = await this.db.one(`SELECT id, full_name, employment_status, start_date, probation_months, probation_end, confirmed_on FROM employees WHERE id = $1`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    const reviews = await this.db.rows(`SELECT p.*, u.full_name AS reviewed_by_name FROM probation_reviews p LEFT JOIN users u ON u.id = p.reviewed_by WHERE p.employee_id = $1 ORDER BY p.created_at DESC`, [employeeId]);
    return { ...e, reviews, ...(await this.settings()) };
  }

  // ───────── Appraisal and confirmation ─────────

  async recordAppraisal(employeeId: string, input: { review_date?: string; rating?: number; recommendation: 'confirm' | 'extend' | 'not_confirm'; summary: string; extend_to?: string }, user: AuthUser) {
    const e: any = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e || e.removed_at) throw new NotFoundException('Employee not found');
    if (!['probationary', 'intern'].includes(e.employment_status)) throw new ConflictException('Only staff on probation or interns have a confirmation appraisal');
    if (e.status !== 'active') throw new ConflictException('This employee is leaving or has left');
    if (await this.db.one(`SELECT 1 FROM probation_reviews WHERE employee_id = $1 AND status IN ('pending_approval', 'approved')`, [employeeId])) {
      throw new ConflictException('A confirmation is already in progress for this employee');
    }
    const date = input.review_date ?? today();
    if (input.recommendation === 'extend') {
      if (e.employment_status !== 'probationary') throw new UnprocessableEntityException('Only probation can be extended');
      if (!input.extend_to) throw new BadRequestException('Say when the extended probation ends');
      if (input.extend_to <= (e.probation_end ?? date)) throw new UnprocessableEntityException('The new end date must be after the current one');
    }
    const r: any = await this.db.one(
      `INSERT INTO probation_reviews (company_id, employee_id, review_date, rating, recommendation, summary, extend_to, status, reviewed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, employeeId, date, input.rating ?? null, input.recommendation, input.summary, input.recommendation === 'extend' ? input.extend_to : null,
        input.recommendation === 'confirm' ? 'pending_approval' : input.recommendation === 'extend' ? 'extended' : 'recorded', user.id]);
    if (input.recommendation === 'confirm') {
      const req = await this.approvals.submit({ docType: 'employee_confirmation', docId: r.id, title: `Confirm ${e.full_name} as a full staff member${input.rating ? ` (appraisal ${input.rating}/5)` : ''}`, amountKobo: 0, payload: { employee_id: employeeId } }, user);
      await this.db.query(`UPDATE probation_reviews SET approval_request_id = $2 WHERE id = $1`, [r.id, req.id]);
      r.approval_request_id = req.id;
    } else if (input.recommendation === 'extend') {
      await this.db.query(`UPDATE employees SET probation_end = $2, probation_alerted_at = NULL, probation_due_alerted_at = NULL WHERE id = $1`, [employeeId, input.extend_to]);
      await this.notifications.notify([e.user_id], { type: 'hr.probation_extended', title: 'Your probation has been extended', body: `New end date: ${input.extend_to}`, link: { employee_id: e.id } });
    } else {
      await this.notifications.notifyRole('hr_officer', { type: 'hr.not_confirmed', title: `Not recommended for confirmation: ${e.full_name}`, body: input.summary, critical: true, link: { employee_id: e.id } });
    }
    await this.audit.record({ action: 'hr.probation_appraisal', entity: 'employee', entityId: employeeId, after: { recommendation: input.recommendation, rating: input.rating ?? null, extend_to: input.extend_to ?? null }, meta: { by: user.email } });
    return r;
  }

  /** The last step: after the appraisal and the confirmation approval, HR confirms the employee and benefit access updates by itself. */
  async confirm(employeeId: string, effectiveDate: string | undefined, user: AuthUser) {
    const e: any = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e || e.removed_at) throw new NotFoundException('Employee not found');
    if (e.employment_status === 'confirmed') throw new ConflictException('This employee is already confirmed');
    const r: any = await this.db.one(`SELECT * FROM probation_reviews WHERE employee_id = $1 AND status = 'approved' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [employeeId]);
    if (!r) throw new UnprocessableEntityException('Record the appraisal and get the confirmation approved first');
    const on = effectiveDate ?? today();
    await this.db.query(`UPDATE employees SET employment_status = 'confirmed', confirmed_on = $2, employment_type = CASE WHEN employment_type = 'intern' THEN 'full_time' ELSE employment_type END,
                          probation_alerted_at = NULL, probation_due_alerted_at = NULL WHERE id = $1`, [employeeId, on]);
    await this.db.query(`UPDATE probation_reviews SET status = 'confirmed' WHERE id = $1`, [r.id]);
    await this.audit.record({ action: 'hr.employee_confirmed', entity: 'employee', entityId: employeeId, before: { employment_status: e.employment_status }, after: { employment_status: 'confirmed', confirmed_on: on }, meta: { by: user.email, review_id: r.id } });
    const mgr: any = e.line_manager_id && await this.db.one(`SELECT user_id FROM employees WHERE id = $1`, [e.line_manager_id]);
    await this.notifications.notify([e.user_id, mgr?.user_id], { type: 'hr.confirmed', title: e.user_id === user.id ? 'You have been confirmed' : `${e.full_name} has been confirmed as a full staff member`, body: 'Leave and loan benefits for confirmed staff now apply.', link: { employee_id: e.id } });
    return this.detail(employeeId);
  }

  /** Corrections HR may need: putting someone back on probation, or marking someone as an intern. Confirming goes through the appraisal and approval above. */
  async changeStatus(employeeId: string, status: EmploymentStatus, reason: string, user: AuthUser) {
    if (status === 'confirmed') throw new UnprocessableEntityException('Confirmation goes through the appraisal and approval. Use Record Appraisal.');
    const e: any = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e || e.removed_at) throw new NotFoundException('Employee not found');
    if (e.employment_status === status) throw new ConflictException(`Already ${STATUS_LABEL[status].toLowerCase()}`);
    const end = status === 'probationary' ? await this.probationEnd(e.start_date, e.probation_months) : null;
    await this.db.query(`UPDATE employees SET employment_status = $2, probation_end = $3, confirmed_on = NULL, probation_alerted_at = NULL, probation_due_alerted_at = NULL WHERE id = $1`, [employeeId, status, end]);
    await this.audit.record({ action: 'hr.status_changed', entity: 'employee', entityId: employeeId, before: { employment_status: e.employment_status }, after: { employment_status: status }, meta: { reason, by: user.email } });
    await this.notifications.notify([e.user_id], { type: 'hr.status_changed', title: `Your employment status is now ${STATUS_LABEL[status].toLowerCase()}`, body: reason, link: { employee_id: e.id } });
    return this.detail(employeeId);
  }

  // ───────── Alerts ─────────

  /** Tells HR (and the line manager) before probation ends, and again once it has passed until the person is dealt with. */
  async runJobs(): Promise<{ probation_notices: number; probation_overdue: number }> {
    const { probation_alert_days } = await this.settings();
    const open = `e.employment_status = 'probationary' AND e.status = 'active' AND e.removed_at IS NULL AND e.probation_end IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM probation_reviews p WHERE p.employee_id = e.id AND p.status IN ('pending_approval', 'approved'))`;
    const upcoming = await this.db.rows<any>(
      `SELECT e.id, e.full_name, e.probation_end, m.user_id AS manager_user FROM employees e LEFT JOIN employees m ON m.id = e.line_manager_id
        WHERE ${open} AND e.probation_end > current_date AND e.probation_end <= current_date + $1::int AND e.probation_alerted_at IS NULL FOR UPDATE OF e`, [probation_alert_days]);
    for (const e of upcoming) {
      const n = { type: 'hr.probation_approaching', title: `Probation ending soon: ${e.full_name}`, body: `Probation ends ${e.probation_end}. Record the appraisal so confirmation can be approved in time.`, critical: true, link: { employee_id: e.id } };
      await this.notifications.notifyRole('hr_officer', n);
      await this.notifications.notify([e.manager_user], n);
      await this.db.query(`UPDATE employees SET probation_alerted_at = now() WHERE id = $1`, [e.id]);
    }
    const due = await this.db.rows<any>(
      `SELECT e.id, e.full_name, e.probation_end, m.user_id AS manager_user FROM employees e LEFT JOIN employees m ON m.id = e.line_manager_id
        WHERE ${open} AND e.probation_end <= current_date AND (e.probation_due_alerted_at IS NULL OR e.probation_due_alerted_at < now() - interval '7 days') FOR UPDATE OF e`);
    for (const e of due) {
      const n = { type: 'hr.probation_due', title: `Probation period complete: ${e.full_name}`, body: `They passed their probation on ${e.probation_end} and are ready to be confirmed as full staff. Record the appraisal to start confirmation.`, critical: true, link: { employee_id: e.id } };
      await this.notifications.notifyRole('hr_officer', n);
      await this.notifications.notify([e.manager_user], n);
      await this.db.query(`UPDATE employees SET probation_due_alerted_at = now() WHERE id = $1`, [e.id]);
    }
    return { probation_notices: upcoming.length, probation_overdue: due.length };
  }
}
