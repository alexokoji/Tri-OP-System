import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { ASSET_CATEGORIES, AssetsService } from './assets.service';
import { BankRulesService } from './bank-rules.service';
import { AccountingFoundationService } from './foundation.service';
import { BankService } from './bank.service';
import { CloseService } from './close.service';
import { PayablesService } from './payables.service';
import { PayrollJournalService } from './payroll-journal.service';
import { AccountingSetupService } from './setup.service';
import { StatementsService } from './statements.service';
import { TaxService } from './tax.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const kobo = z.number().int().positive();
const koboOrZero = z.number().int().min(0);
const text = (max = 300) => z.string().trim().max(max);
const optText = (max = 300) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const reason = z.string().trim().min(5, 'A reason is required').max(1000);
const assertMonth = (m: string | undefined, fallback = today().slice(0, 7)) => { const v = m ?? fallback; if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) throw new BadRequestException('month must be YYYY-MM'); return v; };
const assertDate = (d: string | undefined, name: string) => { if (d !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException(`${name} must be YYYY-MM-DD`); return d; };

class VendorDto extends createZodDto(z.object({
  name: text(160).min(2), category: optText(80), contact_name: optText(120), email: z.string().trim().email().max(160).nullish().transform((v) => v || null), phone: optText(40), address: optText(300), tin: optText(40),
  payment_terms_days: z.number().int().min(0).max(365).default(14), wht_applies: z.boolean().default(false),
  bank_name: optText(120), bank_account_no: optText(30), bank_account_name: optText(160), performance_notes: optText(1000),
})) {}
class VendorPatchDto extends createZodDto(z.object({
  name: text(160).min(2), category: optText(80), contact_name: optText(120), email: z.string().trim().email().max(160).nullish().transform((v) => v || null), phone: optText(40), address: optText(300), tin: optText(40),
  payment_terms_days: z.number().int().min(0).max(365), wht_applies: z.boolean(), bank_name: optText(120), bank_account_no: optText(30), bank_account_name: optText(160), performance_notes: optText(1000),
}).partial()) {}
class ReasonDto extends createZodDto(z.object({ reason })) {}
class OptionalReasonDto extends createZodDto(z.object({ reason: z.string().trim().max(1000).optional() })) {}
class PriceDto extends createZodDto(z.object({ item: text(200).min(2), quantity: z.number().positive().default(1), unit_cost_kobo: koboOrZero, recorded_on: date.optional(), note: optText(300) })) {}
const billBody = {
  vendor_id: z.string().uuid(), vendor_invoice_no: optText(80), description: text(300).min(3), bill_date: date, due_date: date.optional(), department_id: z.string().uuid().nullish(), vat_applies: z.boolean().default(true),
  lines: z.array(z.object({ description: text(200).min(1), quantity: z.number().positive().max(1_000_000).default(1), unit_cost_kobo: koboOrZero, expense_account_code: z.string().trim().min(3).max(10).optional(), tax_code: z.string().trim().min(2).max(40).optional() })).min(1).max(60),
};
class BillDto extends createZodDto(z.object(billBody)) {}
class SchedulePaymentDto extends createZodDto(z.object({ scheduled_for: date, amount_kobo: kobo.optional(), bank_account_id: z.string().uuid() })) {}
class PayNowDto extends createZodDto(z.object({ amount_kobo: kobo.optional(), bank_account_id: z.string().uuid(), paid_on: date.optional(), reference: optText(120) })) {}
class MarkPaidDto extends createZodDto(z.object({ paid_on: date.optional(), reference: optText(120), bank_account_id: z.string().uuid().optional() })) {}

const BANK_GROUPS = z.enum(['operations', 'sub_operations', 'savings', 'investments', 'development']);
class BankAccountDto extends createZodDto(z.object({
  name: text(120).min(2), bank_name: text(120).min(2), account_no: text(30).min(4).nullish(), account_name: optText(160),
  ledger_account_code: z.string().trim().min(3).max(10).optional(), group: BANK_GROUPS.optional(),   // give the chart account it is booked to, or a group and one is opened in the chart
  opening_balance_kobo: z.number().int().default(0), opening_date: date.nullish(),
}).refine((v) => v.ledger_account_code || v.group, 'Choose the group this bank belongs to (Operations, Sub-operations, Savings, Investments or Development)')) {}
class BankAccountPatchDto extends createZodDto(z.object({
  name: text(120).min(2), bank_name: text(120).min(2), account_no: text(30).min(4).nullable(), account_name: optText(160), ledger_account_code: z.string().trim().min(3).max(10), group: BANK_GROUPS,
  opening_balance_kobo: z.number().int(), opening_date: date.nullish(), active: z.boolean(),
}).partial()) {}
const mappingSchema = z.object({
  date: z.string().min(1), description: z.string().min(1), reference: z.string().optional(), balance: z.string().optional(), amount: z.string().optional(), debit: z.string().optional(), credit: z.string().optional(),
  invert: z.boolean().optional(), date_format: z.enum(['DMY', 'MDY', 'YMD']).optional(),
});
class MatchDto extends createZodDto(z.object({ journal_id: z.string().uuid() })) {}
class IgnoreDto extends createZodDto(z.object({ note: text(300).min(3, 'Say why this line is ignored') })) {}
class EntryDto extends createZodDto(z.object({ account_code: z.string().trim().min(3).max(10), memo: optText(200) })) {}
class SignOffDto extends createZodDto(z.object({ as_of: date.optional(), note: optText(500) })) {}

class SignItemDto extends createZodDto(z.object({ signed: z.boolean().default(true), note: optText(300) })) {}
class IncomeTaxDto extends createZodDto(z.object({ fy: z.number().int().min(2000).max(2100).optional(), rate_pct: z.number().min(0).max(100).optional() })) {}
class ComputeTaxDto extends createZodDto(z.object({ tax_type: z.enum(['VAT', 'WHT']), month })) {}
class RemitDto extends createZodDto(z.object({ reference: text(120).min(2, 'Enter the payment reference'), remitted_on: date, bank_account_id: z.string().uuid(), receipt_file: z.string().regex(/^file:[0-9a-f-]{36}$/i).optional() })) {}

class PayrollJournalDto extends createZodDto(z.object({
  month, gross_kobo: kobo, paye_kobo: koboOrZero.default(0), pension_kobo: koboOrZero.default(0), employer_pension_kobo: koboOrZero.default(0), other_deductions_kobo: koboOrZero.default(0), bank_account_id: z.string().uuid(), entry_date: date.optional(), note: optText(500),
})) {}

class LineTransferDto extends createZodDto(z.object({ other_code: z.string().regex(/^\d{4}$/) })) {}
class PayrollPayDto extends createZodDto(z.object({ paid_from_code: z.string().regex(/^\d{4}$/).optional() })) {}

class AssetDto extends createZodDto(z.object({
  name: text(160).min(2), category: z.enum(ASSET_CATEGORIES as [string, ...string[]]).default('Equipment'), description: optText(500), serial_no: optText(80), supplier: optText(160), location: optText(160),
  acquired_on: date, cost_kobo: kobo, residual_kobo: koboOrZero.default(0), life_months: z.number().int().min(1).max(600),
  funding: z.enum(['bank', 'payable', 'opening', 'none']).default('bank'), bank_account_id: z.string().uuid().optional(), paid_from_code: z.string().regex(/^\d{4}$/).optional(), opening_accumulated_kobo: koboOrZero.optional(), assigned_to: z.string().uuid().optional(),
})) {}
class AssetPatchDto extends createZodDto(z.object({
  name: text(160).min(2), category: z.enum(ASSET_CATEGORIES as [string, ...string[]]), description: optText(500), serial_no: optText(80), supplier: optText(160), location: optText(160), residual_kobo: koboOrZero, life_months: z.number().int().min(1).max(600),
}).partial()) {}
class AssignDto extends createZodDto(z.object({ employee_id: z.string().uuid(), assigned_on: date.optional(), condition: optText(200), note: optText(300) })) {}
class ReturnDto extends createZodDto(z.object({ returned_on: date.optional(), condition: optText(200), note: optText(300) })) {}
class DisposeDto extends createZodDto(z.object({ disposed_on: date, proceeds_kobo: koboOrZero.default(0), bank_account_id: z.string().uuid().optional(), paid_from_code: z.string().regex(/^\d{4}$/).optional(), reason })) {}
class DepreciationRunDto extends createZodDto(z.object({ month })) {}

/** Accounting beyond the ledger: payables, bank, cash flow and consolidation, period close, tax, payroll journal, fixed assets. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting')
export class AccountingController {
  constructor(
    private payables: PayablesService, private bank: BankService, private foundation: AccountingFoundationService, private statements: StatementsService, private close: CloseService, private tax: TaxService,
    private payroll: PayrollJournalService, private assets: AssetsService, private policy: PolicyService, private setup: AccountingSetupService, private rules: BankRulesService,
  ) {}

  // ───────── Vendors ─────────
  @Get('vendors') @Can('suppliers', 'view')
  async vendors(@Query('status') status?: string) { return { data: await this.payables.listVendors({ status }) }; }
  @Post('vendors') @Can('suppliers', 'create')
  createVendor(@Body() dto: VendorDto, @CurrentUser() u: AuthUser) { return this.payables.createVendor(dto as any, u); }
  // Any department can put a supplier forward; a finance officer reviews it before it can be paid.
  @Post('suppliers/propose') @Can('suppliers', 'propose')
  proposeSupplier(@Body() dto: VendorDto, @CurrentUser() u: AuthUser) { return this.payables.createVendor(dto as any, u); }
  @Get('suppliers/mine') @Can('suppliers', 'propose')
  async mySuppliers(@CurrentUser() u: AuthUser) { return { data: await this.payables.listMyVendors(u) }; }
  @Get('vendors/:id') @Can('suppliers', 'view')
  vendor(@Param('id', ParseUUIDPipe) id: string) { return this.payables.getVendor(id); }
  @Patch('vendors/:id') @Can('suppliers', 'edit')
  updateVendor(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VendorPatchDto, @CurrentUser() u: AuthUser) { return this.payables.updateVendor(id, dto as any, u); }
  @Post('vendors/:id/suspend') @Can('suppliers', 'suspend')
  suspendVendor(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OptionalReasonDto, @CurrentUser() u: AuthUser) { return this.payables.setVendorSuspended(id, true, dto.reason, u); }
  @Post('vendors/:id/reinstate') @Can('suppliers', 'suspend')
  reinstateVendor(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.payables.setVendorSuspended(id, false, undefined, u); }
  @Post('vendors/:id/prices') @Can('suppliers', 'edit')
  addPrice(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PriceDto, @CurrentUser() u: AuthUser) { return this.payables.addPrice(id, dto as any, u); }
  @Delete('vendors/:id') @Can('suppliers', 'delete')
  deleteVendor(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.payables.deleteVendor(id, u); }
  @Get('vendors/:id/statement') @Can('suppliers', 'view')
  vendorStatement(@Param('id', ParseUUIDPipe) id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.payables.vendorStatement(id, assertDate(from, 'from'), assertDate(to, 'to')); }

  // ───────── Bills, scheduled payments, receivables ─────────
  @Get('bills') @Can('accounting', 'view')
  async bills(@Query('status') status?: string, @Query('vendor_id') vendorId?: string, @Query('overdue') overdue?: string) { return { data: await this.payables.listBills({ status, vendor_id: vendorId, overdue: overdue === '1' || overdue === 'true' }) }; }
  @Post('bills') @Can('accounting', 'create')
  createBill(@Body() dto: BillDto, @CurrentUser() u: AuthUser) { return this.payables.createBill(dto as any, u); }
  @Get('bills/:id') @Can('accounting', 'view')
  bill(@Param('id', ParseUUIDPipe) id: string) { return this.payables.getBill(id); }
  @Put('bills/:id') @Can('accounting', 'create')
  reviseBill(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BillDto, @CurrentUser() u: AuthUser) { return this.payables.reviseBill(id, dto as any, u); }
  @Post('bills/:id/void') @Can('accounting', 'create')
  async voidBill(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthUser) {
    const b = await this.payables.getBill(id);
    if (b.created_by !== u.id && !this.policy.can(u, 'accounting', 'post')) throw new ForbiddenException('Only the person who entered the bill, or someone who can post, can void it');
    return this.payables.voidBill(id, dto.reason);
  }
  @Post('bills/:id/schedule') @Can('accounting', 'post')
  schedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SchedulePaymentDto, @CurrentUser() u: AuthUser) { return this.payables.schedulePayment(id, dto as any, u); }
  @Post('bills/:id/pay') @Can('accounting', 'post')
  payBill(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayNowDto, @CurrentUser() u: AuthUser) { return this.payables.payNow(id, dto as any, u); }
  @Get('bill-payments') @Can('accounting', 'view')
  async billPayments(@Query('status') status?: string) { return { data: await this.payables.listPayments({ status }) }; }
  @Post('bill-payments/:id/pay') @Can('accounting', 'post')
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MarkPaidDto, @CurrentUser() u: AuthUser) { return this.payables.markPaid(id, dto as any, u); }
  @Post('bill-payments/:id/cancel') @Can('accounting', 'post')
  cancelPayment(@Param('id', ParseUUIDPipe) id: string) { return this.payables.cancelPayment(id); }
  @Get('receivables') @Can('accounting', 'view')
  receivables(@Query('as_of') asOf?: string) { return this.payables.receivables(assertDate(asOf, 'as_of')); }
  @Get('payables/aging') @Can('accounting', 'view')
  payablesAging(@Query('as_of') asOf?: string) { return this.payables.payablesAging(assertDate(asOf, 'as_of')); }

  // ───────── Bank ─────────
  @Get('bank-accounts') @Can('accounting', 'view')
  async bankAccounts() { return { data: await this.bank.listAccounts() }; }
  @Post('bank-accounts') @Can('accounting', 'post')
  async createBankAccount(@Body() dto: BankAccountDto, @CurrentUser() u: AuthUser) {
    // One list of banks: a new bank is opened in the chart of accounts (in its group) and registered in the same step.
    const code = dto.ledger_account_code ?? (await this.foundation.createAccount({ name: dto.name, kind: dto.group })).code;
    return this.bank.createAccount({ ...(dto as any), ledger_account_code: code }, u);
  }
  @Patch('bank-accounts/:id') @Can('accounting', 'post')
  async updateBankAccount(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BankAccountPatchDto) {
    const { group, ...patch } = dto as any;
    const row = await this.bank.updateAccount(id, patch);
    // the name and group live on the chart account, so they change there too
    if (group !== undefined || patch.name !== undefined) await this.foundation.updateAccount(row.ledger_account_code, { ...(group !== undefined ? { bank_group: group } : {}), ...(patch.name !== undefined ? { name: patch.name } : {}) });
    return row;
  }

  /** Upload a CSV or Excel statement. Send `dry_run=true` first to see the columns, a suggested mapping and what would be imported; send `mapping` (JSON) to choose the columns. */
  @Post('bank-accounts/:id/import') @Can('accounting', 'create')
  @ApiConsumes('multipart/form-data') @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, mapping: { type: 'string' }, dry_run: { type: 'string' }, header_row: { type: 'string' }, sheet: { type: 'string' } }, required: ['file'] } })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } }))
  async importStatement(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File, @Body() body: Record<string, string>, @CurrentUser() u: AuthUser) {
    let mapping;
    if (body?.mapping) {
      let raw: unknown;
      try { raw = JSON.parse(body.mapping); } catch { throw new BadRequestException('mapping must be JSON'); }
      const parsed = mappingSchema.safeParse(raw);
      if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      mapping = parsed.data;
    }
    const headerRow = body?.header_row ? Number(body.header_row) : undefined;
    if (headerRow !== undefined && (!Number.isInteger(headerRow) || headerRow < 1)) throw new BadRequestException('header_row must be a row number');
    const dry = body?.dry_run === 'true' || body?.dry_run === '1';
    const r: any = await this.bank.importStatement(id, file ? { buffer: file.buffer, name: file.originalname } : undefined, { mapping, dry_run: dry, header_row: headerRow, sheet: body?.sheet || undefined }, u);
    if (!dry && r?.imported) r.rules = await this.rules.run(u, id);   // lines that fit a bank rule are tagged, and automatic rules post their entry
    return r;
  }
  @Get('bank-import-batches') @Can('accounting', 'view')
  async batches(@Query('bank_account_id') id?: string) { return { data: await this.bank.listBatches(id) }; }
  @Get('bank-transactions') @Can('accounting', 'view')
  async transactions(@Query('bank_account_id') id?: string, @Query('status') status?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('limit') limit?: string) {
    return { data: await this.bank.listTransactions({ bank_account_id: id, status, from: assertDate(from, 'from'), to: assertDate(to, 'to'), limit: limit ? Number(limit) : undefined }) };
  }
  @Get('bank-transactions/:id/candidates') @Can('accounting', 'view')
  async candidates(@Param('id', ParseUUIDPipe) id: string) { return { data: await this.bank.candidates(id) }; }
  @Post('bank-transactions/:id/match') @Can('accounting', 'create')
  match(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MatchDto, @CurrentUser() u: AuthUser) { return this.bank.match(id, dto.journal_id, u); }
  @Post('bank-transactions/:id/unmatch') @Can('accounting', 'create')
  unmatch(@Param('id', ParseUUIDPipe) id: string) { return this.bank.unmatch(id); }
  @Post('bank-transactions/:id/ignore') @Can('accounting', 'create')
  ignore(@Param('id', ParseUUIDPipe) id: string, @Body() dto: IgnoreDto, @CurrentUser() u: AuthUser) { return this.bank.ignore(id, dto.note, u); }
  @Post('bank-transactions/:id/create-entry') @Can('accounting', 'post')
  createEntry(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EntryDto, @CurrentUser() u: AuthUser) { return this.bank.createEntry(id, dto as any, u); }
  @Post('bank-accounts/:id/auto-match') @Can('accounting', 'create')
  autoMatch(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.bank.autoMatch(id, u); }
  @Post('bank-transactions/:id/transfer') @Can('accounting', 'post')
  lineTransfer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LineTransferDto, @CurrentUser() u: AuthUser) { return this.bank.transferFromLine(id, dto.other_code, u); }
  @Get('bank-accounts/:id/reconciliation') @Can('accounting', 'view')
  reconciliation(@Param('id', ParseUUIDPipe) id: string, @Query('as_of') asOf?: string) { return this.bank.reconciliation(id, assertDate(asOf, 'as_of')); }
  @Get('bank-accounts/:id/reconciliations') @Can('accounting', 'view')
  async reconciliations(@Param('id', ParseUUIDPipe) id: string) { return { data: await this.bank.signOffs(id) }; }
  @Post('bank-accounts/:id/reconciliation/sign-off') @Can('accounting', 'post')
  signOffReconciliation(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SignOffDto, @CurrentUser() u: AuthUser) { return this.bank.signOff(id, dto.as_of ?? today(), dto.note ?? undefined, u); }

  // ───────── Cash flow and consolidation ─────────
  @Get('cash-flow') @Can('accounting', 'view')
  cashFlow(@Query('from') from?: string, @Query('to') to?: string) { return this.statements.cashFlow(assertDate(from, 'from') ?? `${today().slice(0, 4)}-01-01`, assertDate(to, 'to') ?? today()); }
  // Runs one tenant transaction per company, so it manages its own transactions.
  @Get('consolidation') @Can('accounting', 'view') @NoTx()
  consolidation(@CurrentUser() u: AuthUser, @Query('from') from?: string, @Query('to') to?: string, @Query('as_of') asOf?: string) {
    return this.statements.consolidation(u, { from: assertDate(from, 'from'), to: assertDate(to, 'to'), as_of: assertDate(asOf, 'as_of') });
  }

  // ───────── Period close ─────────
  @Get('period-close') @Can('accounting', 'view')
  async periodClose() { return { data: await this.close.list() }; }
  @Get('period-close/:id/checklist') @Can('accounting', 'view')
  checklist(@Param('id', ParseUUIDPipe) id: string) { return this.close.checklist(id); }
  @Post('period-close/:id/checklist/:key') @Can('accounting', 'close')
  sign(@Param('id', ParseUUIDPipe) id: string, @Param('key') key: string, @Body() dto: SignItemDto, @CurrentUser() u: AuthUser) { return this.close.sign(id, key, dto.signed, dto.note ?? undefined, u); }
  /** Replaces the plain close: the month-end checklist (checks and sign-offs) must pass first. */
  @Post('periods/:id/close') @Can('accounting', 'close')
  closePeriod(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.close.close(id, u); }
  @Post('periods/:id/reopen-requests') @Can('accounting', 'close')
  requestReopen(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthUser) { return this.close.requestReopen(id, dto.reason, u); }
  @Get('reopen-requests') @Can('accounting', 'view')
  async reopenRequests(@Query('status') status?: string) { return { data: await this.close.listRequests(status) }; }

  // ───────── Tax ─────────
  @Get('tax/settings') @Can('accounting', 'view')
  taxSettings() { return this.tax.settings(); }
  @Get('tax/schedule') @Can('accounting', 'view')
  taxSchedule(@Query('months') months?: string) { return this.tax.schedule(months ? Number(months) || 6 : 6); }
  /** The year's income tax at the company's rate: what it would be (GET), and the journal sent for approval (POST). */
  @Get('tax/income-tax') @Can('accounting', 'view')
  incomeTax(@Query('fy') fy?: string, @Query('rate_pct') rate?: string) { return this.tax.incomeTaxEstimate(fy ? Number(fy) : undefined, rate ? Number(rate) : undefined, null); }
  @Post('tax/income-tax') @Can('accounting', 'create')
  postIncomeTax(@Body() dto: IncomeTaxDto, @CurrentUser() u: AuthUser) { return this.tax.incomeTaxEstimate(dto.fy, dto.rate_pct, u); }
  @Get('tax/remittances') @Can('accounting', 'view')
  async remittances(@Query('status') status?: string, @Query('tax_type') taxType?: string) { return { data: await this.tax.listRemittances({ status, tax_type: taxType }) }; }
  @Post('tax/remittances') @Can('accounting', 'post')
  computeTax(@Body() dto: ComputeTaxDto, @CurrentUser() u: AuthUser) { return this.tax.compute(dto.tax_type, dto.month, u); }
  @Post('tax/remittances/:id/remit') @Can('accounting', 'post')
  remit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RemitDto, @CurrentUser() u: AuthUser) { return this.tax.remit(id, dto as any, u); }

  // ───────── Payroll journal ─────────
  @Get('payroll/export-summary') @Can('accounting', 'post')
  payrollSummary(@Query('month') m: string | undefined, @CurrentUser() u: AuthUser) { return this.payroll.exportSummary(assertMonth(m), u); }
  @Get('payroll-journals') @Can('accounting', 'view')
  async payrollJournals(@Query('status') status?: string) { return { data: await this.payroll.list({ status }) }; }
  @Post('payroll-journals') @Can('accounting', 'post')
  createPayrollJournal(@Body() dto: PayrollJournalDto, @CurrentUser() u: AuthUser) { return this.payroll.create(dto as any, u); }
  @Get('payroll-journals/:id/bank-file') @Can('accounting', 'export')
  async payrollBankFile(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: any) {
    const f = await this.payroll.bankFile(id, u); const buf = Buffer.from('\ufeff' + f.csv, 'utf8');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Length': String(buf.length), 'Content-Disposition': `attachment; filename="${f.name}"`, 'X-Basis': f.basis });
    return new StreamableFile(buf);
  }
  @Post('payroll-journals/:id/pay') @Can('accounting', 'post')
  payPayroll(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayrollPayDto, @CurrentUser() u: AuthUser) { return this.payroll.pay(id, dto, u); }

  // ───────── Fixed assets ─────────
  @Get('assets') @Can('assets', 'view')
  async assetList(@Query('status') status?: string, @Query('category') category?: string, @Query('assigned_to') assignedTo?: string) { return { data: await this.assets.list({ status, category, assigned_to: assignedTo }) }; }
  @Get('assets/summary') @Can('assets', 'view')
  assetSummary() { return this.assets.summary(); }
  @Get('asset-assignees') @Can('assets', 'assign')
  async assignees() { return { data: await this.assets.assignees() }; }
  @Get('assets/:id') @Can('assets', 'view')
  asset(@Param('id', ParseUUIDPipe) id: string) { return this.assets.get(id); }
  @Post('assets') @Can('assets', 'manage')
  createAsset(@Body() dto: AssetDto, @CurrentUser() u: AuthUser) {
    if (dto.funding !== 'none' && !this.policy.can(u, 'accounting', 'post')) throw new ForbiddenException('Recording how an asset was paid for posts to the ledger, which needs the accounting.post permission. Choose "Already on the books" to register it only.');
    return this.assets.create(dto as any, u);
  }
  @Patch('assets/:id') @Can('assets', 'manage')
  updateAsset(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssetPatchDto) { return this.assets.update(id, dto as any); }
  @Post('assets/:id/assign') @Can('assets', 'assign')
  assignAsset(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignDto, @CurrentUser() u: AuthUser) { return this.assets.assign(id, dto as any, u); }
  @Post('assets/:id/return') @Can('assets', 'assign')
  returnAsset(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReturnDto, @CurrentUser() u: AuthUser) { return this.assets.returnAsset(id, dto as any, u); }
  @Post('assets/:id/dispose') @Can('assets', 'manage')
  disposeAsset(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DisposeDto, @CurrentUser() u: AuthUser) {
    if (!this.policy.can(u, 'accounting', 'post')) throw new ForbiddenException('Disposing of an asset posts to the ledger, which needs the accounting.post permission');
    return this.assets.dispose(id, dto as any, u);
  }
  @Get('asset-depreciation/preview') @Can('accounting', 'view')
  depreciationPreview(@Query('month') m?: string) { return this.assets.preview(assertMonth(m)); }
  @Post('asset-depreciation/run') @Can('accounting', 'post')
  depreciationRun(@Body() dto: DepreciationRunDto, @CurrentUser() u: AuthUser) { return this.assets.run(dto.month, u); }
}
