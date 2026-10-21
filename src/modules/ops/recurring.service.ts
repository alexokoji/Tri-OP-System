import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { nextOccurrence, Recurrence, validateRecurrence } from './recurrence';
import { TasksService } from './tasks.service';

/** Recurring tasks and checklists (OPS-05): daily site checks, month-end close, weekly reviews. */
@Injectable()
export class RecurringService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private tasks: TasksService) {}

  private async offset(): Promise<number> {
    return Number(((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings as any)?.utc_offset_minutes ?? 60);
  }

  async create(i: { title: string; description?: string; assignee_id?: string; project_id?: string; priority?: string; recurrence: Recurrence; due_after_hours?: number; checklist?: string[]; task_id?: string }, user: AuthUser) {
    const problem = validateRecurrence(i.recurrence);
    if (i.task_id) await this.tasks.requireTask(user, i.task_id);
    if (problem) throw new BadRequestException(problem);
    const assignee = i.assignee_id ?? user.id;
    if (assignee !== user.id) this.policy.require(user, 'tasks', 'assign');
    const rule = { starts_on: new Date().toISOString().slice(0, 10), ...i.recurrence };
    const next = nextOccurrence(rule, new Date(), await this.offset());
    if (!next) throw new BadRequestException('That schedule never runs');
    const row = await this.db.one(
      `INSERT INTO recurring_rules (company_id, title, description, assignee_id, project_id, priority, recurrence, due_after_hours, checklist, next_run_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, i.title, i.description ?? null, assignee, i.project_id ?? null, i.priority ?? 'normal', JSON.stringify(rule), i.due_after_hours ?? 24, JSON.stringify(i.checklist ?? []), next.toISOString(), user.id]);
    if (i.task_id) await this.db.query(`UPDATE tasks SET recurring_rule_id = $2 WHERE id = $1`, [i.task_id, row.id]);     // the task it was made from shows that it repeats
    await this.audit.record({ action: 'recurring_task.created', entity: 'recurring_rule', entityId: row.id, after: { title: i.title, recurrence: rule } });
    return row;
  }

  async list(user: AuthUser) {
    const company = this.policy.scope(user, 'tasks', 'view') === 'company';
    return this.db.rows(
      `SELECT r.*, u.full_name AS assignee FROM recurring_rules r LEFT JOIN users u ON u.id = r.assignee_id WHERE ($2::boolean OR r.created_by = $1 OR r.assignee_id = $1) ORDER BY r.active DESC, r.next_run_at`, [user.id, company]);
  }

  private async mine(id: string, user: AuthUser) {
    const r = await this.db.one(`SELECT * FROM recurring_rules WHERE id = $1`, [id]);
    const company = this.policy.scope(user, 'tasks', 'edit') === 'company';
    if (!r || (!company && r.created_by !== user.id && r.assignee_id !== user.id)) throw new NotFoundException('Recurring task not found');
    return r;
  }

  async update(id: string, patch: { active?: boolean; title?: string; assignee_id?: string; recurrence?: Recurrence; due_after_hours?: number }, user: AuthUser) {
    const r = await this.mine(id, user);
    if (patch.assignee_id && patch.assignee_id !== r.assignee_id) this.policy.require(user, 'tasks', 'assign');
    let next = r.next_run_at;
    let rule = r.recurrence;
    if (patch.recurrence) {
      const problem = validateRecurrence(patch.recurrence);
      if (problem) throw new BadRequestException(problem);
      rule = { starts_on: new Date().toISOString().slice(0, 10), ...patch.recurrence };
      next = nextOccurrence(rule, new Date(), await this.offset())!.toISOString();
    }
    if (patch.active === true && !r.active) next = nextOccurrence(rule, new Date(), await this.offset())!.toISOString();   // resume from now, no backlog
    const row = await this.db.one(
      `UPDATE recurring_rules SET active = coalesce($2, active), title = coalesce($3, title), assignee_id = coalesce($4::uuid, assignee_id), recurrence = $5, due_after_hours = coalesce($6, due_after_hours), next_run_at = $7 WHERE id = $1 RETURNING *`,
      [id, patch.active ?? null, patch.title ?? null, patch.assignee_id ?? null, JSON.stringify(rule), patch.due_after_hours ?? null, next]);
    await this.audit.record({ action: 'recurring_task.updated', entity: 'recurring_rule', entityId: id, before: { active: r.active }, after: { active: row.active } });
    return row;
  }

  async remove(id: string, user: AuthUser) {
    await this.mine(id, user);
    await this.db.query(`UPDATE tasks SET recurring_rule_id = NULL WHERE recurring_rule_id = $1`, [id]);
    await this.db.query(`DELETE FROM recurring_rules WHERE id = $1`, [id]);
    await this.audit.record({ action: 'recurring_task.deleted', entity: 'recurring_rule', entityId: id });
    return { deleted: true };
  }

  /** Creates the task each rule is due to produce. A rule that was missed for days produces one task, not a backlog. */
  async runJobs(): Promise<{ created: number }> {
    const due = await this.db.rows(`SELECT * FROM recurring_rules WHERE active AND next_run_at <= now() FOR UPDATE`);
    const off = await this.offset();
    let created = 0;
    for (const r of due) {
      const dueAt = new Date(new Date(r.next_run_at).getTime() + r.due_after_hours * 3600e3);
      const t = await this.db.one(
        `INSERT INTO tasks (company_id, title, description, assignee_id, created_by, due_at, priority, project_id, recurring_rule_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [this.db.companyId, r.title, r.description, r.assignee_id, r.created_by, dueAt.toISOString(), r.priority, r.project_id, r.id]);
      for (const [i, text] of (r.checklist as string[]).entries()) await this.db.query(`INSERT INTO task_checklist_items (company_id, task_id, text, sort_order) VALUES ($1,$2,$3,$4)`, [this.db.companyId, t!.id, text, i]);
      await this.db.query(`INSERT INTO task_followers (task_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [t!.id, r.created_by, this.db.companyId]);
      await this.db.query(`INSERT INTO task_activity (company_id, task_id, project_id, action, detail) VALUES ($1,$2,$3,'created_by_schedule',$4)`, [this.db.companyId, t!.id, r.project_id, JSON.stringify({ rule: r.id })]);
      await this.notifications.notify([r.assignee_id], { type: 'task.assigned', title: `Scheduled task: ${r.title}`, body: `Due ${dueAt.toUTCString()}`, link: { task_id: t!.id, project_id: r.project_id } });
      const next = nextOccurrence(r.recurrence, new Date(), off);
      await this.db.query(`UPDATE recurring_rules SET last_run_at = now(), next_run_at = $2, active = $3 WHERE id = $1`, [r.id, (next ?? new Date(Date.now() + 36500 * 864e5)).toISOString(), !!next]);
      created++;
    }
    return { created };
  }
}
