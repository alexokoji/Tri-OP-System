import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { AuthUser } from '../../platform/auth/auth.types';
import { today } from '../../common/util';
import { AccountingFoundationService } from './foundation.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-31');
const TYPE = z.enum(['asset', 'liability', 'equity', 'income', 'expense']);
const KIND = z.enum(['operations', 'sub_operations', 'development', 'savings', 'investments', 'investment', 'income', 'expense']);
class AccountDto extends createZodDto(z.object({
  code: z.string().regex(/^\d{4}$/, 'An account code is four digits').optional(), name: z.string().min(2), type: TYPE.optional(), kind: KIND.optional(), category: z.string().max(60).nullish(), sub_type: z.string().min(2).max(40).optional(), parent_code: z.string().optional(),
  is_control: z.boolean().optional(), bank_group: z.enum(['operations', 'sub_operations', 'development', 'savings', 'investments']).nullish(), description: z.string().max(300).optional(), default_tax_code_id: z.string().uuid().nullish(),
})) {}
class AccountPatchDto extends createZodDto(z.object({
  name: z.string().min(2).optional(), sub_type: z.string().min(2).max(40).optional(), parent_code: z.string().nullable().optional(), is_control: z.boolean().optional(),
  bank_group: z.enum(['operations', 'sub_operations', 'development', 'savings', 'investments']).nullable().optional(), category: z.string().max(60).nullable().optional(), description: z.string().max(300).nullable().optional(), active: z.boolean().optional(), default_tax_code_id: z.string().uuid().nullable().optional(),
})) {}
class OpeningDto extends createZodDto(z.object({
  as_at: date, lines: z.array(z.object({ account_code: z.string(), debit_kobo: z.number().int().min(0).optional(), credit_kobo: z.number().int().min(0).optional() })).min(1),
})) {}

/** The accounting foundation: cards, account ledger, opening balances and the three statements in the specified layout. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting')
export class AccountingFoundationController {
  constructor(private f: AccountingFoundationService) {}

  @Get('summary') @Can('accounting', 'view')
  summary(@Query('fy') fy?: string) { return this.f.summary(fy ? Number(fy) : undefined); }

  @Get('years') @Can('accounting', 'view')
  async years() { return { data: await this.f.years() }; }

  @Post('accounts') @Can('accounting', 'create')
  createAccount(@Body() dto: AccountDto) { return this.f.createAccount(dto as any); }

  /** The sub-type names added so far, by kind of account. */
  @Get('accounts/sub-types') @Can('accounting', 'view')
  async subTypes() { return { data: await this.f.subTypes() }; }

  @Patch('accounts/:code') @Can('accounting', 'create')
  updateAccount(@Param('code') code: string, @Body() dto: AccountPatchDto) { return this.f.updateAccount(code, dto as any); }

  /** The chart with each account's balance for the year (profit and loss accounts start at zero each financial year). */
  @Get('chart') @Can('accounting', 'view')
  async chart(@Query('as_of') asOf = today()) {
    const rows = await this.f.balances(asOf); const codeOf = new Map(rows.map((r) => [r.id, r.code]));
    return { as_of: asOf, data: rows.map((r) => ({ code: r.code, name: r.name, type: r.type, sub_type: r.sub_type, is_control: r.is_control, bank_group: r.bank_group, category: r.category ?? null, kind: AccountingFoundationService.kindOf(r), parent_id: r.parent_id, parent_code: r.parent_id ? codeOf.get(r.parent_id) ?? null : null, active: r.active, description: r.description, default_tax_code_id: r.default_tax_code_id, debit_kobo: Number(r.debit_kobo), credit_kobo: Number(r.credit_kobo), balance_kobo: AccountingFoundationService.shown(r), wrong_side: AccountingFoundationService.shown(r) < 0 && !['accumulated_depreciation', 'opening_balance'].includes(r.sub_type ?? '') })) };
  }

  @Get('accounts/:code/ledger') @Can('accounting', 'view')
  ledger(@Param('code') code: string, @Query('from') from?: string, @Query('to') to?: string) { return this.f.accountLedger(code, from, to); }

  @Get('opening-balances') @Can('accounting', 'view')
  opening() { return this.f.openingStatus(); }

  @Post('opening-balances') @Can('accounting', 'post')
  postOpening(@Body() dto: OpeningDto, @CurrentUser() u: AuthUser) { return this.f.postOpening(dto, u); }

  @Get('reports/trial-balance') @Can('accounting', 'view')
  tb(@Query('as_at') asAt = today(), @Query('hide_zero') hide?: string, @Query('estate_id') estate?: string, @Query('department_id') dept?: string) {
    return this.f.trialBalance(asAt, { hide_zero: hide !== 'false', estate_id: estate, department_id: dept });
  }

  @Get('reports/income-statement') @Can('accounting', 'view')
  async is(@Query('from') from?: string, @Query('to') to = today(), @Query('compare_from') cf?: string, @Query('compare_to') ct?: string, @Query('estate_id') estate?: string, @Query('department_id') dept?: string) {
    return this.f.incomeStatement(from ?? (await this.f.fyOf(to)).from, to, { compare_from: cf, compare_to: ct, estate_id: estate, department_id: dept });
  }

  @Get('reports/balance-sheet') @Can('accounting', 'view')
  bs(@Query('as_at') asAt = today(), @Query('compare_as_at') cmp?: string) { return this.f.balanceSheet(asAt, { compare_as_at: cmp }); }
}
