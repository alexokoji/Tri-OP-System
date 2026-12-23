import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { TasksService } from '../ops/tasks.service';

const priority = z.enum(['low', 'normal', 'high', 'urgent']);
const status = z.enum(['open', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled']);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
class TaskDto extends createZodDto(z.object({
  title: z.string().min(2).max(300), description: z.string().max(10000).optional(), assignee_id: z.string().uuid().optional(), due_at: z.string().datetime().optional(), start_date: date.optional(),
  priority: priority.default('normal'), project_id: z.string().uuid().optional(), milestone_id: z.string().uuid().optional(), parent_task_id: z.string().uuid().optional(),
  estimated_minutes: z.number().int().min(0).max(100000).optional(), linked_type: z.string().max(40).optional(), linked_id: z.string().max(100).optional(),
  checklist: z.array(z.string().min(1).max(300)).max(50).optional(), follower_ids: z.array(z.string().uuid()).max(50).optional(),
})) {}
class TaskPatchDto extends createZodDto(z.object({
  title: z.string().min(2).max(300), description: z.string().max(10000).nullable(), assignee_id: z.string().uuid(), due_at: z.string().datetime().nullable(), start_date: date.nullable(), priority, status,
  milestone_id: z.string().uuid().nullable(), estimated_minutes: z.number().int().min(0).max(100000).nullable(), project_id: z.string().uuid().nullable(),
}).partial()) {}
class MoveDto extends createZodDto(z.object({ status, before_task_id: z.string().uuid().optional() })) {}
class CommentDto extends createZodDto(z.object({ body: z.string().min(1).max(5000), mentions: z.array(z.string().uuid()).max(20).optional() })) {}
class ItemDto extends createZodDto(z.object({ text: z.string().min(1).max(300) })) {}
class TickDto extends createZodDto(z.object({ done: z.boolean() })) {}
class AttachmentDto extends createZodDto(z.object({ file_ref: z.string().min(3), file_name: z.string().min(1).optional(), mime_type: z.string().optional(), size_bytes: z.number().int().min(0).optional() })) {}
class FollowerDto extends createZodDto(z.object({ user_id: z.string().uuid().optional() })) {}
class DependencyDto extends createZodDto(z.object({ depends_on_id: z.string().uuid() })) {}
class ViewDto extends createZodDto(z.object({ name: z.string().min(2).max(60), filters: z.record(z.any()), shared: z.boolean().default(false) })) {}

@ApiTags('Tasks') @ApiBearerAuth() @Controller('tasks')
export class TasksController {
  constructor(private svc: TasksService) {}

  @Post() @Can('tasks', 'create')
  create(@Body() dto: TaskDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto, u); }

  /** List view. Filters: status, open, assignee_id, mine, following, project_id, milestone_id, priority, linked_type, linked_id, overdue, due_from, due_to, q, view_id (a saved view). */
  @Get() @Can('tasks', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.list(u, { page_size: '200', ...q }) }; }

  @Get('board') @Can('tasks', 'view')
  board(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.svc.board(u, { include_subtasks: 'true', ...q }); }

  @Get('calendar') @Can('tasks', 'view')
  calendar(@CurrentUser() u: AuthUser, @Query('from') from = today(), @Query('to') to = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)) { return this.svc.calendar(u, from, to); }

  /** OPS-04: today's and overdue tasks, tasks I follow, approvals waiting for me, personal to-dos and the running timer. */
  @Get('my-work') @Can('tasks', 'view')
  myWork(@CurrentUser() u: AuthUser) { return this.svc.myWork(u); }

  @Get('views') @Can('tasks', 'view')
  async views(@CurrentUser() u: AuthUser) { return { data: await this.svc.listViews(u) }; }

  @Post('views') @Can('tasks', 'view')
  saveView(@Body() dto: ViewDto, @CurrentUser() u: AuthUser) { return this.svc.saveView(dto.name, dto.filters, dto.shared, u); }

  @Delete('views/:id') @Can('tasks', 'view')
  deleteView(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.deleteView(id, u); }

  @Get(':id') @Can('tasks', 'view')
  detail(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.detail(id, u); }

  @Patch(':id') @Can('tasks', 'edit')
  update(@Param('id') id: string, @Body() dto: TaskPatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto, u); }

  /** Soft delete (the task goes to the recycle bin). The creator, or anyone with tasks.delete, may delete it. */
  @Delete(':id') @Can('tasks', 'edit')
  remove(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.remove(id, u); }

  /** Archive a finished task now. (Finished tasks also move to the Archive by themselves 7 days later; each task carries `archived`.) */
  @Post(':id/archive') @Can('tasks', 'edit')
  archive(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.archive(id, u); }

  @Post(':id/restore') @Can('tasks', 'edit')
  restore(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.restore(id, u); }

  /** Kanban drag and drop: new column and position. */
  @Post(':id/move') @Can('tasks', 'edit')
  move(@Param('id') id: string, @Body() dto: MoveDto, @CurrentUser() u: AuthUser) { return this.svc.move(id, dto.status, dto.before_task_id, u); }

  @Post(':id/comments') @Can('tasks', 'view')
  comment(@Param('id') id: string, @Body() dto: CommentDto, @CurrentUser() u: AuthUser) { return this.svc.comment(id, dto.body, dto.mentions, u); }

  @Post(':id/checklist') @Can('tasks', 'edit')
  addItem(@Param('id') id: string, @Body() dto: ItemDto, @CurrentUser() u: AuthUser) { return this.svc.addChecklistItem(id, dto.text, u); }

  @Post(':id/checklist/:itemId') @Can('tasks', 'edit')
  tick(@Param('id') id: string, @Param('itemId') itemId: string, @Body() dto: TickDto, @CurrentUser() u: AuthUser) { return this.svc.tickChecklistItem(id, itemId, dto.done, u); }

  @Delete(':id/checklist/:itemId') @Can('tasks', 'edit')
  deleteItem(@Param('id') id: string, @Param('itemId') itemId: string, @CurrentUser() u: AuthUser) { return this.svc.deleteChecklistItem(id, itemId, u); }

  @Post(':id/attachments') @Can('tasks', 'edit')
  attach(@Param('id') id: string, @Body() dto: AttachmentDto, @CurrentUser() u: AuthUser) { return this.svc.addAttachment(id, dto, u); }

  @Post(':id/followers') @Can('tasks', 'view')
  follow(@Param('id') id: string, @Body() dto: FollowerDto, @CurrentUser() u: AuthUser) { return this.svc.setFollower(id, dto.user_id ?? u.id, true, u); }

  @Delete(':id/followers/:userId') @Can('tasks', 'view')
  unfollow(@Param('id') id: string, @Param('userId') userId: string, @CurrentUser() u: AuthUser) { return this.svc.setFollower(id, userId, false, u); }

  @Post(':id/dependencies') @Can('tasks', 'edit')
  depend(@Param('id') id: string, @Body() dto: DependencyDto, @CurrentUser() u: AuthUser) { return this.svc.addDependency(id, dto.depends_on_id, u); }

  @Delete(':id/dependencies/:dependsOnId') @Can('tasks', 'edit')
  undepend(@Param('id') id: string, @Param('dependsOnId') dependsOnId: string, @CurrentUser() u: AuthUser) { return this.svc.removeDependency(id, dependsOnId, u); }
}
