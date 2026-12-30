import { BadGatewayException, BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { decryptJson, encryptJson } from '../../common/crypto';
import { parseCsv, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';

/**
 * What the ad platforms report, kept next to what Tri-OP sees (leads, inspections, sales). Meta (Facebook, Instagram and the rest of Meta's placements)
 * is read from Meta's Marketing API, split by where the ad ran; any other platform is brought in by CSV or typed in. A platform's spend is also saved as
 * spend, so cost per lead and return on spend need no second source.
 */
const GRAPH = () => process.env.META_GRAPH_URL || 'https://graph.facebook.com/v21.0';
export const PLATFORMS: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', audience_network: 'Meta Audience Network', messenger: 'Messenger', meta: 'Meta (all placements)', google: 'Google Ads', youtube: 'YouTube', tiktok: 'TikTok', x: 'X (Twitter)', linkedin: 'LinkedIn', snapchat: 'Snapchat', whatsapp: 'WhatsApp', other: 'Other' };
const label = (p: string) => PLATFORMS[p] ?? p.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const slug = (v: string) => { const s = v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); if (/^(twitter|x)$/.test(s)) return 'x'; return s.slice(0, 40) || 'other'; };
const num = (v: any) => { const n = Number(String(v ?? '').replace(/[,\s₦$]/g, '')); return Number.isFinite(n) ? n : 0; };
const nn = (v: any) => (v === null || v === undefined ? 0 : Number(v));

interface MetaCfg { ad_account_id: string; token_enc: string; account_name?: string; currency?: string; fx_rate?: number; connected_at?: string; last_sync?: string; last_error?: string | null; last_count?: number }

@Injectable()
export class AdPlatformsService implements OnModuleInit {
  private readonly log = new Logger('AdPlatforms');
  private timer?: NodeJS.Timeout;
  constructor(private db: DbService, private audit: AuditService) {}

  /** Every three hours Meta is read again for each company that has connected it (not while tests run). */
  onModuleInit() {
    if (process.env.JEST_WORKER_ID !== undefined || process.env.AD_SYNC === 'off') return;
    this.timer = setInterval(() => this.syncAll().catch((e) => this.log.warn(`Meta sync failed: ${e?.message}`)), 3 * 3600_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private async syncAll() {
    const cs = (await this.db.system(`SELECT id FROM companies WHERE settings ? 'meta'`)).rows;
    for (const c of cs) await this.db.runInTenant(c.id, undefined, () => this.syncMeta(3)).catch((e: any) => this.log.warn(`Meta sync for ${c.id}: ${e?.message}`));
  }

  // ───────── Meta connection ─────────

  private async cfg(): Promise<MetaCfg | null> {
    const r: any = await this.db.one(`SELECT settings->'meta' AS m FROM companies WHERE id = $1`, [this.db.companyId]);
    return r?.m ?? null;
  }
  private async saveCfg(m: MetaCfg | null) {
    await this.db.query(`UPDATE companies SET settings = CASE WHEN $2::jsonb IS NULL THEN settings - 'meta' ELSE jsonb_set(settings, '{meta}', $2::jsonb, true) END WHERE id = $1`, [this.db.companyId, m ? JSON.stringify(m) : null]);
  }

  private async graph(path: string, token: string, query: Record<string, string> = {}): Promise<any> {
    const u = new URL(path.startsWith('http') ? path : `${GRAPH()}${path}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    u.searchParams.set('access_token', token);
    const res = await fetch(u, { signal: AbortSignal.timeout(60_000) }).catch((e) => { throw new BadGatewayException(`Could not reach Meta: ${e?.message ?? e}`); });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || j?.error) throw new BadGatewayException(`Meta: ${String(j?.error?.message ?? `answered ${res.status}`).slice(0, 240)}`);
    return j;
  }

  async connectMeta(d: { ad_account_id: string; access_token: string; fx_rate?: number }, actorId: string) {
    const id = d.ad_account_id.trim().replace(/^act_/i, '');
    if (!/^\d{5,20}$/.test(id)) throw new BadRequestException('The ad account id is a number, shown in Meta Ads Manager (you may include the act_ at the front)');
    const a = await this.graph(`/act_${id}`, d.access_token.trim(), { fields: 'name,currency,account_status' });
    const cur = String(a.currency ?? 'NGN').toUpperCase();
    if (cur !== 'NGN' && !(d.fx_rate && d.fx_rate > 0)) throw new BadRequestException(`This ad account spends in ${cur}. Enter how many naira one ${cur} is worth, so spend is counted in naira.`);
    await this.saveCfg({ ad_account_id: id, token_enc: encryptJson(d.access_token.trim()), account_name: a.name, currency: cur, fx_rate: cur === 'NGN' ? 1 : d.fx_rate, connected_at: new Date().toISOString(), last_error: null });
    await this.audit.record({ action: 'marketing.meta_connected', entity: 'company', entityId: this.db.companyId, meta: { by: actorId, account: a.name, currency: cur } });
    return this.status();
  }
  async disconnectMeta(actorId: string) {
    await this.saveCfg(null);
    await this.audit.record({ action: 'marketing.meta_disconnected', entity: 'company', entityId: this.db.companyId, meta: { by: actorId } });
    return this.status();
  }

  // ───────── Reading Meta ─────────

  /** Reads the last `days` days of results, per campaign, per day and per placement (Facebook, Instagram ...), and saves them. */
  async syncMeta(days = 30) {
    const m = await this.cfg(); if (!m?.token_enc) throw new BadRequestException('Meta is not connected yet.');
    const token = String(decryptJson(m.token_enc));
    const since = new Date(Date.now() - Math.max(1, Math.min(365, days)) * 864e5).toISOString().slice(0, 10), until = today();
    const rows: any[] = [];
    try {
      let page: any = await this.graph(`/act_${m.ad_account_id}/insights`, token, { level: 'campaign', fields: 'campaign_id,campaign_name,spend,impressions,reach,clicks,actions', breakdowns: 'publisher_platform', time_increment: '1', time_range: JSON.stringify({ since, until }), limit: '500' });
      for (let i = 0; i < 40; i++) { rows.push(...(page.data ?? [])); if (!page.paging?.next) break; page = await this.graph(page.paging.next, token); }
    } catch (e: any) {
      await this.saveCfg({ ...m, last_error: String(e?.message ?? e).slice(0, 300) });
      throw e;
    }
    const campaigns: any[] = await this.db.rows(`SELECT id, code, external_ids FROM mkt_campaigns`);
    const byExt = new Map<string, string>(); for (const c of campaigns) for (const x of c.external_ids?.meta ?? []) byExt.set(String(x), c.id);
    const byName = (n: string) => campaigns.find((c) => n.toUpperCase().includes(String(c.code).toUpperCase()))?.id ?? null;
    const fx = Number(m.fx_rate ?? 1) || 1; let saved = 0;
    for (const r of rows) {
      const extId = String(r.campaign_id), name = String(r.campaign_name ?? '');
      const camp = byExt.get(extId) ?? byName(name);
      const actions: any[] = Array.isArray(r.actions) ? r.actions : [];
      const leads = nn(actions.find((a) => a.action_type === 'lead')?.value) || nn(actions.find((a) => /lead/.test(a.action_type))?.value);
      const platform = slug(String(r.publisher_platform ?? 'meta'));
      await this.saveStat({ campaign_id: camp, platform, day: String(r.date_start).slice(0, 10), impressions: Math.round(num(r.impressions)), reach: Math.round(num(r.reach)), clicks: Math.round(num(r.clicks)), spend_kobo: Math.round(num(r.spend) * fx * 100), leads: Math.round(leads), ext_campaign_id: extId, ext_campaign_name: name, source: 'meta' });
      saved++;
    }
    await this.saveCfg({ ...m, last_sync: new Date().toISOString(), last_error: null, last_count: saved });
    return { saved, unmatched: (await this.unmatched()).length, status: await this.status() };
  }

  // ───────── Saving ─────────

  /** Saves one day's figures for a platform (updating the same day if it is already there), and keeps the spend in step. */
  private async saveStat(s: { campaign_id: string | null; platform: string; day: string; impressions: number; reach: number; clicks: number; spend_kobo: number; leads: number; ext_campaign_id?: string | null; ext_campaign_name?: string | null; source: 'meta' | 'csv' | 'manual' }) {
    const row: any = await this.db.one(
      `INSERT INTO mkt_ad_stats (company_id, campaign_id, platform, day, impressions, reach, clicks, spend_kobo, leads, ext_campaign_id, ext_campaign_name, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (company_id, source, platform, day, coalesce(ext_campaign_id, ''), coalesce(campaign_id::text, ''))
       DO UPDATE SET impressions = EXCLUDED.impressions, reach = EXCLUDED.reach, clicks = EXCLUDED.clicks, spend_kobo = EXCLUDED.spend_kobo, leads = EXCLUDED.leads, ext_campaign_name = EXCLUDED.ext_campaign_name, updated_at = now() RETURNING *`,
      [this.db.companyId, s.campaign_id, s.platform, s.day, s.impressions, s.reach, s.clicks, s.spend_kobo, s.leads, s.ext_campaign_id ?? null, s.ext_campaign_name ?? null, s.source]);
    await this.syncSpend(row);
    return row;
  }

  /** The spend a platform reported is saved as spend (one entry per campaign, platform and day), so it counts in the campaign's cost. */
  private async syncSpend(r: any) {
    if (r.source === 'manual') return;
    const ref = `${r.source}:${r.platform}:${r.ext_campaign_id ?? ''}:${String(r.day).slice(0, 10)}`;
    if (!r.campaign_id || nn(r.spend_kobo) <= 0) { await this.db.query(`DELETE FROM mkt_spend WHERE reference = $1 AND source <> 'manual'`, [ref]); return; }
    await this.db.query(
      `INSERT INTO mkt_spend (company_id, campaign_id, spend_date, channel, vendor, description, amount_kobo, reference, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (company_id, reference) WHERE source <> 'manual' DO UPDATE SET campaign_id = EXCLUDED.campaign_id, amount_kobo = EXCLUDED.amount_kobo, channel = EXCLUDED.channel`,
      [this.db.companyId, r.campaign_id, String(r.day).slice(0, 10), label(r.platform), r.source === 'meta' ? 'Meta' : null, `Reported by ${label(r.platform)}`, r.spend_kobo, ref, r.source]);
  }

  async addManual(d: { campaign_id: string; platform: string; day?: string; impressions?: number; reach?: number; clicks?: number; leads?: number }, actorId: string) {
    if (!(await this.db.one(`SELECT 1 FROM mkt_campaigns WHERE id = $1`, [d.campaign_id]))) throw new NotFoundException('Campaign not found');
    const r = await this.saveStat({ campaign_id: d.campaign_id, platform: slug(d.platform), day: d.day ?? today(), impressions: d.impressions ?? 0, reach: d.reach ?? 0, clicks: d.clicks ?? 0, spend_kobo: 0, leads: d.leads ?? 0, source: 'manual' });
    await this.audit.record({ action: 'marketing.ad_stats_added', entity: 'marketing_campaign', entityId: d.campaign_id, meta: { by: actorId, platform: d.platform } });
    return r;
  }

  /** Columns: campaign (code or name), date, platform, impressions, reach, clicks, spend (naira), leads. An ad platform's report works after renaming its headings. */
  async importCsv(csv: string, actorId: string) {
    const rows = parseCsv(csv); const out = { total: rows.length, saved: 0, failed: [] as { row: number; error: string }[] }; let n = 1;
    for (const r of rows) {
      n++;
      const key = (r.campaign ?? '').trim(); const camp: any = key ? await this.db.one(`SELECT id FROM mkt_campaigns WHERE upper(code) = upper($1) OR lower(name) = lower($1)`, [key]) : null;
      if (!camp) { out.failed.push({ row: n, error: `Unknown campaign "${key}"` }); continue; }
      const day = /^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '') ? r.date : null; if (!day) { out.failed.push({ row: n, error: 'The date must be YYYY-MM-DD' }); continue; }
      if (!(r.platform ?? '').trim()) { out.failed.push({ row: n, error: 'The platform is missing' }); continue; }
      await this.saveStat({ campaign_id: camp.id, platform: slug(r.platform), day, impressions: Math.round(num(r.impressions)), reach: Math.round(num(r.reach)), clicks: Math.round(num(r.clicks)), spend_kobo: Math.round(num(r.spend) * 100), leads: Math.round(num(r.leads)), source: 'csv' });
      out.saved++;
    }
    await this.audit.record({ action: 'marketing.ad_stats_imported', entity: 'company', entityId: this.db.companyId, meta: { by: actorId, saved: out.saved, failed: out.failed.length } });
    return out;
  }

  async remove(id: string) {
    const r: any = await this.db.one(`DELETE FROM mkt_ad_stats WHERE id = $1 RETURNING *`, [id]);
    if (!r) throw new NotFoundException('Entry not found');
    await this.db.query(`DELETE FROM mkt_spend WHERE reference = $1 AND source <> 'manual'`, [`${r.source}:${r.platform}:${r.ext_campaign_id ?? ''}:${String(r.day).slice(0, 10)}`]);
    return { id, deleted: true };
  }

  /** Meta campaigns that no Tri-OP campaign claims yet: named with a campaign code they match by themselves; the rest can be linked here. */
  async unmatched() {
    return this.db.rows(
      `SELECT ext_campaign_id, max(ext_campaign_name) AS name, sum(spend_kobo)::bigint AS spend_kobo, sum(impressions)::bigint AS impressions, sum(clicks)::bigint AS clicks, min(day) AS first_day, max(day) AS last_day
         FROM mkt_ad_stats WHERE source = 'meta' AND campaign_id IS NULL GROUP BY ext_campaign_id ORDER BY sum(spend_kobo) DESC`);
  }
  async link(extId: string, campaignId: string, actorId: string) {
    const c: any = await this.db.one(`SELECT id, external_ids FROM mkt_campaigns WHERE id = $1`, [campaignId]);
    if (!c) throw new NotFoundException('Campaign not found');
    const list = Array.from(new Set([...(c.external_ids?.meta ?? []), extId]));
    await this.db.query(`UPDATE mkt_campaigns SET external_ids = jsonb_set(external_ids, '{meta}', $2::jsonb, true) WHERE id = $1`, [campaignId, JSON.stringify(list)]);
    const rows: any[] = await this.db.rows(`UPDATE mkt_ad_stats SET campaign_id = $2, updated_at = now() WHERE source = 'meta' AND ext_campaign_id = $1 AND campaign_id IS NULL RETURNING *`, [extId, campaignId]);
    for (const r of rows) await this.syncSpend(r);
    await this.audit.record({ action: 'marketing.meta_linked', entity: 'marketing_campaign', entityId: campaignId, meta: { by: actorId, meta_campaign: extId, rows: rows.length } });
    return { linked: rows.length };
  }

  // ───────── Reading back ─────────

  async status() {
    const m = await this.cfg();
    const counts: any = await this.db.one(`SELECT count(*)::int AS rows, min(day) AS first_day, max(day) AS last_day FROM mkt_ad_stats`);
    return { meta: m ? { connected: true, account: m.account_name ?? m.ad_account_id, ad_account_id: m.ad_account_id, currency: m.currency, fx_rate: m.fx_rate, connected_at: m.connected_at, last_sync: m.last_sync ?? null, last_error: m.last_error ?? null, last_count: m.last_count ?? null } : { connected: false }, rows: counts?.rows ?? 0, first_day: counts?.first_day ?? null, last_day: counts?.last_day ?? null, platforms: PLATFORMS };
  }

  /** How each platform is doing: what it reports, and the leads, inspections and sales Tri-OP traced to it (by the lead's source). */
  async byPlatform(campaignId?: string, from?: string, to?: string) {
    const w: string[] = ['true']; const p: any[] = [];
    if (campaignId) { p.push(campaignId); w.push(`campaign_id = $${p.length}`); } else w.push('campaign_id IS NOT NULL');
    if (from) { p.push(from); w.push(`day >= $${p.length}`); }
    if (to) { p.push(to); w.push(`day <= $${p.length}`); }
    const stats = await this.db.rows(`SELECT platform, sum(impressions)::bigint AS impressions, sum(reach)::bigint AS reach, sum(clicks)::bigint AS clicks, sum(spend_kobo)::bigint AS spend_kobo, sum(leads)::int AS reported_leads FROM mkt_ad_stats WHERE ${w.join(' AND ')} GROUP BY platform`, p);
    const lp: any[] = []; let lw = 'l.campaign_id IS NOT NULL AND l.deleted_at IS NULL';
    if (campaignId) { lp.push(campaignId); lw = `l.campaign_id = $1 AND l.deleted_at IS NULL`; }
    const leads = await this.db.rows(
      `SELECT lower(l.source) AS source, count(DISTINCT l.id)::int AS leads, count(DISTINCT l.id) FILTER (WHERE l.stage_key = 'won')::int AS won, count(DISTINCT s.id)::int AS sales
         FROM leads l LEFT JOIN sales s ON s.lead_id = l.id AND s.status IN ('active', 'completed') WHERE ${lw} GROUP BY lower(l.source)`, lp);
    const keys = new Set<string>([...stats.map((s: any) => s.platform), ...leads.map((l: any) => l.source)]);
    return [...keys].map((k) => {
      const s: any = stats.find((x: any) => x.platform === k) ?? {}; const l: any = leads.find((x: any) => x.source === k) ?? {};
      const imp = nn(s.impressions), clk = nn(s.clicks), spend = nn(s.spend_kobo), lds = nn(l.leads);
      return { platform: k, label: label(k), impressions: imp, reach: nn(s.reach), clicks: clk, spend_kobo: spend, reported_leads: nn(s.reported_leads), leads: lds, won: nn(l.won), sales: nn(l.sales),
        ctr_pct: imp ? Math.round((clk / imp) * 10000) / 100 : null, cpc_kobo: clk ? Math.round(spend / clk) : null, cost_per_lead_kobo: lds && spend ? Math.round(spend / lds) : null };
    }).sort((a, b) => b.spend_kobo - a.spend_kobo || b.leads - a.leads);
  }

  async recent(limit = 100) {
    return (await this.db.rows(`SELECT s.id, s.platform, s.day, s.impressions, s.reach, s.clicks, s.spend_kobo, s.leads, s.source, s.ext_campaign_name, c.name AS campaign_name, c.code AS campaign_code
                                  FROM mkt_ad_stats s LEFT JOIN mkt_campaigns c ON c.id = s.campaign_id ORDER BY s.day DESC, s.updated_at DESC LIMIT ${Math.min(500, limit)}`)).map((r: any) => ({ ...r, label: label(r.platform), impressions: nn(r.impressions), reach: nn(r.reach), clicks: nn(r.clicks), spend_kobo: nn(r.spend_kobo) }));
  }
}
