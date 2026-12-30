import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { normalizePhone, normalizeEmail } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { CrmService } from '../crm/crm.service';

const TIERS = ['HOT', 'WARM', 'COLD', 'Incomplete'];
const clip = (v: unknown, n: number) => { const s = v === undefined || v === null ? '' : String(v).trim(); return s ? s.slice(0, n) : undefined; };
const slug = (v: string | undefined) => v ? v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || undefined : undefined;
const yes = (v: unknown) => /^(y|yes|true|1|completed|complete)$/i.test(String(v ?? '').trim());

export interface CapturePayload { id?: unknown; estate?: unknown; name?: unknown; phone?: unknown; email?: unknown; lives?: unknown; pay?: unknown; ready?: unknown; time?: unknown; score?: unknown; tier?: unknown; source?: unknown; campaign?: unknown; completed?: unknown; status?: unknown; link_code?: unknown; ml?: unknown }

/**
 * Leads sent in by a landing page or form (a Google Form, an embedded form, a script): the same lead arrives up to four times as the person moves through
 * the form, so the form's own id decides whether it is a new lead or an update. A HOT lead alerts the sales team the moment it becomes HOT.
 * The address carries a key (so no headers are needed and the request can be a plain text/plain POST that needs no CORS set-up).
 */
@Injectable()
export class LeadCaptureService {
  private hits = new Map<string, { n: number; at: number }>();
  constructor(private db: DbService, private crm: CrmService, private audit: AuditService, private notifications: NotificationsService) {}

  // ───────── The key and address (staff) ─────────

  /** The company's capture key, made the first time it is asked for. */
  async key(): Promise<string> {
    const co: any = await this.db.one(`SELECT settings->>'marketing_capture_key' AS k FROM companies WHERE id = $1`, [this.db.companyId]);
    if (co?.k) return co.k;
    return this.rotate(false);
  }
  async rotate(audit = true): Promise<string> {
    const k = 'mk_' + randomBytes(18).toString('base64url');
    await this.db.query(`UPDATE companies SET settings = jsonb_set(settings, '{marketing_capture_key}', to_jsonb($2::text), true) WHERE id = $1`, [this.db.companyId, k]);
    if (audit) await this.audit.record({ action: 'marketing.capture_key_changed', entity: 'company', entityId: this.db.companyId });
    return k;
  }
  async info() {
    const key = await this.key();
    const recent = await this.db.rows(
      `SELECT l.id, l.name, l.phone, l.tier, l.score, l.stage_key, l.source, l.campaign, l.created_at, l.last_activity_at, l.intake, c.name AS campaign_name
         FROM leads l LEFT JOIN mkt_campaigns c ON c.id = l.campaign_id WHERE l.form_ref IS NOT NULL AND l.deleted_at IS NULL ORDER BY l.last_activity_at DESC LIMIT 25`);
    const counts = await this.db.one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE tier = 'HOT')::int AS hot, count(*) FILTER (WHERE intake->>'completed' = 'Yes')::int AS completed FROM leads WHERE form_ref IS NOT NULL AND deleted_at IS NULL`);
    return { key, path: `/public/marketing/leads/${key}`, recent, counts };
  }

  // ───────── Receiving (public) ─────────

  /** Finds the company for a key. Public requests are slowed down per key and address, so a leaked key cannot be used to flood the system. */
  async company(key: string, ip: string): Promise<string> {
    const bucket = `${key}|${ip}`; const now = Date.now(); const h = this.hits.get(bucket);
    if (h && now - h.at < 60_000) { h.n++; if (h.n > 120) throw new BadRequestException('Too many requests. Try again in a minute.'); } else this.hits.set(bucket, { n: 1, at: now });
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (now - v.at > 60_000) this.hits.delete(k);
    const co = key ? (await this.db.system(`SELECT id FROM companies WHERE settings->>'marketing_capture_key' = $1`, [key])).rows[0] : null;
    if (!co) throw new UnauthorizedException('This address is not valid. Copy it again from Marketing, Lead capture.');
    return co.id;
  }

  /** Creates the lead, or updates it when this form id has been seen before. Only what is sent is changed. */
  async receive(p: CapturePayload) {
    const id = clip(p.id, 80);
    if (!id) throw new BadRequestException('id is required: the form\'s own id for this lead, so later steps update the same lead');
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['lead-capture:' + this.db.companyId + id]);
    const name = clip(p.name, 200), estate = clip(p.estate, 200), phoneRaw = clip(p.phone, 40), email = normalizeEmail(clip(p.email, 200));
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    const livesRaw = clip(p.lives, 40); const lives = livesRaw ? (/abroad|diaspora|outside|overseas/i.test(livesRaw) ? 'Abroad' : /nigeria/i.test(livesRaw) ? 'Nigeria' : livesRaw) : undefined;
    const scoreN = p.score === undefined || p.score === null || p.score === '' ? undefined : Math.max(0, Math.min(6, Math.round(Number(p.score))));
    if (scoreN !== undefined && !Number.isFinite(scoreN)) throw new BadRequestException('score must be a number from 0 to 6');
    const tierRaw = clip(p.tier, 20); const tier = tierRaw ? TIERS.find((t) => t.toLowerCase() === tierRaw.toLowerCase()) : undefined;
    if (tierRaw && !tier) throw new BadRequestException('tier must be HOT, WARM, COLD or Incomplete');
    const answers: Record<string, any> = {};
    if (lives) answers.lives = lives; for (const k of ['pay', 'ready', 'time'] as const) { const v = clip((p as any)[k], 300); if (v) answers[k] = v; }
    if (p.completed !== undefined && p.completed !== null && p.completed !== '') answers.completed = yes(p.completed) ? 'Yes' : 'No';
    if (phoneRaw && !phone) answers.phone_as_typed = phoneRaw;
    const source = slug(clip(p.source, 60)), campaign = clip(p.campaign, 200); const linkCode = clip(p.link_code ?? p.ml, 20);

    const cur: any = await this.db.one(`SELECT * FROM leads WHERE form_ref = $1 AND deleted_at IS NULL`, [id]);
    let leadId: string; let created = false; let before: string | null = null; let assigned: string | null = null;
    if (!cur) {
      const lead: any = await this.crm.capture({ name: name || 'Website visitor', phone: phone ? phoneRaw : undefined, email: email ?? undefined, source: source ?? 'website', campaign, property_interest: estate, location: lives, link_code: linkCode }, null, { noContact: true });
      leadId = lead.id; created = true; assigned = lead.assigned_to ?? null;
      const stage = clip(p.status, 40); const st: any = stage ? await this.db.one(`SELECT key FROM pipeline_stages WHERE lower(key) = lower($1) OR lower(name) = lower($1)`, [stage]) : null;
      await this.db.query(`UPDATE leads SET form_ref = $2, intake = $3::jsonb, score = $4, tier = $5${st && st.key !== 'new' ? ', stage_key = $6' : ''} WHERE id = $1`,
        [leadId, id, JSON.stringify(answers), scoreN ?? null, tier ?? null, ...(st && st.key !== 'new' ? [st.key] : [])]);
    } else {
      leadId = cur.id; before = cur.tier ?? null; assigned = cur.assigned_to ?? null;
      const sets: string[] = []; const v: any[] = [leadId];
      const set = (col: string, val: any) => { v.push(val); sets.push(`${col} = $${v.length}`); };
      if (name) set('name', name);
      if (phone) { set('phone', phoneRaw); set('phone_norm', phone); }
      if (email) { set('email', email); set('email_norm', email.toLowerCase()); }
      if (estate) set('property_interest', estate);
      if (lives) set('location', lives);
      if (source && (cur.source === 'website' || cur.source === 'manual')) set('source', source);
      if (campaign) {
        set('campaign', campaign);
        const c: any = await this.db.one(`SELECT id FROM mkt_campaigns WHERE (upper(code) = upper($1) OR lower(name) = lower($1)) AND archived_at IS NULL ORDER BY (upper(code) = upper($1)) DESC LIMIT 1`, [campaign]);
        if (c) set('campaign_id', c.id);
      }
      if (linkCode) {
        const k: any = await this.db.one(`SELECT id, campaign_id FROM mkt_links WHERE code = upper($1) AND campaign_id IS NOT NULL`, [linkCode]);
        if (k) { set('link_id', k.id); if (!cur.campaign_id) set('campaign_id', k.campaign_id); }
      }
      if (scoreN !== undefined) set('score', scoreN);
      if (tier) set('tier', tier);
      if (Object.keys(answers).length) { v.push(JSON.stringify(answers)); sets.push(`intake = coalesce(intake, '{}'::jsonb) || $${v.length}::jsonb`); }
      await this.db.query(`UPDATE leads SET ${[...sets, 'last_activity_at = now()'].join(', ')} WHERE id = $1`, v);
    }
    if (tier === 'HOT' && before !== 'HOT') await this.alertHot(leadId, assigned, name ?? cur?.name ?? 'A new lead', estate ?? cur?.property_interest, lives, scoreN);
    return { ok: true, id, lead_id: leadId, created };
  }

  /** A lead has just become HOT: the officer it was given to, the sales managers and the marketing managers hear about it at once. */
  private async alertHot(leadId: string, assignedTo: string | null, name: string, estate?: string | null, lives?: string, score?: number) {
    const n = { type: 'lead.hot', title: `HOT lead: ${name}`, body: [estate, lives, score !== undefined ? `score ${score}/6` : null].filter(Boolean).join(' · ') || undefined, link: { lead_id: leadId }, critical: true };
    if (assignedTo) await this.notifications.notify([assignedTo], n);
    for (const role of ['sales_manager', 'marketing_manager']) await this.notifications.notifyRole(role, n);
    await this.audit.record({ action: 'lead.hot', entity: 'lead', entityId: leadId, meta: { name, estate } });
  }

  /** The same address answers a test from the Marketing screen, so people can check it works before putting it on a page. */
  async test(id = 'test-' + randomBytes(3).toString('hex')) {
    return this.receive({ id, name: 'Test lead (delete me)', phone: '0800000000' + Math.floor(Math.random() * 9), estate: 'Test estate', lives: 'Nigeria', tier: 'WARM', score: 3, source: 'test', completed: 'No' });
  }
  async clearTest() { const r = await this.db.one(`SELECT count(*)::int AS n FROM leads WHERE name = 'Test lead (delete me)' AND form_ref LIKE 'test-%'`); await this.db.query(`UPDATE leads SET deleted_at = now() WHERE name = 'Test lead (delete me)' AND form_ref LIKE 'test-%'`); return { removed: r?.n ?? 0 }; }
}
