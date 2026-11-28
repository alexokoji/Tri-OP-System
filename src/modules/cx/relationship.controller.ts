import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { CxRelationshipBackground, CxRelationshipService } from './relationship.service';
import { ClientDocsService } from '../accounting/client-docs.service';
import { ReceivablesService } from '../accounting/receivables.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const pairs = z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), name: z.string().min(2).max(60) })).min(1).max(40);
const via = z.enum(['in_person', 'whatsapp', 'call']);
class SettingsDto extends createZodDto(z.object({
  themes: pairs.optional(), complaint_types: pairs.optional(), checkin_months: z.number().int().min(1).max(60).optional(), checkin_months_hni: z.number().int().min(1).max(60).optional(),
  review_target_pct: z.number().int().min(0).max(100).optional(), documentation_days: z.number().int().min(2).max(120).optional(), documentation_admin_roles: z.array(z.string().min(2).max(60)).min(1).max(10).optional(),
})) {}
class ImportDto extends createZodDto(z.object({ csv: z.string().min(5).max(5_000_000), commit: z.boolean().default(false) })) {}
class FieldsDto extends createZodDto(z.object({ payment_status: z.enum(['active_installment', 'completed', 'defaulting']).nullable().optional(), hni: z.boolean().optional(), residency: z.enum(['diaspora', 'local']).nullable().optional(), product_interest: z.array(z.string().min(1).max(60)).max(20).optional() })) {}
class InteractionDto extends createZodDto(z.object({
  type: z.enum(['call', 'visit', 'email', 'whatsapp', 'sms', 'note', 'wellness_visit']), summary: z.string().trim().min(2).max(2000), outcome: z.string().max(200).optional(), direction: z.enum(['inbound', 'outbound']).optional(),
  duration_min: z.number().int().min(0).max(1440).optional(), at: z.string().datetime().optional(), wellness_status: z.enum(['booked', 'completed', 'video_checkin', 'declined']).optional(), product_interest: z.string().max(80).optional(),
  promise_date: date.optional(), follow_up_kind: z.enum(['payment', 'pickup', 'other']).optional(), themes: z.array(z.string().max(40)).max(6).optional(),
})) {}
class FeedbackDto extends createZodDto(z.object({
  kind: z.enum(['csat', 'nps']), client_id: z.string().uuid(), score: z.number().int().min(0).max(10), collected_via: via, why: z.string().trim().min(3, "Write the client's reason in one line").max(300), theme: z.string().min(2).max(40),
  ticket_id: z.string().uuid().optional(), sale_id: z.string().uuid().optional(), milestone: z.enum(['allocated', 'fully_paid', 'documented']).optional(),
})) {}
class ReviewDto extends createZodDto(z.object({ client_id: z.string().uuid(), left_review: z.enum(['yes', 'no', 'declined']), review_type: z.enum(['google', 'video']).optional(), review_date: date.optional(), note: z.string().max(500).optional() })) {}
class ChangeDto extends createZodDto(z.object({ client_id: z.string().uuid(), plot_id: z.string().uuid().optional(), sale_id: z.string().uuid().optional(), what: z.string().trim().min(3).max(400) })) {}
class InformDto extends createZodDto(z.object({ channel: z.enum(['call', 'whatsapp', 'email', 'sms', 'visit', 'letter']), note: z.string().max(500).optional(), at: z.string().datetime().optional() })) {}
class OpenCaseDto extends createZodDto(z.object({ sale_id: z.string().uuid() })) {}
class MilestoneDto extends createZodDto(z.object({ done: z.string().trim().min(2).max(300), remaining: z.string().trim().min(2).max(300) })) {}

/** Customer Experience, the relationship side: client fields, the interaction log, scores with reasons, reviews, property changes and the documentation tracker. */
@ApiTags('Customer experience') @ApiBearerAuth() @Controller()
export class CxRelationshipController {
  constructor(private svc: CxRelationshipService, private bg: CxRelationshipBackground, private policy: PolicyService, private receivables: ReceivablesService, private docs: ClientDocsService) {}

  @Get('cx/settings') @Can('cx', 'view')
  async settings() { await this.bg.roundsIfDue(); return this.svc.settings(); }

  @Put('cx/settings') @Can('cx', 'manage')
  saveSettings(@Body() dto: SettingsDto, @CurrentUser() u: AuthUser) { return this.svc.saveSettings(dto, u); }

  // ----- the client list -----
  /** With commit false (the default) nothing is saved and the answer lists what would happen row by row. */
  @Post('cx/clients/import') @HttpCode(200) @Can('cx', 'create')
  importClients(@Body() dto: ImportDto, @CurrentUser() u: AuthUser) { return this.svc.importClients(dto.csv, dto.commit, u); }

  @Get('cx/clients/reconcile') @Can('cx', 'view')
  reconcile(@Query('sample') sample?: string) { return this.svc.reconcile(sample ? Math.min(Math.max(parseInt(sample, 10) || 0, 0), 500) : undefined); }

  @Patch('cx/clients/:id/fields') @Can('cx', 'edit')
  fields(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FieldsDto, @CurrentUser() u: AuthUser) { return this.svc.setClientFields(id, dto, u); }

  @Get('cx/clients/:id/profile') @Can('cx', 'view')
  profile(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.profile(id, this.policy.can(u, 'crm', 'edit')); }

  // ----- the client's statement of account (it lives on the client's profile; the accountant's Statement of Account report is separate) -----
  @Get('cx/clients/:id/statement') @Can('cx', 'view')
  statement(@Param('id', ParseUUIDPipe) id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.receivables.statement({ client_id: id, from: from || undefined, to: to || undefined }); }

  @Get('cx/clients/:id/statement/pdf') @Can('cx', 'view')
  async statementPdf(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: any, @Query('from') from?: string, @Query('to') to?: string) {
    const f = await this.docs.statementPdf({ client_id: id, from: from || undefined, to: to || undefined }, u);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(f.buf.length), 'Content-Disposition': `attachment; filename="${f.name}"` });
    return new StreamableFile(f.buf);
  }

  @Post('cx/clients/:id/statement/email') @Can('cx', 'edit')
  emailStatement(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Body() body: { from?: string; to?: string }) { return this.docs.emailStatement({ client_id: id, from: body?.from, to: body?.to }, u); }

  // ----- interaction log -----
  @Get('cx/clients/:id/interactions') @Can('cx', 'view')
  async interactions(@Param('id', ParseUUIDPipe) id: string) { return { data: await this.svc.interactions(id) }; }

  @Post('cx/clients/:id/interactions') @Can('cx', 'edit')
  logInteraction(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InteractionDto, @CurrentUser() u: AuthUser) { return this.svc.logInteraction(id, dto, u); }

  @Get('cx/follow-ups') @Can('cx', 'view')
  async followUps() { return { data: await this.svc.openFollowUps() }; }

  @Post('cx/interactions/:id/resolve') @HttpCode(200) @Can('cx', 'edit')
  resolve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.resolveFollowUp(id, u); }

  // ----- scores with reasons, themes, reviews -----
  @Get('cx/feedback') @Can('cx', 'view')
  async feedback(@Query('client_id') clientId?: string) { return { data: await this.svc.feedback(clientId) }; }

  @Post('cx/feedback') @HttpCode(201) @Can('cx', 'edit') @NoTx()
  recordFeedback(@Body() dto: FeedbackDto, @CurrentUser() u: AuthUser) { return this.svc.recordFeedback(dto, u); }

  @Get('cx/themes') @Can('cx', 'view')
  async themes() { return { data: await this.svc.themeCounts() }; }

  @Get('cx/reviews') @Can('cx', 'view')
  async reviews(@Query('client_id') clientId?: string) { return { data: await this.svc.reviews(clientId) }; }

  @Get('cx/reviews/stats') @Can('cx', 'view')
  reviewStats() { return this.svc.reviewStats(); }

  @Post('cx/reviews') @Can('cx', 'edit')
  addReview(@Body() dto: ReviewDto, @CurrentUser() u: AuthUser) { return this.svc.addReview(dto, u); }

  // ----- property changes -----
  @Get('cx/changes') @Can('cx', 'view')
  async changes(@Query('client_id') clientId?: string, @Query('open') open?: string) { return { data: await this.svc.changes({ client_id: clientId, open: open === 'true' }) }; }

  @Post('cx/changes') @Can('cx', 'edit')
  recordChange(@Body() dto: ChangeDto, @CurrentUser() u: AuthUser) { return this.svc.recordChange({ client_id: dto.client_id, plot_id: dto.plot_id, sale_id: dto.sale_id, source: 'manual', what: dto.what, changed_by: u.id }); }

  @Post('cx/changes/:id/inform') @HttpCode(200) @Can('cx', 'edit')
  inform(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InformDto, @CurrentUser() u: AuthUser) { return this.svc.inform(id, dto, u); }

  // ----- documentation tracker -----
  @Get('cx/documentation') @Can('cx', 'view')
  async documentation(@Query('status') status?: string, @Query('client_id') clientId?: string) { return { data: await this.svc.cases({ status, client_id: clientId }) }; }

  /** Opens the documentation clock for a purchase that is already paid in full (older ones had none). */
  @Post('cx/documentation') @Can('cx', 'edit')
  openCase(@Body() dto: OpenCaseDto) { return this.svc.openCase(dto.sale_id); }

  @Post('cx/documentation/:id/start') @HttpCode(200) @Can('cx', 'edit')
  start(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.startCase(id, u); }

  @Post('cx/documentation/:id/ready') @HttpCode(200) @Can('cx', 'edit')
  ready(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.markReady(id, u); }

  @Post('cx/documentation/:id/collected') @HttpCode(200) @Can('cx', 'edit')
  collected(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.markCollected(id, u); }

  @Post('cx/documentation/:id/update-client') @HttpCode(200) @Can('cx', 'edit')
  updateClient(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MilestoneDto, @CurrentUser() u: AuthUser) { return this.svc.sendMilestoneUpdate(id, dto, u); }

  // ----- reports and rounds -----
  @Get('cx/reports/monthly') @Can('cx', 'view')
  monthly(@Query('month') month = today().slice(0, 7)) { return this.svc.monthly(month); }

  @Get('cx/reports/monthly.csv') @Can('cx', 'view') @Header('content-type', 'text/csv; charset=utf-8')
  monthlyCsv(@Query('month') month = today().slice(0, 7)) { return this.svc.monthlyCsv(month); }

  /** Runs the daily rounds now (check-ins, documentation clock, behind-on-payment alerts, birthdays). */
  @Post('cx/jobs/run') @HttpCode(200) @Can('cx', 'manage')
  run() { return this.svc.runJobs(); }
}
