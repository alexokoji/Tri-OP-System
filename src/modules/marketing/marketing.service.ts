import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { parseCsv, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { AdPlatformsService } from './ad-platforms.service';

const num = (v: any) => (v === null || v === undefined ? 0 : Number(v));
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** What comes of a campaign: leads, visits, sales and revenue traced back to it through the lead, set against what was spent. */
export interface Metrics {
  leads: number; qualified: number; won_leads: number; inspections_booked: number; inspections_done: number; sales: number; revenue_kobo: number; collected_kobo: number;
  spend_kobo: number; clicks: number; cost_per_lead_kobo: number | null; cost_per_sale_kobo: number | null; roas: number | null; roi_pct: number | null; conversion_pct: number | null;
}

/** Sales are credited to the campaign of the lead they came from (the lead the sale was made from, else the client's lead that carries a campaign). */
const SALES_ATTR = `LEFT JOIN LATERAL (SELECT l2.campaign_id FROM leads l2 WHERE l2.campaign_id IS NOT NULL AND l2.deleted_at IS NULL
    AND (l2.id = s.lead_id OR (s.lead_id IS NULL AND l2.client_id = s.client_id)) ORDER BY (l2.id = s.lead_id) DESC, l2.created_at LIMIT 1) a ON true`;
/** A record Tri-OP made for a purchase is not a site visit. */
const REAL_VISIT = `(coalesce(i.outcome, '') NOT LIKE 'Subscription form completed in Tri-OP%' AND coalesce(i.outcome, '') NOT LIKE 'Repeat purchase:%')`;

@Injectable()
export class MarketingService {
  constructor(private db: DbService, private audit: AuditService, private messaging: MessagingService, private ads: AdPlatformsService) {}

  // ───────── Metrics ─────────

  async metrics(ids: string[] | null = null): Promise<Record<string, Metrics>> {
    const f = ids ? `AND campaign_id = ANY($1::uuid[])` : '';
    const p = ids ? [ids] : [];
    const [leads, visits, sales, spend, clicks] = await Promise.all([
      this.db.rows(`SELECT campaign_id, count(*)::int AS leads, count(*) FILTER (WHERE stage_key NOT IN ('new', 'lost'))::int AS qualified, count(*) FILTER (WHERE stage_key = 'won')::int AS won FROM leads WHERE campaign_id IS NOT NULL AND deleted_at IS NULL ${f} GROUP BY campaign_id`, p),
      this.db.rows(`SELECT l.campaign_id, count(*)::int AS booked, count(*) FILTER (WHERE i.status = 'completed')::int AS done FROM site_inspections i JOIN leads l ON l.id = i.lead_id
                     WHERE l.campaign_id IS NOT NULL AND l.deleted_at IS NULL AND ${REAL_VISIT} ${f.replace('campaign_id', 'l.campaign_id')} GROUP BY l.campaign_id`, p),
      this.db.rows(`SELECT a.campaign_id, count(*)::int AS sales, coalesce(sum(s.price_kobo), 0) AS revenue, coalesce(sum(s.paid_kobo), 0) AS collected FROM sales s ${SALES_ATTR}
                     WHERE a.campaign_id IS NOT NULL AND s.status IN ('active', 'completed') ${f.replace('campaign_id', 'a.campaign_id')} GROUP BY a.campaign_id`, p),
      this.db.rows(`SELECT campaign_id, coalesce(sum(amount_kobo), 0) AS spend FROM mkt_spend WHERE true ${f} GROUP BY campaign_id`, p),
      this.db.rows(`SELECT campaign_id, coalesce(sum(clicks), 0)::int AS clicks FROM mkt_links WHERE true ${f} GROUP BY campaign_id`, p),
    ]);
    const out: Record<string, Metrics> = {};
    const m = (id: string) => (out[id] ??= { leads: 0, qualified: 0, won_leads: 0, inspections_booked: 0, inspections_done: 0, sales: 0, revenue_kobo: 0, collected_kobo: 0, spend_kobo: 0, clicks: 0, cost_per_lead_kobo: null, cost_per_sale_kobo: null, roas: null, roi_pct: null, conversion_pct: null });
    for (const r of leads) Object.assign(m(r.campaign_id), { leads: r.leads, qualified: r.qualified, won_leads: r.won });
    for (const r of visits) Object.assign(m(r.campaign_id), { inspections_booked: r.booked, inspections_done: r.done });
    for (const r of sales) Object.assign(m(r.campaign_id), { sales: r.sales, revenue_kobo: num(r.revenue), collected_kobo: num(r.collected) });
    for (const r of spend) m(r.campaign_id).spend_kobo = num(r.spend);
    for (const r of clicks) m(r.campaign_id).clicks = r.clicks;
    for (const id of Object.keys(out)) this.derive(out[id]);
    return out;
  }
  private derive(x: Metrics) {
    x.cost_per_lead_kobo = x.leads ? Math.round(x.spend_kobo / x.leads) : null;
    x.cost_per_sale_kobo = x.sales ? Math.round(x.spend_kobo / x.sales) : null;
    x.roas = x.spend_kobo > 0 ? Math.round((x.revenue_kobo / x.spend_kobo) * 100) / 100 : null;
    x.roi_pct = x.spend_kobo > 0 ? Math.round(((x.revenue_kobo - x.spend_kobo) / x.spend_kobo) * 1000) / 10 : null;
    x.conversion_pct = x.leads ? Math.round((x.sales / x.leads) * 1000) / 10 : null;
    return x;
  }
  private blank(): Metrics { return this.derive({ leads: 0, qualified: 0, won_leads: 0, inspections_booked: 0, inspections_done: 0, sales: 0, revenue_kobo: 0, collected_kobo: 0, spend_kobo: 0, clicks: 0, cost_per_lead_kobo: null, cost_per_sale_kobo: null, roas: null, roi_pct: null, conversion_pct: null }); }

  // ───────── Campaigns ─────────

  /** A short code for the campaign: the estate (or the name's letters), the month and year, made unique with a number when needed. ACH-NOV26 */
  private async newCode(name: string, estateId?: string | null, start?: string | null): Promise<string> {
    const est: any = estateId ? await this.db.one(`SELECT code FROM estates WHERE id = $1`, [estateId]) : null;
    const letters = (est?.code ?? name.normalize('NFD').replace(/[^A-Za-z0-9 ]/g, '').trim().split(/\s+/).map((w) => w[0]).join('')).toUpperCase().slice(0, 4) || 'MKT';
    const d = start ? new Date(start + 'T00:00:00Z') : new Date();
    const base = `${letters}-${MONTHS[d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(2)}`;
    for (let i = 0; i < 50; i++) {
      const code = i === 0 ? base : `${base}-${i + 1}`;
      if (!(await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE upper(code) = $1`, [code]))) return code;
    }
    throw new ConflictException('Could not make a campaign code. Try again.');
  }

  async listCampaigns(q: { status?: string; objective?: string; q?: string; archived?: boolean }) {
    const w: string[] = [q.archived ? 'c.archived_at IS NOT NULL' : 'c.archived_at IS NULL']; const p: any[] = [];
    if (q.status) { p.push(q.status); w.push(`c.status = $${p.length}`); }
    if (q.objective) { p.push(q.objective); w.push(`c.objective = $${p.length}`); }
    if (q.q) { p.push(`%${q.q}%`); w.push(`(c.name ILIKE $${p.length} OR c.code ILIKE $${p.length})`); }
    const rows = await this.db.rows(
      `SELECT c.*, e.name AS estate_name, u.full_name AS owner_name FROM mkt_campaigns c LEFT JOIN estates e ON e.id = c.estate_id LEFT JOIN users u ON u.id = c.owner_id
        WHERE ${w.join(' AND ')} ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'planned' THEN 1 WHEN 'paused' THEN 2 WHEN 'draft' THEN 3 ELSE 4 END, c.start_date DESC NULLS LAST, c.created_at DESC LIMIT 500`, p);
    const m = rows.length ? await this.metrics(rows.map((r: any) => r.id)) : {};
    return rows.map((r: any) => ({ ...r, budget_kobo: num(r.budget_kobo), goal_sales_kobo: r.goal_sales_kobo == null ? null : num(r.goal_sales_kobo), metrics: m[r.id] ?? this.blank() }));
  }

  async getCampaign(id: string) {
    const c: any = await this.db.one(`SELECT c.*, e.name AS estate_name, e.code AS estate_code, u.full_name AS owner_name FROM mkt_campaigns c LEFT JOIN estates e ON e.id = c.estate_id LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = $1`, [id]);
    if (!c) throw new NotFoundException('Campaign not found');
    const [m, funnel, bySource, links, spendByChannel, spend, content, broadcasts, leads, stock, platforms] = await Promise.all([
      this.metrics([id]),
      this.db.rows(`SELECT l.stage_key, coalesce(ps.name, l.stage_key) AS name, count(*)::int AS n FROM leads l LEFT JOIN pipeline_stages ps ON ps.key = l.stage_key WHERE l.campaign_id = $1 AND l.deleted_at IS NULL GROUP BY l.stage_key, ps.name, ps.position ORDER BY coalesce(ps.position, 99)`, [id]),
      this.db.rows(`SELECT l.source, count(*)::int AS leads, count(*) FILTER (WHERE l.stage_key = 'won')::int AS won FROM leads l WHERE l.campaign_id = $1 AND l.deleted_at IS NULL GROUP BY l.source ORDER BY count(*) DESC`, [id]),
      this.db.rows(`SELECT k.*, (SELECT count(*)::int FROM leads l WHERE l.link_id = k.id AND l.deleted_at IS NULL) AS leads FROM mkt_links k WHERE k.campaign_id = $1 ORDER BY k.created_at DESC`, [id]),
      this.db.rows(`SELECT channel, coalesce(sum(amount_kobo), 0) AS spend FROM mkt_spend WHERE campaign_id = $1 GROUP BY channel ORDER BY sum(amount_kobo) DESC`, [id]),
      this.db.rows(`SELECT s.*, u.full_name AS by_name FROM mkt_spend s LEFT JOIN users u ON u.id = s.created_by WHERE s.campaign_id = $1 ORDER BY s.spend_date DESC, s.created_at DESC LIMIT 200`, [id]),
      this.db.rows(`SELECT ct.*, u.full_name AS owner_name FROM mkt_content ct LEFT JOIN users u ON u.id = ct.owner_id WHERE ct.campaign_id = $1 ORDER BY ct.scheduled_for NULLS LAST, ct.created_at DESC`, [id]),
      this.db.rows(`SELECT id, name, channel, status, recipients, queued, sent_at, created_at FROM mkt_broadcasts WHERE campaign_id = $1 ORDER BY created_at DESC`, [id]),
      this.db.rows(`SELECT l.id, l.name, l.phone, l.source, l.stage_key, l.created_at, l.assigned_to, u.full_name AS officer_name,
                           (SELECT coalesce(sum(s.price_kobo), 0) FROM sales s WHERE s.status IN ('active', 'completed') AND (s.lead_id = l.id OR (s.lead_id IS NULL AND l.client_id IS NOT NULL AND s.client_id = l.client_id))) AS sale_kobo
                      FROM leads l LEFT JOIN users u ON u.id = l.assigned_to WHERE l.campaign_id = $1 AND l.deleted_at IS NULL ORDER BY l.created_at DESC LIMIT 100`, [id]),
      c.estate_id ? this.db.one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'available')::int AS available, count(*) FILTER (WHERE status = 'reserved')::int AS reserved,
                                        count(*) FILTER (WHERE status IN ('allocated', 'paid', 'documented'))::int AS sold FROM plots WHERE estate_id = $1`, [c.estate_id]) : Promise.resolve(null),
      this.ads.byPlatform(id),
    ]);
    return { ...c, budget_kobo: num(c.budget_kobo), goal_sales_kobo: c.goal_sales_kobo == null ? null : num(c.goal_sales_kobo), metrics: m[id] ?? this.blank(), funnel, by_source: bySource,
      links, spend_by_channel: spendByChannel.map((r: any) => ({ channel: r.channel, spend_kobo: num(r.spend) })), spend: spend.map((r: any) => ({ ...r, amount_kobo: num(r.amount_kobo) })), content, broadcasts,
      leads: leads.map((r: any) => ({ ...r, sale_kobo: num(r.sale_kobo) })), estate_stock: stock, platforms };
  }

  async createCampaign(d: { name: string; objective?: string; status?: string; start_date?: string; end_date?: string; budget_kobo?: number; goal_leads?: number; goal_sales_kobo?: number; estate_id?: string; owner_id?: string; audience?: string; landing_url?: string; description?: string; tags?: string[]; code?: string }, actorId: string) {
    if (d.start_date && d.end_date && d.end_date < d.start_date) throw new BadRequestException('The end date is before the start date');
    if (d.estate_id && !(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [d.estate_id]))) throw new NotFoundException('Estate not found');
    const code = d.code ? d.code.trim().toUpperCase() : await this.newCode(d.name, d.estate_id, d.start_date);
    if (!/^[A-Z0-9][A-Z0-9-]{1,23}$/.test(code)) throw new BadRequestException('The code uses 2 to 24 capital letters, digits or dashes');
    if (await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE upper(code) = $1`, [code])) throw new ConflictException(`The code ${code} is already used by another campaign`);
    const r = await this.db.one(
      `INSERT INTO mkt_campaigns (company_id, code, name, objective, status, start_date, end_date, budget_kobo, goal_leads, goal_sales_kobo, estate_id, owner_id, audience, landing_url, description, tags, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [this.db.companyId, code, d.name.trim(), d.objective ?? 'leads', d.status ?? 'draft', d.start_date ?? null, d.end_date ?? null, d.budget_kobo ?? 0, d.goal_leads ?? null, d.goal_sales_kobo ?? null, d.estate_id ?? null,
        d.owner_id ?? actorId, d.audience ?? null, d.landing_url ?? null, d.description ?? null, d.tags ?? [], actorId]);
    await this.audit.record({ action: 'marketing.campaign_created', entity: 'marketing_campaign', entityId: r.id, after: { code, name: r.name } });
    return r;
  }

  async updateCampaign(id: string, d: Record<string, any>) {
    const cur: any = await this.db.one(`SELECT * FROM mkt_campaigns WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Campaign not found');
    const start = d.start_date !== undefined ? d.start_date : cur.start_date, end = d.end_date !== undefined ? d.end_date : cur.end_date;
    if (start && end && String(end).slice(0, 10) < String(start).slice(0, 10)) throw new BadRequestException('The end date is before the start date');
    if (d.code !== undefined) {
      const code = String(d.code).trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9-]{1,23}$/.test(code)) throw new BadRequestException('The code uses 2 to 24 capital letters, digits or dashes');
      if (code !== cur.code && await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE upper(code) = $1 AND id <> $2`, [code, id])) throw new ConflictException(`The code ${code} is already used by another campaign`);
      d.code = code;
    }
    const cols = ['code', 'name', 'objective', 'start_date', 'end_date', 'budget_kobo', 'goal_leads', 'goal_sales_kobo', 'estate_id', 'owner_id', 'audience', 'landing_url', 'description', 'tags'];
    const sets: string[] = []; const p: any[] = [id];
    for (const k of cols) if (d[k] !== undefined) { p.push(d[k]); sets.push(`${k} = $${p.length}`); }
    if (!sets.length) return cur;
    const r = await this.db.one(`UPDATE mkt_campaigns SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'marketing.campaign_updated', entity: 'marketing_campaign', entityId: id, before: { name: cur.name, status: cur.status }, after: Object.fromEntries(sets.map((s, i) => [s.split(' ')[0], p[i + 1]])) });
    return r;
  }

  async setStatus(id: string, status: string) {
    const cur: any = await this.db.one(`SELECT status, name FROM mkt_campaigns WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Campaign not found');
    const r = await this.db.one(`UPDATE mkt_campaigns SET status = $2, updated_at = now() WHERE id = $1 RETURNING *`, [id, status]);
    await this.audit.record({ action: 'marketing.campaign_status', entity: 'marketing_campaign', entityId: id, before: { status: cur.status }, after: { status } });
    return r;
  }

  async duplicate(id: string, actorId: string) {
    const c: any = await this.db.one(`SELECT * FROM mkt_campaigns WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('Campaign not found');
    return this.createCampaign({ name: `${c.name} (copy)`, objective: c.objective, status: 'draft', budget_kobo: num(c.budget_kobo), goal_leads: c.goal_leads ?? undefined, goal_sales_kobo: c.goal_sales_kobo == null ? undefined : num(c.goal_sales_kobo),
      estate_id: c.estate_id ?? undefined, owner_id: c.owner_id ?? undefined, audience: c.audience ?? undefined, landing_url: c.landing_url ?? undefined, description: c.description ?? undefined, tags: c.tags ?? [] }, actorId);
  }

  async archive(id: string, archived: boolean) {
    const r = await this.db.one(`UPDATE mkt_campaigns SET archived_at = CASE WHEN $2::boolean THEN now() ELSE NULL END, updated_at = now() WHERE id = $1 RETURNING *`, [id, archived]);
    if (!r) throw new NotFoundException('Campaign not found');
    await this.audit.record({ action: archived ? 'marketing.campaign_archived' : 'marketing.campaign_restored', entity: 'marketing_campaign', entityId: id });
    return r;
  }

  /** Only a campaign nothing has been recorded against can be removed; otherwise it is archived, so the record of what it produced stays. */
  async removeCampaign(id: string) {
    const c: any = await this.db.one(`SELECT name FROM mkt_campaigns WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('Campaign not found');
    const used = await this.db.one(`SELECT (SELECT count(*) FROM leads WHERE campaign_id = $1) + (SELECT count(*) FROM mkt_spend WHERE campaign_id = $1) + (SELECT count(*) FROM mkt_links WHERE campaign_id = $1) AS n`, [id]);
    if (num(used?.n) > 0) throw new ConflictException(`${c.name} has leads, spend or links recorded against it, so it cannot be deleted. Archive it instead.`);
    await this.db.query(`DELETE FROM mkt_campaigns WHERE id = $1`, [id]);
    await this.audit.record({ action: 'marketing.campaign_deleted', entity: 'marketing_campaign', entityId: id, before: { name: c.name } });
    return { id, deleted: true };
  }

  // ───────── Spend ─────────

  async listSpend(q: { campaign_id?: string; from?: string; to?: string; channel?: string }) {
    const w = ['true']; const p: any[] = [];
    if (q.campaign_id) { p.push(q.campaign_id); w.push(`s.campaign_id = $${p.length}`); }
    if (q.from) { p.push(q.from); w.push(`s.spend_date >= $${p.length}`); }
    if (q.to) { p.push(q.to); w.push(`s.spend_date <= $${p.length}`); }
    if (q.channel) { p.push(q.channel); w.push(`s.channel = $${p.length}`); }
    const rows = await this.db.rows(`SELECT s.*, c.name AS campaign_name, c.code AS campaign_code, u.full_name AS by_name FROM mkt_spend s JOIN mkt_campaigns c ON c.id = s.campaign_id LEFT JOIN users u ON u.id = s.created_by WHERE ${w.join(' AND ')} ORDER BY s.spend_date DESC, s.created_at DESC LIMIT 1000`, p);
    return rows.map((r: any) => ({ ...r, amount_kobo: num(r.amount_kobo) }));
  }
  async addSpend(d: { campaign_id: string; spend_date?: string; channel: string; vendor?: string; description?: string; amount_kobo: number; reference?: string }, actorId: string) {
    if (!(await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE id = $1`, [d.campaign_id]))) throw new NotFoundException('Campaign not found');
    const r = await this.db.one(`INSERT INTO mkt_spend (company_id, campaign_id, spend_date, channel, vendor, description, amount_kobo, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, d.campaign_id, d.spend_date ?? today(), d.channel.trim(), d.vendor ?? null, d.description ?? null, d.amount_kobo, d.reference ?? null, actorId]);
    await this.audit.record({ action: 'marketing.spend_added', entity: 'marketing_spend', entityId: r.id, after: { campaign_id: d.campaign_id, channel: d.channel, amount_kobo: d.amount_kobo } });
    return { ...r, amount_kobo: num(r.amount_kobo) };
  }
  async updateSpend(id: string, d: Record<string, any>) {
    const sets: string[] = []; const p: any[] = [id];
    for (const k of ['spend_date', 'channel', 'vendor', 'description', 'amount_kobo', 'reference']) if (d[k] !== undefined) { p.push(d[k]); sets.push(`${k} = $${p.length}`); }
    if (!sets.length) return this.db.one(`SELECT * FROM mkt_spend WHERE id = $1`, [id]);
    const r = await this.db.one(`UPDATE mkt_spend SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    if (!r) throw new NotFoundException('Spend entry not found');
    await this.audit.record({ action: 'marketing.spend_updated', entity: 'marketing_spend', entityId: id });
    return { ...r, amount_kobo: num(r.amount_kobo) };
  }
  async removeSpend(id: string) {
    const r = await this.db.one(`DELETE FROM mkt_spend WHERE id = $1 RETURNING campaign_id, amount_kobo`, [id]);
    if (!r) throw new NotFoundException('Spend entry not found');
    await this.audit.record({ action: 'marketing.spend_deleted', entity: 'marketing_spend', entityId: id, before: { amount_kobo: num(r.amount_kobo) } });
    return { id, deleted: true };
  }
  /** Columns: campaign (code), date, channel, vendor, description, amount (naira), reference. An ad platform's export fits after renaming its headings. */
  async importSpend(csv: string, actorId: string) {
    const rows = parseCsv(csv); const summary = { total: rows.length, added: 0, failed: [] as { row: number; error: string }[] };
    let n = 1;
    for (const r of rows) {
      n++;
      const camp: any = await this.db.one(`SELECT id FROM mkt_campaigns WHERE upper(code) = upper($1) OR lower(name) = lower($1)`, [(r.campaign ?? '').trim()]);
      const amount = Math.round(Number(String(r.amount ?? '').replace(/[,\s₦]/g, '')) * 100);
      if (!camp) { summary.failed.push({ row: n, error: `Unknown campaign "${r.campaign ?? ''}"` }); continue; }
      if (!Number.isFinite(amount) || amount <= 0) { summary.failed.push({ row: n, error: 'The amount must be a number above zero' }); continue; }
      const date = /^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '') ? r.date : today();
      await this.addSpend({ campaign_id: camp.id, spend_date: date, channel: (r.channel || 'Other').trim(), vendor: r.vendor || undefined, description: r.description || undefined, amount_kobo: amount, reference: r.reference || undefined }, actorId);
      summary.added++;
    }
    return summary;
  }

  // ───────── Tracking links ─────────

  private async newLinkCode(): Promise<string> {
    for (let i = 0; i < 30; i++) {
      const code = Array.from(randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
      if (!(await this.db.one(`SELECT 1 FROM mkt_links WHERE code = $1`, [code]))) return code;
    }
    throw new ConflictException('Could not make a link code. Try again.');
  }
  async listLinks(campaignId?: string) {
    return this.db.rows(`SELECT k.*, c.name AS campaign_name, c.code AS campaign_code, (SELECT count(*)::int FROM leads l WHERE l.link_id = k.id AND l.deleted_at IS NULL) AS leads
                          FROM mkt_links k JOIN mkt_campaigns c ON c.id = k.campaign_id ${campaignId ? 'WHERE k.campaign_id = $1' : ''} ORDER BY k.created_at DESC LIMIT 500`, campaignId ? [campaignId] : []);
  }
  async createLink(d: { campaign_id: string; name: string; channel: string; destination_url?: string; utm_source?: string; utm_medium?: string; utm_content?: string }, actorId: string) {
    const c: any = await this.db.one(`SELECT landing_url FROM mkt_campaigns WHERE id = $1`, [d.campaign_id]);
    if (!c) throw new NotFoundException('Campaign not found');
    const dest = (d.destination_url ?? c.landing_url ?? '').trim();
    try { const u = new URL(dest); if (!/^https?:$/.test(u.protocol)) throw new Error('x'); } catch { throw new BadRequestException('The destination must be a full web address starting with https://. Set the campaign\'s landing page, or give one here.'); }
    const code = await this.newLinkCode();
    const r = await this.db.one(`INSERT INTO mkt_links (company_id, campaign_id, code, name, channel, destination_url, utm_source, utm_medium, utm_content, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, d.campaign_id, code, d.name.trim(), d.channel.trim(), dest, d.utm_source ?? d.channel.trim().toLowerCase().replace(/\s+/g, '-'), d.utm_medium ?? null, d.utm_content ?? null, actorId]);
    await this.audit.record({ action: 'marketing.link_created', entity: 'marketing_link', entityId: r.id, after: { code, campaign_id: d.campaign_id } });
    return r;
  }
  async updateLink(id: string, d: Record<string, any>) {
    const sets: string[] = []; const p: any[] = [id];
    for (const k of ['name', 'channel', 'destination_url', 'utm_source', 'utm_medium', 'utm_content', 'active']) if (d[k] !== undefined) { p.push(d[k]); sets.push(`${k} = $${p.length}`); }
    if (!sets.length) return this.db.one(`SELECT * FROM mkt_links WHERE id = $1`, [id]);
    const r = await this.db.one(`UPDATE mkt_links SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    if (!r) throw new NotFoundException('Link not found');
    return r;
  }
  async removeLink(id: string) {
    const used = await this.db.one(`SELECT count(*)::int AS n FROM leads WHERE link_id = $1`, [id]);
    if (num(used?.n)) throw new ConflictException('Leads came through this link, so it cannot be deleted. Switch it off instead.');
    const r = await this.db.one(`DELETE FROM mkt_links WHERE id = $1 RETURNING id`, [id]);
    if (!r) throw new NotFoundException('Link not found');
    return { id, deleted: true };
  }
  async linkStats(id: string) {
    const k: any = await this.db.one(`SELECT * FROM mkt_links WHERE id = $1`, [id]);
    if (!k) throw new NotFoundException('Link not found');
    const days = await this.db.rows(`SELECT (at AT TIME ZONE 'Africa/Lagos')::date AS day, count(*)::int AS clicks FROM mkt_link_clicks WHERE link_id = $1 AND at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`, [id]);
    const devices = await this.db.rows(`SELECT coalesce(device, 'unknown') AS device, count(*)::int AS clicks FROM mkt_link_clicks WHERE link_id = $1 GROUP BY 1 ORDER BY 2 DESC`, [id]);
    return { link: k, days, devices };
  }

  /** The public short link: records the click and returns where to send the visitor, with the campaign and UTM details added so the website form can pass them on. */
  async followLink(code: string, referrer: string | null, userAgent: string | null): Promise<string | null> {
    const row: any = (await this.db.system(
      `SELECT k.*, c.code AS campaign_code, c.status AS campaign_status FROM mkt_links k JOIN mkt_campaigns c ON c.id = k.campaign_id WHERE k.code = $1`, [String(code).toUpperCase()])).rows[0];
    if (!row || !row.active) return null;
    const ua = userAgent ?? ''; const device = /bot|crawl|spider|preview|facebookexternalhit|slackbot|whatsapp/i.test(ua) ? 'bot' : /mobile|android|iphone/i.test(ua) ? 'mobile' : 'desktop';
    if (device !== 'bot') {
      await this.db.system(`INSERT INTO mkt_link_clicks (company_id, link_id, referrer, device) VALUES ($1,$2,$3,$4)`, [row.company_id, row.id, referrer?.slice(0, 300) ?? null, device]);
      await this.db.system(`UPDATE mkt_links SET clicks = clicks + 1, last_click_at = now() WHERE id = $1`, [row.id]);
    }
    const u = new URL(row.destination_url);
    const set = (k: string, v: string | null) => { if (v) u.searchParams.set(k, v); };
    set('utm_source', row.utm_source); set('utm_medium', row.utm_medium); set('utm_campaign', row.campaign_code); set('utm_content', row.utm_content);
    set('mc', row.campaign_code); set('ml', row.code);
    return u.toString();
  }

  // ───────── Content calendar ─────────

  async listContent(q: { campaign_id?: string; status?: string; from?: string; to?: string }) {
    const w = ['true']; const p: any[] = [];
    if (q.campaign_id) { p.push(q.campaign_id); w.push(`ct.campaign_id = $${p.length}`); }
    if (q.status) { p.push(q.status); w.push(`ct.status = $${p.length}`); }
    if (q.from) { p.push(q.from); w.push(`ct.scheduled_for >= $${p.length}`); }
    if (q.to) { p.push(q.to); w.push(`ct.scheduled_for <= $${p.length}`); }
    return this.db.rows(`SELECT ct.*, c.name AS campaign_name, c.code AS campaign_code, u.full_name AS owner_name FROM mkt_content ct LEFT JOIN mkt_campaigns c ON c.id = ct.campaign_id LEFT JOIN users u ON u.id = ct.owner_id
                          WHERE ${w.join(' AND ')} ORDER BY ct.scheduled_for NULLS LAST, ct.created_at DESC LIMIT 1000`, p);
  }
  async createContent(d: Record<string, any>, actorId: string) {
    if (d.campaign_id && !(await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE id = $1`, [d.campaign_id]))) throw new NotFoundException('Campaign not found');
    return this.db.one(`INSERT INTO mkt_content (company_id, campaign_id, title, type, channel, status, scheduled_for, owner_id, url, body, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, d.campaign_id ?? null, d.title.trim(), d.type ?? 'post', d.channel ?? null, d.status ?? 'idea', d.scheduled_for ?? null, d.owner_id ?? actorId, d.url ?? null, d.body ?? null, d.notes ?? null, actorId]);
  }
  async updateContent(id: string, d: Record<string, any>) {
    const sets: string[] = []; const p: any[] = [id];
    for (const k of ['campaign_id', 'title', 'type', 'channel', 'status', 'scheduled_for', 'owner_id', 'url', 'body', 'notes']) if (d[k] !== undefined) { p.push(d[k]); sets.push(`${k} = $${p.length}`); }
    if (d.status === 'published') sets.push(`published_at = coalesce(published_at, now())`);
    if (!sets.length) return this.db.one(`SELECT * FROM mkt_content WHERE id = $1`, [id]);
    const r = await this.db.one(`UPDATE mkt_content SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    if (!r) throw new NotFoundException('Content item not found');
    return r;
  }
  async removeContent(id: string) {
    const r = await this.db.one(`DELETE FROM mkt_content WHERE id = $1 RETURNING id`, [id]);
    if (!r) throw new NotFoundException('Content item not found');
    return { id, deleted: true };
  }

  // ───────── Audiences and broadcasts ─────────

  /** The people an audience covers right now. Leads: stage, source, campaign, interest, dates. Clients: estate bought in, with or without a balance, dates. */
  async audienceRecipients(kind: 'leads' | 'clients', f: Record<string, any>, limit = 5000) {
    const p: any[] = []; const w: string[] = [];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (kind === 'leads') {
      w.push('l.deleted_at IS NULL');
      if (f.stages?.length) add(`l.stage_key = ANY(?::text[])`, f.stages);
      if (f.sources?.length) add(`l.source = ANY(?::text[])`, f.sources);
      if (f.campaign_ids?.length) add(`l.campaign_id = ANY(?::uuid[])`, f.campaign_ids);
      if (f.interest) add(`l.property_interest ILIKE ?`, `%${f.interest}%`);
      if (f.created_from) add(`l.created_at >= ?::date`, f.created_from);
      if (f.created_to) add(`l.created_at < (?::date + 1)`, f.created_to);
      if (f.assigned_to) add(`l.assigned_to = ?`, f.assigned_to);
      return this.db.rows(`SELECT l.id, l.name, l.phone_norm AS phone, l.email, 'lead' AS kind FROM leads l WHERE ${w.join(' AND ')} ORDER BY l.created_at DESC LIMIT ${limit}`, p);
    }
    w.push('c.deleted_at IS NULL');
    if (f.estate_ids?.length) add(`EXISTS (SELECT 1 FROM sales s JOIN plots pl ON pl.id = s.plot_id WHERE s.client_id = c.id AND pl.estate_id = ANY(?::uuid[]))`, f.estate_ids);
    if (f.with_balance === true) w.push(`EXISTS (SELECT 1 FROM sales s WHERE s.client_id = c.id AND s.status = 'active' AND s.price_kobo > s.paid_kobo)`);
    if (f.with_balance === false) w.push(`NOT EXISTS (SELECT 1 FROM sales s WHERE s.client_id = c.id AND s.status = 'active' AND s.price_kobo > s.paid_kobo)`);
    if (f.has_sale === true) w.push(`EXISTS (SELECT 1 FROM sales s WHERE s.client_id = c.id AND s.status IN ('active','completed'))`);
    if (f.created_from) add(`c.created_at >= ?::date`, f.created_from);
    if (f.created_to) add(`c.created_at < (?::date + 1)`, f.created_to);
    return this.db.rows(`SELECT c.id, c.name, c.phone_norm AS phone, c.email, 'client' AS kind FROM clients c WHERE ${w.join(' AND ')} ORDER BY c.created_at DESC LIMIT ${limit}`, p);
  }
  async listAudiences() {
    const rows = await this.db.rows(`SELECT a.*, u.full_name AS by_name FROM mkt_audiences a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.created_at DESC`);
    const out: any[] = [];
    for (const a of rows) { const r = await this.audienceRecipients(a.kind, a.filters ?? {}); out.push({ ...a, size: r.length, with_email: r.filter((x: any) => x.email).length, with_phone: r.filter((x: any) => x.phone).length }); }
    return out;
  }
  async createAudience(d: { name: string; kind: 'leads' | 'clients'; filters?: Record<string, any> }, actorId: string) {
    return this.db.one(`INSERT INTO mkt_audiences (company_id, name, kind, filters, created_by) VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`, [this.db.companyId, d.name.trim(), d.kind, JSON.stringify(d.filters ?? {}), actorId]);
  }
  async updateAudience(id: string, d: { name?: string; filters?: Record<string, any> }) {
    const r = await this.db.one(`UPDATE mkt_audiences SET name = coalesce($2, name), filters = coalesce($3::jsonb, filters) WHERE id = $1 RETURNING *`, [id, d.name ?? null, d.filters ? JSON.stringify(d.filters) : null]);
    if (!r) throw new NotFoundException('Audience not found');
    return r;
  }
  async removeAudience(id: string) {
    const r = await this.db.one(`DELETE FROM mkt_audiences WHERE id = $1 RETURNING id`, [id]);
    if (!r) throw new NotFoundException('Audience not found');
    return { id, deleted: true };
  }
  async previewAudience(kind: 'leads' | 'clients', filters: Record<string, any>) {
    const r = await this.audienceRecipients(kind, filters);
    return { size: r.length, with_email: r.filter((x: any) => x.email).length, with_phone: r.filter((x: any) => x.phone).length, sample: r.slice(0, 8).map((x: any) => ({ name: x.name, phone: x.phone, email: x.email })) };
  }

  async listBroadcasts() {
    return this.db.rows(`SELECT b.*, c.name AS campaign_name, a.name AS audience_name, u.full_name AS by_name FROM mkt_broadcasts b LEFT JOIN mkt_campaigns c ON c.id = b.campaign_id LEFT JOIN mkt_audiences a ON a.id = b.audience_id LEFT JOIN users u ON u.id = b.created_by ORDER BY b.created_at DESC LIMIT 300`);
  }
  async createBroadcast(d: { name: string; channel: 'email' | 'sms'; subject?: string; body: string; campaign_id?: string; audience_id: string }, actorId: string) {
    if (!(await this.db.one(`SELECT 1 FROM mkt_audiences WHERE id = $1`, [d.audience_id]))) throw new NotFoundException('Audience not found');
    if (d.channel === 'email' && !d.subject?.trim()) throw new BadRequestException('An email needs a subject');
    if (d.campaign_id && !(await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE id = $1`, [d.campaign_id]))) throw new NotFoundException('Campaign not found');
    return this.db.one(`INSERT INTO mkt_broadcasts (company_id, campaign_id, audience_id, name, channel, subject, body, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, d.campaign_id ?? null, d.audience_id, d.name.trim(), d.channel, d.subject ?? null, d.body, actorId]);
  }
  /** Puts one message per person in the sending queue ({{name}} is their first name, {{campaign}} the campaign). A broadcast is sent once. */
  async sendBroadcast(id: string) {
    const b: any = await this.db.one(`SELECT * FROM mkt_broadcasts WHERE id = $1 FOR UPDATE`, [id]);
    if (!b) throw new NotFoundException('Broadcast not found');
    if (b.status === 'sent') throw new ConflictException('This broadcast has already been sent');
    const a: any = b.audience_id ? await this.db.one(`SELECT kind, filters FROM mkt_audiences WHERE id = $1`, [b.audience_id]) : null;
    if (!a) throw new BadRequestException('The audience for this broadcast no longer exists');
    const camp: any = b.campaign_id ? await this.db.one(`SELECT name FROM mkt_campaigns WHERE id = $1`, [b.campaign_id]) : null;
    const people = await this.audienceRecipients(a.kind, a.filters ?? {}, 2000);
    let queued = 0, skipped = 0;
    const merge = (t: string, name: string) => t.replace(/\{\{\s*name\s*\}\}/gi, (name || '').split(' ')[0] || 'there').replace(/\{\{\s*campaign\s*\}\}/gi, camp?.name ?? '');
    for (const x of people) {
      const to = b.channel === 'email' ? x.email : x.phone;
      if (!to) { skipped++; continue; }
      await this.messaging.queue({ channel: b.channel, to, subject: b.subject ? merge(b.subject, x.name) : undefined, body: merge(b.body, x.name), relatedType: 'marketing_broadcast', relatedId: b.id, clientId: x.kind === 'client' ? x.id : null });
      queued++;
    }
    const r = await this.db.one(`UPDATE mkt_broadcasts SET status = 'sent', sent_at = now(), recipients = $2, queued = $3, skipped = $4 WHERE id = $1 RETURNING *`, [id, people.length, queued, skipped]);
    await this.audit.record({ action: 'marketing.broadcast_sent', entity: 'marketing_broadcast', entityId: id, after: { channel: b.channel, recipients: people.length, queued, skipped } });
    return r;
  }
  async removeBroadcast(id: string) {
    const b: any = await this.db.one(`SELECT status FROM mkt_broadcasts WHERE id = $1`, [id]);
    if (!b) throw new NotFoundException('Broadcast not found');
    if (b.status === 'sent') throw new ConflictException('A broadcast that has been sent is kept for the record');
    await this.db.query(`DELETE FROM mkt_broadcasts WHERE id = $1`, [id]);
    return { id, deleted: true };
  }

  // ───────── Overview ─────────

  async overview(months = 6) {
    const m = await this.metrics(null);
    const camps: any[] = await this.db.rows(`SELECT c.id, c.code, c.name, c.status, c.objective, c.budget_kobo, c.start_date, c.end_date, c.goal_leads, c.goal_sales_kobo FROM mkt_campaigns c WHERE c.archived_at IS NULL`);
    const tot = this.blank();
    for (const c of camps) { const x = m[c.id]; if (!x) continue; for (const k of ['leads', 'qualified', 'won_leads', 'inspections_booked', 'inspections_done', 'sales', 'revenue_kobo', 'collected_kobo', 'spend_kobo', 'clicks'] as const) tot[k] += x[k]; }
    this.derive(tot);
    const n = Math.max(1, Math.min(24, months));
    const trend = await this.db.rows(
      `WITH mo AS (SELECT to_char(d, 'YYYY-MM') AS m FROM generate_series(date_trunc('month', now()) - (($1::int - 1) || ' months')::interval, date_trunc('month', now()), interval '1 month') d)
       SELECT mo.m,
         coalesce((SELECT sum(amount_kobo) FROM mkt_spend s WHERE to_char(s.spend_date, 'YYYY-MM') = mo.m), 0) AS spend,
         (SELECT count(*)::int FROM leads l WHERE l.campaign_id IS NOT NULL AND l.deleted_at IS NULL AND to_char(l.created_at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM') = mo.m) AS leads,
         coalesce((SELECT sum(s.price_kobo) FROM sales s ${SALES_ATTR} WHERE a.campaign_id IS NOT NULL AND s.status IN ('active', 'completed') AND to_char(s.created_at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM') = mo.m), 0) AS revenue
       FROM mo ORDER BY mo.m`, [n]);
    const byChannel = await this.db.rows(`SELECT channel, sum(amount_kobo) AS spend FROM mkt_spend GROUP BY channel ORDER BY sum(amount_kobo) DESC LIMIT 12`);
    const bySource = await this.db.rows(`SELECT l.source, count(*)::int AS leads, count(*) FILTER (WHERE l.stage_key = 'won')::int AS won FROM leads l WHERE l.campaign_id IS NOT NULL AND l.deleted_at IS NULL GROUP BY l.source ORDER BY count(*) DESC LIMIT 12`);
    const unattributed = await this.db.one(`SELECT count(*)::int AS n FROM leads WHERE campaign_id IS NULL AND deleted_at IS NULL AND created_at > now() - interval '90 days'`);
    const funnel = await this.db.rows(`SELECT l.stage_key, coalesce(ps.name, l.stage_key) AS name, count(*)::int AS n FROM leads l LEFT JOIN pipeline_stages ps ON ps.key = l.stage_key WHERE l.campaign_id IS NOT NULL AND l.deleted_at IS NULL GROUP BY l.stage_key, ps.name, ps.position ORDER BY coalesce(ps.position, 99)`);
    const upcoming = await this.db.rows(`SELECT ct.id, ct.title, ct.type, ct.channel, ct.status, ct.scheduled_for, c.name AS campaign_name FROM mkt_content ct LEFT JOIN mkt_campaigns c ON c.id = ct.campaign_id
                                          WHERE ct.scheduled_for BETWEEN current_date AND current_date + 14 AND ct.status NOT IN ('published', 'cancelled') ORDER BY ct.scheduled_for LIMIT 12`);
    const recruitment = await this.db.rows(`SELECT cc.id, cc.name, cc.kind, cc.budget_kobo, cc.spend_kobo, cc.active, (SELECT count(*)::int FROM realtors r WHERE r.source_campaign_id = cc.id) AS recruits FROM consultant_campaigns cc ORDER BY cc.created_at DESC LIMIT 8`);
    const rank = camps.map((c) => ({ id: c.id, code: c.code, name: c.name, status: c.status, budget_kobo: num(c.budget_kobo), metrics: m[c.id] ?? this.blank() }));
    return {
      totals: { ...tot, campaigns: camps.length, active: camps.filter((c) => c.status === 'active').length, budget_kobo: camps.reduce((t, c) => t + num(c.budget_kobo), 0) },
      trend: trend.map((r: any) => ({ month: r.m, spend_kobo: num(r.spend), leads: r.leads, revenue_kobo: num(r.revenue) })),
      by_channel: byChannel.map((r: any) => ({ channel: r.channel, spend_kobo: num(r.spend) })), by_source: bySource, funnel,
      top_campaigns: rank.sort((a, b) => b.metrics.leads - a.metrics.leads || b.metrics.revenue_kobo - a.metrics.revenue_kobo).slice(0, 8),
      unattributed_leads_90d: unattributed?.n ?? 0, upcoming_content: upcoming,
      recruitment: recruitment.map((r: any) => ({ ...r, budget_kobo: num(r.budget_kobo), spend_kobo: num(r.spend_kobo) })),
    };
  }
}
