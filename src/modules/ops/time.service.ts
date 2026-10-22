import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { PolicyService } from '../../platform/rbac/policy.service';
import { eachDay, isWeekend } from '../hr/leave.service';
import { TasksService } from './tasks.service';

const mondayOf = (date: string) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const plus = (date: string, n: number) => new Date(new Date(date + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);

/** Time tracking (OPS-07): a timer or manual entries against tasks, weekly timesheets approved by the line manager, and workload (OPS-08). */
@Injectable()
export class TimeService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private approvals: ApprovalsService, private policy: PolicyService, private tasks: TasksService) {}

  onModuleInit() {
    this.approvals.register('timesheet', {
      onApproved: async (req) => { await this.db.query(`UPDATE timesheets SET status = 'approved' WHERE id = $1`, [req.doc_id]); },
      onRejected: async (req) => { await this.db.query(`UPDATE timesheets SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE timesheets SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
    });
  }

  private async offset(): Promise<number> {
    return Number(((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings as any)?.utc_offset_minutes ?? 60);
  }
  private async today(): Promise<string> { return new Date(Date.now() + (await this.offset()) * 60000).toISOString().slice(0, 10); }

  /** Entries in a week that has been submitted or approved cannot be changed. */
  private async assertUnlocked(userId: string, workDate: string) {
    const ts = await this.db.one(`SELECT status FROM timesheets WHERE user_id = $1 AND week_start = $2`, [userId, mondayOf(workDate)]);
    if (ts && ts.status !== 'rejected') throw new ConflictException(`That week's timesheet is ${ts.status}, so its entries are locked`);
  }

  private async resolveTask(user: AuthUser, taskId?: string, projectId?: string) {
    if (!taskId) {
      if (projectId && !(await this.db.one(`SELECT 1 FROM projects WHERE id = $1`, [projectId]))) throw new BadRequestException('Project not found');
      return { taskId: null, projectId: projectId ?? null };
    }
    const t = await this.tasks.requireTask(user, taskId);
    return { taskId, projectId: t.project_id };
  }

  async log(user: AuthUser, i: { task_id?: string; project_id?: string; work_date?: string; minutes: number; note?: string }) {
    const date = i.work_date ?? (await this.today());
    if (date > (await this.today())) throw new BadRequestException('You cannot log time in the future');
    await this.assertUnlocked(user.id, date);
    const day = await this.db.one<{ m: number }>(`SELECT coalesce(sum(minutes), 0)::int AS m FROM time_entries WHERE user_id = $1 AND work_date = $2`, [user.id, date]);
    if (day!.m + i.minutes > 1440) throw new UnprocessableEntityException(`That would be more than 24 hours on ${date}`);
    const { taskId, projectId } = await this.resolveTask(user, i.task_id, i.project_id);
    const row = await this.db.one(`INSERT INTO time_entries (company_id, user_id, task_id, project_id, work_date, minutes, note) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [this.db.companyId, user.id, taskId, projectId, date, i.minutes, i.note ?? null]);
    if (taskId) await this.tasks.log(taskId, projectId, user.id, 'time_logged', { minutes: i.minutes });
    return row;
  }

  private async myEntry(user: AuthUser, id: string) {
    const e = await this.db.one(`SELECT * FROM time_entries WHERE id = $1`, [id]);
    if (!e || e.user_id !== user.id) throw new NotFoundException('Time entry not found');
    if (e.running_since) throw new ConflictException('Stop the timer first');
    await this.assertUnlocked(user.id, e.work_date);
    return e;
  }

  async edit(user: AuthUser, id: string, patch: { minutes?: number; note?: string }) {
    const e = await this.myEntry(user, id);
    const row = await this.db.one(`UPDATE time_entries SET minutes = coalesce($2, minutes), note = coalesce($3, note) WHERE id = $1 RETURNING *`, [id, patch.minutes ?? null, patch.note ?? null]);
    await this.audit.record({ action: 'time_entry.edited', entity: 'time_entry', entityId: id, before: { minutes: e.minutes }, after: { minutes: row.minutes } });
    return row;
  }

  async remove(user: AuthUser, id: string) {
    await this.myEntry(user, id);
    await this.db.query(`DELETE FROM time_entries WHERE id = $1`, [id]);
    return { deleted: true };
  }

  async startTimer(user: AuthUser, i: { task_id?: string; project_id?: string; note?: string }) {
    const running = await this.db.one(`SELECT id FROM time_entries WHERE user_id = $1 AND running_since IS NOT NULL`, [user.id]);
    let stopped = null;
    if (running) stopped = await this.stopTimer(user);                 // one timer at a time: starting another stops the first
    const { taskId, projectId } = await this.resolveTask(user, i.task_id, i.project_id);
    const row = await this.db.one(`INSERT INTO time_entries (company_id, user_id, task_id, project_id, work_date, running_since, note) VALUES ($1,$2,$3,$4,$5,now(),$6) RETURNING *`,
      [this.db.companyId, user.id, taskId, projectId, await this.today(), i.note ?? null]);
    return { timer: row, stopped_previous: stopped };
  }

  async stopTimer(user: AuthUser) {
    const e = await this.db.one(`SELECT * FROM time_entries WHERE user_id = $1 AND running_since IS NOT NULL FOR UPDATE`, [user.id]);
    if (!e) throw new ConflictException('No timer is running');
    const minutes = Math.min(1440, Math.max(1, Math.ceil((Date.now() - new Date(e.running_since).getTime()) / 60000)));
    try { await this.assertUnlocked(user.id, e.work_date); } catch (err) { await this.db.query(`DELETE FROM time_entries WHERE id = $1`, [e.id]); throw err; }
    const row = await this.db.one(`UPDATE time_entries SET minutes = $2, running_since = NULL WHERE id = $1 RETURNING *`, [e.id, minutes]);
    if (row.task_id) await this.tasks.log(row.task_id, row.project_id, user.id, 'time_logged', { minutes, timer: true });
    return row;
  }

  async runningTimer(user: AuthUser) {
    return (await this.db.one(`SELECT e.*, t.title AS task_title, extract(epoch FROM (now() - e.running_since)) / 60 AS elapsed_minutes FROM time_entries e LEFT JOIN tasks t ON t.id = e.task_id WHERE e.user_id = $1 AND e.running_since IS NOT NULL`, [user.id])) ?? null;
  }

  async entries(user: AuthUser, q: { from?: string; to?: string; user_id?: string; task_id?: string; project_id?: string }) {
    const scope = this.policy.require(user, 'time', 'view');
    const sc = this.policy.scopeSql(user, scope, 'e.user_id', 1);
    const p = [...sc.params]; const w = [sc.sql, 'e.minutes IS NOT NULL'];
    const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.from) add('e.work_date >= ?::date', q.from);
    if (q.to) add('e.work_date <= ?::date', q.to);
    if (q.user_id) add('e.user_id = ?', q.user_id);
    if (q.task_id) add('e.task_id = ?', q.task_id);
    if (q.project_id) add('e.project_id = ?', q.project_id);
    return this.db.rows(`SELECT e.id, e.user_id, u.full_name AS person, e.task_id, t.title AS task, e.project_id, p.name AS project, e.work_date, e.minutes, e.note
      FROM time_entries e JOIN users u ON u.id = e.user_id LEFT JOIN tasks t ON t.id = e.task_id LEFT JOIN projects p ON p.id = e.project_id WHERE ${w.join(' AND ')} ORDER BY e.work_date DESC, e.created_at DESC LIMIT 500`, p);
  }

  // ───────── Weekly timesheets ─────────

  async timesheet(user: AuthUser, forUserId: string, week: string) {
    const start = mondayOf(week);
    if (forUserId !== user.id) {
      const scope = this.policy.require(user, 'time', 'view');
      const sc = this.policy.scopeSql(user, scope, 'x.user_id', 1);
      if (!(await this.db.one(`SELECT 1 FROM (SELECT $${sc.params.length + 1}::uuid AS user_id) x WHERE ${sc.sql}`, [...sc.params, forUserId]))) throw new ForbiddenException('You cannot see that timesheet');
    }
    const [entries, ts] = await Promise.all([
      this.db.rows(`SELECT e.id, e.work_date, e.minutes, e.note, t.title AS task, p.name AS project FROM time_entries e LEFT JOIN tasks t ON t.id = e.task_id LEFT JOIN projects p ON p.id = e.project_id
                     WHERE e.user_id = $1 AND e.work_date BETWEEN $2::date AND $3::date AND e.minutes IS NOT NULL ORDER BY e.work_date, e.created_at`, [forUserId, start, plus(start, 6)]),
      this.db.one(`SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2`, [forUserId, start]),
    ]);
    const days = eachDay(start, plus(start, 6)).map((d) => ({ date: d, minutes: entries.filter((e: any) => e.work_date === d).reduce((n: number, e: any) => n + e.minutes, 0) }));
    return { user_id: forUserId, week_start: start, status: ts?.status ?? 'open', total_minutes: days.reduce((n, d) => n + d.minutes, 0), days, entries, approval_request_id: ts?.approval_request_id ?? null };
  }

  /** The caller's own timesheets, and those waiting for the caller's approval (with can_decide). */
  async timesheets(user: AuthUser) {
    const cols = `t.id, t.user_id, u.full_name AS person, t.week_start, t.status, t.total_minutes, t.approval_request_id, t.submitted_at`;
    const own = await this.db.rows(`SELECT ${cols}, false AS can_decide FROM timesheets t JOIN users u ON u.id = t.user_id WHERE t.user_id = $1 ORDER BY t.week_start DESC LIMIT 104`, [user.id]);
    const inbox = this.policy.can(user, 'approvals', 'view') ? (await this.approvals.inbox(user)).filter((r) => r.doc_type === 'timesheet').map((r) => r.doc_id) : [];
    const waiting = inbox.length ? await this.db.rows(`SELECT ${cols}, true AS can_decide FROM timesheets t JOIN users u ON u.id = t.user_id WHERE t.id = ANY($1::uuid[]) AND t.status = 'submitted' ORDER BY t.week_start`, [inbox]) : [];
    return [...own, ...waiting];
  }

  async submit(user: AuthUser, week: string) {
    const start = mondayOf(week);
    if (start > mondayOf(await this.today())) throw new BadRequestException('You cannot submit a week that has not started');
    const existing = await this.db.one(`SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2`, [user.id, start]);
    if (existing && existing.status !== 'rejected') throw new ConflictException(`This week is already ${existing.status}`);
    if (await this.db.one(`SELECT 1 FROM time_entries WHERE user_id = $1 AND running_since IS NOT NULL`, [user.id])) throw new ConflictException('Stop your running timer before submitting');
    const total = (await this.db.one<{ m: number }>(`SELECT coalesce(sum(minutes), 0)::int AS m FROM time_entries WHERE user_id = $1 AND work_date BETWEEN $2::date AND $3::date AND minutes IS NOT NULL`, [user.id, start, plus(start, 6)]))!.m;
    if (!total) throw new UnprocessableEntityException('There is no time logged this week');
    const ts = existing
      ? await this.db.one(`UPDATE timesheets SET status = 'submitted', total_minutes = $2, submitted_at = now() WHERE id = $1 RETURNING *`, [existing.id, total])
      : await this.db.one(`INSERT INTO timesheets (company_id, user_id, week_start, total_minutes) VALUES ($1,$2,$3,$4) RETURNING *`, [this.db.companyId, user.id, start, total]);
    const req = await this.approvals.submit({ docType: 'timesheet', docId: ts.id, title: `Timesheet ${user.fullName}, week of ${start} (${(total / 60).toFixed(1)}h)`, amountKobo: 0 }, user);
    await this.db.query(`UPDATE timesheets SET approval_request_id = $2 WHERE id = $1`, [ts.id, req.id]);
    await this.audit.record({ action: 'timesheet.submitted', entity: 'timesheet', entityId: ts.id, after: { week_start: start, total_minutes: total } });
    return { ...ts, approval_request_id: req.id };
  }

  // ───────── Workload (OPS-08) ─────────

  /**
   * Tasks and hours per person: open and overdue work, estimated effort due in the period against available time
   * (working days minus holidays and approved leave, 8 hours a day), and hours actually logged, so managers can rebalance.
   */
  async workload(user: AuthUser, from: string, to: string) {
    const scope = this.policy.require(user, 'time', 'view');
    const sc = this.policy.scopeSql(user, scope, 'u.id', 1);
    const people = await this.db.rows(`SELECT u.id, u.full_name, d.name AS department, e.id AS employee_id FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN employees e ON e.user_id = u.id
      WHERE u.status = 'active' AND ${sc.sql} ORDER BY u.full_name`, sc.params);
    if (!people.length) return { from, to, people: [], departments: [] };
    const ids = people.map((x: any) => x.id);
    const hol = new Set((await this.db.rows<{ holiday_date: string }>(`SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [from, to])).map((h) => h.holiday_date));
    const leave = await this.db.rows(`SELECT r.employee_id, r.start_date, r.end_date FROM leave_requests r WHERE r.status = 'approved' AND r.start_date <= $2::date AND r.end_date >= $1::date`, [from, to]);
    const open = `deleted_at IS NULL AND status IN ('open','in_progress','in_review','blocked')`;
    const [counts, due, logged] = await Promise.all([
      this.db.rows(`SELECT assignee_id, count(*)::int AS open, count(*) FILTER (WHERE due_at < now())::int AS overdue, count(*) FILTER (WHERE due_at IS NULL)::int AS undated FROM tasks WHERE ${open} AND assignee_id = ANY($1::uuid[]) GROUP BY assignee_id`, [ids]),
      this.db.rows(`SELECT assignee_id, count(*)::int AS due, coalesce(sum(estimated_minutes), 0)::int AS estimated FROM tasks WHERE ${open} AND assignee_id = ANY($1::uuid[]) AND due_at::date BETWEEN $2::date AND $3::date GROUP BY assignee_id`, [ids, from, to]),
      this.db.rows(`SELECT user_id, sum(minutes)::int AS minutes FROM time_entries WHERE user_id = ANY($1::uuid[]) AND work_date BETWEEN $2::date AND $3::date AND minutes IS NOT NULL GROUP BY user_id`, [ids, from, to]),
    ]);
    const rows = people.map((u: any) => {
      const away = new Set<string>();
      for (const l of leave.filter((x: any) => x.employee_id === u.employee_id)) for (const d of eachDay(l.start_date, l.end_date)) away.add(d);
      const workDays = eachDay(from, to).filter((d) => !isWeekend(d) && !hol.has(d));
      const available = workDays.filter((d) => !away.has(d)).length;
      const c: any = counts.find((x: any) => x.assignee_id === u.id) ?? {}, d: any = due.find((x: any) => x.assignee_id === u.id) ?? {}, l: any = logged.find((x: any) => x.user_id === u.id) ?? {};
      const capacity = available * 480;
      const utilisation = capacity ? Math.round(((d.estimated ?? 0) / capacity) * 100) : null;
      return { user_id: u.id, name: u.full_name, department: u.department, open_tasks: c.open ?? 0, overdue_tasks: c.overdue ?? 0, undated_tasks: c.undated ?? 0, due_in_period: d.due ?? 0,
        estimated_minutes_due: d.estimated ?? 0, logged_minutes: l.minutes ?? 0, available_days: available, on_leave_days: workDays.length - available, capacity_minutes: capacity, utilisation_pct: utilisation,
        load: utilisation === null ? 'away' : utilisation > 100 ? 'overloaded' : utilisation < 30 && (c.open ?? 0) < 3 ? 'light' : 'balanced' };
    });
    const departments: Record<string, any> = {};
    for (const r of rows) { const dd = (departments[r.department ?? 'No department'] ??= { people: 0, open_tasks: 0, overdue_tasks: 0, estimated_minutes_due: 0, capacity_minutes: 0, logged_minutes: 0 }); dd.people++; for (const k of ['open_tasks', 'overdue_tasks', 'estimated_minutes_due', 'capacity_minutes', 'logged_minutes']) dd[k] += (r as any)[k]; }
    return { from, to, people: rows, departments };
  }
}
