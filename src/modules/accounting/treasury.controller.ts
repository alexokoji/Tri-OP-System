import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { TreasuryService } from './treasury.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-31');
const code = z.string().regex(/^\d{4}$/, 'Choose the bank');
const kobo = z.number().int().positive();
class PaymentDto extends createZodDto(z.object({
  paid_from_code: code, pay_date: date.optional(), payee: z.string().min(2).max(120), method: z.enum(['transfer', 'cheque', 'pos', 'cash_withdrawal']), bank_reference: z.string().max(80).optional(),
  lines: z.array(z.object({ account_code: code, description: z.string().max(200).optional(), amount_kobo: kobo, vat_included: z.boolean().optional(), estate_id: z.string().uuid().nullish(), department_id: z.string().uuid().nullish() })).min(1).max(30),
  bank_charge_kobo: z.number().int().min(0).optional(), wht_pct: z.number().min(0).max(100).optional(), note: z.string().max(300).optional(),
})) {}
class TransferDto extends createZodDto(z.object({ from_code: code, to_code: code, amount_kobo: kobo, transfer_date: date.optional(), bank_reference: z.string().max(80).optional(), note: z.string().max(300).optional() })) {}
class ReceiptDto extends createZodDto(z.object({ sale_id: z.string().uuid(), amount_kobo: kobo, method: z.enum(['cash_deposit', 'cheque', 'transfer', 'pos']), bank_code: code, bank_reference: z.string().max(80).optional(), paid_on: date.optional(), proof_file: z.string().regex(/^file:[0-9a-f-]{36}$/i).optional(), note: z.string().max(300).optional() })) {}
class RuleDto extends createZodDto(z.object({ development_bank_rule: z.enum(['block', 'md_approval']) })) {}

/** Banks and cash (specification section 11): balances at a glance, payments, receipts, transfers and the missing proof report. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting/bank')
export class TreasuryController {
  constructor(private svc: TreasuryService) {}

  @Get('balances') @Can('accounting', 'view')
  balances(@Query('as_at') asAt = today()) { return this.svc.balances(asAt); }
  @Put('development-rule') @Can('accounting', 'close')
  rule(@Body() dto: RuleDto, @CurrentUser() u: AuthUser) { return this.svc.setDevelopmentRule(dto.development_bank_rule, u.id); }

  @Get('payments') @Can('accounting', 'view')
  async payments(@Query('status') status?: string) { return { data: await this.svc.payments(status) }; }
  @Get('payments/:id') @Can('accounting', 'view')
  payment(@Param('id', ParseUUIDPipe) id: string) { return this.svc.payment(id); }
  @Post('payments') @Can('accounting', 'post')
  record(@Body() dto: PaymentDto, @CurrentUser() u: AuthUser) { return this.svc.recordPayment(dto as any, u); }

  @Get('transfers') @Can('accounting', 'view')
  async transfers() { return { data: await this.svc.transfers() }; }
  @Post('transfers') @Can('accounting', 'post')
  transfer(@Body() dto: TransferDto, @CurrentUser() u: AuthUser) { return this.svc.recordTransfer(dto, u); }

  @Post('receipts') @Can('accounting', 'post')
  receipt(@Body() dto: ReceiptDto, @CurrentUser() u: AuthUser) { return this.svc.recordReceipt(dto, u); }

  @Get('missing-proof') @Can('accounting', 'view')
  missing(@Query('from') from?: string, @Query('to') to?: string) { return this.svc.missingProof(from, to); }
}
