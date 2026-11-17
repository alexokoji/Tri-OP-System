import { Body, Controller, Get, Headers, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { pageOf } from '../../common/util';
import { DbService } from '../../db/db.service';
import { NoTx, Public } from '../../platform/auth/decorators';
import { CrmService } from '../crm/crm.service';
import { CxService } from '../cx/cx.service';
import { sizeClass, standardBand } from '../inventory/plot-size';
import { ApiContext, ApiKeysService } from './api-keys.service';

class ApiLeadDto extends createZodDto(z.object({
  name: z.string().trim().min(2).max(200), phone: z.string().max(40).optional(), email: z.string().email().optional(), source: z.string().max(40).optional(), campaign: z.string().max(200).optional(),
  budget_kobo: z.number().int().min(0).optional(), property_interest: z.string().max(200).optional(), location: z.string().max(200).optional(), ready_for_inspection: z.boolean().optional(),
})) {}
class ApiTicketDto extends createZodDto(z.object({
  subject: z.string().trim().min(3).max(200), description: z.string().max(4000).optional(), category: z.string().max(40).optional(),
  requester_name: z.string().max(200).optional(), requester_phone: z.string().max(40).optional(), requester_email: z.string().email().optional(),
})) {}

/**
 * The integration API for Tri-Pay and the Triconna website (version 1). Sign in with an API key made in Admin > Integrations; each key has only the
 * permissions it was given. Lists are paged with page and page_size (up to 200). Money is whole kobo. A write can carry an Idempotency-Key header.
 */
@ApiTags('Integration API v1') @Controller('api/v1')
export class PublicApiController {
  constructor(private db: DbService, private keys: ApiKeysService, private crm: CrmService, private cx: CxService) {}

  /** Checks the key, then runs the work inside the key's company (row security applies as for any user). */
  private async run<T>(auth: string | undefined, apiKey: string | undefined, scope: string, res: any, fn: (ctx: ApiContext) => Promise<T>, idem?: string): Promise<T> {
    const ctx = await this.keys.authenticate(auth, apiKey, scope);
    res.setHeader('x-ratelimit-remaining', String(Math.max(0, ctx.remaining)));
    return this.db.runInTenant(ctx.companyId, undefined, async () => {
      if (!idem) return fn(ctx);
      const seen = await this.db.one(`SELECT status, body FROM api_idempotency WHERE key_id = $1 AND idem_key = $2`, [ctx.keyId, idem]);
      if (seen) { res.setHeader('idempotent-replay', 'true'); res.status(seen.status); return seen.body as T; }
      const out = await fn(ctx);
      await this.db.query(`INSERT INTO api_idempotency (key_id, company_id, idem_key, status, body) VALUES ($1,$2,$3,201,$4::jsonb) ON CONFLICT DO NOTHING`, [ctx.keyId, ctx.companyId, idem, JSON.stringify(out)]);
      return out;
    });
  }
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
      const rows = await this.db.rows(
        `SELECT e.id, e.code, e.name, e.location, e.status, e.tripay_estate_ref, e.created_at,
                (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id) AS plots_total,
                (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status = 'available') AS plots_available,
                (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status = 'reserved') AS plots_reserved,
                (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status IN ('allocated','paid','documented')) AS plots_sold,
                coalesce((SELECT json_agg(json_build_object('size_sqm', x.size_sqm::float, 'price_kobo', x.price_kobo) ORDER BY x.size_sqm) FROM estate_prices x WHERE x.estate_id = e.id), '[]'::json) AS prices
           FROM estates e ${q.status ? 'WHERE e.status = $1' : ''} ORDER BY e.name LIMIT ${limit} OFFSET ${offset}`, q.status ? [q.status] : []);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  @Public() @NoTx() @Get('estates/:id')
  estate(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'inventory:read', res, async () => {
      const e = await this.db.one(`SELECT id, code, name, location, status, tripay_estate_ref FROM estates WHERE id = $1`, [id]);
      if (!e) throw notFound('Estate');
      const [prices, plans] = await Promise.all([
        this.db.rows(`SELECT size_sqm::float AS size_sqm, price_kobo FROM estate_prices WHERE estate_id = $1 ORDER BY size_sqm`, [id]),
        this.db.rows(`SELECT plan_ref, name, months, deposit_pct::float AS deposit_pct, uplift_pct::float AS uplift_pct FROM estate_plans WHERE estate_id = $1 AND active ORDER BY months`, [id]),
      ]);
      return { data: { ...e, prices, plans } };
    });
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
      const rows = await this.db.rows(`SELECT id, name, phone, email, created_at FROM clients WHERE ${w} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
      return { data: rows, page: Number(q.page) || 1, has_more: rows.length === limit };
    });
  }

  @Public() @NoTx() @Get('clients/:id')
  client(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') a: string, @Headers('x-api-key') k: string, @Res({ passthrough: true }) res: any) {
    return this.run(a, k, 'clients:read', res, async () => {
      const c = await this.db.one(`SELECT id, name, phone, email, kyc->>'address' AS address, created_at FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!c) throw notFound('Client');
      return { data: c };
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
      const rows = await this.db.rows(`SELECT id, name, phone, email, stage, referral_code, tripay_realtor_ref, upline_id, created_at FROM realtors WHERE ${w.join(' AND ')} ORDER BY name LIMIT ${limit} OFFSET ${offset}`, p);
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
