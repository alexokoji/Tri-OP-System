import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Delete } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { FinanceService } from './finance.service';
import { LedgerService } from './ledger.service';
import { TriPayPullService } from '../../integrations/tripay/tripay-pull.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const kobo = z.number().int().positive();
class OfflinePaymentDto extends createZodDto(z.object({
  sale_id: z.string().uuid(), amount_kobo: kobo, channel: z.enum(['cash', 'bank_lodgement']), paid_on: date.optional(), note: z.string().optional(), bank_code: z.string().regex(/^\d{4}$/).optional(), bank_reference: z.string().max(80).optional(), proof_file: z.string().regex(/^file:[0-9a-f-]{36}$/i, 'Upload the proof first and pass the returned ref').optional(),
})) {}
class RequisitionDto extends createZodDto(z.object({
  title: z.string().min(3), justification: z.string().optional(), amount_kobo: kobo, expense_account_code: z.string().optional(), category: z.string().trim().min(2).max(60).optional(),
  quote_file: z.string().regex(/^file:[0-9a-f-]{36}$/i, 'Upload the quote first and pass the returned ref').optional(),
  kind: z.enum(['cash_advance', 'supplier_payment', 'purchase']).optional(), estate_id: z.string().uuid().nullish(),
  items: z.array(z.object({ description: z.string(), quantity: z.number().positive(), unit_cost_kobo: z.number().int().min(0), vendor: z.string().optional(), account_code: z.string().regex(/^\d{4}$/).optional() })).default([]),
})) {}
class RequisitionEditDto extends createZodDto(z.object({
  title: z.string().min(3), justification: z.string(), amount_kobo: kobo, expense_account_code: z.string(), category: z.string().trim().min(2).max(60),
  kind: z.enum(['cash_advance', 'supplier_payment', 'purchase']), estate_id: z.string().uuid().nullable(),
  items: z.array(z.object({ description: z.string(), quantity: z.number().positive(), unit_cost_kobo: z.number().int().min(0), vendor: z.string().optional(), account_code: z.string().regex(/^\d{4}$/).optional() })),
}).partial()) {}
class ManualJournalDto extends createZodDto(z.object({
  entry_date: date, memo: z.string().min(3), reference: z.string().max(120).nullish(), kind: z.enum(['normal', 'recurring', 'reversing']).optional(), repeat_until: date.nullish(), draft: z.boolean().optional(),
  lines: z.array(z.object({ account_code: z.string(), debit_kobo: z.number().int().min(0).default(0), credit_kobo: z.number().int().min(0).default(0), memo: z.string().optional(), estate_id: z.string().uuid().nullish(), department_id: z.string().uuid().nullish() })).min(2),
})) {}
class ManualJournalPatchDto extends createZodDto(z.object({ entry_date: date, memo: z.string().min(3), reference: z.string().max(120).nullable(), kind: z.enum(['normal', 'recurring', 'reversing']), repeat_until: date.nullable(), lines: z.array(z.object({ account_code: z.string(), debit_kobo: z.number().int().min(0).default(0), credit_kobo: z.number().int().min(0).default(0), memo: z.string().optional(), estate_id: z.string().uuid().nullish(), department_id: z.string().uuid().nullish() })).min(2) }).partial()) {}
class PayReqDto extends createZodDto(z.object({ paid_from_code: z.string().regex(/^\d{4}$/).optional() })) {}
class ReasonDto extends createZodDto(z.object({ reason: z.string().min(5, 'A reason is required') })) {}
class QuoteDto extends createZodDto(z.object({ file: z.string().regex(/^file:[0-9a-f-]{36}$/i, 'Upload the quote first and pass the returned ref') })) {}

@ApiTags('Finance') @ApiBearerAuth() @Controller()
export class FinanceController {
  constructor(private db: DbService, private fin: FinanceService, private ledger: LedgerService, private audit: AuditService, private policy: PolicyService, private tripayPull: TriPayPullService) {}

  // Client payments (state mirrored from Tri-Pay; confirmation happens on the embedded Tri-Pay screen)
  @Get('finance/payments') @Can('finance', 'view')
  async payments(@Query('status') status?: string, @Query('sale_id') saleId?: string) {
    const p: any[] = []; const w = ['TRUE'];
    if (status) { p.push(status); w.push(`cp.status = $${p.length}`); }
    if (saleId) { p.push(saleId); w.push(`cp.sale_id = $${p.length}`); }
    return { data: await this.db.rows(
      `SELECT cp.*, s.sale_no, c.id AS client_id, c.name AS client_name,
              ar.id AS approval_id, ar.status AS approval_status, ar.requested_by AS recorded_by, jsonb_array_length(ar.steps) AS approval_steps
         FROM client_payments cp JOIN sales s ON s.id = cp.sale_id JOIN clients c ON c.id = s.client_id
         LEFT JOIN LATERAL (SELECT * FROM approval_requests a WHERE a.doc_type = 'offline_payment' AND a.doc_id = cp.id::text ORDER BY a.created_at DESC LIMIT 1) ar ON TRUE
        WHERE ${w.join(' AND ')} ORDER BY cp.created_at DESC LIMIT 200`, p) };
  }

  @Post('finance/offline-payments') @Can('finance', 'create')
  offline(@Body() dto: OfflinePaymentDto, @CurrentUser() u: AuthUser) { return this.fin.recordOffline(dto, u); }

  @Get('finance/receivables/aging') @Can('finance', 'view')
  aging(@Query('as_of') asOf?: string) { return this.fin.aging(asOf); }

  /** The collections sweep: IT can run it as a job, and Finance from the collections screen. */
  @Post('finance/collections/run')
  runCollections(@CurrentUser() u: AuthUser) {
    if (!this.policy.can(u, 'admin', 'run_jobs') && !this.policy.can(u, 'finance', 'edit')) throw new ForbiddenException('Missing permission finance.edit');
    return this.fin.runCollections();
  }

  @Get('finance/reports/collections') @Can('finance', 'view')
  async collections(@Query('from') from = today().slice(0, 8) + '01', @Query('to') to = today()) {
    const daily = await this.db.rows(
      `SELECT confirmed_at::date AS day, count(*)::int AS payments, sum(amount_kobo)::bigint AS total_kobo FROM client_payments
        WHERE status = 'confirmed' AND confirmed_at::date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`, [from, to]);
    return { from, to, total_kobo: daily.reduce((s: number, d: any) => s + d.total_kobo, 0), daily };
  }

  /** Everyone paying by instalments, with Tri-Pay's plan, paid and balance figures (Collections screen). */
  @Get('finance/collections/book') @Can('finance', 'view')
  async instalmentBook() { await this.tripayPull.freshen(); return this.tripayPull.instalmentBook(); }

  @Get('finance/commissions') @Can('finance', 'view')
  async commissions(@Query('status') status?: string) {
    await this.tripayPull.freshen();                 // what Tri-Pay reports now, not what it reported at the last scheduled read
    return { data: await this.db.rows(
      `SELECT cp.*, s.sale_no, s.price_kobo AS sale_price_kobo, r.id AS realtor_id, r.name AS realtor_name
         FROM commission_payouts cp LEFT JOIN sales s ON s.id = cp.sale_id LEFT JOIN realtors r ON r.tripay_realtor_ref = cp.realtor_ref
        ${status ? 'WHERE cp.status = $1' : ''} ORDER BY cp.created_at DESC LIMIT 200`, status ? [status] : []) };
  }

  /** Commission paid out to the realtor: clears the payable against the bank and tells Tri-Pay. */
  @Post('finance/commissions/:id/pay') @Can('finance', 'confirm')
  payCommission(@Param('id') id: string) { return this.fin.payCommission(id); }

  // Requisitions
  @Post('requisitions') @Can('requisitions', 'create')
  createRequisition(@Body() dto: RequisitionDto, @CurrentUser() u: AuthUser) { return this.fin.createRequisition(dto, u); }

  /** Edit a requisition until it is approved (while it waits, or after it was returned). Approval starts again. */
  @Put('requisitions/:id') @Can('requisitions', 'create')
  editRequisition(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RequisitionEditDto, @CurrentUser() u: AuthUser) { return this.fin.updateRequisition(id, dto as any, u); }

  @Get('requisitions') @Can('requisitions', 'view')
  async requisitions(@CurrentUser() u: AuthUser, @Query('status') status?: string) {
    const scope = this.policy.scope(u, 'requisitions', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 'r.requested_by', 1);
    const p = [...sc.params]; const w = [sc.sql];
    if (status) { p.push(status); w.push(`r.status = $${p.length}`); }
    const rows = await this.db.rows(
      `SELECT r.*, u.full_name AS requester_name, coalesce(d.name, ud.name) AS department_name,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'expense_requisition' AND a.doc_id = r.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM expense_requisitions r JOIN users u ON u.id = r.requested_by
         LEFT JOIN departments d ON d.id = r.department_id LEFT JOIN departments ud ON ud.id = u.department_id
        WHERE ${w.join(' AND ')} ORDER BY r.created_at DESC LIMIT 200`, p);
    return { data: rows.map((r: any) => this.fin.decorate(r)) };
  }

  /** FIN-08: the approval limits by amount and role, from the configured chains. Optionally the band for one amount. */
  @Get('requisitions/limits') @Can('requisitions', 'view')
  limits(@Query('amount_kobo') amount?: string) { return this.fin.requisitionLimits(amount !== undefined && amount !== '' && Number.isFinite(Number(amount)) ? Math.round(Number(amount)) : undefined); }

  @Get('requisitions/:id') @Can('requisitions', 'view')
  requisition(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.fin.requisitionDetail(id, u); }

  /** Attach a quote: upload the file first (POST /files), then pass its ref here. */
  @Post('requisitions/:id/attachments') @Can('requisitions', 'create')
  addQuote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: QuoteDto, @CurrentUser() u: AuthUser) { return this.fin.addRequisitionQuote(id, dto.file, u); }

  @Post('requisitions/:id/pay') @Can('requisitions', 'pay')
  pay(@Param('id') id: string, @Body() dto: PayReqDto) { return this.fin.payRequisition(id, dto?.paid_from_code); }

  // Accounting
  @Get('accounting/accounts') @Can('accounting', 'view')
  async accounts() { return { data: await this.db.rows(`SELECT a.*, p.code AS parent_code FROM accounts a LEFT JOIN accounts p ON p.id = a.parent_id ORDER BY a.code`) }; }

  @Get('accounting/journals') @Can('accounting', 'view')
  async journals(@Query('from') from?: string, @Query('to') to?: string, @Query('source_type') st?: string, @Query('limit') limit?: string) {
    const p: any[] = []; const w = ['TRUE'];
    if (from) { p.push(from); w.push(`j.entry_date >= $${p.length}`); }
    if (to) { p.push(to); w.push(`j.entry_date <= $${p.length}`); }
    if (st) { p.push(st); w.push(`j.source_type = $${p.length}`); }
    const js = await this.db.rows(`SELECT j.* FROM journals j WHERE ${w.join(' AND ')} ORDER BY j.entry_date DESC, j.journal_no DESC LIMIT ${Math.min(Math.max(Number(limit) || 100, 1), 2000)}`, p);
    const lines = js.length ? await this.db.rows(
      `SELECT l.journal_id, a.code, a.name, l.debit_kobo, l.credit_kobo, l.memo FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.journal_id = ANY($1::uuid[]) ORDER BY l.id`, [js.map((j: any) => j.id)]) : [];
    return { data: js.map((j: any) => ({ ...j, lines: lines.filter((l: any) => l.journal_id === j.id) })) };
  }

  /** Manual journals with their approval state (pending ones are not in the ledger yet). */
  @Get('accounting/manual-journals') @Can('accounting', 'view')
  async manualJournals(@Query('status') status?: string) {
    return { data: await this.db.rows(
      `SELECT m.*, u.full_name AS created_by_name,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'manual_journal' AND a.doc_id = m.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id,
              (SELECT j.id FROM journals j WHERE j.source_type = 'manual_journal' AND j.source_id = m.id::text) AS journal_id
         FROM manual_journals m JOIN users u ON u.id = m.created_by ${status ? 'WHERE m.status = $1' : ''} ORDER BY m.created_at DESC LIMIT 200`, status ? [status] : []) };
  }

  @Post('accounting/journals/:id/reverse') @Can('accounting', 'post')
  reverse(@Param('id') id: string, @Body() dto: ReasonDto) { return this.ledger.reverse(id, dto.reason); }

  @Post('accounting/manual-journals') @Can('accounting', 'create')
  manual(@Body() dto: ManualJournalDto, @CurrentUser() u: AuthUser) { return this.fin.createManualJournal(dto, u); }

  /** A draft is edited, submitted when it is ready, or deleted. */
  @Put('accounting/manual-journals/:id') @Can('accounting', 'create')
  editManual(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ManualJournalPatchDto, @CurrentUser() u: AuthUser) { return this.fin.updateManualJournal(id, dto as any, u); }
  @Post('accounting/manual-journals/:id/submit') @Can('accounting', 'create')
  submitManual(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.fin.submitManualJournal(id, u); }
  @Delete('accounting/manual-journals/:id') @Can('accounting', 'create')
  deleteManual(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.fin.deleteManualJournal(id, u); }

  @Get('accounting/trial-balance') @Can('accounting', 'view')
  tb(@Query('as_of') asOf?: string) { return this.ledger.trialBalance(asOf); }

  @Get('accounting/profit-and-loss') @Can('accounting', 'view')
  pnl(@Query('from') from = `${today().slice(0, 4)}-01-01`, @Query('to') to = today()) { return this.ledger.profitAndLoss(from, to); }

  @Get('accounting/balance-sheet') @Can('accounting', 'view')
  bs(@Query('as_of') asOf?: string) { return this.ledger.balanceSheet(asOf); }

  @Get('accounting/periods') @Can('accounting', 'view')
  async periods() { return { data: await this.db.rows(`SELECT * FROM accounting_periods ORDER BY start_date DESC`) }; }

  @Post('accounting/periods/:id/close') @Can('accounting', 'close')
  close(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.ledger.closePeriod(id, u.id); }

  @Post('accounting/periods/:id/reopen') @Can('accounting', 'reopen')
  reopen(@Param('id') id: string, @Body() dto: ReasonDto) { return this.ledger.reopenPeriod(id, dto.reason); }
}
