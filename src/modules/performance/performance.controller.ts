import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PerformanceService } from './performance.service';

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/, 'Use YYYY-MM or YYYY-Qn');
const target = z.object({ kpi_key: z.string(), period, target_value: z.number().min(0), user_id: z.string().uuid().optional(), department_id: z.string().uuid().optional() });
class TargetsDto extends createZodDto(z.object({ targets: z.array(target).min(1).max(500) })) {}
class ActualDto extends createZodDto(z.object({ kpi_key: z.string(), user_id: z.string().uuid(), period, value: z.number(), note: z.string().max(500).optional() })) {}
class KpiDto extends createZodDto(z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/), name: z.string().min(2).max(80), description: z.string().max(500).optional(), unit: z.enum(['count', 'kobo', 'percent', 'minutes', 'hours', 'score']).optional(),
  direction: z.enum(['higher_better', 'lower_better']).optional(), kind: z.enum(['cumulative', 'rate', 'snapshot']).optional(), provider: z.string().nullable().optional(),
  green_pct: z.number().int().min(1).max(500).optional(), amber_pct: z.number().int().min(1).max(500).optional(),
})) {}
class KpiPatchDto extends createZodDto(z.object({ name: z.string().min(2).max(80), description: z.string().max(500), green_pct: z.number().int().min(1).max(500), amber_pct: z.number().int().min(1).max(500), active: z.boolean() }).partial()) {}
class AssignDto extends createZodDto(z.object({ role_key: z.string().min(1), weight: z.number().int().min(1).max(10).optional(), default_target: z.number().min(0).nullable().optional() })) {}
class RunDto extends createZodDto(z.object({ force: z.boolean().default(false) })) {}
class AckDto extends createZodDto(z.object({ note: z.string().max(1000).optional() })) {}

@ApiTags('Performance') @ApiBearerAuth() @Controller()
export class PerformanceController {
  constructor(private svc: PerformanceService) {}

  // KPI library (PRF-01)
  @Get('performance/library') @Can('performance', 'view', 'manage')
  async library() { return { data: await this.svc.library() }; }

  @Get('performance/providers') @Can('performance', 'manage')
  providers() { return { data: this.svc.providers() }; }

  @Post('performance/kpis') @Can('performance', 'manage')
  createKpi(@Body() dto: KpiDto, @CurrentUser() u: AuthUser) { return this.svc.createKpi(dto, u); }

  @Patch('performance/kpis/:id') @Can('performance', 'manage')
  updateKpi(@Param('id') id: string, @Body() dto: KpiPatchDto) { return this.svc.updateKpi(id, dto); }

  @Put('performance/kpis/:id/assignments') @Can('performance', 'manage')
  assign(@Param('id') id: string, @Body() dto: AssignDto) { return this.svc.assign(id, dto); }

  @Delete('performance/kpis/:id/assignments/:roleKey') @Can('performance', 'manage')
  unassign(@Param('id') id: string, @Param('roleKey') roleKey: string) { return this.svc.unassign(id, roleKey); }

  // Targets per period and manual actuals
  @Put('performance/targets') @Can('performance', 'set_targets')
  setTargets(@Body() dto: TargetsDto, @CurrentUser() u: AuthUser) { return this.svc.setTargets(dto.targets, u).then((data) => ({ data })); }

  @Get('performance/targets') @Can('performance', 'view')
  async targets(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.listTargets(u, q) }; }

  @Post('performance/actuals') @Can('performance', 'enter_actuals')
  actual(@Body() dto: ActualDto, @CurrentUser() u: AuthUser) { return this.svc.enterActual(dto, u); }

  // Scorecards with traffic lights (PRF-02)
  @Get('performance/scorecard') @Can('performance', 'view')
  scorecard(@CurrentUser() u: AuthUser, @Query('user_id') userId?: string, @Query('period') p?: string) { return this.svc.scorecard(u, userId ?? u.id, p); }

  @Get('performance/department-scorecard') @Can('performance', 'view')
  department(@CurrentUser() u: AuthUser, @Query('department_id') deptId: string, @Query('period') p?: string) { return this.svc.departmentScorecard(u, deptId ?? u.departmentId ?? '', p); }

  @Get('performance/overview') @Can('performance', 'view')
  overview(@CurrentUser() u: AuthUser, @Query('period') p?: string) { return this.svc.overview(u, p); }

  // Alerts to line managers (PRF-04)
  @Get('performance/alerts') @Can('performance', 'view')
  async alerts(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return { data: await this.svc.listAlerts(u, status) }; }

  @Post('performance/alerts/run') @Can('performance', 'manage')
  run(@Body() dto: RunDto) { return this.svc.runAlerts(dto.force); }

  @Post('performance/alerts/:id/acknowledge') @Can('performance', 'view')
  ack(@Param('id') id: string, @Body() dto: AckDto, @CurrentUser() u: AuthUser) { return this.svc.acknowledge(id, dto.note, u); }

  // Sales targets per officer and team, actual against target (CRM-08)
  @Get('crm/targets') @Can('crm', 'view')
  salesTargets(@CurrentUser() u: AuthUser, @Query('period') p?: string) { return this.svc.salesTargets(u, p); }
}
