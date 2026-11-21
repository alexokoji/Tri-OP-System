import { BadRequestException, Body, Controller, Get, Headers, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { CxService, TICKET_TRANSITIONS } from './cx.service';

const priority = z.enum(['low', 'normal', 'high', 'urgent']);
class TicketDto extends createZodDto(z.object({
  channel: z.enum(['email', 'phone', 'walk_in', 'web', 'internal', 'whatsapp']), subject: z.string().min(3).max(200), description: z.string().max(5000).optional(),
  category: z.string().optional(), kind: z.enum(['enquiry', 'complaint']).optional(), complaint_type: z.string().max(40).optional(), priority: priority.optional(), client_id: z.string().uuid().optional(), sale_id: z.string().uuid().optional(), plot_id: z.string().uuid().optional(),
  owner_id: z.string().uuid().optional(), requester_name: z.string().optional(), requester_phone: z.string().optional(), requester_email: z.string().email().optional(),
})) {}
class TicketPatchDto extends createZodDto(z.object({
  subject: z.string().min(3).max(200), category: z.string(), kind: z.enum(['enquiry', 'complaint']), complaint_type: z.string().max(40), priority, client_id: z.string().uuid(), sale_id: z.string().uuid(), plot_id: z.string().uuid(),
}).partial()) {}
class MessageDto extends createZodDto(z.object({ body: z.string().min(1).max(5000), kind: z.enum(['reply', 'note', 'client_said']).default('reply') })) {}
class StatusDto extends createZodDto(z.object({ status: z.enum(Object.keys(TICKET_TRANSITIONS) as [string, ...string[]]), note: z.string().max(2000).optional() })) {}
class AssignDto extends createZodDto(z.object({ owner_id: z.string().uuid() })) {}
class CategoryDto extends createZodDto(z.object({ key: z.string().regex(/^[a-z][a-z_]{1,30}$/), name: z.string().min(2), default_priority: priority.default('normal'), owner_role: z.string().optional(), active: z.boolean().default(true) })) {}
class SlaDto extends createZodDto(z.object({ first_response_minutes: z.number().int().min(1).max(10080), resolution_minutes: z.number().int().min(1).max(43200), business_hours: z.boolean() })
  .refine((v) => v.resolution_minutes >= v.first_response_minutes, 'Resolution time cannot be shorter than first response time')) {}
class EmailDto extends createZodDto(z.object({
  company_code: z.string().min(2), message_id: z.string().min(3), from: z.string().email(), from_name: z.string().optional(), subject: z.string().max(300),
  text: z.string().min(1).max(20000), in_reply_to: z.string().optional(),
})) {}
const via = z.enum(['in_person', 'whatsapp', 'call']);
/** A score entered by staff must carry the client's reason in one line, a theme from the list, and how it was collected. */
class CsatDto extends createZodDto(z.object({ score: z.number().int().min(1).max(5), why: z.string().trim().min(3, "Write the client's reason in one line").max(300), theme: z.string().min(2).max(40), collected_via: via })) {}
class NpsDto extends createZodDto(z.object({ client_id: z.string().uuid(), sale_id: z.string().uuid().optional(), milestone: z.enum(['allocated', 'fully_paid', 'documented']), score: z.number().int().min(0).max(10), why: z.string().trim().min(3, "Write the client's reason in one line").max(300), theme: z.string().min(2).max(40), collected_via: via })) {}
class SurveyDto extends createZodDto(z.object({ score: z.number().int().min(0).max(10), comment: z.string().max(1000).optional() })) {}

@ApiTags('Customer experience') @ApiBearerAuth() @Controller()
export class CxController {
  constructor(private db: DbService, private svc: CxService, private audit: AuditService) {}

  @Post('cx/tickets') @Can('cx', 'create')
  create(@Body() dto: TicketDto, @CurrentUser() u: AuthUser) {
    return this.svc.create(dto, u);
  }

  @Get('cx/tickets') @Can('cx', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.list(u, q) }; }

  @Get('cx/dashboard') @Can('cx', 'view')
  dashboard(@CurrentUser() u: AuthUser) { return this.svc.dashboard(u); }

  @Get('cx/reports/summary') @Can('cx', 'view')
  summary(@Query('from') from = `${today().slice(0, 7)}-01`, @Query('to') to = today()) { return this.svc.summary(from, to); }

  @Get('cx/categories') @Can('cx', 'view')
  async categories() { return { data: await this.db.rows(`SELECT * FROM ticket_categories ORDER BY name`) }; }

  @Put('cx/categories') @Can('cx', 'manage')
  async upsertCategory(@Body() dto: CategoryDto) {
    const c = await this.db.one(
      `INSERT INTO ticket_categories (company_id, key, name, default_priority, owner_role, active) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (company_id, key) DO UPDATE SET name = EXCLUDED.name, default_priority = EXCLUDED.default_priority, owner_role = EXCLUDED.owner_role, active = EXCLUDED.active RETURNING *`,
      [this.db.companyId, dto.key, dto.name, dto.default_priority, dto.owner_role ?? null, dto.active]);
    await this.audit.record({ action: 'ticket_category.saved', entity: 'ticket_category', entityId: c.id, after: c });
    return c;
  }

  @Get('cx/sla-policies') @Can('cx', 'view')
  async policies() { return { data: await this.db.rows(`SELECT priority, first_response_minutes, resolution_minutes, business_hours FROM sla_policies ORDER BY first_response_minutes`) }; }

  @Put('cx/sla-policies/:priority') @Can('cx', 'manage')
  async setPolicy(@Param('priority') p: string, @Body() dto: SlaDto) {
    if (!['low', 'normal', 'high', 'urgent'].includes(p)) throw new NotFoundException('Unknown priority');
    const before = await this.db.one(`SELECT * FROM sla_policies WHERE priority = $1`, [p]);
    const row = await this.db.one(
      `INSERT INTO sla_policies (company_id, priority, first_response_minutes, resolution_minutes, business_hours) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, priority) DO UPDATE SET first_response_minutes = EXCLUDED.first_response_minutes, resolution_minutes = EXCLUDED.resolution_minutes, business_hours = EXCLUDED.business_hours RETURNING *`,
      [this.db.companyId, p, dto.first_response_minutes, dto.resolution_minutes, dto.business_hours]);
    await this.audit.record({ action: 'sla_policy.changed', entity: 'sla_policy', entityId: row.id, before, after: row, meta: { note: 'Applies to new tickets and priority changes' } });
    return row;
  }

  @Get('cx/tickets/:id') @Can('cx', 'view')
  detail(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.detail(id, u); }

  @Patch('cx/tickets/:id') @Can('cx', 'edit')
  update(@Param('id') id: string, @Body() dto: TicketPatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto, u); }

  @Post('cx/tickets/:id/messages') @Can('cx', 'edit')
  message(@Param('id') id: string, @Body() dto: MessageDto, @CurrentUser() u: AuthUser) { return this.svc.reply(id, dto, u); }

  @Post('cx/tickets/:id/status') @Can('cx', 'edit')
  async status(@Param('id') id: string, @Body() dto: StatusDto, @CurrentUser() u: AuthUser) {
    await this.svc.visible(u, id, 'edit');
    return this.svc.changeStatus(id, dto.status, dto.note, u);
  }

  @Post('cx/tickets/:id/assign') @Can('cx', 'assign')
  assign(@Param('id') id: string, @Body() dto: AssignDto, @CurrentUser() u: AuthUser) { return this.svc.assign(id, dto.owner_id, u); }

  @Post('cx/tickets/:id/csat') @Can('cx', 'edit') @NoTx()
  csatByStaff(@Param('id') id: string, @Body() dto: CsatDto, @CurrentUser() u: AuthUser) { return this.svc.recordCsat(id, dto.score, { why: dto.why, theme: dto.theme, collected_via: dto.collected_via }, u); }

  @Get('cx/surveys') @Can('cx', 'view')
  async surveys() { return { data: await this.svc.npsList() }; }

  @Post('cx/surveys/nps') @Can('cx', 'edit') @NoTx()
  recordNps(@Body() dto: NpsDto, @CurrentUser() u: AuthUser) { return this.svc.recordNps(dto, u); }

  @Get('cx/notices') @Can('cx', 'view')
  async notices() { return { data: await this.svc.notices() }; }

  // ── Email in: the mail provider forwards each message here (shared secret, per-company code) ──
  @Public() @NoTx() @Post('integrations/email/inbound') @HttpCode(200)
  async inboundEmail(@Body() dto: EmailDto, @Headers('x-inbound-secret') secret: string) {
    const a = Buffer.from(secret ?? ''), b = Buffer.from(cfg.inboundEmailSecret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Bad inbound secret');
    const company = (await this.db.system(`SELECT id FROM companies WHERE code = $1`, [dto.company_code])).rows[0];
    if (!company) throw new NotFoundException('Unknown company');
    return this.db.runInTenant(company.id, undefined, () => this.svc.ingestEmail(dto));
  }

  // ── Client surveys (no login; the link is the credential) ──
  @Public() @NoTx() @Get('public/csat/:token')
  async csatInfo(@Param('token') token: string) {
    const r = (await this.db.system(`SELECT c.responded_at, t.ticket_no, t.subject FROM csat_responses c JOIN tickets t ON t.id = c.ticket_id WHERE c.token = $1`, [token])).rows[0];
    if (!r) throw new NotFoundException('This survey link is not valid');
    return { ticket_no: r.ticket_no, subject: r.subject, answered: !!r.responded_at, scale: { min: 1, max: 5 } };
  }

  @Public() @NoTx() @Post('public/csat/:token') @HttpCode(200)
  csat(@Param('token') token: string, @Body() dto: SurveyDto) {
    if (dto.score < 1 || dto.score > 5) throw new BadRequestException('CSAT scores run from 1 to 5');
    return this.svc.answerCsat(token, dto.score, dto.comment);
  }

  @Public() @NoTx() @Post('public/nps/:token') @HttpCode(200)
  nps(@Param('token') token: string, @Body() dto: SurveyDto) { return this.svc.answerNps(token, dto.score, dto.comment); }
}
