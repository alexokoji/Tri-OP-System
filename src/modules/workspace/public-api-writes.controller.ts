import { BadRequestException, Body, ConflictException, Controller, Get, Headers, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Res, UnprocessableEntityException, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { normalizePhone, today } from '../../common/util';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { NoTx, Public } from '../../platform/auth/decorators';
import { FilesService } from '../../platform/files/files.service';
import { CLIENT_COLS, mergeProfile, registrationChecklist, shapeClient } from '../crm/client-profile';
import { CrmService } from '../crm/crm.service';
import { ReferralService } from './referral.service';
import { InspectionCodesService } from './inspection-codes.service';
import { InspectionsService } from '../inventory/inspections.service';
import { RealtorsService } from '../realtors/realtors.service';
import { ApiKeysService } from './api-keys.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const short = (n = 120) => z.string().trim().max(n).optional();

class InspectionBookingDto extends createZodDto(z.object({
  name: z.string().trim().min(2).max(200), phone: z.string().trim().min(5).max(40), email: z.string().email().optional().or(z.literal('')), location: short(200),
  estate_id: z.string().uuid().optional(), estate_code: short(20), plot_ids: z.array(z.string().uuid()).max(20).optional(),
  preferred_date: date, preferred_time: z.string().regex(/^[0-2]\d:[0-5]\d$/).optional(), mode: z.enum(['physical', 'virtual']).optional(), notes: short(1000), campaign: short(200),
}).refine((v) => !!v.estate_id || !!v.estate_code, 'Say which estate: estate_id or estate_code')) {}

const nok = z.object({ name: short(120), relationship: short(60), phone: short(30), email: z.string().email().optional().or(z.literal('')), address: short(300) }).partial();
class ClientRegistrationDto extends createZodDto(z.object({
  name: z.string().trim().min(2).max(200), phone: z.string().trim().min(5).max(40), email: z.string().email().optional().or(z.literal('')), address: short(500),
  title: short(20), gender: z.preprocess((g) => (typeof g === 'string' ? (g.trim().toLowerCase() || undefined) : g), z.enum(['male', 'female', 'other']).optional()), date_of_birth: date.optional(), marital_status: short(30), nationality: short(60), state_of_origin: short(60),
  occupation: short(120), employer: short(160), alternate_phone: short(30), nin: z.string().regex(/^\d{11}$/, 'The NIN is 11 digits').optional(), id_type: short(40), id_number: short(60),
  next_of_kin: nok.optional(), referral_code: short(40), signature_name: short(200), terms_accepted: z.boolean().optional(), inspection_code: short(20),
  extra: z.record(z.any()).optional(),
  /** The plots chosen on the form's plot step (Tri-OP plot ids). They are checked and kept on the inspection. */
  plot_ids: z.array(z.string().uuid()).max(20).optional(),
  /** Where and when the person wants to inspect. When the form is sent with no inspection yet, Tri-OP books it here and makes the code. */
  inspection: z.object({ estate_id: z.string().uuid().optional(), estate_code: short(20), plot_ids: z.array(z.string().uuid()).max(20).optional(), preferred_date: date.optional(),
    preferred_time: z.string().regex(/^[0-2]\d:[0-5]\d$/).optional(), mode: z.enum(['physical', 'virtual']).optional(), notes: short(1000) })
    .refine((v) => !!v.estate_id || !!v.estate_code, 'Say which estate: estate_id or estate_code').optional(),
})) {}

class RealtorApplicationDto extends createZodDto(z.object({
  name: z.string().trim().min(2).max(200), phone: z.string().trim().min(5).max(40), email: z.string().email(), city_state: z.string().trim().min(2).max(200),
  sales_experience: short(120), referred_by: short(40), campaign: short(60), terms_accepted: z.literal(true, { errorMap: () => ({ message: 'The terms must be accepted' }) }),
})) {}

class PurchaseDto extends createZodDto(z.object({
  inspection_code: z.string().trim().min(8).max(20), plots: z.array(z.object({
    plot_id: z.string().uuid(), plan_ref: z.string().max(60).optional(), plan_name: z.string().max(120).optional(),
    months: z.number().int().min(0).max(120).optional(), interest_pct: z.number().min(0).max(100).optional(),
    price_kobo: z.number().int().positive().optional(),
    installments: z.array(z.object({ due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amount_kobo: z.number().int().positive() })).min(1).max(120).optional(),
  })).min(1).max(20),
  plan_ref: z.string().max(60).optional(), deposit_kobo: z.number().int().min(0).optional(), realtor_ref: z.string().max(60).optional(), external_ref: z.string().max(100).optional(),
})) {}

/**
 * What the website and Tri-Pay send in: the inspection booking, the client's details and documents, realtor applications, and purchases made
 * with an inspection code. Every write can carry an Idempotency-Key, and the audit trail names the integration as the actor.
 */
@ApiTags('Integration API v1') @Controller('api/v1')
export class PublicApiWritesController {
  constructor(private db: DbService, private keys: ApiKeysService, private audit: AuditService, private crm: CrmService, private inspections: InspectionsService, private realtors: RealtorsService, private files: FilesService, private referrals: ReferralService) {}
  private idem(h?: string) { return h ? h.slice(0, 120) : undefined; }

  // ── inspections:write ──
  /** The inspection form: finds or creates the person's lead, books the inspection, makes its code, and sends it by SMS and email. */
  @Public() @NoTx() @Post('inspections') @HttpCode(201)
  book(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Headers('idempotency-key') ik: string, @Body() dto: InspectionBookingDto, @Res({ passthrough: true }) res: any) {
    return this.keys.run(a, k, 'inspections:write', res, async () => {
      const actor = await this.keys.serviceActor();
      const estate: any = await this.db.one(`SELECT id, code, name FROM estates WHERE ${dto.estate_id ? 'id = $1' : 'upper(code) = upper($1)'}`, [dto.estate_id ?? dto.estate_code]);
      if (!estate) throw new NotFoundException('Estate not found');
      let plotIds: string[] = [];
      if (dto.plot_ids?.length) {
        plotIds = (await this.db.rows<{ id: string }>(`SELECT id FROM plots WHERE estate_id = $1 AND id = ANY($2::uuid[])`, [estate.id, dto.plot_ids])).map((p) => p.id);
        if (plotIds.length !== new Set(dto.plot_ids).size) throw new BadRequestException('One of the plots is not in that estate');
      }
      const phone = normalizePhone(dto.phone); if (!phone) throw new BadRequestException('The phone number is not valid');
      const client: any = await this.db.one(`SELECT id FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [phone]);
      let lead: any = await this.db.one(`SELECT id FROM leads WHERE phone_norm = $1 AND deleted_at IS NULL AND stage_key NOT IN ('won','lost') ORDER BY created_at DESC LIMIT 1`, [phone]);
      if (lead) await this.db.query(`UPDATE leads SET email = coalesce(email, $2), location = coalesce($3, location), ready_for_inspection = true, last_activity_at = now() WHERE id = $1`, [lead.id, dto.email || null, dto.location || null]);
      else if (!client) lead = await this.crm.capture({ name: dto.name, phone: dto.phone, email: dto.email || undefined, source: 'website', campaign: dto.campaign, property_interest: estate.name, location: dto.location, ready_for_inspection: true }, actor.id);
      if (dto.preferred_date < today()) throw new BadRequestException('Choose a date that has not passed');
      const ins = await this.inspections.book({ lead_id: lead?.id, client_id: client?.id, estate_id: estate.id, date: dto.preferred_date, time: dto.preferred_time ?? '10:00', notes: dto.notes, mode: dto.mode ?? 'physical', source: 'website', interest_plot_ids: plotIds }, actor);
      const sent = await this.db.one(`SELECT code_sent_at FROM site_inspections WHERE id = $1`, [ins.id]);
      return { data: { inspection_id: ins.id, subscription_id: ins.id, checkout_url: InspectionCodesService.checkoutUrl(ins.id), inspection_code: ins.inspection_code, estate: { id: estate.id, code: estate.code, name: estate.name }, scheduled_date: ins.scheduled_date, scheduled_time: ins.scheduled_time, mode: ins.mode, code_sent: !!sent?.code_sent_at } };
    }, this.idem(ik));
  }

  // ── clients:write ──
  /** Is this realtor referral code valid? The website calls it as the customer types, so a wrong code is caught before the form is sent. Tri-Pay answers when it is connected. */
  @Public() @NoTx() @Get('referral-codes/:code')
  referralCode(@Param('code') code: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.keys.run(a, k, 'clients:write', res, async () => { const r = await this.referrals.check(code); return { 'is-valid': r.valid, data: { code: r.code, valid: r.valid } }; });
  }

  /** The client form: creates the client (or updates the one with this phone number) with everything they filled in. Send an inspection_code to tie them to that inspection. */
  @Public() @NoTx() @Post('clients') @HttpCode(201)
  registerClient(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Headers('idempotency-key') ik: string, @Body() dto: ClientRegistrationDto, @Res({ passthrough: true }) res: any) {
    return this.keys.run(a, k, 'clients:write', res, async () => {
      const actor = await this.keys.serviceActor();
      const phone = normalizePhone(dto.phone); if (!phone) throw new BadRequestException('The phone number is not valid');
      const ins: any = dto.inspection_code ? await this.db.one(`SELECT id, lead_id, client_id FROM site_inspections WHERE inspection_code = $1`, [dto.inspection_code.trim().toUpperCase()]) : null;
      if (dto.inspection_code && !ins) throw new NotFoundException('Unknown inspection code');
      // The plots chosen on the form's plot step: all must be in the inspection's estate and still free (or already this person's). A taken plot sends the visitor back to the map.
      let formPlots: string[] = [];
      if (ins && dto.plot_ids?.length) {
        const insFull: any = await this.db.one(`SELECT estate_id, interest_plot_ids, plot_id FROM site_inspections WHERE id = $1`, [ins.id]);
        const mine = new Set<string>([...(insFull?.interest_plot_ids ?? []), ...(insFull?.plot_id ? [insFull.plot_id] : [])]);
        const want = [...new Set(dto.plot_ids)];
        const rows = await this.db.rows<{ id: string; status: string; estate_id: string }>(`SELECT id, status, estate_id FROM plots WHERE id = ANY($1::uuid[])`, [want]);
        if (rows.length !== want.length || rows.some((r) => r.estate_id !== insFull?.estate_id)) throw new BadRequestException('One of the plots is not in that estate');
        const taken = rows.filter((r) => !(r.status === 'available' || (mine.has(r.id) && r.status === 'reserved'))).map((r) => r.id);
        if (taken.length) throw new ConflictException({ error: 'plots_taken', message: taken.length === 1 ? 'That plot has just been taken. Please choose another.' : 'Some of those plots have just been taken. Please choose others.', takenIds: taken });
        formPlots = want;
      }
      // A referral code that is not valid stops the form from being saved, so the referral details Tri-Pay receives are always real
      if (dto.referral_code?.trim()) {
        const chk = await this.referrals.check(dto.referral_code);
        if (!chk.valid) throw new BadRequestException({ message: 'The referral code is not valid. Check it with your realtor, or leave it blank.', field: 'referral_code', 'is-valid': false });
      }
      const referrer: any = dto.referral_code ? await this.db.one(`SELECT id, name FROM realtors WHERE referral_code = $1 AND stage IN ('inducted','maverick')`, [dto.referral_code.trim().toUpperCase()]) : null;
      const sent: Record<string, any> = { title: dto.title, gender: dto.gender, date_of_birth: dto.date_of_birth, marital_status: dto.marital_status, nationality: dto.nationality, state_of_origin: dto.state_of_origin, occupation: dto.occupation, employer: dto.employer,
        alternate_phone: dto.alternate_phone, nin: dto.nin, id_type: dto.id_type, id_number: dto.id_number, next_of_kin: dto.next_of_kin };
      if (referrer) sent.referral = { code: dto.referral_code!.trim().toUpperCase(), realtor_id: referrer.id, name: referrer.name }; else if (dto.referral_code) sent.referral = { code: dto.referral_code.trim().toUpperCase() };
      if (dto.signature_name || dto.terms_accepted) sent.website_form = { source: 'website', signature_name: dto.signature_name, terms_accepted: !!dto.terms_accepted, signed_on: today(), ...(dto.extra ? { extra: dto.extra } : {}) };
      const existing: any = await this.db.one(`SELECT id, profile, kyc FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL FOR UPDATE`, [phone]);
      let id: string; let created = false;
      if (existing) {
        id = existing.id;
        const kyc = { ...(existing.kyc ?? {}), ...(dto.address ? { address: dto.address } : {}) };
        await this.db.query(`UPDATE clients SET name = $2, email = coalesce($3, email), profile = $4, kyc = $5 WHERE id = $1`, [id, dto.name, dto.email || null, JSON.stringify(mergeProfile(existing.profile ?? {}, sent)), JSON.stringify(kyc)]);
        await this.audit.record({ action: 'client.updated', entity: 'client', entityId: id, meta: { via: 'api', fields: Object.keys(sent).filter((x) => sent[x] !== undefined) } });
      } else {
        const lead: any = ins?.lead_id ? await this.db.one(`SELECT assigned_to FROM leads WHERE id = $1`, [ins.lead_id]) : null;
        const r = await this.db.one(`INSERT INTO clients (company_id, name, phone, phone_norm, email, assigned_officer_id, kyc, profile) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [this.db.companyId, dto.name, dto.phone, phone, dto.email || null, lead?.assigned_to ?? null, JSON.stringify({ address: dto.address ?? null, docs: {} }), JSON.stringify(mergeProfile({}, sent))]);
        id = r!.id; created = true;
        await this.audit.record({ action: 'client.created', entity: 'client', entityId: id, after: { name: dto.name, via: 'api' } });
      }
      // Every completed form ends with an inspection code: the one they quoted, the one they already have, or a new one made now.
      let insId: string | null = ins?.id ?? null; let justBooked = false;
      if (!insId) {
        const mine: any = await this.db.one(`SELECT i.id FROM site_inspections i LEFT JOIN leads l ON l.id = i.lead_id WHERE i.status <> 'cancelled' AND (i.client_id = $1 OR l.phone_norm = $2) ORDER BY (i.status = 'scheduled') DESC, i.created_at DESC LIMIT 1`, [id, phone]);
        insId = mine?.id ?? null;
      }
      if (!insId && dto.inspection) {
        const bk = dto.inspection;
        const estate: any = await this.db.one(`SELECT id FROM estates WHERE ${bk.estate_id ? 'id = $1' : 'upper(code) = upper($1)'}`, [bk.estate_id ?? bk.estate_code]);
        if (!estate) throw new NotFoundException('Estate not found');
        let plotIds: string[] = [];
        if (bk.plot_ids?.length) {
          plotIds = (await this.db.rows<{ id: string }>(`SELECT id FROM plots WHERE estate_id = $1 AND id = ANY($2::uuid[])`, [estate.id, bk.plot_ids])).map((p) => p.id);
          if (plotIds.length !== new Set(bk.plot_ids).size) throw new BadRequestException('One of the plots is not in that estate');
        }
        const when = bk.preferred_date ?? today();
        if (when < today()) throw new BadRequestException('Choose a date that has not passed');
        insId = (await this.inspections.book({ client_id: id, estate_id: estate.id, date: when, time: bk.preferred_time ?? '10:00', notes: bk.notes, mode: bk.mode ?? 'physical', source: 'website', interest_plot_ids: plotIds }, actor)).id; justBooked = true;
      }
      let insRow: any = null;
      if (insId) {
        const before: any = await this.db.one(`SELECT lead_id, client_id, code_sent_at FROM site_inspections WHERE id = $1`, [insId]);
        await this.db.query(`UPDATE site_inspections SET client_id = coalesce(client_id, $2) WHERE id = $1`, [insId, id]);
        if (formPlots.length) await this.db.query(`UPDATE site_inspections SET interest_plot_ids = $2::uuid[] WHERE id = $1`, [insId, formPlots]);
        if (before?.lead_id) await this.db.query(`UPDATE leads SET client_id = coalesce(client_id, $2), last_activity_at = now() WHERE id = $1`, [before.lead_id, id]);
        // the code goes out again only if it never went out, or the form brought an email address it was not yet sent to
        const emailed = dto.email ? await this.db.one(`SELECT 1 FROM outbound_messages WHERE related_type = 'inspection_code' AND related_id = $1 AND channel = 'email'`, [insId]) : true;
        if (!justBooked && (!before?.code_sent_at || !emailed)) await this.inspections.sendCode(insId);
        insRow = await this.db.one(`SELECT i.id, i.inspection_code, i.status, i.scheduled_date, i.scheduled_time, i.mode, i.code_sent_at, e.id AS estate_id, e.code AS estate_code, e.name AS estate_name FROM site_inspections i JOIN estates e ON e.id = i.estate_id WHERE i.id = $1`, [insId]);
      }
      // Tri-OP adds what the website cannot know to the form's extra answers: the price of each chosen plot as it stands now (in kobo), the totals, and whether they were referred.
      const ch: any = insId ? await this.db.one(`SELECT interest_plot_ids, plot_id FROM site_inspections WHERE id = $1`, [insId]) : null;
      const order: string[] = [...new Set<string>([...(ch?.interest_plot_ids ?? []), ...(ch?.plot_id ? [ch.plot_id] : [])])];
      const found: any[] = order.length ? await this.db.rows(`SELECT p.id, p.plot_number, b.name AS block, p.size_sqm::float AS size_sqm, p.price_kobo FROM plots p LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE p.id = ANY($1::uuid[])`, [order]) : [];
      const chosen = order.map((pid) => found.find((r) => r.id === pid)).filter(Boolean);
      const extra: Record<string, any> = { ...(dto.extra ?? {}) };
      for (const k of Object.keys(extra)) if (/^plot_\d+_(id|number|block|size_sqm|price_kobo)$/.test(k) || ['plots_total_kobo', 'plots_quantity', 'currency', 'referred', 'referral_code'].includes(k)) delete extra[k];
      chosen.forEach((pl, i) => { const n = i + 1; extra[`plot_${n}_id`] = pl.id; extra[`plot_${n}_number`] = pl.plot_number; extra[`plot_${n}_block`] = pl.block ?? null; extra[`plot_${n}_size_sqm`] = pl.size_sqm; extra[`plot_${n}_price_kobo`] = Number(pl.price_kobo); });
      extra.plots_total_kobo = chosen.reduce((t, pl) => t + Number(pl.price_kobo), 0); extra.plots_quantity = chosen.length; extra.currency = 'NGN';
      extra.referred = referrer ? 'yes' : 'no'; if (referrer) extra.referral_code = dto.referral_code!.trim().toUpperCase();
      const cur: any = await this.db.one(`SELECT profile FROM clients WHERE id = $1`, [id]);
      await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify({ ...(cur?.profile ?? {}), website_form: { ...(cur?.profile?.website_form ?? {}), extra } })]);
      const c: any = shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]));
      return { data: { id, client_id: id, created, inspection_code: insRow?.inspection_code ?? null, code_sent: !!insRow?.code_sent_at,
        inspection: insRow ? { id: insRow.id, status: insRow.status, estate: { id: insRow.estate_id, code: insRow.estate_code, name: insRow.estate_name }, scheduled_date: insRow.scheduled_date, scheduled_time: insRow.scheduled_time, mode: insRow.mode } : null,
        subscription_id: insId, checkout_url: insId ? InspectionCodesService.checkoutUrl(insId) : null, registration: registrationChecklist(c.profile) } };
    }, this.idem(ik));
  }

  /** The passport photograph (a picture) or the ID document (PDF or picture), sent as multipart form data in the field "file". */
  @Public() @NoTx() @Post('clients/:id/photo') @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } }))
  photo(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @UploadedFile() file: any, @Res({ passthrough: true }) res: any) {
    return this.document(id, a, k, file, res, 'photo');
  }
  @Public() @NoTx() @Post('clients/:id/identity-document') @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } }))
  identity(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @UploadedFile() file: any, @Res({ passthrough: true }) res: any) {
    return this.document(id, a, k, file, res, 'identity');
  }
  private document(id: string, a: string, k: string, file: any, res: any, kind: 'photo' | 'identity') {
    return this.keys.run(a, k, 'clients:write', res, async () => {
      const actor = await this.keys.serviceActor();
      const c: any = await this.db.one(`SELECT id, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!c) throw new NotFoundException('Client not found');
      const up: any = await this.files.upload(actor as any, file);
      const f = await this.files.assertUsable(up.ref, actor);
      if (kind === 'photo') {
        if (!/^image\/(png|jpeg|gif|webp)$/.test(f.content_type)) throw new BadRequestException('The photograph must be a PNG, JPG, GIF or WebP picture');
        await this.files.attach(up.ref, 'client_photo', id, actor);
        await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify({ ...(c.profile ?? {}), photo_file_id: f.id })]);
        await this.audit.record({ action: 'client.photo_set', entity: 'client', entityId: id, meta: { via: 'api' } });
      } else {
        if (!/^(application\/pdf|image\/(png|jpeg|gif|webp))$/.test(f.content_type)) throw new BadRequestException('The ID document must be a PDF or a picture (PNG, JPG, GIF or WebP)');
        await this.files.attach(up.ref, 'client_nin_document', id, actor);
        await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify({ ...(c.profile ?? {}), nin_doc: { file_id: f.id, name: f.name, content_type: f.content_type, size_bytes: f.size_bytes, added_at: new Date().toISOString() } })]);
        await this.audit.record({ action: 'client.nin_document_set', entity: 'client', entityId: id, meta: { name: f.name, via: 'api' } });
      }
      const p: any = shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]))!.profile;
      return { data: { id, registration: registrationChecklist(p) } };
    });
  }

  // ── realtors:write ──
  /** The TARP application form. A phone number that is already registered is thanked and not repeated (nothing is revealed about who is registered). */
  @Public() @NoTx() @Post('realtors/applications') @HttpCode(201)
  application(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Headers('idempotency-key') ik: string, @Body() dto: RealtorApplicationDto, @Res({ passthrough: true }) res: any) {
    return this.keys.run(a, k, 'realtors:write', res, async () => {
      const actor = await this.keys.serviceActor();
      const r = await this.db.attempt(() => this.realtors.register({ name: dto.name, phone: dto.phone, email: dto.email, address: dto.city_state, referral_code: dto.referred_by, campaign_slug: dto.campaign,
        application: { form: 'website', sales_experience: dto.sales_experience ?? null, referred_by_code: dto.referred_by ?? null, city_state: dto.city_state, terms_accepted_at: new Date().toISOString() } }, actor.id));
      if (!r.ok) { if (r.error?.status === 409) return { data: { received: true, already_registered: true } }; throw r.error; }
      return { data: { received: true, application_id: r.value.id, reference: r.value.id.slice(0, 8).toUpperCase(), stage: r.value.stage } };
    }, this.idem(ik));
  }

  // ── sales:write ──
  /**
   * A purchase made on Tri-Pay with an inspection code: one sale for each plot, in the client's name, from the estate they inspected. Nothing is
   * created unless every plot works. Payments then come back through Tri-Pay's signed payment events, keyed by the sale number.
   */
  @Public() @NoTx() @Post('purchases') @HttpCode(201)
  purchase(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Headers('idempotency-key') ik: string, @Body() dto: PurchaseDto, @Res({ passthrough: true }) res: any) {
    return this.keys.run(a, k, 'sales:write', res, async () => {
      const actor = await this.keys.serviceActor();
      const code = dto.inspection_code.trim().toUpperCase();
      const i: any = await this.db.one(`SELECT i.*, l.assigned_to AS lead_officer, l.client_id AS lead_client FROM site_inspections i LEFT JOIN leads l ON l.id = i.lead_id WHERE i.inspection_code = $1`, [code]);
      if (!i) throw new NotFoundException('Unknown inspection code');
      const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
      if (co?.settings?.require_inspection_for_purchase !== false && i.status !== 'completed') throw new UnprocessableEntityException(i.status === 'cancelled' ? 'That inspection was cancelled' : 'The inspection has not been done yet. A purchase can be made after the inspection.');
      const clientId = i.client_id ?? i.lead_client;
      if (!clientId) throw new UnprocessableEntityException('The client form has not been completed for this inspection code');
      const client: any = await this.db.one(`SELECT id, assigned_officer_id FROM clients WHERE id = $1 AND deleted_at IS NULL`, [clientId]);
      if (!client) throw new NotFoundException('Client not found');
      const officer = i.officer_id ?? i.lead_officer ?? client.assigned_officer_id ?? actor.id;
      const estateDep: any = await this.db.one(`SELECT initial_deposit_pct FROM estates WHERE id = $1`, [i.estate_id]);
      const depPct = Number(estateDep?.initial_deposit_pct ?? 0) > 0 ? Number(estateDep.initial_deposit_pct) : undefined;      // the estate's initial deposit; the plan spreads the rest
      const out: any[] = [];
      for (const pl of dto.plots) {
        const plot: any = await this.db.one(`SELECT id, estate_id FROM plots WHERE id = $1`, [pl.plot_id]);
        if (!plot) throw new NotFoundException(`Plot ${pl.plot_id} not found`);
        if (plot.estate_id !== i.estate_id) throw new UnprocessableEntityException('That plot is not in the estate that was inspected');
        const { sale } = await this.crm.saleForClient(clientId, { plot_id: pl.plot_id, plan_ref: pl.plan_ref ?? dto.plan_ref, plan_name: pl.plan_name, months: pl.months, interest_pct: pl.interest_pct, price_kobo: pl.price_kobo, installments: pl.installments, deposit_kobo: dto.deposit_kobo, deposit_pct: depPct, realtor_ref: dto.realtor_ref }, officer);
        if (dto.external_ref) await this.db.query(`UPDATE sales SET tripay_ref = $2 WHERE id = $1`, [sale.id, dto.external_ref]);
        await this.audit.record({ action: 'sale.created_via_api', entity: 'sale', entityId: sale.id, meta: { inspection_code: code, external_ref: dto.external_ref ?? null } });
        const installments = await this.db.rows(`SELECT seq, due_date, amount_kobo FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [sale.id]);
        out.push({ sale_id: sale.id, sale_no: sale.sale_no, plot_id: pl.plot_id, price_kobo: Number(sale.price_kobo), deposit_kobo: Number(sale.deposit_kobo), plan_name: sale.plan_name, months: sale.plan_months ?? null, interest_pct: sale.plan_uplift_pct != null ? Number(sale.plan_uplift_pct) : null, list_price_kobo: sale.list_price_kobo != null ? Number(sale.list_price_kobo) : null, installments });
      }
      if (i.lead_id) {      // a lead that was sent to Tri-Pay from Tri-OP is won once Tri-Pay has saved its sale
        const lead: any = await this.db.one(`SELECT stage_key FROM leads WHERE id = $1 FOR UPDATE`, [i.lead_id]);
        if (lead && !['won', 'lost'].includes(lead.stage_key)) {
          await this.db.query(`UPDATE leads SET stage_key = 'won', client_id = $2, last_activity_at = now() WHERE id = $1`, [i.lead_id, clientId]);
          await this.db.query(`INSERT INTO lead_stage_history (company_id, lead_id, from_stage, to_stage, reason, actor_id) VALUES ($1,$2,$3,'won','Sale saved in Tri-Pay',$4)`, [this.db.companyId, i.lead_id, lead.stage_key, actor.id]);
        }
      }
      return { data: { client_id: clientId, inspection_code: code, external_ref: dto.external_ref ?? null, sales: out } };
    }, this.idem(ik));
  }
}
