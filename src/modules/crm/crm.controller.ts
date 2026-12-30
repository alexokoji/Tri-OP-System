import { CxRelationshipService } from '../cx/relationship.service';
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers, NotFoundException, Param, Patch, Post, Put, Query, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { normalizePhone, pageOf } from '../../common/util';
import { decryptJson, encryptJson } from '../../common/crypto';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { FilesService } from '../../platform/files/files.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { CrmService } from './crm.service';

export const leadShape = z.object({
  name: z.string().min(2), phone: z.string().optional(), email: z.string().email().optional(), source: z.string().max(40).optional(),
  campaign: z.string().optional(), budget_kobo: z.number().int().min(0).optional(), property_interest: z.string().optional(),
  assigned_to: z.string().uuid().optional(), realtor_ref: z.string().optional(),
  location: z.string().max(200).optional(), ready_for_inspection: z.boolean().optional(),
  campaign_id: z.string().uuid().optional(), link_code: z.string().max(20).optional(),
});
class LeadDto extends createZodDto(leadShape) {}
class LeadPatchDto extends createZodDto(leadShape.partial().extend({ next_followup_at: z.string().datetime().optional(), campaign_id: z.string().uuid().nullable().optional() })) {}
class StageDto extends createZodDto(z.object({ stage: z.string().min(2), reason: z.string().optional() })) {}
class AssignDto extends createZodDto(z.object({ assigned_to: z.string().uuid() })) {}
/** CRM-05: a phone call, an SMS, a visit, an email, a WhatsApp message and a note are different kinds. Calls also record direction, length and result. */
class InteractionDto extends createZodDto(z.object({
  type: z.enum(['call', 'sms', 'visit', 'email', 'whatsapp', 'note', 'inspection']), summary: z.string().min(2), next_followup_at: z.string().datetime().optional(),
  direction: z.enum(['inbound', 'outbound']).optional(), duration_min: z.number().int().min(0).max(1440).optional(), outcome: z.string().max(80).optional(),
})) {}
class BulkDeleteDto extends createZodDto(z.object({ ids: z.array(z.string().uuid()).min(1).max(500) })) {}
class ConvertDto extends createZodDto(z.object({
  plot_id: z.string().uuid(), plan_ref: z.string().optional(), plan_name: z.string().optional(),
  price_kobo: z.number().int().min(0).optional(), deposit_kobo: z.number().int().min(0).optional(), realtor_ref: z.string().optional(),
})) {}
class CheckoutDto extends createZodDto(z.object({
  lead_id: z.string().uuid().optional(), client_id: z.string().uuid().optional(), estate_id: z.string().uuid(), plot_ids: z.array(z.string().uuid()).min(1).max(20), officer_id: z.string().uuid().optional(), realtor_id: z.string().uuid().optional(), inspection_code: z.string().max(20).optional(),
})) {}
class ImportDto extends createZodDto(z.object({ csv: z.string().min(5) })) {}
const saleShape = z.object({
  plot_id: z.string().uuid(), plan_ref: z.string().optional(), plan_name: z.string().optional(),
  price_kobo: z.number().int().min(0).optional(), deposit_kobo: z.number().int().min(0).optional(), realtor_ref: z.string().optional(),
});
class SaleDto extends createZodDto(saleShape.extend({ client_id: z.string().uuid(), officer_id: z.string().uuid().optional() })) {}
const short = (n = 120) => z.string().max(n).optional().or(z.literal(''));
/** The fuller client record: personal details, identification and next of kin. The NIN and the other ID number are stored encrypted. */
const profileShape = z.object({
  title: short(20), gender: z.enum(['male', 'female', 'other']).optional().or(z.literal('')), date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD').optional().or(z.literal('')),
  marital_status: short(30), nationality: short(60), state_of_origin: short(60), occupation: short(120), employer: short(160), alternate_phone: short(30),
  nin: z.string().regex(/^\d{11}$/, 'The NIN is 11 digits').optional().or(z.literal('')),
  id_type: short(40), id_number: short(60),
  next_of_kin: z.object({ name: short(120), relationship: short(60), phone: short(30), email: z.string().email().optional().or(z.literal('')), address: short(300) }).partial().optional(),
  notes: short(2000),
  /** The subscription form's own answers (same keys the website form sends): signature, terms, and the extra answers such as designation, work phone, purpose of purchase and the refund bank account. */
  website_form: z.object({ signature_name: short(200), terms_accepted: z.boolean().optional(), source: short(20), extra: z.record(z.any()).optional() }).partial().optional(),
  referral_code: short(40),
}).partial();
const clientShape = z.object({
  name: z.string().min(2), phone: z.string().min(5), email: z.string().email().optional().or(z.literal('')), address: z.string().max(500).optional(),
  assigned_officer_id: z.string().uuid().optional(), profile: profileShape.optional(),
});
class ClientDto extends createZodDto(clientShape) {}
/** kyc: document name -> verified */
class FileRefDto extends createZodDto(z.object({ file_ref: z.string().min(3).max(100) })) {}
class ClientPatchDto extends createZodDto(clientShape.partial().extend({ kyc: z.record(z.string(), z.boolean()).optional() })) {}
/** Clients carry their address and KYC checklist in the kyc document ({ address, docs }); there is no separate column. */
import { CLIENT_COLS, mask, mergeProfile, shapeClient } from './client-profile';
@ApiTags('CRM') @ApiBearerAuth() @Controller()
export class CrmController {
  constructor(private db: DbService, private svc: CrmService, private policy: PolicyService, private audit: AuditService, private files: FilesService, private cxRel: CxRelationshipService) {
    // A client's photograph is seen by everyone who can see clients; the NIN document only by people who may edit clients
    this.files.registerOwner('client_photo', async (user) => this.policy.can(user, 'crm', 'view'));
    this.files.registerOwner('client_nin_document', async (user) => this.policy.can(user, 'crm', 'edit'));
  }

  private async scopedLead(u: AuthUser, id: string, action: string) {
    const scope = this.policy.require(u, 'crm', action);
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 2);
    // People who can assign leads also see the unassigned queue (e.g. leads held for review).
    const unassigned = this.policy.can(u, 'crm', 'assign') ? ' OR l.assigned_to IS NULL' : '';
    const lead = await this.db.one(`SELECT l.* FROM leads l WHERE l.id = $1 AND l.deleted_at IS NULL AND (${sc.sql} OR l.created_by = $${2 + sc.params.length}${unassigned})`, [id, ...sc.params, u.id]);
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  @Post('leads') @Can('crm', 'create')
  create(@Body() dto: LeadDto, @CurrentUser() u: AuthUser) {
    if (dto.assigned_to && dto.assigned_to !== u.id) this.policy.require(u, 'crm', 'assign');
    return this.svc.capture(dto, u.id);
  }

  @Post('leads/import') @Can('crm', 'create')
  import(@Body() dto: ImportDto, @CurrentUser() u: AuthUser) { return this.svc.importCsv(dto.csv, u.id); }

  @Get('leads') @Can('crm', 'view')
  async leads(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    const scope = this.policy.scope(u, 'crm', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 1);
    const unassigned = this.policy.can(u, 'crm', 'assign') ? ' OR l.assigned_to IS NULL' : '';
    const p = [...sc.params]; const w = [`l.deleted_at IS NULL`, `(${sc.sql} OR l.created_by = $${sc.params.length + 1}${unassigned})`]; p.push(u.id);
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.stage) add('l.stage_key = ?', q.stage);
    if (q.source) add('l.source = ?', q.source);
    if (q.assigned_to) add('l.assigned_to = ?', q.assigned_to);
    if (q.q) { p.push(`%${q.q}%`); w.push(`(l.name ILIKE $${p.length} OR l.phone ILIKE $${p.length} OR l.email ILIKE $${p.length})`); }
    if (q.followup_due === 'true') w.push(`l.next_followup_at <= now() AND l.stage_key NOT IN ('won','lost')`);
    const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
    const rows = await this.db.rows(
      `SELECT l.*, u.full_name AS assignee_name, mc.name AS campaign_name, mc.code AS campaign_code, ml.name AS link_name, ml.channel AS link_channel, cr.name AS creative_name, cr.type AS creative_type
         FROM leads l LEFT JOIN users u ON u.id = l.assigned_to LEFT JOIN mkt_campaigns mc ON mc.id = l.campaign_id LEFT JOIN mkt_links ml ON ml.id = l.link_id LEFT JOIN mkt_creatives cr ON cr.id = ml.creative_id WHERE ${w.join(' AND ')}
        ORDER BY l.created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
    return { data: rows };
  }

  @Get('crm/call-list') @Can('crm', 'view')
  async callList(@CurrentUser() u: AuthUser) {
    return { data: await this.db.rows(
      `SELECT id, name, phone, stage_key, next_followup_at, property_interest FROM leads
        WHERE assigned_to = $1 AND deleted_at IS NULL AND stage_key NOT IN ('won','lost') AND next_followup_at < (current_date + 1)::timestamptz ORDER BY next_followup_at`, [u.id]) };
  }

  @Get('pipeline') @Can('crm', 'view')
  async pipeline(@CurrentUser() u: AuthUser) {
    const scope = this.policy.scope(u, 'crm', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 1);
    const stages = await this.db.rows(
      `SELECT s.key, s.name, s.position, s.is_won, s.is_lost, count(l.id)::int AS leads, coalesce(sum(l.budget_kobo),0)::bigint AS budget_kobo
         FROM pipeline_stages s LEFT JOIN leads l ON l.stage_key = s.key AND l.deleted_at IS NULL AND ${sc.sql} GROUP BY s.id ORDER BY s.position`, sc.params);
    return { stages };
  }

  @Get('leads/:id') @Can('crm', 'view')
  async lead(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const lead = await this.scopedLead(u, id, 'view');
    const [history, interactions] = await Promise.all([
      this.db.rows(`SELECT h.*, a.full_name AS actor_name FROM lead_stage_history h LEFT JOIN users a ON a.id = h.actor_id WHERE lead_id = $1 ORDER BY h.id`, [id]),
      this.db.rows(`SELECT i.*, a.full_name AS actor_name FROM interactions i LEFT JOIN users a ON a.id = i.actor_id WHERE lead_id = $1 ORDER BY i.at DESC`, [id]),
    ]);
    return { ...lead, history, interactions };
  }

  @Patch('leads/:id') @Can('crm', 'edit')
  async patch(@Param('id') id: string, @Body() dto: LeadPatchDto, @CurrentUser() u: AuthUser) {
    const before = await this.scopedLead(u, id, 'edit');
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) {
      if (v === undefined || k === 'assigned_to' || k === 'realtor_ref' || k === 'link_code') continue;
      if (k === 'campaign_id' && v && !(await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE id = $1`, [v]))) throw new BadRequestException('Campaign not found');
      p.push(v); sets.push(`${k} = $${p.length}`);
      if (k === 'phone') { p.push((await import('../../common/util')).normalizePhone(v as string)); sets.push(`phone_norm = $${p.length}`); }
      if (k === 'email') { p.push(String(v).toLowerCase()); sets.push(`email_norm = $${p.length}`); }
    }
    if (!sets.length) return before;
    const after = await this.db.one(`UPDATE leads SET ${sets.join(', ')}, last_activity_at = now() WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'lead.updated', entity: 'lead', entityId: id, before, after });
    return after;
  }

  /** Soft delete: the lead disappears from the lists and stays in the recycle bin and the audit trail. */
  @Delete('leads/:id') @Can('crm', 'delete')
  async deleteLead(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    await this.scopedLead(u, id, 'delete');
    return this.svc.softDeleteLead(id, u.id);
  }

  /** Bulk delete from the lead list. Leads the person may not delete, or that hold a reservation, are skipped and reported. */
  @Post('leads/bulk-delete') @Can('crm', 'delete')
  async bulkDeleteLeads(@Body() dto: BulkDeleteDto, @CurrentUser() u: AuthUser) {
    const skipped: { id: string; reason: string }[] = []; let deleted = 0;
    for (const id of [...new Set(dto.ids)]) {
      try { await this.scopedLead(u, id, 'delete'); await this.svc.softDeleteLead(id, u.id); deleted++; }
      catch (e: any) { skipped.push({ id, reason: String(e?.response?.message ?? e?.message ?? 'Could not delete') }); }
    }
    return { deleted, skipped };
  }

  @Post('leads/:id/stage') @Can('crm', 'edit')
  async stage(@Param('id') id: string, @Body() dto: StageDto, @CurrentUser() u: AuthUser) {
    await this.scopedLead(u, id, 'edit');
    return this.svc.changeStage(id, dto.stage, dto.reason, u.id);
  }

  @Post('leads/:id/assign') @Can('crm', 'assign')
  async assign(@Param('id') id: string, @Body() dto: AssignDto, @CurrentUser() u: AuthUser) {
    const before = await this.scopedLead(u, id, 'assign');
    await this.db.query(`UPDATE leads SET assigned_to = $2, last_activity_at = now() WHERE id = $1`, [id, dto.assigned_to]);
    await this.audit.record({ action: 'lead.assigned', entity: 'lead', entityId: id, before: { assigned_to: before.assigned_to }, after: { assigned_to: dto.assigned_to } });
    return { id, assigned_to: dto.assigned_to };
  }

  @Post('leads/:id/interactions') @Can('crm', 'edit')
  async interact(@Param('id') id: string, @Body() dto: InteractionDto, @CurrentUser() u: AuthUser) {
    const lead = await this.scopedLead(u, id, 'edit');
    const row = await this.db.one(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id, direction, duration_min, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, id, lead.client_id, dto.type, dto.summary, u.id, dto.direction ?? null, dto.duration_min ?? null, dto.outcome ?? null]);
    await this.db.query(`UPDATE leads SET last_activity_at = now(), next_followup_at = coalesce($2::timestamptz, now() + interval '48 hours'),
      stage_key = CASE WHEN stage_key = 'new' AND $3 <> 'note' THEN 'contacted' ELSE stage_key END WHERE id = $1`, [id, dto.next_followup_at ?? null, dto.type]);
    return row;
  }

  @Post('leads/:id/convert') @Can('crm', 'convert')
  async convert(@Param('id') id: string, @Body() dto: ConvertDto, @CurrentUser() u: AuthUser) {
    await this.scopedLead(u, id, 'convert');
    if (dto.price_kobo !== undefined) this.policy.require(u, 'crm', 'edit');
    return this.svc.convert(id, dto, u.id);
  }

  /** Sends a finished subscription to Tri-Pay: holds the plots and returns the Tri-Pay checkout link, where the payment plan is chosen and the sale is saved. */
  @Post('sales/checkout') @Can('crm', 'convert')
  async checkout(@Body() dto: CheckoutDto, @CurrentUser() u: AuthUser) {
    if (dto.lead_id) await this.scopedLead(u, dto.lead_id, 'convert');
    if (dto.officer_id && dto.officer_id !== u.id) this.policy.require(u, 'crm', 'assign');
    return this.svc.startCheckout(dto, u.id);
  }

  // Clients and sales
  @Get('clients') @Can('crm', 'view')
  async clients(@Query('q') q?: string) {
    const p: any[] = []; let w = 'c.deleted_at IS NULL';
    if (q) { p.push(`%${q}%`); w += ` AND (c.name ILIKE $1 OR c.phone ILIKE $1 OR c.email ILIKE $1)`; }
    return { data: (await this.db.rows(
      `SELECT ${CLIENT_COLS}, (SELECT count(*)::int FROM sales s WHERE s.client_id = c.id) AS purchases FROM clients c WHERE ${w} ORDER BY c.created_at DESC LIMIT 500`, p)).map((r: any) => shapeClient(r)) };
  }

  /** A profile sent from the Tri-OP subscription form: the referral code becomes the referral (checked against the realtors), and the form is marked as filled in Tri-OP. */
  private async readyProfile(profile?: Record<string, any>, stored?: Record<string, any>): Promise<Record<string, any>> {
    if (!profile) return {};
    const { referral_code, ...rest } = profile as Record<string, any>; const out: Record<string, any> = { ...rest };
    if (referral_code !== undefined) {
      const code = String(referral_code).trim().toUpperCase();
      if (!code) out.referral = '';
      else {
        const r: any = await this.db.one(`SELECT id, name FROM realtors WHERE upper(referral_code) = $1 AND stage IN ('inducted','maverick')`, [code]);
        if (!r) throw new BadRequestException('The referral code is not valid. Check it with the realtor, or leave it blank.');
        out.referral = { code, realtor_id: r.id, name: r.name };
      }
    }
    if (out.website_form) { const was = stored?.website_form ?? {}; out.website_form = { ...(was.source ? {} : { source: 'tri-op' }), ...(out.website_form.terms_accepted && !was.signed_on ? { signed_on: new Date().toISOString().slice(0, 10) } : {}), ...out.website_form }; }
    return out;
  }

  @Post('clients') @Can('crm', 'create')
  async createClient(@Body() dto: ClientDto, @CurrentUser() u: AuthUser) {
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('Phone number is not valid');
    if (dto.assigned_officer_id && dto.assigned_officer_id !== u.id) this.policy.require(u, 'crm', 'assign');
    const ready = await this.readyProfile(dto.profile);
    const r = await this.db.attempt(() => this.db.one(
      `INSERT INTO clients (company_id, name, phone, phone_norm, email, assigned_officer_id, kyc, profile) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [this.db.companyId, dto.name, dto.phone, phone, dto.email || null, dto.assigned_officer_id ?? u.id, JSON.stringify({ address: dto.address ?? null, docs: {} }), JSON.stringify(mergeProfile({}, ready))]));
    if (!r.ok) throw new ConflictException('A client with this phone number already exists');
    await this.audit.record({ action: 'client.created', entity: 'client', entityId: r.value.id, after: { name: dto.name } });
    return shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [r.value.id]));
  }

  @Patch('clients/:id') @Can('crm', 'edit')
  async patchClient(@Param('id') id: string, @Body() dto: ClientPatchDto, @CurrentUser() u: AuthUser) {
    const before = await this.db.one(`SELECT * FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!before) throw new NotFoundException('Client not found');
    if (dto.assigned_officer_id && dto.assigned_officer_id !== before.assigned_officer_id) this.policy.require(u, 'crm', 'assign');
    const sets: string[] = []; const p: any[] = [id];
    const set = (col: string, v: any) => { p.push(v); sets.push(`${col} = $${p.length}`); };
    if (dto.name !== undefined) set('name', dto.name);
    if (dto.phone !== undefined) { const n = normalizePhone(dto.phone); if (!n) throw new BadRequestException('Phone number is not valid'); set('phone', dto.phone); set('phone_norm', n); }
    if (dto.email !== undefined) set('email', dto.email || null);
    if (dto.assigned_officer_id !== undefined) set('assigned_officer_id', dto.assigned_officer_id);
    const kyc = { ...(before.kyc ?? {}) };
    if (dto.address !== undefined) kyc.address = dto.address;
    if (dto.kyc !== undefined) kyc.docs = { ...(kyc.docs ?? {}), ...dto.kyc };
    if (dto.address !== undefined || dto.kyc !== undefined) set('kyc', JSON.stringify(kyc));
    if (dto.profile !== undefined) set('profile', JSON.stringify(mergeProfile(before.profile ?? {}, await this.readyProfile(dto.profile, before.profile))));
    if (sets.length) {
      const r = await this.db.attempt(() => this.db.query(`UPDATE clients SET ${sets.join(', ')} WHERE id = $1`, p));
      if (!r.ok) throw new ConflictException('A client with this phone number already exists');
    }
    const after = shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]));
    // Someone outside Customer Experience changing a client who has bought: CX is told so the client hears it from us
    if (!u.roles.some((r) => ['customer_experience', 'customer_experience_lead'].includes(r))) {
      const what = [dto.name !== undefined && dto.name !== before.name ? 'name' : '', dto.phone !== undefined ? 'phone number' : '', dto.email !== undefined && (dto.email || null) !== before.email ? 'email' : '', dto.address !== undefined ? 'address' : '', dto.profile !== undefined ? 'personal details' : ''].filter(Boolean);
      const sale = what.length ? await this.db.one<any>(`SELECT id FROM sales WHERE client_id = $1 AND status IN ('active','completed') LIMIT 1`, [id]) : null;
      if (sale) await this.cxRel.recordChange({ client_id: id, sale_id: sale.id, source: 'client', what: `Client record updated by ${u.fullName}: ${what.join(', ')}`, changed_by: u.id });
    }
    /* the audit trail records which profile fields changed, never the identification numbers */
    await this.audit.record({ action: 'client.updated', entity: 'client', entityId: id, before: { ...before, profile: undefined }, after: { ...after, profile: undefined }, meta: dto.profile ? { profile_fields: Object.keys(dto.profile) } : undefined });
    return after;
  }

  /** The client's photograph (the passport picture they sent). Upload it with POST /files, then send its reference here. */
  @Put('clients/:id/photo') @Can('crm', 'edit')
  async setClientPhoto(@Param('id') id: string, @Body() dto: FileRefDto, @CurrentUser() u: AuthUser) {
    const c = await this.db.one<any>(`SELECT id, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const f = await this.files.assertUsable(dto.file_ref, u);
    if (!/^image\/(png|jpeg|gif|webp)$/.test(f.content_type)) throw new BadRequestException('The photograph must be a PNG, JPG, GIF or WebP picture');
    await this.files.attach(dto.file_ref, 'client_photo', id, u);
    await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify({ ...(c.profile ?? {}), photo_file_id: f.id })]);
    await this.audit.record({ action: 'client.photo_set', entity: 'client', entityId: id });
    return shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]));
  }

  @Delete('clients/:id/photo') @Can('crm', 'edit')
  async removeClientPhoto(@Param('id') id: string) {
    const c = await this.db.one<any>(`SELECT id, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const { photo_file_id, ...rest } = c.profile ?? {};
    await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify(rest)]);
    await this.audit.record({ action: 'client.photo_removed', entity: 'client', entityId: id });
    return shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]));
  }

  /** The scan or photo of the client's NIN slip or card. Kept private to people who may edit clients; every download is written to the audit trail. */
  @Put('clients/:id/nin-document') @Can('crm', 'edit')
  async setNinDocument(@Param('id') id: string, @Body() dto: FileRefDto, @CurrentUser() u: AuthUser) {
    const c = await this.db.one<any>(`SELECT id, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const f = await this.files.assertUsable(dto.file_ref, u);
    if (!/^(application\/pdf|image\/(png|jpeg|gif|webp))$/.test(f.content_type)) throw new BadRequestException('The NIN document must be a PDF or a picture (PNG, JPG, GIF or WebP)');
    await this.files.attach(dto.file_ref, 'client_nin_document', id, u);
    const doc = { file_id: f.id, name: f.name, content_type: f.content_type, size_bytes: f.size_bytes, added_at: new Date().toISOString() };
    await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify({ ...(c.profile ?? {}), nin_doc: doc })]);
    await this.audit.record({ action: 'client.nin_document_set', entity: 'client', entityId: id, meta: { name: f.name } });
    return shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]));
  }

  @Delete('clients/:id/nin-document') @Can('crm', 'edit')
  async removeNinDocument(@Param('id') id: string) {
    const c = await this.db.one<any>(`SELECT id, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const { nin_doc, ...rest } = c.profile ?? {};
    await this.db.query(`UPDATE clients SET profile = $2 WHERE id = $1`, [id, JSON.stringify(rest)]);
    await this.audit.record({ action: 'client.nin_document_removed', entity: 'client', entityId: id });
    return shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1`, [id]));
  }

  @Delete('clients/:id') @Can('crm', 'delete')
  async deleteClient(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.softDeleteClient(id, u.id); }

  /** CRM-04: client 360 — contacts, interactions, purchases, payments and tasks in one response. */
  @Get('clients/:id') @Can('crm', 'view')
  async client(@Param('id') id: string) {
    const c = await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1 AND c.deleted_at IS NULL`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const [sales, interactions, payments, tasks, tickets] = await Promise.all([
      this.db.rows(`SELECT s.*, p.plot_number, e.name AS estate_name FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.client_id = $1 ORDER BY s.created_at DESC`, [id]),
      this.db.rows(`SELECT * FROM interactions WHERE client_id = $1 ORDER BY at DESC LIMIT 100`, [id]),
      this.db.rows(`SELECT cp.* FROM client_payments cp JOIN sales s ON s.id = cp.sale_id WHERE s.client_id = $1 ORDER BY cp.created_at DESC`, [id]),
      this.db.rows(`SELECT t.* FROM tasks t WHERE t.linked_type = 'client' AND t.linked_id = $1 AND t.deleted_at IS NULL ORDER BY t.created_at DESC`, [id]),
      this.db.rows(`SELECT t.id, t.ticket_no, t.subject, t.status, t.priority, t.channel, t.plot_id, t.created_at, t.breached_resolution FROM tickets t WHERE t.client_id = $1 ORDER BY t.created_at DESC`, [id]),
    ]);
    return { ...shapeClient(c as any), sales, interactions, payments, tasks, tickets };
  }

  /** The full NIN and ID number, for people who may edit clients. Every view is written to the audit trail. */
  @Get('clients/:id/identity') @Can('crm', 'edit')
  async clientIdentity(@Param('id') id: string) {
    const c = await this.db.one<any>(`SELECT profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const read = (blob?: string) => { try { return blob ? String(decryptJson(blob)) : null; } catch { return null; } };
    await this.audit.record({ action: 'client.identity_viewed', entity: 'client', entityId: id });
    return { nin: read(c.profile?.nin_enc), id_number: read(c.profile?.id_number_enc), id_type: c.profile?.id_type ?? null };
  }

  @Post('clients/:id/interactions') @Can('crm', 'edit')
  async clientInteraction(@Param('id') id: string, @Body() dto: InteractionDto, @CurrentUser() u: AuthUser) {
    if (!(await this.db.one(`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]))) throw new NotFoundException('Client not found');
    const row = await this.db.one(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id, direction, duration_min, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, id, dto.type, dto.summary, u.id, dto.direction ?? null, dto.duration_min ?? null, dto.outcome ?? null]);
    if (['call', 'visit', 'email', 'whatsapp', 'sms'].includes(dto.type)) await this.cxRel.touch(id);     // the last contact date updates itself
    return row;
  }

  @Get('sales') @Can('crm', 'view')
  async sales(@CurrentUser() u: AuthUser, @Query('status') status?: string) {
    const scope = this.policy.scope(u, 'crm', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 's.officer_id', 1);
    const p = [...sc.params]; const w = [sc.sql];
    if (status) { p.push(status); w.push(`s.status = $${p.length}`); }
    return { data: await this.db.rows(
      `SELECT s.*, c.name AS client_name, p.plot_number, p.estate_id, e.name AS estate_name,
              coalesce((SELECT json_agg(json_build_object('seq', i.seq, 'due_date', i.due_date, 'amount_kobo', i.amount_kobo, 'paid_kobo', i.paid_kobo) ORDER BY i.seq)
                          FROM sale_installments i WHERE i.sale_id = s.id), '[]') AS installments
         FROM sales s JOIN clients c ON c.id = s.client_id
         JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE ${w.join(' AND ')} ORDER BY s.created_at DESC LIMIT 500`, p) };
  }

  /** A sale for an existing client (one plot per sale). Leads are converted with POST /leads/:id/convert instead. */
  @Post('sales') @Can('crm', 'convert')
  createSale(@Body() dto: SaleDto, @CurrentUser() u: AuthUser) {
    if (dto.price_kobo !== undefined) this.policy.require(u, 'crm', 'edit');
    if (dto.officer_id && dto.officer_id !== u.id) this.policy.require(u, 'crm', 'assign');
    const { client_id, officer_id, ...input } = dto;
    return this.svc.saleForClient(client_id, input, officer_id ?? u.id);
  }

  /** CRM-01: the company's website form key, so staff can share the lead form link. */
  @Get('crm/lead-form') @Can('crm', 'view')
  async leadForm() {
    const co = await this.db.one(`SELECT settings->>'web_form_key' AS key FROM companies WHERE id = $1`, [this.db.companyId]);
    return { key: co?.key ?? null };
  }

  /** What the public lead form shows: the company name and its estates. Authenticated by the form key. */
  @Public() @NoTx() @Get('public/lead-form')
  async publicLeadForm(@Headers('x-form-key') key: string) {
    const co = key ? (await this.db.system(`SELECT id, name FROM companies WHERE settings->>'web_form_key' = $1`, [key])).rows[0] : null;
    if (!co) throw new UnauthorizedException('Invalid form key');
    const estates = (await this.db.system(`SELECT id, name FROM estates WHERE company_id = $1 AND status = 'active' ORDER BY name`, [co.id])).rows;
    return { company: co.name, estates };
  }

  @Get('sales/:id') @Can('crm', 'view')
  async sale(@Param('id') id: string) {
    const s = await this.db.one(`SELECT s.*, c.name AS client_name, p.plot_number, e.name AS estate_name FROM sales s JOIN clients c ON c.id = s.client_id
      JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.id = $1`, [id]);
    if (!s) throw new NotFoundException('Sale not found');
    const [installments, payments] = await Promise.all([
      this.db.rows(`SELECT * FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [id]),
      this.db.rows(`SELECT * FROM client_payments WHERE sale_id = $1 ORDER BY created_at`, [id]),
    ]);
    return { ...s, balance_kobo: s.price_kobo - s.paid_kobo, installments, payments };
  }
}
