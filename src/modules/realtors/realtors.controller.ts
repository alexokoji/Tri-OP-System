import { Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { pageOf, today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { RealtorsService } from './realtors.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const sourceFields = { referral_code: z.string().max(40).optional(), campaign_slug: z.string().max(40).optional() };
const person = { name: z.string().min(2), phone: z.string().min(7), email: z.string().email().optional(), how_heard: z.string().max(200).optional(), address: z.string().trim().max(300).optional() };

class RegisterDto extends createZodDto(z.object({ ...person, ...sourceFields, walk_in: z.boolean().optional(), received_by: z.string().uuid().optional(), onboarding_batch: z.string().max(40).optional() })) {}
class ImportDto extends createZodDto(z.object({ csv: z.string().min(10).max(2_000_000) })) {}
class PublicSignupDto extends createZodDto(z.object({ ...person, ref: z.string().max(40).optional(), c: z.string().max(40).optional(), ml: z.string().max(20).optional() })) {}
class RealtorPatchDto extends createZodDto(z.object({ name: z.string().min(2), email: z.string().email(), onboarding_batch: z.string().max(40).nullable(), how_heard: z.string().max(200), home_address: z.string().trim().max(300).nullable() }).partial()) {}
class ItemDto extends createZodDto(z.object({ done: z.boolean().default(true), done_on: date.optional(), note: z.string().max(500).optional() })) {}
class SideStateDto extends createZodDto(z.object({ state: z.enum(['inactive', 'exited', 'reactivate']), reason: z.string().min(3) })) {}
class CorrectionDto extends createZodDto(z.object({ ...sourceFields, walk_in: z.boolean().optional(), received_by: z.string().uuid().optional(), reason: z.string().min(10, 'Explain the obvious error') })) {}
class CampaignDto extends createZodDto(z.object({
  kind: z.enum(['consultant', 'brand']), name: z.string().min(2), consultant_name: z.string().optional(), consultant_contact: z.string().optional(),
  platform: z.string().optional(), starts_on: date.optional(), ends_on: date.optional(), budget_kobo: z.number().int().min(0).optional(), spend_kobo: z.number().int().min(0).optional(),
})) {}
class CampaignPatchDto extends createZodDto(z.object({
  name: z.string().min(2), consultant_name: z.string().nullable(), consultant_contact: z.string().nullable(), platform: z.string().nullable(),
  starts_on: date.nullable(), ends_on: date.nullable(), budget_kobo: z.number().int().min(0), spend_kobo: z.number().int().min(0), active: z.boolean(),
}).partial()) {}
class EventDto extends createZodDto(z.object({
  kind: z.enum(['onboarding_session', 'cbt', 'site_tour']), title: z.string().min(2), starts_at: z.string().datetime(), ends_at: z.string().datetime().optional(),
  location: z.string().optional(), batch: z.string().optional(), cbt_no: z.number().int().min(1).max(3).optional(),
})) {}
class InviteDto extends createZodDto(z.object({ realtor_ids: z.array(z.string().uuid()).optional(), batch: z.string().optional(), stage: z.string().optional() })) {}
class AttendanceDto extends createZodDto(z.object({ attendance: z.array(z.object({ realtor_id: z.string().uuid(), attended: z.boolean() })).min(1) })) {}
class MessageDto extends createZodDto(z.object({
  channel: z.enum(['sms', 'email', 'whatsapp']), subject: z.string().optional(), body: z.string().min(3).max(1000),
  stage: z.string().optional(), batch: z.string().optional(), source: z.string().optional(), realtor_ids: z.array(z.string().uuid()).max(2000).optional(),
})) {}

@ApiTags('Realtors (TARP)') @ApiBearerAuth() @Controller()
export class RealtorsController {
  constructor(private db: DbService, private svc: RealtorsService, private audit: AuditService) {}

  // ── Public Form A (replaces the Google Form). Authenticated by the company form key; the link or code decides the source. ──
  @Public() @NoTx() @Post('public/realtor-signup') @HttpCode(201)
  async publicSignup(@Body() dto: PublicSignupDto, @Headers('x-form-key') key: string) {
    if (!key) throw new UnauthorizedException('Missing form key');
    const company = (await this.db.system(`SELECT id FROM companies WHERE settings->>'web_form_key' = $1`, [key])).rows[0];
    if (!company) throw new UnauthorizedException('Invalid form key');
    return this.db.runInTenant(company.id, undefined, async () => {
      try {
        // a tracking link from Marketing: it decides the campaign when the form was opened without one, and is remembered on the recruit
        const k: any = dto.ml ? await this.db.one(`SELECT k.id, rc.slug FROM mkt_links k LEFT JOIN consultant_campaigns rc ON rc.id = k.recruit_campaign_id WHERE k.code = upper($1)`, [dto.ml]) : null;
        const r = await this.svc.register({ name: dto.name, phone: dto.phone, email: dto.email, how_heard: dto.how_heard, address: dto.address, referral_code: dto.ref, campaign_slug: dto.c || k?.slug || undefined }, null);
        if (k) await this.db.query(`UPDATE realtors SET link_id = $2 WHERE id = $1`, [r.id, k.id]);
        return { received: true, reference: r.id.slice(0, 8).toUpperCase() };
      } catch (e: any) {
        if (e?.status === 409) return { received: true, already_registered: true };   // do not reveal who is registered
        throw e;
      }
    });
  }

  @Public() @NoTx() @Get('public/realtor-form-info')
  async formInfo(@Query('c') slug: string, @Query('ref') ref: string, @Query('full') full: string, @Headers('x-form-key') key: string) {
    const company = key ? (await this.db.system(`SELECT id FROM companies WHERE settings->>'web_form_key' = $1`, [key])).rows[0] : null;
    if (!company) throw new UnauthorizedException('Invalid form key');
    const c = slug ? (await this.db.system(`SELECT name, kind FROM consultant_campaigns WHERE slug = $1 AND company_id = $2 AND active`, [slug, company.id])).rows[0] : null;
    const up = ref ? (await this.db.system(`SELECT name FROM realtors WHERE referral_code = $1 AND company_id = $2 AND stage IN ('inducted','maverick')`, [ref.trim().toUpperCase(), company.id])).rows[0] : null;
    const base = { valid_campaign: !!c, campaign_name: c?.name ?? null };
    // full=1 (the Form A page): also the campaign kind and the referrer, so the page can show which source applies
    return full ? { ...base, campaign_kind: c?.kind ?? null, valid_referral: !!up, referrer_name: up?.name ?? null } : base;
  }

  // ── Registration and pipeline ──
  @Post('realtors') @Can('realtors', 'create')
  register(@Body() dto: RegisterDto, @CurrentUser() u: AuthUser) { return this.svc.register(dto, u.id); }

  /** Imports realtors that already exist. Only the TARP admin (who can induct) may, because it brings people in at any stage. */
  @Post('realtors/import') @Can('realtors', 'induct')
  importExisting(@Body() dto: ImportDto, @CurrentUser() u: AuthUser) { return this.svc.importCsv(dto.csv, u.id); }

  @Get('realtors') @Can('realtors', 'view')
  async list(@Query() q: Record<string, string>) {
    const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
    const w: string[] = ['TRUE']; const p: any[] = [];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace(/\?/g, `$${p.length}`)); };
    // Tabs: entry, onboarding, associates, mavericks
    const tab: Record<string, string[]> = { entry: ['entry_registered'], onboarding: ['onboarding', 'ready_for_induction'], associates: ['inducted'], mavericks: ['maverick'] };
    if (q.tab && tab[q.tab]) add('r.stage = ANY(?::text[])', tab[q.tab]);
    if (q.stage) add('r.stage = ?', q.stage);
    if (q.source) add('r.source = ?', q.source);
    if (q.campaign_id) add('r.source_campaign_id = ?', q.campaign_id);
    if (q.upline_id) add('r.upline_id = ?', q.upline_id);
    if (q.batch) add('r.onboarding_batch = ?', q.batch);
    if (q.from) add('r.created_at::date >= ?::date', q.from);
    if (q.to) add('r.created_at::date <= ?::date', q.to);
    if (q.q) add('(r.name ILIKE ? OR r.phone ILIKE ? OR r.email ILIKE ? OR r.referral_code ILIKE ?)', `%${q.q}%`);
    const rows = await this.db.rows(
      `SELECT r.id, r.name, r.phone, r.email, r.stage, r.source, r.onboarding_batch, r.referral_code, r.created_at, r.last_activity_at,
              r.upline_id, r.source_realtor_id, r.source_campaign_id, r.source_staff_id, r.referral_earner_type, r.how_heard, r.created_by, r.home_address,
              r.stage_before_inactive, r.induction_requested_at, r.inducted_at, r.tripay_realtor_ref,
              up.name AS upline_name, c.name AS campaign_name,
              (SELECT count(*)::int FROM onboarding_items i WHERE i.realtor_id = r.id AND i.done_on IS NOT NULL) AS items_done,
              (SELECT coalesce(json_object_agg(i.item_key, i.done_on), '{}'::json) FROM onboarding_items i WHERE i.realtor_id = r.id) AS items
         FROM realtors r LEFT JOIN realtors up ON up.id = r.upline_id LEFT JOIN consultant_campaigns c ON c.id = r.source_campaign_id
        WHERE ${w.join(' AND ')} ORDER BY r.created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
    return { data: rows, checklist_size: 9 };
  }

  @Get('realtors/board') @Can('realtors', 'view')
  async board() {
    const stages = await this.db.rows(`SELECT stage, count(*)::int AS n FROM realtors GROUP BY stage`);
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const days = Number(co?.settings?.realtor_stall_days ?? 14);
    const stalled = await this.db.one(`SELECT count(*)::int AS n FROM realtors WHERE stage IN ('entry_registered','onboarding','ready_for_induction') AND last_activity_at < now() - ($1::text || ' days')::interval`, [String(days)]);
    const order = ['entry_registered', 'onboarding', 'ready_for_induction', 'inducted', 'maverick', 'inactive', 'exited'];
    return { stages: order.map((s) => ({ stage: s, count: stages.find((x: any) => x.stage === s)?.n ?? 0 })), stalled: stalled!.n, stall_days: days };
  }

  @Get('realtors/reports/recruitment') @Can('realtors', 'view')
  recruitment(@Query('from') from = `${today().slice(0, 4)}-01-01`, @Query('to') to = today()) { return this.svc.recruitmentReport(from, to); }

  @Get('realtors/reports/consultant-statement') @Can('realtors', 'view')
  statement(@Query('campaign_id') campaignId: string, @Query('month') month = today().slice(0, 7)) {
    if (!campaignId) throw new BadRequestException('campaign_id is required');
    return this.svc.consultantStatement(campaignId, month);
  }

  @Get('realtors/campaigns') @Can('realtors', 'view')
  async campaigns() {
    return { data: await this.db.rows(
      `SELECT c.*, count(r.id)::int AS recruits FROM consultant_campaigns c LEFT JOIN realtors r ON r.source_campaign_id = c.id GROUP BY c.id ORDER BY c.created_at DESC`) };
  }

  @Post('realtors/campaigns') @Can('realtors', 'campaigns')
  createCampaign(@Body() dto: CampaignDto, @CurrentUser() u: AuthUser) { return this.svc.createCampaign(dto, u.id); }

  /** Removes a campaign that no realtor or link depends on. */
  @Delete('realtors/campaigns/:id') @Can('realtors', 'campaigns')
  async removeCampaign(@Param('id') id: string) {
    const c: any = await this.db.one(`SELECT id, name FROM consultant_campaigns WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Campaign not found');
    const used = await this.db.one(`SELECT count(*)::int AS n FROM realtors WHERE source_campaign_id = $1 OR referral_earner_campaign_id = $1`, [id]);
    if (used!.n) throw new ConflictException(`${used!.n} realtor(s) came through "${c.name}", so it is kept. Switch it off instead.`);
    const r = await this.db.attempt(async () => this.db.query(`DELETE FROM consultant_campaigns WHERE id = $1`, [id]));
    if (!r.ok) throw new ConflictException(`"${c.name}" is used by other records and cannot be deleted. Switch it off instead.`);
    await this.audit.record({ action: 'campaign.deleted', entity: 'campaign', entityId: id, meta: { name: c.name } });
    return { id, deleted: true };
  }

  @Patch('realtors/campaigns/:id') @Can('realtors', 'campaigns')
  updateCampaign(@Param('id') id: string, @Body() dto: CampaignPatchDto) { return this.svc.updateCampaign(id, { ...dto }); }

  /** The company's public form key, which the Form A links carry so the public page can submit. */
  @Get('realtors/form-key') @Can('realtors', 'view')
  async formKey() {
    const co = await this.db.one(`SELECT settings->>'web_form_key' AS key FROM companies WHERE id = $1`, [this.db.companyId]);
    return { form_key: co?.key ?? null };
  }

  @Get('realtors/events') @Can('realtors', 'view')
  async events(@Query('from') from = today(), @Query('to') to = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10)) {
    return { data: await this.svc.eventsBetween(from, to) };
  }

  @Post('realtors/events') @Can('realtors', 'edit')
  createEvent(@Body() dto: EventDto, @CurrentUser() u: AuthUser) { return this.svc.createEvent(dto, u.id); }

  @Post('realtors/events/:id/invite') @Can('realtors', 'edit')
  invite(@Param('id') id: string, @Body() dto: InviteDto) { return this.svc.invite(id, dto); }

  @Post('realtors/events/:id/remind') @Can('realtors', 'edit')
  remind(@Param('id') id: string) { return this.svc.remindEvent(id); }

  @Delete('realtors/events/:id') @Can('realtors', 'edit')
  deleteEvent(@Param('id') id: string) { return this.svc.deleteEvent(id); }

  @Post('realtors/events/:id/attendance') @Can('realtors', 'edit')
  attendance(@Param('id') id: string, @Body() dto: AttendanceDto, @CurrentUser() u: AuthUser) { return this.svc.markAttendance(id, dto.attendance, u.id); }

  @Get('realtors/events/:id') @Can('realtors', 'view')
  async event(@Param('id') id: string) {
    const e = await this.db.one(`SELECT * FROM realtor_events WHERE id = $1`, [id]);
    if (!e) throw new NotFoundException('Event not found');
    const invitees = await this.db.rows(`SELECT r.id, r.name, r.phone, i.status, i.reminded_at FROM realtor_event_invites i JOIN realtors r ON r.id = i.realtor_id WHERE i.event_id = $1 ORDER BY r.name`, [id]);
    return { ...e, invitees };
  }

  @Post('realtors/messages') @Can('realtors', 'message')
  message(@Body() dto: MessageDto) { return this.svc.bulkMessage(dto); }

  @Get('realtors/:id') @Can('realtors', 'view')
  async get(@Param('id') id: string) {
    const r = await this.db.one(
      `SELECT r.*, up.name AS upline_name, c.name AS campaign_name, c.kind AS campaign_kind, c.consultant_name, sf.full_name AS received_by_name
         FROM realtors r LEFT JOIN realtors up ON up.id = r.upline_id LEFT JOIN consultant_campaigns c ON c.id = r.source_campaign_id LEFT JOIN users sf ON sf.id = r.source_staff_id
        WHERE r.id = $1`, [id]);
    if (!r) throw new NotFoundException('Realtor not found');
    const [checklist, history, messages, corrections, downline, events] = await Promise.all([
      this.svc.checklist(id),
      this.db.rows(`SELECT h.*, u.full_name AS actor_name FROM realtor_stage_history h LEFT JOIN users u ON u.id = h.actor_id WHERE realtor_id = $1 ORDER BY h.id`, [id]),
      this.db.rows(`SELECT id, channel, subject, body, status, related_type, created_at FROM outbound_messages WHERE realtor_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
      this.db.rows(`SELECT * FROM realtor_source_corrections WHERE realtor_id = $1 ORDER BY at`, [id]),
      this.db.rows(`SELECT id, name, stage FROM realtors WHERE upline_id = $1 ORDER BY created_at`, [id]),
      this.db.rows(`SELECT e.id, e.title, e.kind, e.starts_at, i.status FROM realtor_event_invites i JOIN realtor_events e ON e.id = i.event_id WHERE i.realtor_id = $1 ORDER BY e.starts_at DESC`, [id]),
    ]);
    const { phone_norm, ...rest } = r;
    return { ...rest, source_locked: true, checklist, history, messages, source_corrections: corrections, direct_recruits: downline, events };
  }

  @Patch('realtors/:id') @Can('realtors', 'edit')
  async patch(@Param('id') id: string, @Body() dto: RealtorPatchDto) {
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) { if (v !== undefined) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    if (!sets.length) return { id };
    const r = await this.db.one(`UPDATE realtors SET ${sets.join(', ')}, last_activity_at = now() WHERE id = $1 RETURNING id, name, email, onboarding_batch, home_address`, p);
    if (!r) throw new NotFoundException('Realtor not found');
    return r;
  }

  @Post('realtors/:id/checklist/:key') @Can('realtors', 'edit')
  item(@Param('id') id: string, @Param('key') key: string, @Body() dto: ItemDto, @CurrentUser() u: AuthUser) { return this.svc.setItem(id, key, dto.done, dto, u.id); }

  @Post('realtors/:id/state') @Can('realtors', 'edit')
  state(@Param('id') id: string, @Body() dto: SideStateDto, @CurrentUser() u: AuthUser) { return this.svc.setSideState(id, dto.state, dto.reason, u.id); }

  /** Approving Form C: asks Tri-Pay to create the Associate account and referral code. */
  @Post('realtors/:id/induct') @Can('realtors', 'induct')
  induct(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.induct(id, u.id); }

  @Post('realtors/:id/source-correction') @Can('realtors', 'correct_source')
  correct(@Param('id') id: string, @Body() dto: CorrectionDto, @CurrentUser() u: AuthUser) { return this.svc.requestSourceCorrection(id, dto, u); }
}
