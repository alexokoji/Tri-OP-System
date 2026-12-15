import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { addMonths } from '../inventory/plans';
import { EmploymentService, STATUS_LABEL } from './employment.service';
import { HrService } from './hr.service';

export const eachDay = (start: string, end: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(start + 'T00:00:00Z'); d <= new Date(end + 'T00:00:00Z'); d = new Date(d.getTime() + 864e5)) out.push(d.toISOString().slice(0, 10));
  return out;
};
export const isWeekend = (date: string) => [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());

@Injectable()
export class LeaveService implements OnModuleInit {
  constructor(private db: DbService, private hr: HrService, private approvals: ApprovalsService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private employment: EmploymentService) {}

  onModuleInit() {
    const handler = {
      onApproved: async (req: any) => {
        const lr = await this.db.one(`UPDATE leave_requests SET status = 'approved' WHERE id = $1 RETURNING *`, [req.doc_id]);
        await this.notifications.notifyRole('hr_officer', { type: 'leave.approved', title: `Leave approved: ${req.title}`, link: { leave_request_id: lr.id } });
      },
      onRejected: async (req: any) => { await this.db.query(`UPDATE leave_requests SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req: any) => { await this.db.query(`UPDATE leave_requests SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
    };
    this.approvals.register('leave_request', handler);
    this.approvals.register('leave_request_extended', handler);      // types that need the line manager and then HR
  }

  async holidays(from: string, to: string): Promise<Set<string>> {
    return new Set((await this.db.rows<{ holiday_date: string }>(`SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [from, to])).map((h) => h.holiday_date));
  }

  async workDays(start: string, end: string): Promise<number> {
    const hol = await this.holidays(start, end);
    return eachDay(start, end).filter((d) => !isWeekend(d) && !hol.has(d)).length;
  }

  /** What a type gives per year, as it stood in `year` (the allocation can change from a chosen year without touching earlier ones). */
  private allocation(t: any, year: number, history: any[]): number | null {
    const rows = history.filter((h) => h.leave_type_id === t.id && h.from_year <= year).sort((a, b) => b.from_year - a.from_year);
    const v = rows.length ? rows[0].days : t.days_per_year;
    return v === null || v === undefined ? null : Number(v);
  }
  private async allocations(): Promise<any[]> { return this.db.rows(`SELECT leave_type_id, from_year, days FROM leave_type_allocations`); }

  /** Days carried into `year` from earlier years, under the type's carry-forward rule (and its expiry, which only keeps the carried days that were used in time). */
  private async carriedIn(empId: string, startDate: string, t: any, year: number, history: any[]): Promise<number> {
    if (t.carry_forward === 'none' || !t.carry_since_year) return 0;
    let carry = 0;
    for (let y = Math.max(Number(String(startDate).slice(0, 4)), Number(t.carry_since_year), year - 6); y < year; y++) {
      const alloc = this.allocation(t, y, history);
      if (alloc === null) { carry = 0; continue; }
      const adj = Number((await this.db.one<any>(`SELECT coalesce(sum(days), 0) AS d FROM leave_adjustments WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`, [empId, t.id, y]))!.d);
      const used = Number((await this.db.one<any>(`SELECT coalesce(sum(days), 0) AS d FROM leave_requests WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'approved' AND extract(year FROM start_date) = $3`, [empId, t.id, y]))!.d);
      let kept = carry;
      if (t.carry_expires_months && carry > 0) {
        const usedInTime = Number((await this.db.one<any>(`SELECT coalesce(sum(days), 0) AS d FROM leave_requests WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'approved' AND extract(year FROM start_date) = $3 AND start_date < $4::date`,
          [empId, t.id, y, addMonths(`${y}-01-01`, t.carry_expires_months)]))!.d);
        kept = Math.min(carry, usedInTime);
      }
      const unused = Math.max(0, alloc + adj + kept - used);
      carry = t.carry_forward === 'all' ? unused : Math.min(unused, Number(t.carry_limit ?? 0));
    }
    return carry;
  }

  /** Does this person qualify for this leave type (on `onDate`)? Says why not, so the screen can show it. */
  async eligibility(emp: any, t: any, onDate = today()): Promise<{ eligible: boolean; reason: string | null }> {
    const who = STATUS_LABEL[emp.employment_status as keyof typeof STATUS_LABEL]?.toLowerCase() ?? emp.employment_status;
    if (!(await this.employment.allowed(emp, 'leave'))) return { eligible: false, reason: `Leave is not available to ${who} staff yet.` };
    if (!(t.eligible_statuses ?? []).includes(emp.employment_status)) {
      const names = (t.eligible_statuses as string[]).map((x) => STATUS_LABEL[x as keyof typeof STATUS_LABEL]?.toLowerCase() ?? x);
      return { eligible: false, reason: `${t.name} is for ${names.join(' and ') || 'nobody'} staff only. ${emp.employment_status === 'probationary' ? 'It opens after confirmation.' : ''}`.trim() };
    }
    if (t.min_service_months > 0) {
      const from = addMonths(String(emp.start_date).slice(0, 10), t.min_service_months);
      if (onDate < from) return { eligible: false, reason: `${t.name} opens after ${t.min_service_months} month${t.min_service_months === 1 ? '' : 's'} of service (from ${from}).` };
    }
    return { eligible: true, reason: null };
  }

  /** Entitlement + carried days + adjustments − approved − pending, per leave type, for one calendar year, with whether the person qualifies. */
  async balance(employeeId: string, year: number, asOf?: string) {
    const emp = await this.db.one<any>(`SELECT id, start_date, employment_status FROM employees WHERE id = $1`, [employeeId]);
    if (!emp) throw new NotFoundException('Employee not found');
    const thisYear = Number(today().slice(0, 4));
    const on = asOf ?? (year < thisYear ? `${year}-12-31` : year > thisYear ? `${year}-01-01` : today());
    const types = await this.db.rows<any>(`SELECT * FROM leave_types WHERE active ORDER BY sort_order, name`);
    const history = await this.allocations();
    const out: any[] = [];
    for (const t of types) {
      const alloc = this.allocation(t, year, history);
      const adj = Number((await this.db.one<any>(`SELECT coalesce(sum(days), 0) AS d FROM leave_adjustments WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`, [employeeId, t.id, year]))!.d);
      const use = await this.db.one<any>(
        `SELECT coalesce(sum(days) FILTER (WHERE status = 'approved'), 0) AS used, coalesce(sum(days) FILTER (WHERE status = 'pending'), 0) AS pending
           FROM leave_requests WHERE employee_id = $1 AND leave_type_id = $2 AND extract(year FROM start_date) = $3`, [employeeId, t.id, year]);
      const carried = alloc === null ? 0 : await this.carriedIn(employeeId, emp.start_date, t, year, history);
      let carriedNow = carried; let carryExpires: string | null = null;
      if (carried > 0 && t.carry_expires_months) {
        carryExpires = addMonths(`${year}-01-01`, t.carry_expires_months);
        if (on >= carryExpires) {
          const early = Number((await this.db.one<any>(`SELECT coalesce(sum(days), 0) AS d FROM leave_requests WHERE employee_id = $1 AND leave_type_id = $2 AND status IN ('approved','pending') AND extract(year FROM start_date) = $3 AND start_date < $4::date`, [employeeId, t.id, year, carryExpires]))!.d);
          carriedNow = Math.min(carried, early);
        }
      }
      const entitlement = alloc === null ? null : alloc + adj + carriedNow;
      const used = Number(use.used), pending = Number(use.pending);
      const el = await this.eligibility(emp, t, on);
      out.push({
        leave_type_id: t.id, key: t.key, name: t.name, paid: t.paid, days_per_year: alloc, day_basis: t.day_basis, entitlement, carried_in: carried, carried_expired: carried - carriedNow, carry_expires_on: carryExpires,
        used, pending, remaining: entitlement === null ? null : entitlement - used - pending, eligible: el.eligible, eligible_reason: el.reason,
        approval_mode: t.approval_mode, min_notice_days: t.min_notice_days, max_days_per_request: t.max_days_per_request === null ? null : Number(t.max_days_per_request),
      });
    }
    return out;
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
    // Enforced here, not just shown: a person who does not qualify cannot apply
    const elig = await this.eligibility(emp, type, start);
    if (!elig.eligible) throw new ForbiddenException(elig.reason);
    const days = input.half_day ? 0.5 : type.day_basis === 'calendar' ? eachDay(start, end).length : await this.workDays(start, end);
    if (days === 0) throw new UnprocessableEntityException('That range has no working days (weekends and public holidays are not counted)');
    if (type.min_notice_days > 0 && Math.round((Date.parse(start + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 864e5) < type.min_notice_days) {
      throw new UnprocessableEntityException(`${type.name} needs at least ${type.min_notice_days} day${type.min_notice_days === 1 ? '' : 's'}' notice`);
    }
    if (type.max_days_per_request !== null && days > Number(type.max_days_per_request)) {
      throw new UnprocessableEntityException(`One ${type.name.toLowerCase()} request can be at most ${Number(type.max_days_per_request)} day(s); ${days} requested`);
    }
    const overlap = await this.db.one(
      `SELECT id FROM leave_requests WHERE employee_id = $1 AND status IN ('pending','approved') AND start_date <= $3::date AND end_date >= $2::date`, [emp.id, start, end]);
    if (overlap) throw new ConflictException('You already have leave requested or approved on some of those dates');
    const bal = (await this.balance(emp.id, Number(start.slice(0, 4)), start)).find((b: any) => b.key === type.key);
    if (bal && bal.entitlement !== null && bal.remaining < days) throw new UnprocessableEntityException(`Not enough ${type.name.toLowerCase()} left: ${bal.remaining} day(s) remaining, ${days} requested`);
    const auto = type.approval_mode === 'none';
    const lr = await this.db.one(
      `INSERT INTO leave_requests (company_id, employee_id, leave_type_id, start_date, end_date, days, half_day, reason, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, emp.id, type.id, start, end, days, input.half_day ?? false, input.reason ?? null, auto ? 'approved' : 'pending']);
    const title = `${emp.full_name}: ${type.name} ${start}${start === end ? '' : ' to ' + end} (${days}d)`;
    let approvalId: string | null = null;
    if (auto) {
      // No approval needed for this type: it is recorded as approved and the people who need to know are told
      const mgr: any = emp.line_manager_id && await this.db.one(`SELECT user_id FROM employees WHERE id = $1`, [emp.line_manager_id]);
      await this.notifications.notify([mgr?.user_id], { type: 'leave.recorded', title: `Leave recorded: ${title}`, link: { leave_request_id: lr.id } });
      await this.notifications.notifyRole('hr_officer', { type: 'leave.recorded', title: `Leave recorded: ${title}`, link: { leave_request_id: lr.id } });
    } else {
      const req = await this.approvals.submit({ docType: type.approval_mode === 'extended' ? 'leave_request_extended' : 'leave_request', docId: lr.id, title, amountKobo: 0, payload: { employee_id: emp.id } }, user);
      await this.db.query(`UPDATE leave_requests SET approval_request_id = $2 WHERE id = $1`, [lr.id, req.id]);
      approvalId = req.id;
    }
    await this.audit.record({ action: 'leave.requested', entity: 'leave_request', entityId: lr.id, after: { employee: emp.full_name, type: type.key, start, end, days, auto_approved: auto } });
    return { ...lr, approval_request_id: approvalId, leave_type: type.name };
  }

  // ───────── Leave types: created and changed by HR or an administrator, no developer needed ─────────

  /** Leave types with their policy and what they give this year and next. */
  async types(includeInactive = false) {
    const rows = await this.db.rows<any>(`SELECT * FROM leave_types ${includeInactive ? '' : 'WHERE active'} ORDER BY sort_order, name`);
    const history = await this.allocations();
    const y = Number(today().slice(0, 4));
    return rows.map((t) => ({ ...t, days_per_year: this.allocation(t, y, history), days_next_year: this.allocation(t, y + 1, history),
      max_days_per_request: t.max_days_per_request === null ? null : Number(t.max_days_per_request), carry_limit: t.carry_limit === null ? null : Number(t.carry_limit) }));
  }

  private keyFrom(name: string) {
    return name.toLowerCase().replace(/\s+leave$/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[0-9_]+/, '').slice(0, 30);
  }

  async createType(input: any, user: AuthUser) {
    const key = input.key ?? this.keyFrom(input.name);
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(key)) throw new BadRequestException('Give the leave type a name made of letters so it can be given a short code');
    if (await this.db.one(`SELECT 1 FROM leave_types WHERE key = $1`, [key])) throw new ConflictException('A leave type with that name or code already exists');
    if (await this.db.one(`SELECT 1 FROM leave_types WHERE lower(name) = lower($1)`, [input.name])) throw new ConflictException('A leave type with that name already exists');
    const carry = input.carry_forward ?? 'none';
    if (carry === 'limited' && !(Number(input.carry_limit) > 0)) throw new BadRequestException('Say how many days may be carried forward');
    const t: any = await this.db.one(
      `INSERT INTO leave_types (company_id, key, name, description, days_per_year, paid, day_basis, eligible_statuses, min_service_months, min_notice_days, max_days_per_request, approval_mode, carry_forward, carry_limit, carry_expires_months, sort_order, carry_since_year)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [this.db.companyId, key, input.name, input.description ?? null, input.days_per_year, input.paid ?? true, input.day_basis ?? 'working', input.eligible_statuses ?? ['probationary', 'confirmed', 'intern'],
        input.min_service_months ?? 0, input.min_notice_days ?? 0, input.max_days_per_request ?? null, input.approval_mode ?? 'standard', carry,
        carry === 'limited' ? input.carry_limit : null, carry !== 'none' ? input.carry_expires_months ?? null : null, input.sort_order ?? 100, carry !== 'none' ? Number(today().slice(0, 4)) : null]);
    await this.audit.record({ action: 'leave_type.created', entity: 'leave_type', entityId: t.id, after: t, meta: { by: user.email } });
    return (await this.types(true)).find((x) => x.id === t.id);
  }

  /** `effective_from` says whether a changed allowance starts this year or next (earlier years are never rewritten). */
  async updateType(id: string, input: any, user: AuthUser) {
    const before: any = await this.db.one(`SELECT * FROM leave_types WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Leave type not found');
    const sets: string[] = []; const p: any[] = [id];
    const set = (col: string, v: any) => { p.push(v); sets.push(`${col} = $${p.length}`); };
    if (input.name !== undefined && input.name !== before.name) {
      if (await this.db.one(`SELECT 1 FROM leave_types WHERE lower(name) = lower($1) AND id <> $2`, [input.name, id])) throw new ConflictException('A leave type with that name already exists');
      set('name', input.name);
    }
    for (const k of ['description', 'paid', 'day_basis', 'eligible_statuses', 'min_service_months', 'min_notice_days', 'max_days_per_request', 'approval_mode', 'active', 'sort_order']) {
      if (input[k] !== undefined) set(k, input[k]);
    }
    if (input.carry_forward !== undefined || input.carry_limit !== undefined || input.carry_expires_months !== undefined) {
      const mode = input.carry_forward ?? before.carry_forward;
      const limit = mode === 'limited' ? (input.carry_limit !== undefined ? input.carry_limit : before.carry_limit) : null;
      if (mode === 'limited' && !(Number(limit) > 0)) throw new BadRequestException('Say how many days may be carried forward');
      const expiry = mode === 'none' ? null : (input.carry_expires_months !== undefined ? input.carry_expires_months : before.carry_expires_months);
      set('carry_forward', mode); set('carry_limit', limit); set('carry_expires_months', expiry);
      if (before.carry_forward === 'none' && mode !== 'none') set('carry_since_year', Number(today().slice(0, 4)));     // starts counting now; earlier years are not back-dated
    }
    if (input.days_per_year !== undefined) {
      const history = await this.allocations();
      const y = Number(today().slice(0, 4));
      const from = input.effective_from === 'next_year' ? y + 1 : y;
      const current = this.allocation(before, from, history);
      if (current !== input.days_per_year) {
        if (!history.some((h) => h.leave_type_id === id)) await this.db.query(`INSERT INTO leave_type_allocations (company_id, leave_type_id, from_year, days, set_by) VALUES ($1,$2,1900,$3,$4)`, [this.db.companyId, id, before.days_per_year, user.id]);
        await this.db.query(
          `INSERT INTO leave_type_allocations (company_id, leave_type_id, from_year, days, set_by) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (leave_type_id, from_year) DO UPDATE SET days = EXCLUDED.days, set_by = EXCLUDED.set_by, set_at = now()`, [this.db.companyId, id, from, input.days_per_year, user.id]);
        if (from === y) set('days_per_year', input.days_per_year);
        await this.audit.record({ action: 'leave_type.allocation_changed', entity: 'leave_type', entityId: id, before: { days: current }, after: { days: input.days_per_year, from_year: from }, meta: { by: user.email } });
      }
    }
    if (sets.length) await this.db.query(`UPDATE leave_types SET ${sets.join(', ')} WHERE id = $1`, p);
    const after: any = await this.db.one(`SELECT * FROM leave_types WHERE id = $1`, [id]);
    const changed = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (changed.length) {
      await this.audit.record({ action: before.active !== after.active ? (after.active ? 'leave_type.activated' : 'leave_type.deactivated') : 'leave_type.updated', entity: 'leave_type', entityId: id,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])), meta: { by: user.email } });
    }
    return (await this.types(true)).find((x) => x.id === id);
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
