import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { FilesService } from '../../platform/files/files.service';
import { fileIdOf } from '../../platform/files/sniff';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { analyse } from './gantt';

export const OPEN_STATUSES = ['open', 'in_progress', 'in_review', 'blocked'];
export const ALL_STATUSES = [...OPEN_STATUSES, 'done', 'cancelled'];

export interface TaskInput {
  title: string; description?: string; assignee_id?: string; due_at?: string; start_date?: string; priority?: string;
  project_id?: string; milestone_id?: string; parent_task_id?: string; estimated_minutes?: number;
  linked_type?: string; linked_id?: string; checklist?: string[]; follower_ids?: string[];
}

@Injectable()
export class TasksService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private approvals: ApprovalsService, private files: FilesService) {}

  onModuleInit() {
    this.files.registerOwner('task', async (user, id) => !!(await this.requireTask(user, id)));
  }

  // ───────── Visibility ─────────

  /**
   * Who can see a task: the people the caller's data scope covers (by assignee), its creator, its followers, and the
   * owner and members of its project. Used for every list, board, calendar and detail, so nothing leaks between them.
   */
  visibility(user: AuthUser, alias: string, startIdx: number) {
    const sc = this.policy.scopeSql(user, this.policy.scope(user, 'tasks', 'view') ?? 'own', `${alias}.assignee_id`, startIdx);
    const u = `$${startIdx + sc.params.length}`;
    return {
      sql: `(${sc.sql} OR ${alias}.created_by = ${u}
        OR EXISTS (SELECT 1 FROM task_followers f WHERE f.task_id = ${alias}.id AND f.user_id = ${u})
        OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = ${alias}.project_id AND m.user_id = ${u})
        OR EXISTS (SELECT 1 FROM projects pr WHERE pr.id = ${alias}.project_id AND pr.owner_id = ${u}))`,
      params: [...sc.params, user.id],
    };
  }

  async requireTask(user: AuthUser, id: string) {
    const v = this.visibility(user, 't', 2);
    const t = await this.db.one(`SELECT t.* FROM tasks t WHERE t.id = $1 AND t.deleted_at IS NULL AND ${v.sql}`, [id, ...v.params]);
    if (!t) throw new NotFoundException('Task not found');
    return t;
  }

  // ───────── Activity, mentions ─────────

  async log(taskId: string, projectId: string | null, actorId: string | null, action: string, detail?: unknown) {
    await this.db.query(`INSERT INTO task_activity (company_id, task_id, project_id, actor_id, action, detail) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, taskId, projectId, actorId, action, detail === undefined ? null : JSON.stringify(detail)]);
  }

  /** Users named in the text as @handle, where the handle is the part of their email before the @. */
  async parseMentions(body: string, explicit: string[] = []): Promise<string[]> {
    const handles = [...body.matchAll(/(?:^|\s)@([a-z0-9._-]{2,40})/gi)].map((m) => m[1].toLowerCase());
    const found = handles.length ? (await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND lower(split_part(email, '@', 1)) = ANY($1::text[])`, [handles])).map((r) => r.id) : [];
    return [...new Set([...found, ...explicit])];
  }

  private async follow(taskId: string, userIds: (string | null | undefined)[]) {
    for (const id of new Set(userIds.filter((x): x is string => !!x))) {
      await this.db.query(`INSERT INTO task_followers (task_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [taskId, id, this.db.companyId]);
    }
  }

  private async notifyFollowers(t: any, actor: { id: string }, n: { type: string; title: string; body?: string }, extra: (string | null)[] = []) {
    const f = await this.db.rows<{ user_id: string }>(`SELECT user_id FROM task_followers WHERE task_id = $1`, [t.id]);
    const ids = [...new Set([t.assignee_id, t.created_by, ...f.map((x) => x.user_id), ...extra])].filter((x) => x && x !== actor.id) as string[];
    await this.notifications.notify(ids, { ...n, link: { task_id: t.id, project_id: t.project_id } });
  }

  // ───────── Create and update ─────────

  async create(input: TaskInput, user: AuthUser) {
    const assignee = input.assignee_id ?? user.id;
    if (assignee !== user.id) this.policy.require(user, 'tasks', 'assign');
    let project: any = null;
    if (input.project_id) {
      project = await this.db.one(`SELECT * FROM projects WHERE id = $1`, [input.project_id]);
      if (!project) throw new BadRequestException('Project not found');
      if (['completed', 'cancelled'].includes(project.status)) throw new ConflictException(`This project is ${project.status}`);
      const member = await this.db.one(`SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2`, [project.id, user.id]);
      if (!member && project.owner_id !== user.id && !this.policy.can(user, 'projects', 'edit')) throw new ForbiddenException('Join the project before adding tasks to it');
      if (assignee !== user.id && !(await this.db.one(`SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2`, [project.id, assignee])) && assignee !== project.owner_id) {
        await this.db.query(`INSERT INTO project_members (project_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [project.id, assignee, this.db.companyId]);
      }
    }
    if (input.milestone_id) {
      const m = await this.db.one(`SELECT project_id FROM milestones WHERE id = $1`, [input.milestone_id]);
      if (!m || m.project_id !== input.project_id) throw new BadRequestException('That milestone belongs to a different project');
    }
    if (input.parent_task_id) {
      const parent = await this.requireTask(user, input.parent_task_id);
      if (parent.parent_task_id) throw new BadRequestException('Subtasks cannot have subtasks');
      input.project_id ??= parent.project_id ?? undefined;
      if (parent.project_id !== (input.project_id ?? null)) throw new BadRequestException('A subtask must be in the same project as its parent');
    }
    if (input.start_date && input.due_at && input.start_date > this.lagosDay(input.due_at)) throw new BadRequestException('Start date is after the due date');
    const order = (await this.db.one<{ n: number }>(`SELECT coalesce(max(sort_order), 0) + 1 AS n FROM tasks WHERE project_id IS NOT DISTINCT FROM $1`, [input.project_id ?? null]))!.n;
    const t = await this.db.one(
      `INSERT INTO tasks (company_id, title, description, assignee_id, created_by, due_at, start_date, priority, project_id, milestone_id, parent_task_id, estimated_minutes, linked_type, linked_id, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, input.title, input.description ?? null, assignee, user.id, input.due_at ?? null, input.start_date ?? null, input.priority ?? 'normal', input.project_id ?? null,
        input.milestone_id ?? null, input.parent_task_id ?? null, input.estimated_minutes ?? null, input.linked_type ?? null, input.linked_id ?? null, order]);
    await this.follow(t.id, [user.id, ...(input.follower_ids ?? [])]);
    for (const [i, text] of (input.checklist ?? []).entries()) {
      await this.db.query(`INSERT INTO task_checklist_items (company_id, task_id, text, sort_order) VALUES ($1,$2,$3,$4)`, [this.db.companyId, t.id, text, i]);
    }
    await this.log(t.id, t.project_id, user.id, 'created', { title: t.title, assignee_id: assignee });
    if (assignee !== user.id) await this.notifications.notify([assignee], { type: 'task.assigned', title: `New task: ${t.title}`, link: { task_id: t.id, project_id: t.project_id } });
    return t;
  }

  /** The calendar day an instant falls on in Lagos (UTC+1), which is the day people mean by a due date. */
  private lagosDay(iso: string | Date) { return new Date(new Date(iso).getTime() + 3600e3).toISOString().slice(0, 10); }

  private async predecessorsOpen(taskId: string): Promise<{ id: string; title: string }[]> {
    return this.db.rows(`SELECT p.id, p.title FROM task_dependencies d JOIN tasks p ON p.id = d.depends_on_id WHERE d.task_id = $1 AND p.deleted_at IS NULL AND p.status NOT IN ('done', 'cancelled')`, [taskId]);
  }

  async update(id: string, patch: Partial<Omit<TaskInput, 'project_id' | 'due_at' | 'start_date' | 'description' | 'estimated_minutes' | 'milestone_id'>> & { due_at?: string | null; start_date?: string | null; description?: string | null; estimated_minutes?: number | null; milestone_id?: string | null; status?: string; project_id?: string | null }, user: AuthUser) {
    const before = await this.requireTask(user, id);
    if (patch.assignee_id && patch.assignee_id !== before.assignee_id) this.policy.require(user, 'tasks', 'assign');
    if (patch.status && !ALL_STATUSES.includes(patch.status)) throw new BadRequestException(`Unknown status ${patch.status}`);
    if (patch.milestone_id) {
      const m = await this.db.one(`SELECT project_id FROM milestones WHERE id = $1`, [patch.milestone_id]);
      if (!m || m.project_id !== before.project_id) throw new BadRequestException('That milestone belongs to a different project');
    }
    // Start and due dates can be cleared (null) as well as changed; what remains must still be in order.
    const nextStart = patch.start_date !== undefined ? patch.start_date : before.start_date, nextDue = patch.due_at !== undefined ? patch.due_at : before.due_at;
    if (nextStart && nextDue && String(nextStart).slice(0, 10) > this.lagosDay(nextDue)) throw new BadRequestException('Start date is after the due date');
    const sets: string[] = []; const p: any[] = [id]; const changes: Record<string, { from: unknown; to: unknown }> = {};
    const set =(col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); changes[col] = { from: before[col], to: v }; };
    for (const k of ['title', 'description', 'assignee_id', 'due_at', 'start_date', 'priority', 'milestone_id', 'estimated_minutes'] as const) {
      const v = (patch as any)[k];
      if (v !== undefined && String(v ?? '') !== String(before[k] instanceof Date ? before[k].toISOString() : before[k] ?? '')) set(k, v);
    }
    if (patch.project_id !== undefined && (patch.project_id ?? null) !== before.project_id) {
      if (before.parent_task_id) throw new BadRequestException('A subtask stays in its parent task\'s project');
      const links = await this.db.one<{ n: number }>(`SELECT (SELECT count(*) FROM task_dependencies WHERE task_id = $1 OR depends_on_id = $1) + (SELECT count(*) FROM tasks WHERE parent_task_id = $1 AND deleted_at IS NULL) AS n`, [id]);
      if (Number(links!.n)) throw new ConflictException('Remove its dependencies and subtasks before moving it to another project');
      if (patch.project_id) {
        const project = await this.db.one(`SELECT * FROM projects WHERE id = $1`, [patch.project_id]);
        if (!project) throw new BadRequestException('Project not found');
        if (['completed', 'cancelled'].includes(project.status)) throw new ConflictException(`This project is ${project.status}`);
        const member = await this.db.one(`SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2`, [project.id, user.id]);
        if (!member && project.owner_id !== user.id && !this.policy.can(user, 'projects', 'edit')) throw new ForbiddenException('Join the project before adding tasks to it');
      }
      set('project_id', patch.project_id ?? null);
      if (before.milestone_id && patch.milestone_id === undefined) set('milestone_id', null);
    }
    if (patch.status && patch.status !== before.status) {
      const project = before.project_id ? await this.db.one(`SELECT enforce_dependencies FROM projects WHERE id = $1`, [before.project_id]) : null;
      if (['in_progress', 'in_review', 'done'].includes(patch.status) && project?.enforce_dependencies) {
        const open = await this.predecessorsOpen(id);
        if (open.length) throw new ConflictException({ statusCode: 409, message: `Finish these first: ${open.map((o) => o.title).join(', ')}`, blocked_by: open });
      }
      if (patch.status === 'done') {
        const subs = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE parent_task_id = $1 AND deleted_at IS NULL AND status NOT IN ('done', 'cancelled')`, [id]);
        if (subs!.n > 0) throw new ConflictException(`Finish or cancel the ${subs!.n} open subtask(s) first`);
      }
      set('status', patch.status);
      sets.push(patch.status === 'done' ? 'completed_at = now(), archived_at = NULL' : 'completed_at = NULL, archived_at = NULL');
    }
    if (!sets.length) return before;
    const after = await this.db.one(`UPDATE tasks SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    await this.log(id, after.project_id, user.id, changes.status ? `status_${patch.status}` : 'updated', changes);
    if (changes.assignee_id) {
      await this.follow(id, [after.assignee_id]);
      await this.notifications.notify([after.assignee_id], { type: 'task.assigned', title: `Task assigned to you: ${after.title}`, link: { task_id: id, project_id: after.project_id } });
    }
    if (changes.status) {
      await this.notifyFollowers(after, user, { type: patch.status === 'done' ? 'task.completed' : 'task.updated', title: `${patch.status === 'done' ? 'Task completed' : 'Task moved to ' + patch.status!.replace('_', ' ')}: ${after.title}` });
    } else if (changes.due_at || changes.priority) {
      await this.notifyFollowers(after, user, { type: 'task.updated', title: `Task updated: ${after.title}`, body: Object.keys(changes).join(', ') });
    }
    return after;
  }

  /** Kanban: moves a card to a column and places it before another card (or at the end). */
  async move(id: string, status: string, beforeTaskId: string | undefined, user: AuthUser) {
    const t = await this.requireTask(user, id);
    if (status !== t.status) await this.update(id, { status }, user);
    let order: number;
    if (beforeTaskId) {
      const b = await this.db.one(`SELECT sort_order, project_id, status FROM tasks WHERE id = $1 AND deleted_at IS NULL`, [beforeTaskId]);
      if (!b || b.project_id !== t.project_id || b.status !== status) throw new BadRequestException('That card is not in the target column');
      const prev = await this.db.one<{ o: number }>(`SELECT max(sort_order) AS o FROM tasks WHERE project_id IS NOT DISTINCT FROM $1 AND status = $2 AND sort_order < $3 AND id <> $4`, [t.project_id, status, b.sort_order, id]);
      order = prev?.o === null || prev?.o === undefined ? b.sort_order - 1 : (prev.o + b.sort_order) / 2;
    } else {
      order = (await this.db.one<{ n: number }>(`SELECT coalesce(max(sort_order), 0) + 1 AS n FROM tasks WHERE project_id IS NOT DISTINCT FROM $1 AND status = $2`, [t.project_id, status]))!.n;
    }
    await this.db.query(`UPDATE tasks SET sort_order = $2 WHERE id = $1`, [id, order]);
    return { id, status, sort_order: order };
  }

  // ───────── Detail and its parts ─────────

  async detail(id: string, user: AuthUser) {
    const t = await this.requireTask(user, id);
    const [subtasks, checklist, followers, comments, attachments, blockedBy, blocking, activity, logged, project, milestone, assignee] = await Promise.all([
      this.db.rows(`SELECT s.id, s.title, s.status, s.due_at, s.assignee_id FROM tasks s WHERE s.parent_task_id = $1 AND s.deleted_at IS NULL ORDER BY s.sort_order, s.created_at`, [id]),
      this.db.rows(`SELECT id, text, done, done_at, sort_order FROM task_checklist_items WHERE task_id = $1 ORDER BY sort_order, id`, [id]),
      this.db.rows(`SELECT u.id, u.full_name FROM task_followers f JOIN users u ON u.id = f.user_id WHERE f.task_id = $1 ORDER BY u.full_name`, [id]),
      this.db.rows(`SELECT c.id, c.body, c.mentions, c.created_at, c.author_id, u.full_name AS author FROM task_comments c JOIN users u ON u.id = c.author_id WHERE c.task_id = $1 ORDER BY c.created_at`, [id]),
      this.db.rows(`SELECT id, file_name, file_ref, mime_type, size_bytes, created_at FROM task_attachments WHERE task_id = $1 ORDER BY created_at`, [id]).then((r) => r.map((a: any) => ({ ...a, download_url: this.files.link(a.file_ref) }))),
      this.db.rows(`SELECT p.id, p.title, p.status FROM task_dependencies d JOIN tasks p ON p.id = d.depends_on_id WHERE d.task_id = $1 AND p.deleted_at IS NULL`, [id]),
      this.db.rows(`SELECT s.id, s.title, s.status FROM task_dependencies d JOIN tasks s ON s.id = d.task_id WHERE d.depends_on_id = $1 AND s.deleted_at IS NULL`, [id]),
      this.db.rows(`SELECT a.id, a.action, a.detail, a.at, a.actor_id, u.full_name AS actor FROM task_activity a LEFT JOIN users u ON u.id = a.actor_id WHERE a.task_id = $1 ORDER BY a.id`, [id]),
      this.db.one<{ m: number }>(`SELECT coalesce(sum(minutes), 0)::int AS m FROM time_entries WHERE task_id = $1`, [id]),
      t.project_id ? this.db.one(`SELECT id, code, name, status FROM projects WHERE id = $1`, [t.project_id]) : null,
      t.milestone_id ? this.db.one(`SELECT id, name, due_date FROM milestones WHERE id = $1`, [t.milestone_id]) : null,
      t.assignee_id ? this.db.one(`SELECT id, full_name FROM users WHERE id = $1`, [t.assignee_id]) : null,
    ]);
    return { ...t, assignee, project, milestone, subtasks, checklist, followers, comments, attachments, blocked_by: blockedBy, blocking, activity, logged_minutes: logged!.m };
  }

  async comment(id: string, body: string, mentions: string[] | undefined, user: AuthUser) {
    const t = await this.requireTask(user, id);
    const ids = await this.parseMentions(body, mentions);
    const c = await this.db.one(`INSERT INTO task_comments (company_id, task_id, author_id, body, mentions) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, id, user.id, body, ids]);
    await this.follow(id, [user.id, ...ids]);
    await this.log(id, t.project_id, user.id, 'commented', { comment_id: c.id });
    await this.notifications.notify(ids.filter((m) => m !== user.id), { type: 'task.mentioned', title: `${user.fullName} mentioned you on: ${t.title}`, body: body.slice(0, 140), link: { task_id: id, project_id: t.project_id } });
    await this.notifyFollowers(t, user, { type: 'task.commented', title: `New comment on: ${t.title}`, body: body.slice(0, 140) }, ids);
    return { ...c, author: user.fullName };
  }

  async addChecklistItem(id: string, text: string, user: AuthUser) {
    const t = await this.requireTask(user, id);
    const n = (await this.db.one<{ n: number }>(`SELECT coalesce(max(sort_order), -1) + 1 AS n FROM task_checklist_items WHERE task_id = $1`, [id]))!.n;
    const row = await this.db.one(`INSERT INTO task_checklist_items (company_id, task_id, text, sort_order) VALUES ($1,$2,$3,$4) RETURNING *`, [this.db.companyId, id, text, n]);
    await this.log(id, t.project_id, user.id, 'checklist_added', { text });
    return row;
  }

  async tickChecklistItem(id: string, itemId: string, done: boolean, user: AuthUser) {
    const t = await this.requireTask(user, id);
    const row = await this.db.one(`UPDATE task_checklist_items SET done = $3, done_by = CASE WHEN $3 THEN $4::uuid END, done_at = CASE WHEN $3 THEN now() END WHERE id = $2 AND task_id = $1 RETURNING *`, [id, itemId, done, user.id]);
    if (!row) throw new NotFoundException('Checklist item not found');
    await this.log(id, t.project_id, user.id, done ? 'checklist_ticked' : 'checklist_unticked', { text: row.text });
    return row;
  }

  async deleteChecklistItem(id: string, itemId: string, user: AuthUser) {
    await this.requireTask(user, id);
    const r = await this.db.query(`DELETE FROM task_checklist_items WHERE id = $2 AND task_id = $1`, [id, itemId]);
    if (!r.rowCount) throw new NotFoundException('Checklist item not found');
    return { deleted: true };
  }

  /** `file_ref` is either `file:<id>` from an upload (name, type and size then come from the file) or a link to a file kept elsewhere. */
  async addAttachment(id: string, a: { file_ref: string; file_name?: string; mime_type?: string; size_bytes?: number }, user: AuthUser) {
    const t = await this.requireTask(user, id);
    if (fileIdOf(a.file_ref)) {
      const f = await this.files.attach(a.file_ref, 'task', id, user);
      a = { file_ref: a.file_ref, file_name: f.name, mime_type: f.content_type, size_bytes: f.size_bytes };
    } else if (!a.file_name) throw new BadRequestException('Give the file a name');
    const row = await this.db.one(`INSERT INTO task_attachments (company_id, task_id, project_id, file_ref, file_name, mime_type, size_bytes, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, id, t.project_id, a.file_ref, a.file_name!, a.mime_type ?? null, a.size_bytes ?? null, user.id]);
    await this.log(id, t.project_id, user.id, 'attachment_added', { file_name: a.file_name });
    return row;
  }

  async setFollower(id: string, userId: string, on: boolean, user: AuthUser) {
    await this.requireTask(user, id);
    if (userId !== user.id) this.policy.require(user, 'tasks', 'assign');
    if (on) await this.follow(id, [userId]);
    else await this.db.query(`DELETE FROM task_followers WHERE task_id = $1 AND user_id = $2`, [id, userId]);
    return { task_id: id, user_id: userId, following: on };
  }

  async addDependency(id: string, dependsOn: string, user: AuthUser) {
    const t = await this.requireTask(user, id);
    const d = await this.requireTask(user, dependsOn);
    if (id === dependsOn) throw new BadRequestException('A task cannot depend on itself');
    if (t.project_id !== d.project_id) throw new BadRequestException('Dependencies must be within one project');
    const loop = await this.db.one(
      `WITH RECURSIVE up AS (SELECT depends_on_id AS id FROM task_dependencies WHERE task_id = $1 UNION SELECT d.depends_on_id FROM task_dependencies d JOIN up ON d.task_id = up.id) SELECT 1 FROM up WHERE id = $2`, [dependsOn, id]);
    if (loop) throw new BadRequestException('That would make the tasks wait on each other');
    await this.db.query(`INSERT INTO task_dependencies (task_id, depends_on_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, dependsOn, this.db.companyId]);
    await this.log(id, t.project_id, user.id, 'dependency_added', { depends_on: d.title });
    return { task_id: id, depends_on_id: dependsOn };
  }

  async removeDependency(id: string, dependsOn: string, user: AuthUser) {
    const t = await this.requireTask(user, id);
    await this.db.query(`DELETE FROM task_dependencies WHERE task_id = $1 AND depends_on_id = $2`, [id, dependsOn]);
    await this.log(id, t.project_id, user.id, 'dependency_removed', { depends_on: dependsOn });
    return { removed: true };
  }

  /**
   * Soft delete: the task and its subtasks are hidden from every list and kept (deleted_at, deleted_by) so the recycle bin can restore
   * or purge them. Whoever created the task, or holds tasks.delete, may delete it; time already logged against it stays on the timesheets.
   */
  async remove(id: string, user: AuthUser) {
    const t = await this.requireTask(user, id);
    if (t.created_by !== user.id && !this.policy.can(user, 'tasks', 'delete')) throw new ForbiddenException('Only the person who created this task, or someone allowed to delete tasks, can delete it');
    const subs = await this.db.rows<{ id: string }>(`SELECT id FROM tasks WHERE parent_task_id = $1 AND deleted_at IS NULL`, [id]);
    const ids = [id, ...subs.map((x) => x.id)];
    await this.db.query(`UPDATE tasks SET deleted_at = now(), deleted_by = $2 WHERE id = ANY($1::uuid[])`, [ids, user.id]);
    for (const x of ids) await this.log(x, t.project_id, user.id, 'deleted', x === id ? { with_subtasks: subs.length } : { parent: id });
    await this.audit.record({ action: 'task.deleted', entity: 'task', entityId: id, before: { title: t.title, project_id: t.project_id, status: t.status }, meta: { subtasks: subs.length, soft: true } });
    return { deleted: true, subtasks: subs.length };
  }

  /** Brings a deleted task (and the subtasks deleted with it) back. */
  async restore(id: string, user: AuthUser) {
    const t = await this.db.one(`SELECT * FROM tasks WHERE id = $1 AND deleted_at IS NOT NULL`, [id]);
    if (!t) throw new NotFoundException('That task is not in the recycle bin');
    if (t.deleted_by !== user.id && t.created_by !== user.id && !this.policy.can(user, 'tasks', 'delete')) throw new ForbiddenException('You cannot restore this task');
    await this.db.query(`UPDATE tasks SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 OR (parent_task_id = $1 AND deleted_at >= $2::timestamptz - interval '1 second')`, [id, t.deleted_at]);
    await this.log(id, t.project_id, user.id, 'restored');
    await this.audit.record({ action: 'task.restored', entity: 'task', entityId: id, after: { title: t.title } });
    return { restored: true };
  }

  // ───────── Lists, views ─────────

  private filters(user: AuthUser, q: Record<string, any>, startIdx = 1) {
    const v = this.visibility(user, 't', startIdx);
    const p: any[] = [...v.params]; const w = [v.sql];
    const add = (sql: string, val: any) => { p.push(val); w.push(sql.replace(/\?/g, `$${startIdx + p.length - 1}`)); };
    w.push('t.deleted_at IS NULL');
    if (q.status) add(`t.status = ANY(string_to_array(?, ','))`, String(q.status));
    if (q.open === 'true' || q.open === true) w.push(`t.status IN ('open','in_progress','in_review','blocked')`);
    if (q.assignee_id) add('t.assignee_id = ?', q.assignee_id);
    if (q.mine === 'true' || q.mine === true) add('t.assignee_id = ?', user.id);
    if (q.following === 'true' || q.following === true) add('EXISTS (SELECT 1 FROM task_followers ff WHERE ff.task_id = t.id AND ff.user_id = ?)', user.id);
    if (q.project_id) add('t.project_id = ?', q.project_id);
    if (q.milestone_id) add('t.milestone_id = ?', q.milestone_id);
    if (q.priority) add('t.priority = ?', q.priority);
    if (q.linked_type) add('t.linked_type = ?', q.linked_type);
    if (q.linked_id) add('t.linked_id = ?', q.linked_id);
    if (q.parent_task_id) add('t.parent_task_id = ?', q.parent_task_id);
    else if (q.include_subtasks !== 'true' && q.include_subtasks !== true) w.push('t.parent_task_id IS NULL');
    if (q.overdue === 'true' || q.overdue === true) w.push(`t.due_at < now() AND t.status IN ('open','in_progress','in_review','blocked')`);
    if (q.due_from) add('t.due_at >= ?::date', q.due_from);
    if (q.due_to) add('t.due_at < (?::date + 1)', q.due_to);
    if (q.q) add('(t.title ILIKE ? OR coalesce(t.description, \'\') ILIKE ?)', `%${q.q}%`);
    return { where: w.join(' AND '), params: p };
  }

  /** Moves a finished task to the Archive now, instead of waiting for it to age there (7 days after it was finished). Reopening the task brings it back. */
  async archive(id: string, user: AuthUser) {
    const t = await this.requireTask(user, id);
    if (t.status !== 'done') throw new ConflictException('Only a finished task can be archived');
    await this.db.query(`UPDATE tasks SET archived_at = now() WHERE id = $1`, [id]);
    await this.log(id, t.project_id, user.id, 'archived');
    return { archived: true };
  }

  /** A saved view's filters are applied first; explicit query parameters override them. */
  async resolveFilters(user: AuthUser, q: Record<string, any>) {
    if (!q.view_id) return q;
    const v = await this.db.one(`SELECT filters FROM saved_views WHERE id = $1 AND (user_id = $2 OR shared)`, [q.view_id, user.id]);
    if (!v) throw new NotFoundException('Saved view not found');
    return { ...v.filters, ...Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'view_id')) };
  }

  private static SELECT = `t.id, t.title, t.status, t.priority, t.due_at, t.start_date, t.assignee_id, t.project_id, t.milestone_id, t.parent_task_id, t.estimated_minutes, t.sort_order,
      t.linked_type, t.linked_id, t.escalation_level, t.created_at, t.completed_at, t.archived_at,
      (t.status = 'done' AND (t.archived_at IS NOT NULL OR t.completed_at < now() - interval '7 days')) AS archived, a.full_name AS assignee_name, pr.code AS project_code, pr.name AS project_name,
      t.created_by, t.recurring_rule_id, (SELECT rr.recurrence->>'freq' FROM recurring_rules rr WHERE rr.id = t.recurring_rule_id) AS recur_freq,
      (SELECT rr.next_run_at FROM recurring_rules rr WHERE rr.id = t.recurring_rule_id AND rr.active) AS recur_next,
      coalesce((SELECT array_agg(f.user_id) FROM task_followers f WHERE f.task_id = t.id), '{}') AS follower_ids,
      coalesce((SELECT array_agg(d.depends_on_id) FROM task_dependencies d WHERE d.task_id = t.id), '{}') AS depends_on_ids,
      (SELECT count(*)::int FROM tasks s WHERE s.parent_task_id = t.id AND s.deleted_at IS NULL) AS subtasks,
      (SELECT count(*)::int FROM tasks s WHERE s.parent_task_id = t.id AND s.deleted_at IS NULL AND s.status = 'done') AS subtasks_done,
      (SELECT count(*)::int FROM task_checklist_items c WHERE c.task_id = t.id) AS checklist_total,
      (SELECT count(*)::int FROM task_checklist_items c WHERE c.task_id = t.id AND c.done) AS checklist_done`;

  async list(user: AuthUser, rawQ: Record<string, any>) {
    const q = await this.resolveFilters(user, rawQ);
    const f = this.filters(user, q);
    const size = Math.min(Math.max(Number(q.page_size) || 50, 1), 200), off = (Math.max(Number(q.page) || 1, 1) - 1) * size;
    return this.db.rows(
      `SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id
        WHERE ${f.where} ORDER BY (t.status IN ('done','cancelled')), t.due_at NULLS LAST, t.sort_order LIMIT ${size} OFFSET ${off}`, f.params);
  }

  /** Kanban: every status is a column (empty ones included), cards in the order people arranged them. */
  async board(user: AuthUser, rawQ: Record<string, any>) {
    const q = await this.resolveFilters(user, rawQ);
    const f = this.filters(user, q);
    const rows = await this.db.rows(
      `SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id
        WHERE ${f.where} ORDER BY t.sort_order, t.created_at LIMIT 1000`, f.params);
    const columns = ALL_STATUSES.filter((s) => s !== 'cancelled' || q.show_cancelled).map((status) => ({ status, tasks: rows.filter((r: any) => r.status === status) }));
    return { columns };
  }

  async calendar(user: AuthUser, from: string, to: string) {
    const f = this.filters(user, { include_subtasks: 'true', due_from: from, due_to: to });
    const tasks = await this.db.rows(
      `SELECT t.id, t.title, t.status, t.priority, t.due_at, t.assignee_id, a.full_name AS assignee_name, t.project_id FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id
        WHERE ${f.where} ORDER BY t.due_at LIMIT 1000`, f.params);
    const pv = this.projectVisibility(user, 'p', 3);
    const milestones = await this.db.rows(
      `SELECT m.id, m.name, m.due_date, m.status, p.id AS project_id, p.name AS project_name FROM milestones m JOIN projects p ON p.id = m.project_id
        WHERE m.due_date BETWEEN $1::date AND $2::date AND ${pv.sql} ORDER BY m.due_date`, [from, to, ...pv.params]);
    return { from, to, tasks, milestones };
  }

  projectVisibility(user: AuthUser, alias: string, startIdx: number) {
    const scope = this.policy.scope(user, 'projects', 'view') ?? 'own';
    const sc = this.policy.scopeSql(user, scope, `${alias}.owner_id`, startIdx);
    const u = `$${startIdx + sc.params.length}`;
    return { sql: `(${sc.sql} OR ${alias}.created_by = ${u} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = ${alias}.id AND pm.user_id = ${u}))`, params: [...sc.params, user.id] };
  }

  /** Gantt data for one project: dated tasks, dependency edges, milestones and the critical path. */
  async gantt(projectId: string, user: AuthUser) {
    const tasks = await this.db.rows(
      `SELECT t.id, t.title, t.status, t.start_date, t.due_at, t.assignee_id, a.full_name AS assignee_name, t.milestone_id, t.parent_task_id
         FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id WHERE t.project_id = $1 AND t.deleted_at IS NULL AND t.status <> 'cancelled' ORDER BY coalesce(t.start_date, t.due_at::date), t.sort_order`, [projectId]);
    const deps = await this.db.rows(`SELECT d.task_id, d.depends_on_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE t.project_id = $1 AND t.deleted_at IS NULL`, [projectId]);
    const milestones = await this.db.rows(`SELECT id, name, due_date, status FROM milestones WHERE project_id = $1 ORDER BY sort_order, due_date`, [projectId]);
    const asDate = (t: any) => ({ start: t.start_date ?? (t.due_at ? new Date(t.due_at).toISOString().slice(0, 10) : null), end: t.due_at ? new Date(t.due_at).toISOString().slice(0, 10) : t.start_date ?? null });
    const a = analyse(tasks.map((t: any) => ({ id: t.id, ...asDate(t), deps: deps.filter((d: any) => d.task_id === t.id).map((d: any) => d.depends_on_id), done: t.status === 'done' })));
    const byId = new Map(a.rows.map((r) => [r.id, r]));
    return {
      project_days: a.project_days,
      critical_path: a.rows.filter((r) => r.critical).map((r) => r.id),
      conflicts: a.rows.filter((r) => r.conflict).map((r) => r.id),
      tasks: tasks.map((t: any) => ({ ...t, start: asDate(t).start, end: asDate(t).end, ...byId.get(t.id) })),
      dependencies: deps.map((d: any) => ({ task_id: d.task_id, depends_on_id: d.depends_on_id })),
      milestones,
    };
  }

  /** OPS-04: today's and overdue work, what I follow, approvals waiting for me, and my personal to-dos. */
  async myWork(user: AuthUser) {
    const open = `t.deleted_at IS NULL AND t.status IN ('open','in_progress','in_review','blocked')`;
    const [mine, overdue, today, following, personal, approvals, running] = await Promise.all([
      this.db.rows(`SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id WHERE t.assignee_id = $1 AND ${open} ORDER BY t.due_at NULLS LAST LIMIT 200`, [user.id]),
      this.db.rows(`SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id WHERE t.assignee_id = $1 AND ${open} AND t.due_at < now() ORDER BY t.due_at LIMIT 100`, [user.id]),
      this.db.rows(`SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id WHERE t.assignee_id = $1 AND ${open} AND t.due_at >= current_date AND t.due_at < current_date + 1 ORDER BY t.due_at`, [user.id]),
      this.db.rows(`SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id
                     WHERE ${open} AND t.assignee_id IS DISTINCT FROM $1 AND EXISTS (SELECT 1 FROM task_followers f WHERE f.task_id = t.id AND f.user_id = $1) ORDER BY t.due_at NULLS LAST LIMIT 100`, [user.id]),
      this.db.rows(`SELECT ${TasksService.SELECT} FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN projects pr ON pr.id = t.project_id
                     WHERE t.assignee_id = $1 AND t.created_by = $1 AND t.project_id IS NULL AND t.linked_type IS NULL AND ${open} ORDER BY t.due_at NULLS LAST LIMIT 100`, [user.id]),
      this.policy.can(user, 'approvals', 'view') ? this.approvals.inbox(user) : [],
      this.db.one(`SELECT e.id, e.task_id, e.running_since, t.title FROM time_entries e LEFT JOIN tasks t ON t.id = e.task_id WHERE e.user_id = $1 AND e.running_since IS NOT NULL`, [user.id]),
    ]);
    return { open: mine, overdue, due_today: today, following, personal_todos: personal, approvals_waiting: approvals, running_timer: running ?? null };
  }

  // ───────── Saved views ─────────

  async listViews(user: AuthUser) { return this.db.rows(`SELECT id, name, filters, shared, user_id = $1 AS mine FROM saved_views WHERE user_id = $1 OR shared ORDER BY name`, [user.id]); }
  async saveView(name: string, filters: Record<string, unknown>, shared: boolean, user: AuthUser) {
    return this.db.one(`INSERT INTO saved_views (company_id, user_id, name, filters, shared) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (user_id, name) DO UPDATE SET filters = EXCLUDED.filters, shared = EXCLUDED.shared RETURNING *`, [this.db.companyId, user.id, name, JSON.stringify(filters), shared]);
  }
  async deleteView(id: string, user: AuthUser) {
    const r = await this.db.query(`DELETE FROM saved_views WHERE id = $1 AND user_id = $2`, [id, user.id]);
    if (!r.rowCount) throw new NotFoundException('Saved view not found');
    return { deleted: true };
  }

  // ───────── Reminders and escalation (OPS-06) ─────────

  /**
   * Reminds assignees before the due date, and escalates overdue tasks: assignee, then their line manager, then the head of
   * their department. (Overdue collections follow-ups have their own escalation tied to the installment.)
   */
  async runJobs(): Promise<{ reminders: number; escalated: number }> {
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    const managerAfter = Number(s.ops_escalate_manager_hours ?? 24), hodAfter = Number(s.ops_escalate_hod_hours ?? 72);
    let reminders = 0, escalated = 0;
    const open = `deleted_at IS NULL AND status IN ('open','in_progress','in_review','blocked') AND (linked_type IS DISTINCT FROM 'installment')`;
    const due = await this.db.rows(`SELECT * FROM tasks WHERE ${open} AND reminder_sent_at IS NULL AND due_at > now() AND due_at < now() + interval '24 hours' AND assignee_id IS NOT NULL FOR UPDATE`);
    for (const t of due) {
      await this.notifications.notify([t.assignee_id], { type: 'task.due_soon', title: `Due soon: ${t.title}`, body: `Due ${new Date(t.due_at).toUTCString()}`, link: { task_id: t.id, project_id: t.project_id } });
      await this.db.query(`UPDATE tasks SET reminder_sent_at = now() WHERE id = $1`, [t.id]);
      reminders++;
    }
    const late = await this.db.rows(`SELECT * FROM tasks WHERE ${open} AND due_at < now() AND escalation_level < 2 AND assignee_id IS NOT NULL FOR UPDATE`);
    for (const t of late) {
      const hours = (Date.now() - new Date(t.due_at).getTime()) / 3600e3;
      const level = hours >= hodAfter ? 2 : hours >= managerAfter ? 1 : 0;
      if (level <= t.escalation_level) continue;
      const who = await this.db.one(`SELECT u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [t.assignee_id]);
      const target = level === 1 ? who?.line_manager_id : who?.head_user_id ?? who?.line_manager_id;
      await this.notifications.notify([target, t.assignee_id], { type: 'task.escalated', critical: true, title: `Overdue task escalated (level ${level}): ${t.title}`, link: { task_id: t.id, project_id: t.project_id } });
      await this.db.query(`UPDATE tasks SET escalation_level = $2 WHERE id = $1`, [t.id, level]);
      await this.log(t.id, t.project_id, null, 'escalated', { level, overdue_hours: Math.round(hours) });
      escalated++;
    }
    return { reminders, escalated };
  }
}
