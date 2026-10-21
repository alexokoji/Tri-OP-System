import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { distanceMeters, ipInCidr } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { HrService } from './hr.service';
import { eachDay, isWeekend } from './leave.service';

interface Settings { work_start?: string; late_grace_minutes?: number; utc_offset_minutes?: number; office_networks?: string[]; office_geofence?: { lat: number; lng: number; radius_m: number } | null }

/** Wall-clock time in the company's timezone (Lagos is UTC+1 all year). */
export function localTime(at: Date, offsetMin: number) {
  const iso = new Date(at.getTime() + offsetMin * 60000).toISOString();
  return { date: iso.slice(0, 10), minutes: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)) };
}
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

@Injectable()
export class AttendanceService implements OnModuleInit {
  constructor(private db: DbService, private hr: HrService, private approvals: ApprovalsService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService) {}

  onModuleInit() {
    this.approvals.register('attendance_correction', { onApproved: (req) => this.applyCorrection(req) });
  }

  private async settings(): Promise<Required<Pick<Settings, 'work_start' | 'late_grace_minutes' | 'utc_offset_minutes'>> & Settings> {
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as Settings;
    return { work_start: '08:30', late_grace_minutes: 0, utc_offset_minutes: 60, ...s };
  }

  private lateMinutes(clockIn: Date, s: Awaited<ReturnType<AttendanceService['settings']>>) {
    return Math.max(0, localTime(clockIn, s.utc_offset_minutes).minutes - (toMinutes(s.work_start) + s.late_grace_minutes));
  }

  /** HR-06: tap Clock in. Office mode must be confirmed by the office network or location. Lateness is measured against the resumption time. */
  async clockIn(user: AuthUser, input: { mode: 'office' | 'remote' | 'field'; lat?: number; lng?: number; note?: string }, ip?: string) {
    const emp = await this.hr.requireEmployee(user.id);
    if (emp.status === 'exited') throw new ConflictException('This employee has exited');
    const s = await this.settings();
    const now = new Date();
    const { date } = localTime(now, s.utc_offset_minutes);
    let verified = false, verification = 'none';
    const flags: string[] = [];
    if (input.mode === 'office') {
      const nets = s.office_networks ?? [];
      const fence = s.office_geofence;
      if (nets.some((n) => ipInCidr(ip, n))) { verified = true; verification = 'network'; }
      else if (fence && input.lat !== undefined && input.lng !== undefined && distanceMeters({ lat: input.lat, lng: input.lng }, fence) <= fence.radius_m) { verified = true; verification = 'geofence'; }
      if (!verified) {
        if (nets.length || fence) throw new UnprocessableEntityException('You are not at the office. Choose Remote or Field, or connect to the office network.');
        flags.push('unverified_office');      // nothing configured to check against yet
      }
    }
    const late = this.lateMinutes(now, s);
    if (late > 0) flags.push('late');
    const onLeave = await this.db.one(`SELECT 1 FROM leave_requests WHERE employee_id = $1 AND status = 'approved' AND $2::date BETWEEN start_date AND end_date`, [emp.id, date]);
    if (onLeave) flags.push('on_leave');
    const r = await this.db.attempt(() => this.db.one(
      `INSERT INTO attendance_entries (company_id, employee_id, user_id, work_date, clock_in, mode, verified, verification, ip, lat, lng, late_minutes, flags, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [this.db.companyId, emp.id, user.id, date, now.toISOString(), input.mode, verified, verification, ip ?? null, input.lat ?? null, input.lng ?? null, late, flags, input.note ?? null]));
    if (!r.ok) throw new ConflictException('You have already clocked in today');
    return r.value;
  }

  async clockOut(user: AuthUser, note?: string) {
    const emp = await this.hr.requireEmployee(user.id);
    const s = await this.settings();
    const { date } = localTime(new Date(), s.utc_offset_minutes);
    const open = await this.db.one(`SELECT * FROM attendance_entries WHERE employee_id = $1 AND clock_out IS NULL ORDER BY work_date DESC LIMIT 1 FOR UPDATE`, [emp.id]);
    if (!open) throw new ConflictException('You have not clocked in');
    if (open.work_date < date) throw new ConflictException('That clock-in is from an earlier day and was never closed. Request a correction instead.');
    return this.db.one(`UPDATE attendance_entries SET clock_out = now(), note = coalesce($2, note) WHERE id = $1 RETURNING *`, [open.id, note ?? null]);
  }

  async today(user: AuthUser) {
    const emp = await this.hr.requireEmployee(user.id);
    const s = await this.settings();
    const { date } = localTime(new Date(), s.utc_offset_minutes);
    return { work_date: date, work_start: s.work_start, entry: (await this.db.one(`SELECT * FROM attendance_entries WHERE employee_id = $1 AND work_date = $2`, [emp.id, date])) ?? null };
  }

  /** Employees whose attendance the caller may see (data scope on the login). */
  private async scopedEmployees(user: AuthUser, departmentId?: string) {
    const scope = this.policy.require(user, 'attendance', 'view');
    const sc = this.policy.scopeSql(user, scope, 'e.user_id', 1);
    const p = [...sc.params]; let dept = '';
    if (departmentId) { p.push(departmentId); dept = ` AND e.department_id = $${p.length}`; }
    return this.db.rows(
      `SELECT e.id, e.full_name, e.user_id, e.start_date, e.end_date, e.department_id, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id
        WHERE e.status <> 'exited' AND ${sc.sql}${dept} ORDER BY e.full_name`, p);
  }

  async list(user: AuthUser, q: { from?: string; to?: string; employee_id?: string }) {
    const emps = await this.scopedEmployees(user);
    if (!emps.length) return [];
    return this.db.rows(
      `SELECT a.*, e.full_name FROM attendance_entries a JOIN employees e ON e.id = a.employee_id
        WHERE a.employee_id = ANY($1::uuid[]) AND a.work_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR a.employee_id = $4)
        ORDER BY a.work_date DESC, e.full_name LIMIT 5000`,
      [emps.map((e: any) => e.id), q.from ?? '1970-01-01', q.to ?? '2999-12-31', q.employee_id ?? null]);
  }

  /** Daily report: present / late / on leave / absent for everyone the caller can see. */
  async dailyReport(user: AuthUser, date: string, departmentId?: string) {
    const emps = await this.scopedEmployees(user, departmentId);
    const ids = emps.map((e: any) => e.id);
    const entries = ids.length ? await this.db.rows(`SELECT * FROM attendance_entries WHERE work_date = $1 AND employee_id = ANY($2::uuid[])`, [date, ids]) : [];
    const leave = ids.length ? await this.db.rows(`SELECT employee_id FROM leave_requests WHERE status = 'approved' AND $1::date BETWEEN start_date AND end_date AND employee_id = ANY($2::uuid[])`, [date, ids]) : [];
    const hol = await this.db.one(`SELECT name FROM holidays WHERE holiday_date = $1`, [date]);
    const offDay = isWeekend(date) || !!hol;
    const people = emps.filter((e: any) => e.start_date <= date && (!e.end_date || e.end_date >= date)).map((e: any) => {
      const a = entries.find((x: any) => x.employee_id === e.id);
      const onLeave = leave.some((l: any) => l.employee_id === e.id);
      const status = a ? (a.late_minutes > 0 ? 'late' : 'present') : onLeave ? 'on_leave' : offDay ? 'off_day' : 'absent';
      return { employee_id: e.id, name: e.full_name, department: e.department, status, clock_in: a?.clock_in ?? null, clock_out: a?.clock_out ?? null, mode: a?.mode ?? null, late_minutes: a?.late_minutes ?? 0, flags: a?.flags ?? [] };
    });
    const count = (s: string) => people.filter((p) => p.status === s).length;
    const byDepartment: Record<string, Record<string, number>> = {};
    for (const p of people) { const d = (byDepartment[p.department ?? 'No department'] ??= {}); d[p.status] = (d[p.status] ?? 0) + 1; }
    return { date, off_day: offDay ? hol?.name ?? 'Weekend' : null, summary: { present: count('present'), late: count('late'), on_leave: count('on_leave'), absent: count('absent') }, by_department: byDepartment, people };
  }

  /** Monthly report per person and department. */
  async monthlyReport(user: AuthUser, month: string, departmentId?: string) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('month must be YYYY-MM');
    const start = `${month}-01`;
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const through = end < new Date().toISOString().slice(0, 10) ? end : new Date().toISOString().slice(0, 10);
    const emps = await this.scopedEmployees(user, departmentId);
    const ids = emps.map((e: any) => e.id);
    const entries = ids.length ? await this.db.rows(`SELECT * FROM attendance_entries WHERE work_date BETWEEN $1 AND $2 AND employee_id = ANY($3::uuid[])`, [start, end, ids]) : [];
    const leave = ids.length ? await this.db.rows(`SELECT employee_id, start_date, end_date FROM leave_requests WHERE status = 'approved' AND start_date <= $2::date AND end_date >= $1::date AND employee_id = ANY($3::uuid[])`, [start, end, ids]) : [];
    const hol = await this.db.rows<{ holiday_date: string }>(`SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [start, end]);
    const holSet = new Set(hol.map((h) => h.holiday_date));
    const people = emps.map((e: any) => {
      const mine = entries.filter((a: any) => a.employee_id === e.id);
      const leaveDays = new Set<string>();
      for (const l of leave.filter((x: any) => x.employee_id === e.id)) for (const d of eachDay(l.start_date, l.end_date)) leaveDays.add(d);
      const workDays = eachDay(start, through).filter((d) => !isWeekend(d) && !holSet.has(d) && d >= e.start_date && (!e.end_date || d <= e.end_date));
      const present = new Set(mine.map((a: any) => a.work_date));
      const absent = workDays.filter((d) => !present.has(d) && !leaveDays.has(d)).length;
      return { employee_id: e.id, name: e.full_name, department: e.department, working_days: workDays.length, days_present: mine.length,
        late_count: mine.filter((a: any) => a.late_minutes > 0).length, late_minutes: mine.reduce((n: number, a: any) => n + a.late_minutes, 0),
        leave_days: workDays.filter((d) => leaveDays.has(d)).length, absent_days: absent, missed_clock_outs: mine.filter((a: any) => a.flags.includes('missed_clock_out')).length };
    });
    const departments: Record<string, any> = {};
    for (const p of people) {
      const d = (departments[p.department ?? 'No department'] ??= { people: 0, days_present: 0, late_count: 0, absent_days: 0 });
      d.people++; d.days_present += p.days_present; d.late_count += p.late_count; d.absent_days += p.absent_days;
    }
    return { month, departments, people };
  }

  // ───────── Corrections (need line-manager approval) ─────────

  async requestCorrection(entryId: string, input: { clock_in?: string; clock_out?: string; reason: string }, user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM attendance_entries WHERE id = $1`, [entryId]);
    if (!a) throw new NotFoundException('Attendance entry not found');
    if (a.user_id !== user.id) throw new ForbiddenException('You can only request corrections to your own attendance');
    if (!input.clock_in && !input.clock_out) throw new BadRequestException('Give the corrected clock-in or clock-out time');
    const s = await this.settings();
    const newIn = new Date(input.clock_in ?? a.clock_in), newOut = input.clock_out ? new Date(input.clock_out) : a.clock_out ? new Date(a.clock_out) : null;
    if (localTime(newIn, s.utc_offset_minutes).date !== a.work_date) throw new BadRequestException('The corrected clock-in must fall on the same working day');
    if (newOut && newOut <= newIn) throw new BadRequestException('Clock-out must be after clock-in');
    const req = await this.approvals.submit({ docType: 'attendance_correction', docId: a.id, title: `Attendance correction for ${a.work_date}`, amountKobo: 0,
      payload: { entry_id: a.id, clock_in: newIn.toISOString(), clock_out: newOut?.toISOString() ?? null, reason: input.reason } }, user);
    await this.audit.record({ action: 'attendance.correction_requested', entity: 'attendance', entityId: a.id, meta: { reason: input.reason, request_id: req.id } });
    return { approval_request_id: req.id };
  }

  private async applyCorrection(req: ApprovalRequest) {
    const p = req.payload as { entry_id: string; clock_in: string; clock_out: string | null; reason: string };
    const a = await this.db.one(`SELECT * FROM attendance_entries WHERE id = $1 FOR UPDATE`, [p.entry_id]);
    if (!a) return;
    const s = await this.settings();
    const late = this.lateMinutes(new Date(p.clock_in), s);
    const flags = [...new Set([...(a.flags as string[]).filter((f) => !['late', 'missed_clock_out'].includes(f)), ...(late > 0 ? ['late'] : []), 'corrected'])];
    await this.db.query(`UPDATE attendance_entries SET clock_in = $2, clock_out = $3, late_minutes = $4, flags = $5 WHERE id = $1`, [a.id, p.clock_in, p.clock_out, late, flags]);
    await this.db.query(`INSERT INTO attendance_corrections (company_id, entry_id, before, after, reason, approval_request_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, a.id, JSON.stringify({ clock_in: a.clock_in, clock_out: a.clock_out, late_minutes: a.late_minutes }), JSON.stringify({ clock_in: p.clock_in, clock_out: p.clock_out, late_minutes: late }), p.reason, req.id]);
    await this.audit.record({ action: 'attendance.corrected', entity: 'attendance', entityId: a.id, before: { clock_in: a.clock_in, clock_out: a.clock_out }, after: { clock_in: p.clock_in, clock_out: p.clock_out }, meta: { reason: p.reason, approval: req.id } });
  }

  /** Flags clock-ins that were never closed and tells the employee and their manager once. */
  async runJobs(): Promise<{ missed_clock_outs: number }> {
    const s = await this.settings();
    const { date } = localTime(new Date(), s.utc_offset_minutes);
    const open = await this.db.rows(
      `SELECT a.id, a.user_id, a.work_date, u.line_manager_id, e.full_name FROM attendance_entries a JOIN employees e ON e.id = a.employee_id JOIN users u ON u.id = a.user_id
        WHERE a.clock_out IS NULL AND a.work_date < $1::date AND NOT ('missed_clock_out' = ANY(a.flags)) FOR UPDATE OF a`, [date]);
    for (const o of open) {
      await this.db.query(`UPDATE attendance_entries SET flags = array_append(flags, 'missed_clock_out') WHERE id = $1`, [o.id]);
      await this.notifications.notify([o.user_id, o.line_manager_id], { type: 'attendance.missed_clock_out', title: `Missed clock-out on ${o.work_date}: ${o.full_name}`, body: 'Request a correction for your line manager to approve.', link: { attendance_id: o.id } });
    }
    return { missed_clock_outs: open.length };
  }
}
