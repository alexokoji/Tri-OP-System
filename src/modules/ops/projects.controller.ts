import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ProjectsService } from './projects.service';
import { TasksService } from './tasks.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const structure = z.object({
  milestones: z.array(z.object({ name: z.string().min(1), offset_days: z.number().int().min(0).optional() })).default([]),
  tasks: z.array(z.object({ title: z.string().min(1), milestone: z.string().optional(), offset_days: z.number().int().min(0).optional(), duration_days: z.number().int().min(1).optional(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), estimated_minutes: z.number().int().min(0).optional(), checklist: z.array(z.string()).optional(), depends_on: z.array(z.number().int().min(0)).optional() })).default([]),
});
class ProjectDto extends createZodDto(z.object({
  name: z.string().min(2).max(200), description: z.string().max(10000).optional(), owner_id: z.string().uuid().optional(), department_id: z.string().uuid().optional(), start_date: date.optional(), due_date: date.optional(),
  budget_kobo: z.number().int().min(0).optional(), member_ids: z.array(z.string().uuid()).optional(), enforce_dependencies: z.boolean().optional(), linked_type: z.string().optional(), linked_id: z.string().optional(),
  template_id: z.string().uuid().optional(), status: z.enum(['planning', 'active']).optional(),
})) {}
class ProjectPatchDto extends createZodDto(z.object({
  name: z.string().min(2).max(200), description: z.string().max(10000), owner_id: z.string().uuid(), department_id: z.string().uuid().nullable(), start_date: date.nullable(), due_date: date.nullable(), budget_kobo: z.number().int().min(0), enforce_dependencies: z.boolean(), linked_type: z.string().max(40).nullable(), linked_id: z.string().max(100).nullable(),
}).partial()) {}
class StatusDto extends createZodDto(z.object({ status: z.enum(['planning', 'active', 'on_hold', 'completed', 'cancelled']), force: z.boolean().default(false) })) {}
class MemberDto extends createZodDto(z.object({ user_id: z.string().uuid() })) {}
class MilestoneDto extends createZodDto(z.object({ name: z.string().min(2), due_date: date.optional() })) {}
class MilestonePatchDto extends createZodDto(z.object({ name: z.string().min(2), due_date: date, status: z.enum(['open', 'done']) }).partial()) {}
class TemplateDto extends createZodDto(z.object({ name: z.string().min(2).max(100), description: z.string().optional(), structure })) {}
class FromProjectDto extends createZodDto(z.object({ name: z.string().min(2).max(100) })) {}
class CommentDto extends createZodDto(z.object({ body: z.string().min(1).max(5000), parent_id: z.string().uuid().optional(), mentions: z.array(z.string().uuid()).max(20).optional() })) {}
class IssueDto extends createZodDto(z.object({ title: z.string().min(3).max(200), description: z.string().max(5000).optional(), severity: z.enum(['low', 'medium', 'high', 'critical']).optional(), owner_id: z.string().uuid().optional() })) {}
class IssuePatchDto extends createZodDto(z.object({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']), owner_id: z.string().uuid(), severity: z.enum(['low', 'medium', 'high', 'critical']), resolution: z.string().max(5000) }).partial()) {}

@ApiTags('Projects') @ApiBearerAuth() @Controller()
export class ProjectsController {
  constructor(private svc: ProjectsService, private tasks: TasksService, private db: DbService) {}

  @Post('projects') @Can('projects', 'create')
  create(@Body() dto: ProjectDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto, u); }

  @Get('projects') @Can('projects', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.list(u, q) }; }

  @Get('projects/:id') @Can('projects', 'view')
  detail(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.detail(id, u); }

  @Patch('projects/:id') @Can('projects', 'view')
  update(@Param('id') id: string, @Body() dto: ProjectPatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto, u); }

  @Post('projects/:id/archive') @Can('projects', 'view')
  archive(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.archive(id, u); }

  @Delete('projects/:id') @Can('projects', 'view')
  remove(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.remove(id, u); }

  @Post('projects/:id/status') @Can('projects', 'view')
  status(@Param('id') id: string, @Body() dto: StatusDto, @CurrentUser() u: AuthUser) { return this.svc.setStatus(id, dto.status, dto.force, u); }

  @Post('projects/:id/members') @Can('projects', 'view')
  addMember(@Param('id') id: string, @Body() dto: MemberDto, @CurrentUser() u: AuthUser) { return this.svc.addMember(id, dto.user_id, u); }

  @Post('projects/:id/members/:userId/remove') @Can('projects', 'view')
  removeMember(@Param('id') id: string, @Param('userId') userId: string, @CurrentUser() u: AuthUser) { return this.svc.removeMember(id, userId, u); }

  // Views over the project's tasks: list, Kanban board, calendar, Gantt
  @Get('projects/:id/tasks') @Can('tasks', 'view')
  async tasksOf(@Param('id') id: string, @CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { await this.svc.requireProject(u, id); return { data: await this.tasks.list(u, { page_size: '500', ...q, project_id: id }) }; }

  @Get('projects/:id/board') @Can('tasks', 'view')
  async board(@Param('id') id: string, @CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { await this.svc.requireProject(u, id); return this.tasks.board(u, { ...q, project_id: id, include_subtasks: 'true' }); }

  @Get('projects/:id/gantt') @Can('tasks', 'view')
  async gantt(@Param('id') id: string, @CurrentUser() u: AuthUser) { await this.svc.requireProject(u, id); return this.tasks.gantt(id, u); }

  @Get('projects/:id/activity') @Can('projects', 'view')
  async activity(@Param('id') id: string, @CurrentUser() u: AuthUser) { return { data: await this.svc.activity(id, u) }; }

  @Post('projects/:id/milestones') @Can('projects', 'view')
  addMilestone(@Param('id') id: string, @Body() dto: MilestoneDto, @CurrentUser() u: AuthUser) { return this.svc.addMilestone(id, dto, u); }

  @Patch('projects/:id/milestones/:milestoneId') @Can('projects', 'view')
  milestone(@Param('id') id: string, @Param('milestoneId') mid: string, @Body() dto: MilestonePatchDto, @CurrentUser() u: AuthUser) { return this.svc.setMilestone(id, mid, dto, u); }

  @Get('projects/:id/discussion') @Can('projects', 'view')
  async discussion(@Param('id') id: string, @CurrentUser() u: AuthUser) { return { data: await this.svc.discussion(id, u) }; }

  @Post('projects/:id/discussion') @Can('projects', 'view')
  comment(@Param('id') id: string, @Body() dto: CommentDto, @CurrentUser() u: AuthUser) { return this.svc.comment(id, dto.body, dto.parent_id, u, dto.mentions); }

  @Get('projects/:id/issues') @Can('projects', 'view')
  async issues(@Param('id') id: string, @CurrentUser() u: AuthUser, @Query('status') status?: string) { return { data: await this.svc.listIssues(id, u, status) }; }

  @Post('projects/:id/issues') @Can('projects', 'view')
  issue(@Param('id') id: string, @Body() dto: IssueDto, @CurrentUser() u: AuthUser) { return this.svc.createIssue(id, dto, u); }

  @Patch('projects/:id/issues/:issueId') @Can('projects', 'view')
  updateIssue(@Param('id') id: string, @Param('issueId') issueId: string, @Body() dto: IssuePatchDto, @CurrentUser() u: AuthUser) { return this.svc.updateIssue(id, issueId, dto, u); }

  @Get('issues') @Can('projects', 'view')
  async allIssues(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return { data: await this.svc.allIssues(u, status) }; }

  @Post('projects/:id/save-as-template') @Can('projects', 'manage')
  saveTemplate(@Param('id') id: string, @Body() dto: FromProjectDto, @CurrentUser() u: AuthUser) { return this.svc.templateFromProject(id, dto.name, u); }

  // Reusable project templates
  @Get('project-templates') @Can('projects', 'view')
  async templates() { return { data: await this.db.rows(`SELECT id, name, description, jsonb_array_length(structure->'tasks') AS tasks, jsonb_array_length(structure->'milestones') AS milestones, structure, created_at FROM project_templates ORDER BY name`) }; }

  @Get('project-templates/:id') @Can('projects', 'view')
  template(@Param('id') id: string) { return this.db.one(`SELECT * FROM project_templates WHERE id = $1`, [id]); }

  @Post('project-templates') @Can('projects', 'manage')
  createTemplate(@Body() dto: TemplateDto, @CurrentUser() u: AuthUser) { return this.svc.createTemplate(dto, u); }
}
