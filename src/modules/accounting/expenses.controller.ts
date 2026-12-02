import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ATTACH_DOCS, ATTACH_LABELS, ExpensesService } from './expenses.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-31');
const kobo = z.number().int().positive();
const fileRef = z.string().regex(/^file:[0-9a-f-]{36}$/i, 'Upload the file first and pass the returned ref');
const label = z.enum(ATTACH_LABELS);
const code = z.string().regex(/^\d{4}$/);

class RetireDto extends createZodDto(z.object({ spent_kobo: z.number().int().min(0), returned_kobo: z.number().int().min(0).optional(), cost_account_code: code.optional(), estate_id: z.string().uuid().nullish(), note: z.string().max(500).optional(), returned_to_code: code.optional() })) {}
class AttachDto extends createZodDto(z.object({ doc_type: z.enum(ATTACH_DOCS), doc_id: z.string().uuid(), file: fileRef, label, note: z.string().max(300).optional() })) {}
class MissingReceiptDto extends createZodDto(z.object({ doc_type: z.enum(['claim', 'voucher', 'requisition']), doc_id: z.string().uuid(), line_id: z.string().regex(/^[0-9]+$/).nullish(), file: fileRef, label: label.optional() })) {}
class MatchDto extends createZodDto(z.object({ doc_type: z.enum(ATTACH_DOCS), doc_id: z.string().uuid() })) {}
class ClaimDto extends createZodDto(z.object({
  note: z.string().max(500).optional(),
  lines: z.array(z.object({ spent_on: date, merchant: z.string().min(2).max(120), account_code: code, amount_kobo: kobo, vat_included: z.boolean().optional(), estate_id: z.string().uuid().nullish(), department_id: z.string().uuid().nullish(), description: z.string().max(300).optional(), receipt: fileRef.optional(), receipt_id: z.string().uuid().optional() })).min(1).max(30),
})) {}
class ReasonDto extends createZodDto(z.object({ reason: z.string().min(3, 'Say why').max(300) })) {}
class ProgressDto extends createZodDto(z.object({ on: z.boolean() })) {}
class CategoryDto extends createZodDto(z.object({ name: z.string().min(2).max(60) })) {}
class PayDto extends createZodDto(z.object({ paid_from_code: code.optional() })) {}
class BoxDto extends createZodDto(z.object({ name: z.string().min(2).max(80), account_code: code, float_kobo: kobo, custodian_id: z.string().uuid().optional() })) {}
class VoucherDto extends createZodDto(z.object({ box_id: z.string().uuid(), spent_on: date, payee: z.string().min(2).max(120), account_code: code, amount_kobo: kobo, description: z.string().max(300).optional(), estate_id: z.string().uuid().nullish(), department_id: z.string().uuid().nullish(), receipt: fileRef.optional() })) {}
class CountDto extends createZodDto(z.object({ box_id: z.string().uuid(), counted_kobo: z.number().int().min(0), note: z.string().max(300).optional() })) {}
class TopupDto extends createZodDto(z.object({ box_id: z.string().uuid(), paid_from_code: code.optional() })) {}

/** Expenses (specification section 8): advances and their retirement, claims, petty cash, the receipt inbox and labelled proof. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting/expenses')
export class ExpensesController {
  constructor(private svc: ExpensesService) {}

  @Get('summary') @Can('requisitions', 'view')
  summary(@CurrentUser() u: AuthUser) { return this.svc.summary(u); }

  @Get('accounts') @Can('requisitions', 'view')
  async accounts() { return { data: await this.svc.expenseAccounts() }; }

  /** A staff member adds the category when it is not in the list; it becomes an expense account with a number the system gives it. */
  @Post('categories') @Can('requisitions', 'create')
  addCategory(@Body() dto: CategoryDto, @CurrentUser() u: AuthUser) { return this.svc.addCategory(dto.name, u); }

  // Advances
  @Get('unretired-advances') @Can('requisitions', 'view')
  unretired(@CurrentUser() u: AuthUser) { return this.svc.unretiredAdvances(u); }
  @Post('requisitions/:id/retire') @Can('requisitions', 'pay')
  retire(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RetireDto, @CurrentUser() u: AuthUser) { return this.svc.retire(id, dto, u); }

  // Proof
  @Get('attachments') @Can('requisitions', 'view')
  attachments(@Query('doc_type') t: string, @Query('doc_id') id: string, @CurrentUser() u: AuthUser) { return this.svc.listAttachments(t, id, u); }
  @Post('attachments') @Can('requisitions', 'view')       // who may add proof to which document is decided per document
  attach(@Body() dto: AttachDto, @CurrentUser() u: AuthUser) { return this.svc.addAttachment(dto, u); }

  /** Every expense in a period, filled in from the ledger. */
  @Get('all') @Can('accounting', 'view')
  all(@Query('from') from?: string, @Query('to') to?: string) { const t = today(); return this.svc.allExpenses(from ?? t.slice(0, 4) + '-01-01', to ?? t); }

  /** The receipt arrives later: attach it to the item that was listed as missing. */
  @Post('missing-receipts/receipt') @Can('requisitions', 'view')       // who may add it to which item is decided per document
  addMissingReceipt(@Body() dto: MissingReceiptDto, @CurrentUser() u: AuthUser) { return this.svc.addMissingReceipt(dto as any, u); }

  // Claims
  @Get('claims') @Can('requisitions', 'view')
  async claims(@Query('status') s: string | undefined, @CurrentUser() u: AuthUser) { return { data: await this.svc.claims(u, s) }; }
  @Post('claims') @Can('requisitions', 'create')
  createClaim(@Body() dto: ClaimDto, @CurrentUser() u: AuthUser) { return this.svc.createClaim(dto as any, u); }
  @Get('claims/:id') @Can('requisitions', 'view')
  claim(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.claim(id, u); }
  @Post('claims/:id/pay') @Can('requisitions', 'pay')
  payClaim(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayDto, @CurrentUser() u: AuthUser) { return this.svc.payClaim(id, dto, u); }

  @Post('claims/:id/progress') @Can('requisitions', 'pay')
  claimProgress(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProgressDto, @CurrentUser() u: AuthUser) { return this.svc.claimProgress(id, dto.on, u); }
  @Post('claims/:id/reject') @Can('requisitions', 'pay')
  rejectClaim(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthUser) { return this.svc.rejectClaim(id, dto.reason, u); }

  // Requisitions, once approved
  @Post('requisitions/:id/progress') @Can('requisitions', 'pay')
  requisitionProgress(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProgressDto, @CurrentUser() u: AuthUser) { return this.svc.requisitionProgress(id, dto.on, u); }
  @Post('requisitions/:id/reject') @Can('requisitions', 'pay')
  rejectRequisition(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthUser) { return this.svc.rejectRequisition(id, dto.reason, u); }

  // Petty cash
  @Get('petty-cash') @Can('accounting', 'view')
  async boxes() { return { data: await this.svc.boxes() }; }
  @Post('petty-cash/boxes') @Can('accounting', 'create')
  createBox(@Body() dto: BoxDto) { return this.svc.createBox(dto); }
  @Get('petty-cash/vouchers') @Can('accounting', 'view')
  async vouchers(@Query('box_id') boxId?: string) { return { data: await this.svc.vouchers(boxId) }; }
  @Post('petty-cash/vouchers') @Can('accounting', 'post')
  voucher(@Body() dto: VoucherDto, @CurrentUser() u: AuthUser) { return this.svc.addVoucher(dto as any, u); }
  @Post('petty-cash/counts') @Can('accounting', 'post')
  count(@Body() dto: CountDto, @CurrentUser() u: AuthUser) { return this.svc.recordCount(dto, u); }
  @Get('petty-cash/topups') @Can('accounting', 'view')
  async topups() { return { data: await this.svc.topups() }; }
  @Post('petty-cash/topups') @Can('accounting', 'post')
  topup(@Body() dto: TopupDto, @CurrentUser() u: AuthUser) { return this.svc.requestTopup(dto, u); }

  // Report
  @Get('missing-receipts') @Can('accounting', 'view')
  missing(@Query('from') from?: string, @Query('to') to?: string) { return this.svc.missingReceipts(from, to); }
}
