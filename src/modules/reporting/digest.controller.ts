import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { DigestService } from './digest.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
class WeekDto extends createZodDto(z.object({ week: date.optional() })) {}
class SettingsDto extends createZodDto(z.object({
  enabled: z.boolean(), send_day: z.number().int().min(1).max(7), send_hour: z.number().int().min(0).max(23), recipient_ids: z.array(z.string().uuid()).max(50),
}).partial()) {}

/** The executive weekly digest (RPT-04). Executives, the Operations Director, HR and the auditor read it; executives and the Operations Director run it. */
@ApiTags('Reports') @ApiBearerAuth() @Controller('reports/digest')
export class DigestController {
  constructor(private svc: DigestService) {}

  @Get() @Can('digest', 'view')
  get(@CurrentUser() u: AuthUser, @Query('week') week?: string) { return this.svc.get(week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : undefined, u); }

  @Get('weeks') @Can('digest', 'view')
  async weeks() { return { data: await this.svc.weeks() }; }

  @Post('regenerate') @Can('digest', 'manage')
  regenerate(@Body() dto: WeekDto, @CurrentUser() u: AuthUser) { return this.svc.regenerate(dto.week, u); }

  @Post('send') @Can('digest', 'manage')
  send(@Body() dto: WeekDto, @CurrentUser() u: AuthUser) { return this.svc.send(dto.week, u); }

  @Get('settings') @Can('digest', 'view')
  settings() { return this.svc.getSettings(); }

  @Put('settings') @Can('digest', 'manage')
  setSettings(@Body() dto: SettingsDto, @CurrentUser() u: AuthUser) { return this.svc.setSettings(dto, u); }
}
