import { Body, Controller, Get, Headers, HttpCode, HttpException, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { pageOf } from '../../common/util';
import { DbService } from '../../db/db.service';
import { NoTx, Public } from '../../platform/auth/decorators';
import { CrmService } from '../crm/crm.service';
import { registrationChecklist, shapeClient } from '../crm/client-profile';
import { CxService } from '../cx/cx.service';
import { sizeClass, standardBand } from '../inventory/plot-size';
import { ApiContext, ApiKeysService } from './api-keys.service';
import { FilesService } from '../../platform/files/files.service';
import { CatalogService } from './catalog.service';
import { InspectionCodesService } from './inspection-codes.service';

class ApiLeadDto extends createZodDto(z.object({
  name: z.string().trim().min(2).max(200), phone: z.string().max(40).optional(), email: z.string().email().optional(), source: z.string().max(40).optional(), campaign: z.string().max(200).optional(), link_code: z.string().max(20).optional(),
  budget_kobo: z.number().int().min(0).optional(), property_interest: z.string().max(200).optional(), location: z.string().max(200).optional(), ready_for_inspection: z.boolean().optional(),
})) {}
class ApiTicketDto extends createZodDto(z.object({
  subject: z.string().trim().min(3).max(200), description: z.string().max(4000).optional(), category: z.string().max(40).optional(),
  requester_name: z.string().max(200).optional(), requester_phone: z.string().max(40).optional(), requester_email: z.string().email().optional(),
})) {}

const misses = new Map<string, number[]>();

/**
 * The integration API for Tri-Pay and the Triconna website (version 1). Sign in with an API key made in Admin > Integrations; each key has only the
 * permissions it was given. Lists are paged with page and page_size (up to 200). Money is whole kobo. A write can carry an Idempotency-Key header.
 */
@ApiTags('Integration API v1') @Controller('api/v1')
export class PublicApiController {
  constructor(private db: DbService, private keys: ApiKeysService, private crm: CrmService, private cx: CxService, private catalog: CatalogService, private codes: InspectionCodesService, private files: FilesService) {}

  private run<T>(auth: string | undefined, apiKey: string | undefined, scope: string, res: any, fn: (ctx: ApiContext) => Promise<T>, idem?: string): Promise<T> { return this.keys.run(auth, apiKey, scope, res, fn, idem); }
  private idem(h?: string) { return h ? h.slice(0, 120) : undefined; }

  /** Who this key is and what it may do. Use it to check a key works (any scope will do). */
  @Public() @NoTx() @Get('me')
  async me(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    const ctx = await this.keys.authenticate(a, k, null);
    res.setHeader('x-ratelimit-remaining', String(Math.max(0, ctx.remaining)));
    return this.db.runInTenant(ctx.companyId, undefined, async () => ({ data: { key: { id: ctx.keyId, name: ctx.name, scopes: ctx.scopes }, company: await this.db.one(`SELECT id, code, name FROM companies WHERE id = $1`, [ctx.companyId]) } }));
  }

  // ── inventory:read ──
  @Public() @NoTx() @Get('estates')
  estates(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inventory:read', res, async () => {
      const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
      const rows = await this.catalog.estates(q, limit, offset);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  @Public() @NoTx() @Get('estates/:id')
  estate(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inventory:read', res, async () => ({ data: await this.catalog.estate(id) }));
  }

  /** The plot map: the survey plan picture and where each plot sits, with its status. */
  @Public() @NoTx() @Get('estates/:id/layout')
  layout(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inventory:read', res, async () => ({ data: await this.catalog.layout(id) }));
  }

  /** An estate picture or survey plan (the file's own type is sent). Only these kinds of file can be fetched. */
  @Public() @NoTx() @Get('files/:id')
  async file(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    const f = await this.run(a, k, 'inventory:read', res, async () => this.files.downloadOfKinds(id, ['estate_image', 'estate_layout']));
    res.setHeader('content-type', f.contentType); res.setHeader('cache-control', 'public, max-age=3600');
    return new StreamableFile(f.data);
  }

  @Public() @NoTx() @Get('plots')
  plots(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inventory:read', res, async () => {
      const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
      const band = standardBand((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings);
      const w = ['TRUE']; const p: any[] = []; const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
      if (q.estate_id) add('p.estate_id = ?', q.estate_id); if (q.status) add('p.status = ?', q.status);
      if (q.min_price_kobo) add('p.price_kobo >= ?', Number(q.min_price_kobo)); if (q.max_price_kobo) add('p.price_kobo <= ?', Number(q.max_price_kobo));
      if (q.size_class === 'mini') add('p.size_sqm < ?', band.min); else if (q.size_class === 'premium') add('p.size_sqm > ?', band.max); else if (q.size_class === 'standard') { add('p.size_sqm >= ?', band.min); add('p.size_sqm <= ?', band.max); }
      const rows = await this.db.rows(`SELECT p.id, p.plot_number, b.name AS block, p.size_sqm::float AS size_sqm, p.price_kobo, p.status, p.title_type, e.id AS estate_id, e.code AS estate_code, e.name AS estate_name
          FROM plots p JOIN estates e ON e.id = p.estate_id LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE ${w.join(' AND ')} ORDER BY e.name, length(p.plot_number), p.plot_number LIMIT ${limit} OFFSET ${offset}`, p);
      return { data: rows.map((r: any) => ({ ...r, size_class: sizeClass(r.size_sqm, band) })), standard_plot_sqm: band, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  @Public() @NoTx() @Get('plots/:id')
  plot(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inventory:read', res, async () => {
      const band = standardBand((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings);
      const r: any = await this.db.one(`SELECT p.id, p.plot_number, b.name AS block, p.size_sqm::float AS size_sqm, p.price_kobo, p.status, p.title_type, p.survey_number, e.id AS estate_id, e.code AS estate_code, e.name AS estate_name
          FROM plots p JOIN estates e ON e.id = p.estate_id LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE p.id = $1`, [id]);
      if (!r) throw notFound('Plot');
      return { data: { ...r, size_class: sizeClass(r.size_sqm, band) } };
    });
  }

  // ── inspections:read ──
  /** Everything an inspection code opens: the person, what they inspected and chose, their history, and whether they may now pay. */
  @Public() @NoTx() @Get('inspection-codes/:code')
  inspectionCode(@Param('code') code: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inspections:read', res, async (ctx) => {
      const now = Date.now(); const recent = (misses.get(ctx.keyId) ?? []).filter((t) => now - t < 60_000);
      if (recent.length >= 10) throw new HttpException('Too many unknown inspection codes from this key. Wait a minute.', 429);
      try { return await this.codes.lookup(code); } catch (e: any) { if (e?.status === 404) misses.set(ctx.keyId, [...recent, now]); throw e; }
    });
  }

  /** The submitted subscription form by its unique id (what Tri-Pay's checkout link carries): everything the customer entered, what they chose, their referral code. */
  @Public() @NoTx() @Get('subscriptions/:id')
  subscription(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inspections:read', res, async () => this.codes.bySubscriptionId(id));
  }

  @Public() @NoTx() @Get('inspections')
  inspections(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inspections:read', res, async () => {
      const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
      const w = ['TRUE']; const p: any[] = []; const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
      if (q.status) add('i.status = ?', q.status); if (q.estate_id) add('i.estate_id = ?', q.estate_id); if (q.client_id) add('i.client_id = ?', q.client_id); if (q.created_since) add('i.created_at >= ?::timestamptz', q.created_since);
      const rows = await this.db.rows(`SELECT i.id, i.inspection_code AS code, i.status, i.result, i.mode, i.source, i.scheduled_date, i.scheduled_time, i.estate_id, e.name AS estate_name, i.client_id, i.lead_id, i.created_at, i.completed_at
          FROM site_inspections i JOIN estates e ON e.id = i.estate_id WHERE ${w.join(' AND ')} ORDER BY i.created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  // ── sales:read ──
  @Public() @NoTx() @Get('sales')
  sales(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'sales:read', res, async () => {
      const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
      const w = ['TRUE']; const p: any[] = []; const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
      if (q.status) add('s.status = ?', q.status); if (q.client_id) add('s.client_id = ?', q.client_id); if (q.created_since) add('s.created_at >= ?::timestamptz', q.created_since);
      const rows = await this.db.rows(`SELECT s.id, s.sale_no, s.status, s.client_id, s.plot_id, pl.estate_id, s.plan_ref, s.price_kobo, s.deposit_kobo, s.paid_kobo, (s.price_kobo - s.paid_kobo) AS balance_kobo, s.realtor_ref, s.tripay_ref, s.created_at
          FROM sales s JOIN plots pl ON pl.id = s.plot_id WHERE ${w.join(' AND ')} ORDER BY s.created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  @Public() @NoTx() @Get('sales/:id')
  sale(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'sales:read', res, async () => {
      const s: any = await this.db.one(`SELECT s.id, s.sale_no, s.status, s.client_id, s.plot_id, s.plan_ref, s.price_kobo, s.deposit_kobo, s.paid_kobo, (s.price_kobo - s.paid_kobo) AS balance_kobo, s.realtor_ref, s.tripay_ref, s.created_at FROM sales s WHERE s.id = $1`, [id]);
      if (!s) throw notFound('Sale');
      const [installments, payments] = await Promise.all([
        this.db.rows(`SELECT seq, due_date, amount_kobo, paid_kobo FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [id]),
        this.db.rows(`SELECT id, amount_kobo, status, paid_on, created_at FROM client_payments WHERE sale_id = $1 ORDER BY created_at`, [id]),
      ]);
      return { data: { ...s, installments, payments } };
    });
  }

  // ── clients:read ──
  @Public() @NoTx() @Get('clients')
  clients(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'clients:read', res, async () => {
      const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
      const p: any[] = []; let w = 'deleted_at IS NULL';
      if (q.phone) { p.push(q.phone.replace(/\D/g, '').replace(/^234/, '0')); w += ` AND phone_norm = $${p.length}`; }
      if (q.q) { p.push(`%${q.q}%`); w += ` AND (name ILIKE $${p.length} OR email ILIKE $${p.length})`; }
      // for catching up: only clients added after this moment (an ISO date or time)
      if (q.created_after && !Number.isNaN(Date.parse(q.created_after))) { p.push(new Date(q.created_after).toISOString()); w += ` AND created_at > $${p.length}`; }
      const rows = await this.db.rows(`SELECT id, name, phone, email, created_at FROM clients WHERE ${w} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  @Public() @NoTx() @Get('clients/:id')
  client(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'clients:read', res, async () => {
      const c: any = await this.db.one(`SELECT id, name, phone, email, kyc->>'address' AS address, created_at, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!c) throw notFound('Client');
      // Everything the client gave on the subscription form (on the website or in Tri-OP). The NIN and ID number are masked.
      const sh: any = shapeClient(c)!.profile; const { nin_doc, photo_file_id, website_form, referral, ...rest } = sh;
      const ins: any = await this.db.one(`SELECT id, inspection_code FROM site_inspections WHERE client_id = $1 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [id]);
      return { data: { id: c.id, name: c.name, phone: c.phone, email: c.email, address: c.address, created_at: c.created_at,
        profile: { ...rest, has_photo: !!photo_file_id, has_id_document: !!nin_doc },
        referral: referral ? { code: referral.code ?? null, realtor_id: referral.realtor_id ?? null, realtor_name: referral.name ?? null } : null,
        form: website_form ? { source: website_form.source ?? 'website', terms_accepted: !!website_form.terms_accepted, signature_name: website_form.signature_name ?? null, signed_on: website_form.signed_on ?? null, extra: website_form.extra ?? null } : null,
        registration: registrationChecklist(sh), inspection_code: ins?.inspection_code ?? null, subscription_id: ins?.id ?? null } };
    });
  }

  // ── realtors:read ──
  @Public() @NoTx() @Get('realtors')
  realtors(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Query() q: Record<string, string>, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'realtors:read', res, async () => {
      const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
      const p: any[] = []; const w = ['TRUE'];
      if (q.stage) { p.push(q.stage); w.push(`stage = $${p.length}`); }
      if (q.level === 'associate') w.push(`(stage = 'inducted' OR (stage = 'inactive' AND stage_before_inactive = 'inducted'))`); else if (q.level === 'maverick') w.push(`(stage = 'maverick' OR (stage = 'inactive' AND stage_before_inactive = 'maverick'))`);
      const rows = await this.db.rows(`SELECT id, name, phone, email, stage, tripay_level, referral_code, tripay_realtor_ref, upline_id, created_at FROM realtors WHERE ${w.join(' AND ')} ORDER BY name LIMIT ${limit} OFFSET ${offset}`, p);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  // ── writes ──
  @Public() @NoTx() @Post('leads') @HttpCode(201)
  createLead(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Headers('idempotency-key') ik: string, @Body() dto: ApiLeadDto, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'leads:write', res, async () => {
      const lead = await this.crm.capture({ ...dto, source: dto.source ?? 'website' }, null);
      return { data: { id: lead.id, is_duplicate: lead.is_duplicate, existing_client: lead.existing_client } };
    }, this.idem(ik));
  }

  @Public() @NoTx() @Post('tickets') @HttpCode(201)
  createTicket(@Headers('authorization') a: string, @Headers('x-api-key') k: string, @Headers('idempotency-key') ik: string, @Body() dto: ApiTicketDto, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'tickets:write', res, async () => {
      const t = await this.cx.create({ channel: 'web', ...dto }, null);
      return { data: { id: t.id, ticket_no: t.ticket_no } };
    }, this.idem(ik));
  }
}

const notFound = (what: string) => new NotFoundException(`${what} not found`);
