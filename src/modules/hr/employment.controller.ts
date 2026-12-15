import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { EmploymentService } from './employment.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
class BenefitDto extends createZodDto(z.object({ status: z.enum(['probationary', 'confirmed', 'intern']), benefit: z.string().min(1).max(40), allowed: z.boolean() })) {}
class ProbationSettingsDto extends createZodDto(z.object({ probation_months: z.number().int().min(1).max(24), probation_alert_days: z.number().int().min(1).max(120) }).partial().refine((o) => Object.keys(o).length > 0, 'Nothing to update')) {}
class AppraisalDto extends createZodDto(z.object({
  recommendation: z.enum(['confirm', 'extend', 'not_confirm']), summary: z.string().trim().min(10).max(3000), rating: z.number().int().min(1).max(5).optional(),
  review_date: date.optional(), extend_to: date.optional(),
})) {}
class ConfirmDto extends createZodDto(z.object({ effective_date: date.optional() })) {}
class StatusDto extends createZodDto(z.object({ status: z.enum(['probationary', 'confirmed', 'intern']), reason: z.string().trim().min(5).max(500) })) {}

/** Employment status (Probationary, Confirmed, Intern), probation and the benefits each status may use. */
@ApiTags('HR') @ApiBearerAuth() @Controller('hr')
export class EmploymentController {
  constructor(private employment: EmploymentService, private policy: PolicyService) {}

  private canConfigure(u: AuthUser) { return this.policy.can(u, 'hr', 'manage_leave') || this.policy.can(u, 'admin', 'manage_settings'); }

  /** What each status may use, and the probation period. Anyone who runs HR or the admin console can read it. */
  @Get('policy') @Can('leave', 'apply')
  async getPolicy() { return this.employment.policy(); }

  @Put('policy/benefits') @Can('leave', 'apply')
  setBenefit(@Body() dto: BenefitDto, @CurrentUser() u: AuthUser) {
    if (!this.policy.can(u, 'admin', 'manage_settings')) throw new ForbiddenException('Only an administrator can change what each status may use');
    return this.employment.setBenefit(dto.status, dto.benefit, dto.allowed, u);
  }

  @Put('policy/probation') @Can('leave', 'apply')
  async setProbation(@Body() dto: ProbationSettingsDto, @CurrentUser() u: AuthUser) {
    if (!this.canConfigure(u)) throw new ForbiddenException('Only HR or an administrator can change the probation period');
    await this.employment.setSettings(dto, u);
    return this.employment.policy();
  }

  /** Staff on probation and interns, with days left and any appraisal in progress. */
  @Get('probation') @Can('hr', 'edit')
  async probation() { return { data: await this.employment.probationList() }; }

  @Get('employees/:id/probation') @Can('hr', 'edit')
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.employment.detail(id); }

  @Post('employees/:id/probation/appraisal') @Can('hr', 'edit')
  appraisal(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppraisalDto, @CurrentUser() u: AuthUser) { return this.employment.recordAppraisal(id, dto, u); }

  /** After the appraisal and the confirmation approval: HR confirms the employee. */
  @Post('employees/:id/probation/confirm') @Can('hr', 'edit')
  confirm(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ConfirmDto, @CurrentUser() u: AuthUser) { return this.employment.confirm(id, dto.effective_date, u); }

  /** Corrections: back to probation, or marked as an intern. Confirmation itself goes through the appraisal and approval. */
  @Post('employees/:id/status') @Can('hr', 'edit')
  status(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto, @CurrentUser() u: AuthUser) { return this.employment.changeStatus(id, dto.status, dto.reason, u); }
}
