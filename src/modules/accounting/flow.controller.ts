import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { BankRulesService } from './bank-rules.service';
import { PayRunsService } from './pay-runs.service';
import { ReconUndoService } from './recon-undo.service';
import { RecurringEntriesService } from './recurring.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-07-31');
const kobo = z.number().int().min(0);
const ruleShape = {
  name: z.string().min(2).max(120), bank_account_id: z.string().uuid().nullable().optional(), direction: z.enum(['in', 'out', 'any']).optional(), match_type: z.enum(['contains', 'starts_with', 'equals']).optional(),
  match_text: z.string().min(1).max(200), min_kobo: kobo.nullable().optional(), max_kobo: kobo.nullable().optional(), action: z.enum(['entry', 'transfer']).optional(), account_code: z.string().min(1).max(20),
  memo: z.string().max(200).nullable().optional(), auto_apply: z.boolean().optional(), active: z.boolean().optional(), priority: z.number().int().min(1).max(10000).optional(),
};
class RuleDto extends createZodDto(z.object(ruleShape)) {}
class RulePatchDto extends createZodDto(z.object(ruleShape).partial()) {}
class RunRulesDto extends createZodDto(z.object({ bank_account_id: z.string().uuid().optional() })) {}
class PayRunDto extends createZodDto(z.object({ bank_account_id: z.string().uuid(), bill_ids: z.array(z.string().uuid()).min(1).max(200), pay_date: date.optional(), note: z.string().max(300).optional() })) {}
class PaidDto extends createZodDto(z.object({ paid_on: date.optional(), reference: z.string().max(120).optional() })) {}
const jline = z.object({ account_code: z.string(), debit_kobo: kobo.optional(), credit_kobo: kobo.optional(), memo: z.string().max(200).optional(), estate_id: z.string().uuid().optional(), department_id: z.string().uuid().optional() });
class RecurringDto extends createZodDto(z.object({
  kind: z.enum(['journal', 'bill']), name: z.string().min(2).max(120), frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']), start_date: date, end_date: date.nullable().optional(),
  payload: z.union([
    z.object({ memo: z.string().min(2).max(300), lines: z.array(jline).min(2) }),
    z.object({ vendor_id: z.string().uuid(), description: z.string().min(2).max(300), vat_applies: z.boolean(), department_id: z.string().uuid().nullable().optional(),
      lines: z.array(z.object({ description: z.string().min(1), quantity: z.number().positive(), unit_cost_kobo: kobo, expense_account_code: z.string().optional(), tax_code: z.string().optional() })).min(1) }),
  ]),
})) {}
class ActiveDto extends createZodDto(z.object({ active: z.boolean() })) {}
class UndoDto extends createZodDto(z.object({ reason: z.string().min(5).max(500) })) {}

/** The QuickBooks-style flow: bank rules, pay runs, recurring entries and the undo of a reconciliation sign-off. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting')
export class AccountingFlowController {
  constructor(private rules: BankRulesService, private runs: PayRunsService, private recurring: RecurringEntriesService, private undo: ReconUndoService) {}

  // ───────── Bank rules ─────────
  @Get('bank-rules') @Can('accounting', 'view')
  async listRules() { return { data: await this.rules.list() }; }
  @Post('bank-rules') @Can('accounting', 'post')
  createRule(@Body() dto: RuleDto, @CurrentUser() u: AuthUser) { return this.rules.create(dto as any, u); }
  @Post('bank-rules/run') @Can('accounting', 'post')
  runRules(@Body() dto: RunRulesDto, @CurrentUser() u: AuthUser) { return this.rules.run(u, dto.bank_account_id); }
  @Patch('bank-rules/:id') @Can('accounting', 'post')
  updateRule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RulePatchDto) { return this.rules.update(id, dto as any); }
  @Delete('bank-rules/:id') @Can('accounting', 'post')
  deleteRule(@Param('id', ParseUUIDPipe) id: string) { return this.rules.remove(id); }
  @Post('bank-transactions/:id/apply-rule') @Can('accounting', 'post')
  applyRule(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.rules.applyToLine(id, u); }

  // ───────── Pay runs ─────────
  @Get('pay-runs/bills') @Can('accounting', 'view')
  async payableBills() { return { data: await this.runs.payableBills() }; }
  @Get('pay-runs') @Can('accounting', 'view')
  async listRuns() { return { data: await this.runs.list() }; }
  @Post('pay-runs') @Can('accounting', 'post')
  createRun(@Body() dto: PayRunDto, @CurrentUser() u: AuthUser) { return this.runs.create(dto, u); }
  @Get('pay-runs/:id') @Can('accounting', 'view')
  getRun(@Param('id', ParseUUIDPipe) id: string) { return this.runs.get(id); }
  @Get('pay-runs/:id/file') @Can('accounting', 'view')
  async runFile(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: any) {
    const f = await this.runs.bankFile(id); const buf = Buffer.from('﻿' + f.csv, 'utf8');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Length': String(buf.length), 'Content-Disposition': `attachment; filename="${f.name}"` });
    return new StreamableFile(buf);
  }
  @Post('pay-runs/:id/mark-paid') @Can('accounting', 'post')
  markRunPaid(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PaidDto, @CurrentUser() u: AuthUser) { return this.runs.markPaid(id, dto, u); }
  @Post('pay-runs/:id/cancel') @Can('accounting', 'post')
  cancelRun(@Param('id', ParseUUIDPipe) id: string) { return this.runs.cancel(id); }

  // ───────── Recurring ─────────
  @Get('recurring') @Can('accounting', 'view')
  async listRecurring() { return { data: await this.recurring.list() }; }
  @Post('recurring') @Can('accounting', 'post')
  createRecurring(@Body() dto: RecurringDto, @CurrentUser() u: AuthUser) { return this.recurring.create(dto as any, u); }
  @Post('recurring/run-due') @Can('accounting', 'post')
  runDue(@CurrentUser() u: AuthUser) { return this.recurring.runDue(undefined, u); }
  @Post('recurring/:id/run') @Can('accounting', 'post')
  runRecurringNow(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.recurring.runNow(id, u); }
  @Patch('recurring/:id/active') @Can('accounting', 'post')
  setRecurringActive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ActiveDto) { return this.recurring.setActive(id, dto.active); }
  @Delete('recurring/:id') @Can('accounting', 'post')
  deleteRecurring(@Param('id', ParseUUIDPipe) id: string) { return this.recurring.remove(id); }

  // ───────── Undo a reconciliation sign-off ─────────
  @Post('bank-reconciliations/:id/undo') @Can('accounting', 'post')
  requestUndo(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UndoDto, @CurrentUser() u: AuthUser) { return this.undo.request(id, dto.reason, u); }
  @Get('bank-reconciliations/undo-requests') @Can('accounting', 'view')
  async undoRequests() { return { data: await this.undo.list() }; }
}
