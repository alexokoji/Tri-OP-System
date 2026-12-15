import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { LoansService } from './loans.service';

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
class SettingsDto extends createZodDto(z.object({
  salary_multiple: z.number().min(0.5).max(36), max_months: z.number().int().min(1).max(60), max_deduction_pct: z.number().min(1).max(100), min_service_months: z.number().int().min(0).max(120),
  one_at_a_time: z.boolean(), processing_days: z.number().int().min(0).max(60), overdue_grace_days: z.number().int().min(0).max(60),
}).partial().refine((o) => Object.keys(o).length > 0, 'Nothing to update')) {}
class ApplyDto extends createZodDto(z.object({ amount_kobo: z.number().int().positive().max(1e13), months: z.number().int().min(1).max(60), reason: z.string().trim().min(5).max(1000), supporting_info: z.string().trim().max(2000).optional() })) {}
class ResubmitDto extends createZodDto(z.object({ amount_kobo: z.number().int().positive().max(1e13), months: z.number().int().min(1).max(60), reason: z.string().trim().min(5).max(1000), supporting_info: z.string().trim().max(2000) }).partial()) {}
class TermsDto extends createZodDto(z.object({ mode: z.enum(['percent', 'fixed']), value: z.number().positive().max(1e13), first_deduction_month: month.optional() })) {}
class DisburseDto extends createZodDto(z.object({ method: z.enum(['transfer', 'cash', 'other']), reference: z.string().trim().max(120).optional(), disbursed_on: date.optional() })) {}
class PaymentDto extends createZodDto(z.object({ amount_kobo: z.number().int().positive().max(1e13), method: z.enum(['cash', 'transfer', 'other']), paid_on: date.optional(), reference: z.string().trim().max(120).optional(), note: z.string().trim().max(500).optional() })) {}

/** Staff loans. Everyone can apply for themselves; HR, Finance and Management work the loan through its steps. */
@ApiTags('HR') @ApiBearerAuth() @Controller('hr/loans')
export class LoansController {
  constructor(private loans: LoansService, private policy: PolicyService) {}

  /** The limits and the processing notice. */
  @Get('settings') @Can('leave', 'apply')
  settings() { return this.loans.settings(); }

  @Put('settings') @Can('leave', 'apply')
  setSettings(@Body() dto: SettingsDto, @CurrentUser() u: AuthUser) {
    if (!this.policy.can(u, 'admin', 'manage_settings')) throw new ForbiddenException('Only an administrator can change the loan limits');
    return this.loans.setSettings(dto, u);
  }

  /** What the signed-in employee may borrow, shown before they apply. */
  @Get('eligibility') @Can('leave', 'apply')
  eligibility(@CurrentUser() u: AuthUser) { return this.loans.myEligibility(u); }

  @Get() @Can('leave', 'apply')
  async list(@Query() q: Record<string, string>, @CurrentUser() u: AuthUser) { return { data: await this.loans.list(u, q) }; }

  @Post() @Can('leave', 'apply')
  apply(@Body() dto: ApplyDto, @CurrentUser() u: AuthUser) { return this.loans.apply(u, dto); }

  @Get(':id') @Can('leave', 'apply')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.loans.get(id, u); }

  @Post(':id/resubmit') @Can('leave', 'apply')
  resubmit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResubmitDto, @CurrentUser() u: AuthUser) { return this.loans.resubmit(id, u, dto); }

  @Post(':id/cancel') @Can('leave', 'apply')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.loans.cancel(id, u); }

  /** HR sets the repayment: a percentage of salary or a fixed monthly amount. */
  @Put(':id/terms') @Can('hr', 'edit')
  terms(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TermsDto, @CurrentUser() u: AuthUser) { return this.loans.setTerms(id, dto, u); }

  @Post(':id/confirm') @Can('finance', 'confirm')
  confirm(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.loans.confirm(id, u); }

  @Post(':id/disburse') @Can('finance', 'confirm')
  disburse(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DisburseDto, @CurrentUser() u: AuthUser) { return this.loans.disburse(id, dto, u); }

  @Post(':id/acknowledge') @Can('leave', 'apply')
  acknowledge(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.loans.acknowledge(id, u); }

  /** Finance records a repayment made outside payroll. */
  @Post(':id/payments') @Can('finance', 'confirm')
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PaymentDto, @CurrentUser() u: AuthUser) { return this.loans.recordPayment(id, dto, u); }
}
