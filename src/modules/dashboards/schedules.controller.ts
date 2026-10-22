import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { SchedulesService } from './schedules.service';

const base = z.object({
  name: z.string().trim().min(3).max(120), report_key: z.string().min(3).max(60),
  frequency: z.enum(['daily', 'weekdays', 'weekly', 'monthly']), send_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'),
  weekday: z.number().int().min(0).max(6).nullable().optional(), day_of_month: z.number().int().min(1).max(28).nullable().optional(),
  recipient_user_ids: z.array(z.string().uuid()).max(50).default([]), recipient_emails: z.array(z.string().max(160)).max(20).default([]),
  active: z.boolean().optional(),
});
class ScheduleDto extends createZodDto(base) {}
class SchedulePatchDto extends createZodDto(base.partial()) {}
class PreviewDto extends createZodDto(z.object({ report_key: z.string() })) {}

/** DSH-05: scheduled reports by email. */
@ApiTags('Dashboards') @ApiBearerAuth() @Controller('scheduled-reports')
export class SchedulesController {
  constructor(private svc: SchedulesService) {}

  @Get('kinds') @Can('scheduled_reports', 'view')
  kinds() { return { data: this.svc.kinds() }; }

  @Get() @Can('scheduled_reports', 'view')
  async list() { return { data: await this.svc.list() }; }

  @Post() @Can('scheduled_reports', 'manage')
  create(@Body() dto: ScheduleDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto as any, u); }

  @Post('preview') @Can('scheduled_reports', 'view') @HttpCode(200)
  preview(@Body() dto: PreviewDto) { return this.svc.preview(dto.report_key); }

  @Patch(':id') @Can('scheduled_reports', 'manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SchedulePatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto as any, u); }

  @Delete(':id') @Can('scheduled_reports', 'manage')
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(id); }

  /** Sends the report now, in addition to its schedule. The emails leave through the messaging queue within a minute. */
  @Post(':id/run') @Can('scheduled_reports', 'manage') @HttpCode(200)
  run(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.run(id, 'manual', u.id); }

  @Get(':id/runs') @Can('scheduled_reports', 'view')
  async runs(@Param('id', ParseUUIDPipe) id: string) { return { data: await this.svc.runs(id) }; }
}
