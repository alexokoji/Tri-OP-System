import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { parseCsv } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { TasksService } from './tasks.service';

export interface TemplateStructure {
  milestones: { name: string; offset_days?: number }[];
  tasks: { title: string; milestone?: string; offset_days?: number; duration_days?: number; priority?: string; estimated_minutes?: number; checklist?: string[]; depends_on?: number[] }[];
}

const endOfWorkday = (date: string) => new Date(`${date}T16:00:00Z`).toISOString();     // 17:00 Lagos
const plusDays = (date: string, n: number) => new Date(new Date(date + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);

@Injectable()
export class ProjectsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private policy: PolicyService, private tasks: TasksService) {}

  // ───────── Access ─────────

  async requireProject(user: AuthUser, id: string) {
    const v = this.tasks.projectVisibility(user, 'p', 2);
    const p = await this.db.one(`SELECT p.* FROM projects p WHERE p.id = $1 AND p.deleted_at IS NULL AND ${v.sql}`, [id, ...v.params]);
    if (!p) throw new NotFoundException('Project not found');
    return p;
  }

  /** Owners, creators and people with projects.edit over the project may change it; members work on its tasks. */
  async requireEditor(user: AuthUser, id: string) {
    const p = await this.requireProject(user, id);
    if (p.owner_id !== user.id && p.created_by !== user.id && !this.policy.can(user, 'projects', 'edit')) throw new ForbiddenException('Only the project owner or a project editor can change this');
    return p;
  }

  // ───────── Projects ─────────

  async create(input: { name: string; description?: string; owner_id?: string; department_id?: string; start_date?: string; due_date?: string; budget_kobo?: number; member_ids?: string[];
    enforce_dependencies?: boolean; linked_type?: string; linked_id?: string; template_id?: string; status?: string }, user: AuthUser) {
    if (input.start_date && input.due_date && input.due_date < input.start_date) throw new BadRequestException('Due date is before the start date');
    const owner = input.owner_id ?? user.id;
    const tpl = input.template_id ? await this.db.one(`SELECT * FROM project_templates WHERE id = $1`, [input.template_id]) : null;
    if (input.template_id && !tpl) throw new BadRequestException('Template not found');
    if (tpl && !input.start_date) throw new BadRequestException('Give a start date to schedule the template');
    const code = await this.numbering.next('project', 'PRJ', { pad: 4 });
    const p = await this.db.one(
      `INSERT INTO projects (company_id, code, name, description, owner_id, department_id, status, start_date, due_date, budget_kobo, enforce_dependencies, linked_type, linked_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [this.db.companyId, code, input.name, input.description ?? null, owner, input.department_id ?? null, input.status ?? 'active', input.start_date ?? null, input.due_date ?? null, input.budget_kobo ?? null,
        input.enforce_dependencies ?? false, input.linked_type ?? null, input.linked_id ?? null, user.id]);
    for (const m of new Set([owner, user.id, ...(input.member_ids ?? [])])) await this.db.query(`INSERT INTO project_members (project_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [p.id, m, this.db.companyId]);
    if (tpl) await this.applyTemplate(p, tpl.structure as TemplateStructure, input.start_date!, owner, user);
    await this.audit.record({ action: 'project.created', entity: 'project', entityId: p.id, after: { code, name: p.name, owner_id: owner, from_template: tpl?.name ?? null } });
    if (owner !== user.id) await this.notifications.notify([owner], { type: 'project.assigned', title: `You now own project ${code}: ${p.name}`, link: { project_id: p.id } });
    return p;
  }

  private async applyTemplate(project: any, s: TemplateStructure, start: string, owner: string, user: AuthUser) {
    const msIds = new Map<string, string>();
    for (const [i, m] of (s.milestones ?? []).entries()) {
      const r = await this.db.one(`INSERT INTO milestones (company_id, project_id, name, due_date, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [this.db.companyId, project.id, m.name, plusDays(start, m.offset_days ?? 0), i]);
      msIds.set(m.name, r!.id);
    }
    const created: string[] = [];
    for (const t of s.tasks ?? []) {
      const begin = plusDays(start, t.offset_days ?? 0);
      const row = await this.db.one(
        `INSERT INTO tasks (company_id, title, assignee_id, created_by, due_at, start_date, priority, project_id, milestone_id, estimated_minutes, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [this.db.companyId, t.title, owner, user.id, endOfWorkday(plusDays(begin, Math.max(1, t.duration_days ?? 1) - 1)), begin, t.priority ?? 'normal', project.id, t.milestone ? msIds.get(t.milestone) ?? null : null, t.estimated_minutes ?? null, created.length + 1]);
      created.push(row!.id);
      for (const [i, text] of (t.checklist ?? []).entries()) await this.db.query(`INSERT INTO task_checklist_items (company_id, task_id, text, sort_order) VALUES ($1,$2,$3,$4)`, [this.db.companyId, row!.id, text, i]);
      await this.db.query(`INSERT INTO task_followers (task_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [row!.id, owner, this.db.companyId]);
    }
    for (const [i, t] of (s.tasks ?? []).entries()) {
      for (const d of t.depends_on ?? []) if (created[d] && d !== i) await this.db.query(`INSERT INTO task_dependencies (task_id, depends_on_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [created[i], created[d], this.db.companyId]);
    }
  }

  async list(user: AuthUser, q: Record<string, string>) {
    const v = this.tasks.projectVisibility(user, 'p', 1);
    const p = [...v.params]; const w = [v.sql, 'p.deleted_at IS NULL'];
    if (q.status) { p.push(q.status); w.push(`p.status = ANY(string_to_array($${p.length}, ','))`); }
    if (q.owner_id) { p.push(q.owner_id); w.push(`p.owner_id = $${p.length}`); }
    if (q.department_id) { p.push(q.department_id); w.push(`p.department_id = $${p.length}`); }
    if (q.estate_id) { p.push(q.estate_id); w.push(`(p.linked_type = 'estate_development' AND p.linked_id = $${p.length})`); }
    if (q.q) { p.push(`%${q.q}%`); w.push(`(p.name ILIKE $${p.length} OR p.code ILIKE $${p.length})`); }
    return this.db.rows(
      `SELECT p.id, p.code, p.name, p.status, p.start_date, p.due_date, p.owner_id, u.full_name AS owner, d.name AS department, p.budget_kobo,
              p.description, p.department_id, p.linked_type, p.linked_id, p.created_by, p.created_at, p.completed_at, p.archived_at,
              (p.status IN ('completed','cancelled') AND (p.archived_at IS NOT NULL OR p.completed_at < now() - interval '30 days')) AS archived,
              coalesce((SELECT array_agg(m.user_id) FROM project_members m WHERE m.project_id = p.id), '{}') AS member_ids,
              count(t.id) FILTER (WHERE t.status <> 'cancelled')::int AS tasks, count(t.id) FILTER (WHERE t.status = 'done')::int AS done,
              count(t.id) FILTER (WHERE t.status IN ('open','in_progress','in_review','blocked') AND t.due_at < now())::int AS overdue
         FROM projects p JOIN users u ON u.id = p.owner_id LEFT JOIN departments d ON d.id = p.department_id LEFT JOIN tasks t ON t.project_id = p.id AND t.deleted_at IS NULL
        WHERE ${w.join(' AND ')} GROUP BY p.id, u.full_name, d.name ORDER BY (p.status IN ('completed','cancelled')), p.due_date NULLS LAST, p.created_at DESC LIMIT 200`, p)
      .then((rows) => rows.map((r: any) => ({ ...r, progress_pct: r.tasks ? Math.round((r.done / r.tasks) * 100) : 0 })));
  }

  async detail(id: string, user: AuthUser) {
    const p = await this.requireProject(user, id);
    const [members, milestones, progress, issues, owner, spent] = await Promise.all([
      this.db.rows(`SELECT u.id, u.full_name FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY u.full_name`, [id]),
      this.db.rows(`SELECT m.*, (SELECT count(*)::int FROM tasks t WHERE t.milestone_id = m.id AND t.deleted_at IS NULL AND t.status <> 'cancelled') AS tasks, (SELECT count(*)::int FROM tasks t WHERE t.milestone_id = m.id AND t.deleted_at IS NULL AND t.status = 'done') AS done
                      FROM milestones m WHERE m.project_id = $1 ORDER BY m.sort_order, m.due_date`, [id]),
      this.db.one(`SELECT count(*) FILTER (WHERE status <> 'cancelled')::int AS total, count(*) FILTER (WHERE status = 'done')::int AS done,
                          count(*) FILTER (WHERE status IN ('open','in_progress','in_review','blocked') AND due_at < now())::int AS overdue FROM tasks WHERE project_id = $1 AND deleted_at IS NULL`, [id]),
      this.db.one(`SELECT count(*) FILTER (WHERE status IN ('open','in_progress'))::int AS open, count(*) FILTER (WHERE status IN ('open','in_progress') AND severity IN ('high','critical'))::int AS serious FROM issues WHERE project_id = $1`, [id]),
      this.db.one(`SELECT id, full_name FROM users WHERE id = $1`, [p.owner_id]),
      this.db.one<{ m: number }>(`SELECT coalesce(sum(minutes), 0)::int AS m FROM time_entries WHERE project_id = $1`, [id]),
    ]);
    const pr: any = progress;
    return { ...p, owner, members, milestones, progress: { ...pr, percent: pr.total ? Math.round((pr.done / pr.total) * 100) : 0 }, issues, logged_minutes: spent!.m };
  }

  async update(id: string, patch: Record<string, any>, user: AuthUser) {
    const before = await this.requireEditor(user, id);
    const allowed = ['name', 'description', 'owner_id', 'department_id', 'start_date', 'due_date', 'budget_kobo', 'enforce_dependencies', 'linked_type', 'linked_id'];
    const sets: string[] = []; const p: any[] = [id];
    for (const k of allowed) if (patch[k] !== undefined) { p.push(patch[k]); sets.push(`${k} = $${p.length}`); }
    const start = patch.start_date !== undefined ? patch.start_date : before.start_date, due = patch.due_date !== undefined ? patch.due_date : before.due_date;     // either date can be cleared (null)
    if (start && due && due < start) throw new BadRequestException('Due date is before the start date');
    if (!sets.length) return before;
    const after = await this.db.one(`UPDATE projects SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    if (patch.owner_id && patch.owner_id !== before.owner_id) {
      await this.db.query(`INSERT INTO project_members (project_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, patch.owner_id, this.db.companyId]);
      await this.notifications.notify([patch.owner_id], { type: 'project.assigned', title: `You now own project ${after.code}: ${after.name}`, link: { project_id: id } });
    }
    await this.audit.record({ action: 'project.updated', entity: 'project', entityId: id, before: Object.fromEntries(sets.map((s) => [s.split(' ')[0], before[s.split(' ')[0]]])), after: Object.fromEntries(sets.map((s) => [s.split(' ')[0], after[s.split(' ')[0]]])) });
    return after;
  }

  /** Moves a completed or cancelled project to the Archive now (they also move by themselves, 30 days after completion). Setting any status again restores it. */
  async archive(id: string, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    if (!['completed', 'cancelled'].includes(p.status)) throw new ConflictException('Only a completed or cancelled project can be archived');
    await this.db.query(`UPDATE projects SET archived_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'project.archived', entity: 'project', entityId: id, before: { status: p.status } });
    return { id, archived: true };
  }

  /** Deletes a project from the Archive: the project and its tasks are hidden everywhere and kept in the database (deleted_at, deleted_by), not erased. */
  async remove(id: string, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    const a: any = await this.db.one(`SELECT (status IN ('completed','cancelled') AND (archived_at IS NOT NULL OR completed_at < now() - interval '30 days')) AS archived FROM projects WHERE id = $1`, [id]);
    if (!a?.archived) throw new ConflictException('Only a project in the Archive can be deleted. Archive it first.');
    await this.db.query(`UPDATE tasks SET deleted_at = coalesce(deleted_at, now()), deleted_by = coalesce(deleted_by, $2) WHERE project_id = $1`, [id, user.id]);
    await this.db.query(`UPDATE projects SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, user.id]);
    await this.audit.record({ action: 'project.deleted', entity: 'project', entityId: id, before: { name: p.name, code: p.code, status: p.status } });
    return { deleted: true };
  }

  async setStatus(id: string, status: string, force: boolean, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    if (!['planning', 'active', 'on_hold', 'completed', 'cancelled'].includes(status)) throw new BadRequestException('Unknown status');
    if (status === 'completed' && !force) {
      const open = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE project_id = $1 AND deleted_at IS NULL AND status IN ('open','in_progress','in_review','blocked')`, [id]);
      if (open!.n) throw new ConflictException({ statusCode: 409, message: `${open!.n} task(s) are still open. Finish them, or complete the project anyway.`, open_tasks: open!.n });
    }
    await this.db.query(`UPDATE projects SET status = $2, completed_at = CASE WHEN $2 = 'completed' THEN now() END, archived_at = NULL WHERE id = $1`, [id, status]);
    await this.audit.record({ action: 'project.status_changed', entity: 'project', entityId: id, before: { status: p.status }, after: { status }, meta: { forced: force } });
    const members = await this.db.rows<{ user_id: string }>(`SELECT user_id FROM project_members WHERE project_id = $1`, [id]);
    await this.notifications.notify(members.map((m) => m.user_id).filter((x) => x !== user.id), { type: 'project.status', title: `Project ${p.code} is now ${status.replace('_', ' ')}`, link: { project_id: id } });
    return { id, status };
  }

  async addMember(id: string, userId: string, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    if (!(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [userId]))) throw new BadRequestException('That user is not active');
    await this.db.query(`INSERT INTO project_members (project_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, userId, this.db.companyId]);
    await this.notifications.notify([userId], { type: 'project.added', title: `You were added to project ${p.code}: ${p.name}`, link: { project_id: id } });
    return { project_id: id, user_id: userId };
  }

  async removeMember(id: string, userId: string, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    if (userId === p.owner_id) throw new ConflictException('The owner cannot be removed; transfer ownership first');
    const open = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE project_id = $1 AND assignee_id = $2 AND deleted_at IS NULL AND status IN ('open','in_progress','in_review','blocked')`, [id, userId]);
    if (open!.n) throw new ConflictException(`They still have ${open!.n} open task(s) in this project. Reassign them first.`);
    await this.db.query(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, [id, userId]);
    return { removed: true };
  }

  // ───────── Milestones ─────────

  async addMilestone(id: string, m: { name: string; due_date?: string }, user: AuthUser) {
    await this.requireEditor(user, id);
    const n = (await this.db.one<{ n: number }>(`SELECT coalesce(max(sort_order), -1) + 1 AS n FROM milestones WHERE project_id = $1`, [id]))!.n;
    return this.db.one(`INSERT INTO milestones (company_id, project_id, name, due_date, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, id, m.name, m.due_date ?? null, n]);
  }

  async setMilestone(id: string, milestoneId: string, patch: { name?: string; due_date?: string; status?: string }, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    const m = await this.db.one(`SELECT * FROM milestones WHERE id = $1 AND project_id = $2`, [milestoneId, id]);
    if (!m) throw new NotFoundException('Milestone not found');
    if (patch.status === 'done') {
      const open = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE milestone_id = $1 AND deleted_at IS NULL AND status IN ('open','in_progress','in_review','blocked')`, [milestoneId]);
      if (open!.n) throw new ConflictException(`${open!.n} task(s) in this milestone are still open`);
    }
    const row = await this.db.one(
      `UPDATE milestones SET name = coalesce($3, name), due_date = coalesce($4::date, due_date), status = coalesce($5, status), completed_at = CASE WHEN $5 = 'done' THEN now() WHEN $5 = 'open' THEN NULL ELSE completed_at END WHERE id = $1 AND project_id = $2 RETURNING *`,
      [milestoneId, id, patch.name ?? null, patch.due_date ?? null, patch.status ?? null]);
    if (patch.status === 'done') await this.notifications.notify([p.owner_id], { type: 'project.milestone', title: `Milestone reached: ${m.name} (${p.code})`, link: { project_id: id } });
    return row;
  }

  // ───────── Templates (reusable projects) ─────────

  async createTemplate(t: { name: string; description?: string; structure: TemplateStructure }, user: AuthUser) {
    const row = await this.db.one(`INSERT INTO project_templates (company_id, name, description, structure, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, t.name, t.description ?? null, JSON.stringify(t.structure), user.id]);
    await this.audit.record({ action: 'project_template.created', entity: 'project_template', entityId: row.id, after: { name: t.name, tasks: t.structure.tasks.length } });
    return row;
  }

  /** Saves an existing project's milestones and tasks (as day offsets from its start) as a template. */
  async templateFromProject(id: string, name: string, user: AuthUser) {
    const p = await this.requireEditor(user, id);
    const start = p.start_date ?? (await this.db.one<{ d: string }>(`SELECT min(coalesce(start_date, due_at::date)) AS d FROM tasks WHERE project_id = $1 AND deleted_at IS NULL`, [id]))?.d;
    if (!start) throw new BadRequestException('The project needs a start date or dated tasks to become a template');
    const days = (d: string) => Math.round((new Date(d + 'T00:00:00Z').getTime() - new Date(start + 'T00:00:00Z').getTime()) / 864e5);
    const ms = await this.db.rows(`SELECT id, name, due_date FROM milestones WHERE project_id = $1 ORDER BY sort_order`, [id]);
    const ts = await this.db.rows(`SELECT id, title, milestone_id, start_date, due_at, priority, estimated_minutes FROM tasks WHERE project_id = $1 AND deleted_at IS NULL AND parent_task_id IS NULL AND status <> 'cancelled' ORDER BY sort_order, created_at`, [id]);
    const deps = await this.db.rows(`SELECT d.task_id, d.depends_on_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE t.project_id = $1 AND t.deleted_at IS NULL`, [id]);
    const lists = await this.db.rows(`SELECT task_id, text FROM task_checklist_items WHERE task_id = ANY($1::uuid[]) ORDER BY sort_order`, [ts.map((t: any) => t.id)]);
    const structure: TemplateStructure = {
      milestones: ms.map((m: any) => ({ name: m.name, offset_days: m.due_date ? days(m.due_date) : 0 })),
      tasks: ts.map((t: any) => {
        const begin = t.start_date ?? (t.due_at ? new Date(t.due_at).toISOString().slice(0, 10) : start), end = t.due_at ? new Date(t.due_at).toISOString().slice(0, 10) : begin;
        return { title: t.title, milestone: ms.find((m: any) => m.id === t.milestone_id)?.name, offset_days: days(begin), duration_days: Math.max(1, days(end) - days(begin) + 1), priority: t.priority,
          estimated_minutes: t.estimated_minutes ?? undefined, checklist: lists.filter((l: any) => l.task_id === t.id).map((l: any) => l.text),
          depends_on: deps.filter((d: any) => d.task_id === t.id).map((d: any) => ts.findIndex((x: any) => x.id === d.depends_on_id)).filter((i: number) => i >= 0) };
      }),
    };
    return this.createTemplate({ name, description: `From project ${p.code}`, structure }, user);
  }

  // ───────── Discussion and activity (OPS-11) ─────────

  async comment(id: string, body: string, parentId: string | undefined, user: AuthUser, explicitMentions: string[] = []) {
    const p = await this.requireProject(user, id);
    if (parentId && !(await this.db.one(`SELECT 1 FROM project_comments WHERE id = $1 AND project_id = $2`, [parentId, id]))) throw new BadRequestException('That comment is not in this project');
    const mentions = await this.tasks.parseMentions(body, explicitMentions);
    const c = await this.db.one(`INSERT INTO project_comments (company_id, project_id, parent_id, author_id, body, mentions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [this.db.companyId, id, parentId ?? null, user.id, body, mentions]);
    const members = await this.db.rows<{ user_id: string }>(`SELECT user_id FROM project_members WHERE project_id = $1`, [id]);
    await this.notifications.notify(mentions.filter((m) => m !== user.id), { type: 'project.mentioned', title: `${user.fullName} mentioned you in ${p.code}`, body: body.slice(0, 140), link: { project_id: id } });
    await this.notifications.notify(members.map((m) => m.user_id).filter((x) => x !== user.id && !mentions.includes(x)), { type: 'project.commented', title: `New message in ${p.code}: ${p.name}`, body: body.slice(0, 140), link: { project_id: id } });
    return { ...c, author: user.fullName };
  }

  async discussion(id: string, user: AuthUser) {
    await this.requireProject(user, id);
    const rows = await this.db.rows(`SELECT c.id, c.parent_id, c.body, c.mentions, c.created_at, c.author_id, u.full_name AS author FROM project_comments c JOIN users u ON u.id = c.author_id WHERE c.project_id = $1 ORDER BY c.created_at`, [id]);
    return rows.filter((r: any) => !r.parent_id).map((r: any) => ({ ...r, replies: rows.filter((x: any) => x.parent_id === r.id) }));
  }

  async activity(id: string, user: AuthUser) {
    await this.requireProject(user, id);
    return this.db.rows(`SELECT a.id, a.action, a.detail, a.at, a.task_id, t.title AS task, u.full_name AS actor FROM task_activity a JOIN tasks t ON t.id = a.task_id LEFT JOIN users u ON u.id = a.actor_id WHERE a.project_id = $1 ORDER BY a.id DESC LIMIT 200`, [id]);
  }

  // ───────── Issues (OPS-10) ─────────

  async createIssue(id: string, i: { title: string; description?: string; severity?: string; owner_id?: string }, user: AuthUser) {
    const p = await this.requireProject(user, id);
    const owner = i.owner_id ?? p.owner_id;
    const row = await this.db.one(`INSERT INTO issues (company_id, project_id, title, description, severity, owner_id, reported_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, id, i.title, i.description ?? null, i.severity ?? 'medium', owner, user.id]);
    await this.notifications.notify([owner, ['high', 'critical'].includes(row.severity) ? p.owner_id : null], { type: 'issue.raised', critical: row.severity === 'critical', title: `${row.severity} issue on ${p.code}: ${row.title}`, link: { project_id: id, issue_id: row.id } });
    await this.audit.record({ action: 'issue.raised', entity: 'issue', entityId: row.id, after: { project: p.code, severity: row.severity } });
    return row;
  }

  async updateIssue(id: string, issueId: string, patch: { status?: string; owner_id?: string; severity?: string; resolution?: string }, user: AuthUser) {
    await this.requireProject(user, id);
    const cur = await this.db.one(`SELECT * FROM issues WHERE id = $1 AND project_id = $2`, [issueId, id]);
    if (!cur) throw new NotFoundException('Issue not found');
    if (['resolved', 'closed'].includes(patch.status ?? '') && !(patch.resolution ?? cur.resolution)) throw new BadRequestException('Say how the issue was resolved');
    const row = await this.db.one(
      `UPDATE issues SET status = coalesce($3, status), owner_id = coalesce($4::uuid, owner_id), severity = coalesce($5, severity), resolution = coalesce($6, resolution),
         resolved_at = CASE WHEN $3 IN ('resolved','closed') THEN coalesce(resolved_at, now()) WHEN $3 IN ('open','in_progress') THEN NULL ELSE resolved_at END WHERE id = $1 AND project_id = $2 RETURNING *`,
      [issueId, id, patch.status ?? null, patch.owner_id ?? null, patch.severity ?? null, patch.resolution ?? null]);
    await this.audit.record({ action: 'issue.updated', entity: 'issue', entityId: issueId, before: { status: cur.status, owner_id: cur.owner_id, severity: cur.severity }, after: { status: row.status, owner_id: row.owner_id, severity: row.severity } });
    if (patch.owner_id && patch.owner_id !== cur.owner_id) await this.notifications.notify([patch.owner_id], { type: 'issue.assigned', title: `Issue assigned to you: ${row.title}`, link: { project_id: id, issue_id: issueId } });
    return row;
  }

  /** Issues across every project the caller can see. */
  async allIssues(user: AuthUser, status?: string) {
    const v = this.tasks.projectVisibility(user, 'p', 2);
    return this.db.rows(`SELECT i.*, o.full_name AS owner, r.full_name AS reported_by_name, p.code AS project_code, p.name AS project_name FROM issues i JOIN projects p ON p.id = i.project_id
      LEFT JOIN users o ON o.id = i.owner_id LEFT JOIN users r ON r.id = i.reported_by
      WHERE ($1::text IS NULL OR i.status = ANY(string_to_array($1, ','))) AND ${v.sql} ORDER BY i.created_at DESC LIMIT 500`, [status ?? null, ...v.params]);
  }

  async listIssues(id: string, user: AuthUser, status?: string) {
    await this.requireProject(user, id);
    return this.db.rows(`SELECT i.*, o.full_name AS owner, r.full_name AS reported_by_name FROM issues i LEFT JOIN users o ON o.id = i.owner_id LEFT JOIN users r ON r.id = i.reported_by
      WHERE i.project_id = $1 AND ($2::text IS NULL OR i.status = ANY(string_to_array($2, ','))) ORDER BY CASE i.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, i.created_at DESC`, [id, status ?? null]);
  }

  // ───────── Reports (OPS-09): these feed scorecards and dashboards ─────────

  async statusReport(user: AuthUser) {
    const projects = await this.list(user, { status: 'planning,active,on_hold' });
    const ids = projects.map((p: any) => p.id);
    const extra = ids.length ? await this.db.rows(
      `SELECT p.id, (SELECT max(t.due_at) FROM tasks t WHERE t.project_id = p.id AND t.deleted_at IS NULL AND t.status IN ('open','in_progress','in_review','blocked')) AS forecast_finish,
              (SELECT count(*)::int FROM milestones m WHERE m.project_id = p.id AND m.status = 'open' AND m.due_date < current_date) AS late_milestones,
              (SELECT count(*)::int FROM issues i WHERE i.project_id = p.id AND i.status IN ('open','in_progress') AND i.severity IN ('high','critical')) AS serious_issues
         FROM projects p WHERE p.id = ANY($1::uuid[])`, [ids]) : [];
    return projects.map((p: any) => {
      const e: any = extra.find((x: any) => x.id === p.id) ?? {};
      const forecast = e.forecast_finish ? new Date(e.forecast_finish).toISOString().slice(0, 10) : null;
      const slip = p.due_date && forecast ? Math.round((new Date(forecast).getTime() - new Date(p.due_date + 'T00:00:00Z').getTime()) / 864e5) : null;
      const health = p.overdue > 0 && (p.overdue / Math.max(p.tasks, 1) > 0.25 || e.serious_issues > 0) || (slip ?? 0) > 7 || e.late_milestones > 0 ? 'red' : p.overdue > 0 || (slip ?? 0) > 0 ? 'amber' : 'green';
      return { ...p, forecast_finish: forecast, schedule_slip_days: slip, late_milestones: e.late_milestones ?? 0, serious_issues: e.serious_issues ?? 0, health };
    });
  }

  /** On-time completion, overdue by person and department, time logged, and escalation frequency. */
  async deliveryReport(user: AuthUser, from: string, to: string) {
    const v = this.tasks.visibility(user, 't', 3);
    const v1 = this.tasks.visibility(user, 't', 1);          // for queries that do not use the date range
    const base = `FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN departments d ON d.id = a.department_id WHERE t.deleted_at IS NULL AND ${v.sql}`;
    const base1 = `FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN departments d ON d.id = a.department_id WHERE t.deleted_at IS NULL AND ${v1.sql}`;
    const [onTime, overdueByPerson, overdueByDept, timeByProject, escalations, byDept] = await Promise.all([
      this.db.one(`SELECT count(*)::int AS completed, count(*) FILTER (WHERE t.due_at IS NOT NULL)::int AS with_due, count(*) FILTER (WHERE t.due_at IS NOT NULL AND t.completed_at <= t.due_at)::int AS on_time
                     ${base} AND t.status = 'done' AND t.completed_at::date BETWEEN $1 AND $2`, [from, to, ...v.params]),
      this.db.rows(`SELECT a.id, a.full_name AS person, count(*)::int AS overdue ${base1} AND t.status IN ('open','in_progress','in_review','blocked') AND t.due_at < now() GROUP BY a.id, a.full_name ORDER BY overdue DESC LIMIT 25`, v1.params),
      this.db.rows(`SELECT coalesce(d.name, 'No department') AS department, count(*)::int AS overdue ${base1} AND t.status IN ('open','in_progress','in_review','blocked') AND t.due_at < now() GROUP BY d.name ORDER BY overdue DESC`, v1.params),
      this.db.rows(`SELECT coalesce(p.name, 'No project') AS project, sum(e.minutes)::int AS minutes FROM time_entries e LEFT JOIN projects p ON p.id = e.project_id
                     WHERE e.work_date BETWEEN $1 AND $2 AND e.minutes IS NOT NULL AND (e.user_id = $3 OR $4::boolean) GROUP BY p.name ORDER BY minutes DESC`, [from, to, user.id, this.policy.scope(user, 'time', 'view') === 'company']),
      this.db.rows(`SELECT p.code, p.name, count(*)::int AS escalations FROM task_activity a JOIN projects p ON p.id = a.project_id WHERE a.action = 'escalated' AND a.at::date BETWEEN $1 AND $2 GROUP BY p.id ORDER BY escalations DESC`, [from, to]),
      this.db.rows(`SELECT coalesce(d.name, 'No department') AS department, count(*) FILTER (WHERE t.status = 'done' AND t.due_at IS NOT NULL AND t.completed_at::date BETWEEN $1 AND $2)::int AS completed,
                           count(*) FILTER (WHERE t.status = 'done' AND t.due_at IS NOT NULL AND t.completed_at <= t.due_at AND t.completed_at::date BETWEEN $1 AND $2)::int AS on_time ${base} GROUP BY d.name`, [from, to, ...v.params]),
    ]);
    const o: any = onTime;
    return {
      from, to, completed: o.completed, on_time_rate_pct: o.with_due ? Math.round((o.on_time / o.with_due) * 1000) / 10 : null,
      on_time_by_department: byDept.filter((d: any) => d.completed > 0).map((d: any) => ({ ...d, on_time_rate_pct: Math.round((d.on_time / d.completed) * 1000) / 10 })),
      overdue_by_person: overdueByPerson, overdue_by_department: overdueByDept, time_logged_by_project: timeByProject, escalations_by_project: escalations,
    };
  }

  // ───────── Zoho Projects import (OPS-12) ─────────

  /**
   * Imports open projects and tasks from Zoho's CSV exports. Tasks CSV columns: Project Name, Task List, Task Name, Owner, Start Date, Due Date,
   * Status, Priority, Description. Comments CSV (optional): Project Name, Task Name, Author, Comment. People are matched by email or full name.
   * Re-running is safe: a task already imported (same project and name) is skipped.
   */
  async importZoho(input: { tasks_csv: string; comments_csv?: string; dry_run?: boolean }, user: AuthUser) {
    const rows = parseCsv(input.tasks_csv);
    const users = await this.db.rows<{ id: string; full_name: string; email: string }>(`SELECT id, full_name, email FROM users WHERE status = 'active'`);
    const person = (v?: string) => { const s = (v ?? '').trim().toLowerCase(); return s ? users.find((u) => u.email.toLowerCase() === s || u.full_name.toLowerCase() === s)?.id ?? null : null; };
    const status = (v?: string) => { const s = (v ?? '').toLowerCase(); return /clos|complet|done/.test(s) ? 'done' : /progress|work/.test(s) ? 'in_progress' : /review/.test(s) ? 'in_review' : /block|hold/.test(s) ? 'blocked' : /cancel/.test(s) ? 'cancelled' : 'open'; };
    const priority = (v?: string) => { const s = (v ?? '').toLowerCase(); return s.startsWith('h') ? 'high' : s.startsWith('l') ? 'low' : s.startsWith('u') || s.startsWith('c') ? 'urgent' : 'normal'; };
    const dateOf = (v?: string) => { if (!v) return null; const d = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(v.trim()); const iso = d ? `${d[3]}-${d[2]}-${d[1]}` : v.trim().slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !isNaN(new Date(iso).getTime()) ? iso : null; };
    const summary = { projects_created: 0, tasks_imported: 0, tasks_skipped: 0, comments_imported: 0, unmatched_owners: new Set<string>(), problems: [] as { row: number; error: string }[], dry_run: !!input.dry_run };
    const projectIds = new Map<string, string>(), milestoneIds = new Map<string, string>(), taskIds = new Map<string, string>();
    const key = (p: string, t: string) => `${p.toLowerCase()}||${t.toLowerCase()}`;

    for (const [i, r] of rows.entries()) {
      const pName = r.project_name, tName = r.task_name;
      if (!pName || !tName) { summary.problems.push({ row: i + 2, error: 'Project Name and Task Name are required' }); continue; }
      let pid = projectIds.get(pName.toLowerCase());
      if (!pid) {
        const ex = await this.db.one(`SELECT id FROM projects WHERE lower(name) = lower($1)`, [pName]);
        if (ex) pid = ex.id;
        else {
          summary.projects_created++;
          if (!input.dry_run) pid = (await this.create({ name: pName, owner_id: person(r.owner) ?? user.id }, user)).id;
        }
        projectIds.set(pName.toLowerCase(), pid ?? 'dry-run');
      }
      const owner = person(r.owner);
      if (r.owner && !owner) summary.unmatched_owners.add(r.owner);
      if (input.dry_run) { summary.tasks_imported++; continue; }
      const existing = await this.db.one(`SELECT id FROM tasks WHERE project_id = $1 AND deleted_at IS NULL AND lower(title) = lower($2)`, [pid, tName]);
      if (existing) { summary.tasks_skipped++; taskIds.set(key(pName, tName), existing.id); continue; }
      let mid: string | undefined;
      if (r.task_list) {
        const k = `${pid}||${r.task_list.toLowerCase()}`;
        mid = milestoneIds.get(k) ?? (await this.db.one(`SELECT id FROM milestones WHERE project_id = $1 AND lower(name) = lower($2)`, [pid, r.task_list]))?.id;
        if (!mid) mid = (await this.db.one(`INSERT INTO milestones (company_id, project_id, name, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`, [this.db.companyId, pid, r.task_list, milestoneIds.size]))!.id;
        milestoneIds.set(k, mid!);
      }
      const due = dateOf(r.due_date), st = status(r.status);
      const t = await this.db.one(
        `INSERT INTO tasks (company_id, title, description, assignee_id, created_by, due_at, start_date, priority, status, project_id, milestone_id, completed_at, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [this.db.companyId, tName, r.description || null, owner ?? user.id, user.id, due ? endOfWorkday(due) : null, dateOf(r.start_date), priority(r.priority), st, pid, mid ?? null, st === 'done' ? new Date().toISOString() : null, i + 1]);
      taskIds.set(key(pName, tName), t!.id);
      await this.db.query(`INSERT INTO project_members (project_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [pid, owner ?? user.id, this.db.companyId]);
      await this.tasks.log(t!.id, pid!, user.id, 'imported_from_zoho', { row: i + 2 });
      summary.tasks_imported++;
    }
    if (input.comments_csv && !input.dry_run) {
      for (const [i, c] of parseCsv(input.comments_csv).entries()) {
        const tid = taskIds.get(key(c.project_name ?? '', c.task_name ?? ''));
        if (!tid || !c.comment) { summary.problems.push({ row: i + 2, error: 'Comment does not match an imported task' }); continue; }
        await this.db.query(`INSERT INTO task_comments (company_id, task_id, author_id, body) VALUES ($1,$2,$3,$4)`, [this.db.companyId, tid, person(c.author) ?? user.id, c.author && !person(c.author) ? `[${c.author}] ${c.comment}` : c.comment]);
        summary.comments_imported++;
      }
    }
    if (!input.dry_run) await this.audit.record({ action: 'zoho.imported', entity: 'project', meta: { projects: summary.projects_created, tasks: summary.tasks_imported, skipped: summary.tasks_skipped } });
    return { ...summary, unmatched_owners: [...summary.unmatched_owners] };
  }
}
