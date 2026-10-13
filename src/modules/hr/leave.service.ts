import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { HrService } from './hr.service';

export const eachDay = (start: string, end: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(start + 'T00:00:00Z'); d <= new Date(end + 'T00:00:00Z'); d = new Date(d.getTime() + 864e5)) out.push(d.toISOString().slice(0, 10));
  return out;
};
export const isWeekend = (date: string) => [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());

@Injectable()
export class LeaveService implements OnModuleInit {
  constructor(private db: DbService, private hr: HrService, private approvals: ApprovalsService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService) {}

  onModuleInit() {
    this.approvals.register('leave_request', {
      onApproved: async (req) => {
        const lr = await this.db.one(`UPDATE leave_requests SET status = 'approved' WHERE id = $1 RETURNING *`, [req.doc_id]);
        await this.notifications.notifyRole('hr_officer', { type: 'leave.approved', title: `Leave approved: ${req.title}`, link: { leave_request_id: lr.id } });
      },
      onRejected: async (req) => { await this.db.query(`UPDATE leave_requests SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE leave_requests SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
    });
  }

  async holidays(from: string, to: string): Promise<Set<string>> {
    return new Set((await this.db.rows<{ holiday_date: string }>(`SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [from, to])).map((h) => h.holiday_date));
  }

  async workDays(start: string, end: string): Promise<number> {
    const hol = await this.holidays(start, end);
    return eachDay(start, end).filter((d) => !isWeekend(d) && !hol.has(d)).length;
  }

  /** Entitlement + adjustments − approved − pending, per leave type, for one calendar year. */
  async balance(employeeId: string, year: number) {
    return this.db.rows(
      `SELECT t.id AS leave_type_id, t.key, t.name, t.paid, t.days_per_year,
              (t.days_per_year + coalesce((SELECT sum(a.days) FROM leave_adjustments a WHERE a.employee_id = $1 AND a.leave_type_id = t.id AND a.year = $2), 0)) AS entitlement,
              coalesce((SELECT sum(r.days) FROM leave_requests r WHERE r.employee_id = $1 AND r.leave_type_id = t.id AND r.status = 'approved' AND extract(year FROM r.start_date) = $2), 0) AS used,
              coalesce((SELECT sum(r.days) FROM leave_requests r WHERE r.employee_id = $1 AND r.leave_type_id = t.id AND r.status = 'pending' AND extract(year FROM r.start_date) = $2), 0) AS pending
         FROM leave_types t WHERE t.active ORDER BY t.name`, [employeeId, year])
      .then((rows) => rows.map((r: any) => ({ ...r, remaining: r.entitlement === null ? null : r.entitlement - r.used - r.pending })));
  }

  async request(user: AuthUser, input: { leave_type: string; start_date: string; end_date: string; half_day?: boolean; reason?: string }) {
    const emp = await this.hr.requireEmployee(user.id);
    await this.db.one(`SELECT id FROM employees WHERE id = $1 FOR UPDATE`, [emp.id]);     // serialise this employee's requests
    if (emp.status === 'exited') throw new ConflictException('This employee has exited');
    const type = await this.db.one(`SELECT * FROM leave_types WHERE (key = $1 OR id::text = $1) AND active`, [input.leave_type]);
    if (!type) throw new BadRequestException(`Unknown leave type ${input.leave_type}`);
    const { start_date: start, end_date: end } = input;
    if (end < start) throw new BadRequestException('End date is before the start date');
    if (start.slice(0, 4) !== end.slice(0, 4)) throw new UnprocessableEntityException('Split leave that crosses the year end into two requests');
    if (input.half_day && start !== end) throw new BadRequestException('A half day must be a single day');
    const days = input.half_day ? 0.5 : await this.workDays(start, end);
    if (days === 0) throw new UnprocessableEntityException('That range has no working days (weekends and public holidays are not counted)');
    const overlap = await this.db.one(
      `SELECT id FROM leave_requests WHERE employee_id = $1 AND status IN ('pending','approved') AND start_date <= $3::date AND end_date >= $2::date`, [emp.id, start, end]);
    if (overlap) throw new ConflictException('You already have leave requested or approved on some of those dates');
    if (type.days_per_year !== null) {
      const bal = (await this.balance(emp.id, Number(start.slice(0, 4)))).find((b: any) => b.key === type.key);
      if (bal.remaining < days) throw new UnprocessableEntityException(`Not enough ${type.name.toLowerCase()} left: ${bal.remaining} day(s) remaining, ${days} requested`);
    }
    const lr = await this.db.one(
      `INSERT INTO leave_requests (company_id, employee_id, leave_type_id, start_date, end_date, days, half_day, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, emp.id, type.id, start, end, days, input.half_day ?? false, input.reason ?? null]);
    const req = await this.approvals.submit({ docType: 'leave_request', docId: lr.id, title: `${emp.full_name}: ${type.name} ${start}${start === end ? '' : ' to ' + end} (${days}d)`, amountKobo: 0, payload: { employee_id: emp.id } }, user);
    await this.db.query(`UPDATE leave_requests SET approval_request_id = $2 WHERE id = $1`, [lr.id, req.id]);
    await this.audit.record({ action: 'leave.requested', entity: 'leave_request', entityId: lr.id, after: { employee: emp.full_name, type: type.key, start, end, days } });
    return { ...lr, approval_request_id: req.id, leave_type: type.name };
  }

  async cancel(id: string, user: AuthUser) {
    const lr = await this.db.one(`SELECT r.*, e.user_id FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1 FOR UPDATE OF r`, [id]);
    if (!lr) throw new NotFoundException('Leave request not found');
    if (lr.user_id !== user.id && !this.policy.can(user, 'hr', 'manage_leave')) throw new ForbiddenException('Only the employee or HR can cancel this');
    if (lr.status === 'pending') {
      await this.db.query(`UPDATE approval_requests SET status = 'returned', decided_at = now() WHERE id = $1 AND status = 'pending'`, [lr.approval_request_id]);
    } else if (lr.status === 'approved') {
      if (lr.start_date <= today()) throw new ConflictException('Leave that has already started cannot be cancelled; ask HR');
    } else throw new ConflictException(`A ${lr.status} request cannot be cancelled`);
    await this.db.query(`UPDATE leave_requests SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'leave.cancelled', entity: 'leave_request', entityId: id, before: { status: lr.status } });
    return { id, status: 'cancelled' };
  }

  /**
   * Team calendar: who is away. Everyone sees their department; HR and executives (company scope) see everyone.
   * Only dates and names are shown to colleagues; the leave type is shown to the person, their manager and HR.
   */
  async calendar(user: AuthUser, from: string, to: string) {
    const company = this.policy.scope(user, 'leave', 'view') === 'company';
    const rows = await this.db.rows(
      `SELECT r.id, r.start_date, r.end_date, r.days, r.status, e.id AS employee_id, e.full_name, d.name AS department, t.name AS leave_type, e.user_id
         FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id LEFT JOIN departments d ON d.id = e.department_id
        WHERE r.status IN ('approved','pending') AND r.start_date <= $2::date AND r.end_date >= $1::date
          AND ($3::boolean OR e.department_id IS NOT DISTINCT FROM $4::uuid OR e.user_id = ANY($5::uuid[]))
        ORDER BY r.start_date`, [from, to, company, user.departmentId, user.teamIds]);
    return rows.map((r: any) => ({
      id: r.id, employee_id: r.employee_id, name: r.full_name, department: r.department, start_date: r.start_date, end_date: r.end_date, days: r.days,
      status: r.status, leave_type: company || r.user_id === user.id || user.teamIds.includes(r.user_id) ? r.leave_type : undefined,
    }));
  }
}
