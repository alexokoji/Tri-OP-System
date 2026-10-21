import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ProjectsService } from './projects.service';
import { RecurringService } from './recurring.service';
import { TimeService } from './time.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const recurrence = z.object({
  freq: z.enum(['daily', 'weekly', 'monthly']), interval: z.number().int().min(1).max(52).optional(), weekdays: z.array(z.number().int().min(0).max(6)).optional(),
  day_of_month: z.union([z.number().int().min(1).max(31), z.literal('last')]).optional(), time: z.string().regex(/^\d{2}:\d{2}$/).optional(), starts_on: date.optional(),
});
class RecurringDto extends createZodDto(z.object({
  title: z.string().min(2).max(300), description: z.string().max(5000).optional(), assignee_id: z.string().uuid().optional(), project_id: z.string().uuid().optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), recurrence, due_after_hours: z.number().int().min(1).max(720).optional(), checklist: z.array(z.string().min(1)).max(30).optional(),
  task_id: z.string().uuid().optional(),
})) {}
class RecurringPatchDto extends createZodDto(z.object({ active: z.boolean(), title: z.string().min(2), assignee_id: z.string().uuid(), recurrence, due_after_hours: z.number().int().min(1).max(720) }).partial()) {}
class ZohoDto extends createZodDto(z.object({ tasks_csv: z.string().min(10), comments_csv: z.string().optional(), dry_run: z.boolean().default(false) })) {}
class TimeLogDto extends createZodDto(z.object({ task_id: z.string().uuid().optional(), project_id: z.string().uuid().optional(), work_date: date.optional(), minutes: z.number().int().min(1).max(1440), note: z.string().max(500).optional() })) {}
class TimeEditDto extends createZodDto(z.object({ minutes: z.number().int().min(1).max(1440), note: z.string().max(500) }).partial()) {}
class TimerDto extends createZodDto(z.object({ task_id: z.string().uuid().optional(), project_id: z.string().uuid().optional(), note: z.string().max(500).optional() })) {}
class SubmitDto extends createZodDto(z.object({ week: date.optional() })) {}

@ApiTags('Operations') @ApiBearerAuth() @Controller()
export class OpsController {
  constructor(private recurring: RecurringService, private projects: ProjectsService, private time: TimeService) {}

  // Recurring tasks and checklists (OPS-05)
  @Post('ops/recurring') @Can('tasks', 'create')
  createRecurring(@Body() dto: RecurringDto, @CurrentUser() u: AuthUser) { return this.recurring.create(dto, u); }

  @Get('ops/recurring') @Can('tasks', 'view')
  async recurringList(@CurrentUser() u: AuthUser) { return { data: await this.recurring.list(u) }; }

  @Patch('ops/recurring/:id') @Can('tasks', 'edit')
  updateRecurring(@Param('id') id: string, @Body() dto: RecurringPatchDto, @CurrentUser() u: AuthUser) { return this.recurring.update(id, dto, u); }

  @Delete('ops/recurring/:id') @Can('tasks', 'edit')
  deleteRecurring(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.recurring.remove(id, u); }

  // Reports (OPS-09)
  @Get('ops/reports/projects') @Can('projects', 'report')
  async projectStatus(@CurrentUser() u: AuthUser) { return { data: await this.projects.statusReport(u) }; }

  @Get('ops/reports/delivery') @Can('projects', 'report')
  delivery(@CurrentUser() u: AuthUser, @Query('from') from = `${today().slice(0, 7)}-01`, @Query('to') to = today()) { return this.projects.deliveryReport(u, from, to); }

  // Migration from Zoho Projects (OPS-12)
  @Post('ops/import/zoho') @Can('projects', 'manage')
  importZoho(@Body() dto: ZohoDto, @CurrentUser() u: AuthUser) { return this.projects.importZoho(dto, u); }

  // Time tracking (OPS-07) and workload (OPS-08)
  @Post('time/entries') @Can('time', 'log')
  log(@Body() dto: TimeLogDto, @CurrentUser() u: AuthUser) { return this.time.log(u, dto); }

  @Get('time/entries') @Can('time', 'view')
  async entries(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.time.entries(u, q) }; }

  @Patch('time/entries/:id') @Can('time', 'log')
  editEntry(@Param('id') id: string, @Body() dto: TimeEditDto, @CurrentUser() u: AuthUser) { return this.time.edit(u, id, dto); }

  @Delete('time/entries/:id') @Can('time', 'log')
  deleteEntry(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.time.remove(u, id); }

  @Get('time/timer') @Can('time', 'log')
  timer(@CurrentUser() u: AuthUser) { return this.time.runningTimer(u); }

  @Post('time/timer/start') @Can('time', 'log')
  start(@Body() dto: TimerDto, @CurrentUser() u: AuthUser) { return this.time.startTimer(u, dto); }

  @Post('time/timer/stop') @Can('time', 'log')
  stop(@CurrentUser() u: AuthUser) { return this.time.stopTimer(u); }

  @Get('time/timesheet') @Can('time', 'log')
  timesheet(@CurrentUser() u: AuthUser, @Query('week') week = today(), @Query('user_id') userId?: string) { return this.time.timesheet(u, userId ?? u.id, week); }

  @Get('time/timesheets') @Can('time', 'log')
  async timesheets(@CurrentUser() u: AuthUser) { return { data: await this.time.timesheets(u) }; }

  @Post('time/timesheet/submit') @Can('time', 'log')
  submit(@Body() dto: SubmitDto, @CurrentUser() u: AuthUser) { return this.time.submit(u, dto.week ?? today()); }

  @Get('ops/workload') @Can('time', 'view')
  workload(@CurrentUser() u: AuthUser, @Query('from') from = today(), @Query('to') to = new Date(Date.now() + 13 * 864e5).toISOString().slice(0, 10)) { return this.time.workload(u, from, to); }
}
