import { Body, Controller, Get, ParseUUIDPipe, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { BudgetsService } from './budgets.service';
import { CollectionsService, OUTCOMES } from './collections.service';

const fy = z.number().int().min(2000).max(2100).optional();
class SetBudgetDto extends createZodDto(z.object({ fy, department_id: z.string().uuid(), category: z.string().trim().min(2).max(60), amount_kobo: z.number().int().min(0), reason: z.string().max(500).optional() })) {}
class ChangeEditDto extends createZodDto(z.object({ requested_kobo: z.number().int().min(0).optional(), reason: z.string().trim().min(5).max(500).optional() })) {}
class ChangeRequestDto extends createZodDto(z.object({ fy, department_id: z.string().uuid(), category: z.string().trim().min(2).max(60), requested_kobo: z.number().int().min(0), reason: z.string().trim().min(5, 'Say why the budget should change') })) {}
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
class FollowupDto extends createZodDto(z.object({
  installment_id: z.string().uuid(), outcome: z.enum(OUTCOMES), note: z.string().trim().min(2, 'Write a short note').max(2000), promised_date: date.optional(),
})) {}
class RemindDto extends createZodDto(z.object({ installment_id: z.string().uuid() })) {}

@ApiTags('Finance: budgets') @ApiBearerAuth() @Controller('finance/budgets')
export class BudgetsController {
  constructor(private svc: BudgetsService) {}

  /** Budget lines for a financial year (named by the year it ends in) against actual spend, with over-budget flags. */
  @Get() @Can('budgets', 'view')
  list(@CurrentUser() u: AuthUser, @Query('fy') fy?: string) { return this.svc.list(u, fy ? Number(fy) : undefined); }

  @Get('changes') @Can('budgets', 'view')
  changes(@CurrentUser() u: AuthUser, @Query('fy') fy?: string) { return this.svc.changes(u, fy ? Number(fy) : undefined); }

  /** An executive sets a line. It takes effect when the accountant approves it. */
  @Put() @Can('budgets', 'set')
  set(@Body() dto: SetBudgetDto, @CurrentUser() u: AuthUser) { return this.svc.set(dto, u); }

  /** Edit a change that is waiting or was returned; approval starts again on the new figure. */
  @Patch('changes/:id') @Can('budgets', 'view')
  editChange(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeEditDto, @CurrentUser() u: AuthUser) { return this.svc.editChange(id, dto, u); }

  /** Everyone else asks for a change; the accountant approves through the approvals engine. */
  @Post('changes') @Can('budgets', 'request')
  request(@Body() dto: ChangeRequestDto, @CurrentUser() u: AuthUser) { return this.svc.requestChange(dto, u); }
}

@ApiTags('Finance: collections') @ApiBearerAuth() @Controller('finance/collections')
export class CollectionsController {
  constructor(private svc: CollectionsService) {}

  /** Overdue installments with follow-up history, escalation stage, task, and the 48-hour follow-up metric. */
  @Get() @Can('collections', 'view')
  overdue(@CurrentUser() u: AuthUser, @Query('as_of') asOf?: string) { return this.svc.overdue(u, asOf); }

  @Get('installments/:id/history') @Can('collections', 'view')
  history(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.history(u, id); }

  @Post('followups') @Can('collections', 'log')
  log(@Body() dto: FollowupDto, @CurrentUser() u: AuthUser) { return this.svc.logFollowup(dto, u); }

  /** Queues a reminder to the client through the Tri-Pay outbox and by SMS or email, and logs it. */
  @Post('remind') @Can('collections', 'remind')
  remind(@Body() dto: RemindDto, @CurrentUser() u: AuthUser) { return this.svc.remind(dto.installment_id, u); }
}
