import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';

class TaskDto extends createZodDto(z.object({
  title: z.string().min(2), description: z.string().optional(), assignee_id: z.string().uuid().optional(),
  due_at: z.string().datetime().optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  linked_type: z.string().optional(), linked_id: z.string().optional(),
})) {}
class TaskPatchDto extends createZodDto(z.object({
  title: z.string().min(2), description: z.string(), assignee_id: z.string().uuid(), due_at: z.string().datetime(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']), status: z.enum(['open', 'in_progress', 'done', 'cancelled']),
}).partial()) {}

@ApiTags('Tasks') @ApiBearerAuth() @Controller('tasks')
export class TasksController {
  constructor(private db: DbService, private policy: PolicyService, private audit: AuditService, private notifications: NotificationsService, private approvals: ApprovalsService) {}

  @Post() @Can('tasks', 'create')
  async create(@Body() dto: TaskDto, @CurrentUser() u: AuthUser) {
    let assignee = dto.assignee_id ?? u.id;
    if (assignee !== u.id) this.policy.require(u, 'tasks', 'assign');
    const row = await this.db.one(
      `INSERT INTO tasks (company_id, title, description, assignee_id, created_by, due_at, priority, linked_type, linked_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, dto.title, dto.description ?? null, assignee, u.id, dto.due_at ?? null, dto.priority, dto.linked_type ?? null, dto.linked_id ?? null]);
    if (assignee !== u.id) await this.notifications.notify([assignee], { type: 'task.assigned', title: `New task: ${dto.title}`, link: { task_id: row.id } });
    return row;
  }

  @Get() @Can('tasks', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    const scope = this.policy.scope(u, 'tasks', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 't.assignee_id', 1);
    const p = [...sc.params]; const w = [sc.sql];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.status) add('t.status = ?', q.status);
    if (q.assignee_id) add('t.assignee_id = ?', q.assignee_id);
    if (q.linked_type) add('t.linked_type = ?', q.linked_type);
    if (q.linked_id) add('t.linked_id = ?', q.linked_id);
    if (q.overdue === 'true') w.push(`t.due_at < now() AND t.status IN ('open','in_progress')`);
    return { data: await this.db.rows(
      `SELECT t.*, a.full_name AS assignee_name FROM tasks t LEFT JOIN users a ON a.id = t.assignee_id
        WHERE ${w.join(' AND ')} ORDER BY t.due_at NULLS LAST LIMIT 200`, p) };
  }

  /** OPS-04: today's and overdue tasks, followed work and approvals waiting for me. */
  @Get('my-work') @Can('tasks', 'view')
  async myWork(@CurrentUser() u: AuthUser) {
    const [open, overdue, today, approvals] = await Promise.all([
      this.db.rows(`SELECT * FROM tasks WHERE assignee_id = $1 AND status IN ('open','in_progress') ORDER BY due_at NULLS LAST LIMIT 100`, [u.id]),
      this.db.rows(`SELECT * FROM tasks WHERE assignee_id = $1 AND status IN ('open','in_progress') AND due_at < now() ORDER BY due_at LIMIT 100`, [u.id]),
      this.db.rows(`SELECT * FROM tasks WHERE assignee_id = $1 AND status IN ('open','in_progress') AND due_at::date = current_date ORDER BY due_at`, [u.id]),
      this.policy.can(u, 'approvals', 'view') ? this.approvals.inbox(u) : [],
    ]);
    return { open, overdue, due_today: today, approvals_waiting: approvals };
  }

  @Patch(':id') @Can('tasks', 'edit')
  async patch(@Param('id') id: string, @Body() dto: TaskPatchDto, @CurrentUser() u: AuthUser) {
    const before = await this.db.one(`SELECT * FROM tasks WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Task not found');
    const scope = this.policy.scope(u, 'tasks', 'edit')!;
    if (scope === 'own' && before.assignee_id !== u.id && before.created_by !== u.id) throw new ForbiddenException('You can only edit your own tasks');
    if (dto.assignee_id && dto.assignee_id !== before.assignee_id) this.policy.require(u, 'tasks', 'assign');
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) { if (v !== undefined) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    if (dto.status === 'done') sets.push(`completed_at = now()`);
    if (!sets.length) return before;
    const after = await this.db.one(`UPDATE tasks SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'task.updated', entity: 'task', entityId: id, before: { status: before.status, assignee_id: before.assignee_id }, after: { status: after.status, assignee_id: after.assignee_id } });
    if (dto.status === 'done' && before.created_by && before.created_by !== u.id) {
      await this.notifications.notify([before.created_by], { type: 'task.completed', title: `Task completed: ${before.title}`, link: { task_id: id } });
    }
    return after;
  }
}
