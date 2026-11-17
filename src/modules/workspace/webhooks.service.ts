import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { cfg } from '../../config';
import { decryptJson, encryptJson } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { AuditEntry, AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { sizeClass, standardBand } from '../inventory/plot-size';

/** The events a webhook can listen for. `group.*` or `*` subscribe to several. */
export const WEBHOOK_EVENTS: { type: string; label: string }[] = [
  { type: 'estate.created', label: 'An estate was added' }, { type: 'estate.updated', label: 'An estate changed' }, { type: 'estate.deleted', label: 'An estate was removed' }, { type: 'estate.prices_synced', label: 'An estate\'s prices changed' },
  { type: 'plot.created', label: 'Plots were added' }, { type: 'plot.updated', label: 'A plot changed (size, price, number)' }, { type: 'plot.status_changed', label: 'A plot\'s status changed (available, reserved, sold ...)' }, { type: 'plot.deleted', label: 'A plot was removed' },
  { type: 'lead.created', label: 'A lead was created' }, { type: 'lead.updated', label: 'A lead changed' }, { type: 'lead.stage_changed', label: 'A lead moved stage' },
  { type: 'client.created', label: 'A client was added' }, { type: 'client.updated', label: 'A client changed' },
  { type: 'sale.created', label: 'A sale was made' }, { type: 'reservation.created', label: 'A plot was reserved' }, { type: 'reservation.released', label: 'A reservation was released' },
  { type: 'ticket.created', label: 'A ticket was opened' }, { type: 'ticket.status_changed', label: 'A ticket changed status' },
  { type: 'realtor.registered', label: 'A realtor registered' }, { type: 'realtor.stage_changed', label: 'A realtor changed stage or level' },
  { type: 'inspection.booked', label: 'An inspection was booked (with its inspection code)' }, { type: 'inspection.rescheduled', label: 'An inspection was moved' }, { type: 'inspection.completed', label: 'An inspection was done' }, { type: 'inspection.cancelled', label: 'An inspection was cancelled' },
  { type: 'form.submitted', label: 'A form response arrived' }, { type: 'webhook.test', label: 'A test sent from Tri-OP' },
];
const EVENT_TYPES = new Set(WEBHOOK_EVENTS.map((e) => e.type));
/** Audit actions that become webhook events (the audit action name is the event type unless listed). */
const FROM_AUDIT: Record<string, { type: string; entity: string }> = {
  'estate.created': { type: 'estate.created', entity: 'estate' }, 'estate.updated': { type: 'estate.updated', entity: 'estate' }, 'estate.deleted': { type: 'estate.deleted', entity: 'estate' }, 'estate.prices_synced': { type: 'estate.prices_synced', entity: 'estate' },
  'plots.created': { type: 'plot.created', entity: 'plot' }, 'plot.updated': { type: 'plot.updated', entity: 'plot' }, 'plot.status_changed': { type: 'plot.status_changed', entity: 'plot' }, 'plot.deleted': { type: 'plot.deleted', entity: 'plot' },
  'lead.created': { type: 'lead.created', entity: 'lead' }, 'lead.updated': { type: 'lead.updated', entity: 'lead' }, 'lead.stage_changed': { type: 'lead.stage_changed', entity: 'lead' },
  'client.created': { type: 'client.created', entity: 'client' }, 'client.updated': { type: 'client.updated', entity: 'client' },
  'sale.created': { type: 'sale.created', entity: 'sale' }, 'reservation.created': { type: 'reservation.created', entity: 'reservation' }, 'reservation.released': { type: 'reservation.released', entity: 'reservation' },
  'ticket.created': { type: 'ticket.created', entity: 'ticket' }, 'ticket.status_changed': { type: 'ticket.status_changed', entity: 'ticket' },
  'realtor.registered': { type: 'realtor.registered', entity: 'realtor' }, 'realtor.stage_changed': { type: 'realtor.stage_changed', entity: 'realtor' },
  'inspection.booked': { type: 'inspection.booked', entity: 'inspection' }, 'inspection.rescheduled': { type: 'inspection.rescheduled', entity: 'inspection' }, 'inspection.completed': { type: 'inspection.completed', entity: 'inspection' }, 'inspection.cancelled': { type: 'inspection.cancelled', entity: 'inspection' },
  'form.submitted': { type: 'form.submitted', entity: 'form' },
};
const MAX_ATTEMPTS = 8, AUTO_DISABLE_AFTER = 40;

/** Addresses a webhook must never call (this server's own network, cloud metadata). */
function privateAddress(ip: string): boolean {
  if (isIP(ip) === 6) { const l = ip.toLowerCase(); return l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:') && privateAddress(l.slice(7)); }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}
export async function assertSafeUrl(raw: string) {
  let u: URL; try { u = new URL(raw); } catch { throw new BadRequestException('That is not a valid web address'); }
  if (cfg.webhooksAllowPrivate) { if (!['http:', 'https:'].includes(u.protocol)) throw new BadRequestException('Use an http or https address'); return; }
  if (u.protocol !== 'https:') throw new BadRequestException('Webhook addresses must start with https://');
  if (u.username || u.password) throw new BadRequestException('Do not put a user name or password in the address');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => { throw new BadRequestException('That address could not be found'); });
  if (addrs.some((a) => privateAddress(a.address))) throw new BadRequestException('That address points inside a private network and cannot be used');
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  private log = new Logger('Webhooks');
  constructor(private db: DbService, private audit: AuditService) {}

  onModuleInit() { this.audit.onRecord((e) => this.fromAudit(e)); }

  // ───────── endpoints ─────────

  private normaliseEvents(events: string[]) {
    const out = new Set<string>();
    for (const e of events) {
      if (e === '*' || EVENT_TYPES.has(e) || (e.endsWith('.*') && WEBHOOK_EVENTS.some((x) => x.type.startsWith(e.slice(0, -1))))) out.add(e);
      else throw new BadRequestException(`Unknown event "${e}"`);
    }
    if (!out.size) throw new BadRequestException('Choose at least one event');
    return [...out];
  }

  private shape(r: any) { const { secret_enc, deleted_at, ...x } = r; return x; }
  private newSecret() { return 'whsec_' + randomBytes(24).toString('hex'); }

  async list() {
    const rows = await this.db.rows(
      `SELECT e.*, (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending,
              (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'failed') AS failed,
              (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'delivered') AS delivered
         FROM webhook_endpoints e WHERE e.deleted_at IS NULL ORDER BY e.created_at DESC`);
    return rows.map((r: any) => this.shape(r));
  }

  async create(input: { name: string; url: string; events: string[] }, user: AuthUser) {
    await assertSafeUrl(input.url);
    const events = this.normaliseEvents(input.events); const secret = this.newSecret();
    const r = await this.db.one(`INSERT INTO webhook_endpoints (company_id, name, url, secret_enc, events, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, input.name.trim(), input.url.trim(), encryptJson({ secret }), events, user.id]);
    await this.audit.record({ action: 'webhook.created', entity: 'webhook', entityId: r!.id, after: { name: input.name, url: input.url, events } });
    return { ...this.shape(r), secret };                      // the secret is shown this once
  }

  async update(id: string, patch: { name?: string; url?: string; events?: string[]; active?: boolean }) {
    const before: any = await this.db.one(`SELECT * FROM webhook_endpoints WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Webhook not found');
    if (patch.url && patch.url !== before.url) await assertSafeUrl(patch.url);
    const events = patch.events ? this.normaliseEvents(patch.events) : before.events;
    const active = patch.active ?? before.active;
    const r = await this.db.one(`UPDATE webhook_endpoints SET name = $2, url = $3, events = $4, active = $5, disabled_reason = CASE WHEN $5 THEN NULL ELSE coalesce(disabled_reason, 'Switched off') END, consecutive_failures = CASE WHEN $5 AND NOT $6 THEN 0 ELSE consecutive_failures END WHERE id = $1 RETURNING *`,
      [id, patch.name?.trim() || before.name, patch.url?.trim() || before.url, events, active, before.active]);
    await this.audit.record({ action: 'webhook.updated', entity: 'webhook', entityId: id, before: { url: before.url, events: before.events, active: before.active }, after: { url: r!.url, events: r!.events, active: r!.active } });
    return this.shape(r);
  }

  async rotateSecret(id: string) {
    const e = await this.db.one(`SELECT id FROM webhook_endpoints WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!e) throw new NotFoundException('Webhook not found');
    const secret = this.newSecret();
    await this.db.query(`UPDATE webhook_endpoints SET secret_enc = $2 WHERE id = $1`, [id, encryptJson({ secret })]);
    await this.audit.record({ action: 'webhook.secret_rotated', entity: 'webhook', entityId: id });
    return { id, secret };
  }

  async remove(id: string, user: AuthUser) {
    const e: any = await this.db.one(`SELECT name FROM webhook_endpoints WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!e) throw new NotFoundException('Webhook not found');
    await this.db.query(`UPDATE webhook_endpoints SET deleted_at = now(), active = false WHERE id = $1`, [id]);
    await this.db.query(`UPDATE webhook_deliveries SET status = 'failed', last_error = 'Webhook deleted' WHERE endpoint_id = $1 AND status = 'pending'`, [id]);
    await this.audit.record({ action: 'webhook.deleted', entity: 'webhook', entityId: id, meta: { name: e.name, by: user.id } });
    return { id, deleted: true };
  }

  async deliveries(endpointId: string) {
    const e = await this.db.one(`SELECT id FROM webhook_endpoints WHERE id = $1 AND deleted_at IS NULL`, [endpointId]);
    if (!e) throw new NotFoundException('Webhook not found');
    return this.db.rows(`SELECT id, event_id, event_type, status, attempts, next_attempt_at, last_status_code, last_error, duration_ms, created_at, delivered_at FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY created_at DESC LIMIT 100`, [endpointId]);
  }

  async delivery(id: string) {
    const d = await this.db.one(`SELECT * FROM webhook_deliveries WHERE id = $1`, [id]);
    if (!d) throw new NotFoundException('Delivery not found');
    return d;
  }

  async redeliver(id: string) {
    const d: any = await this.db.one(`SELECT id, status FROM webhook_deliveries WHERE id = $1 FOR UPDATE`, [id]);
    if (!d) throw new NotFoundException('Delivery not found');
    await this.db.query(`UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL WHERE id = $1`, [id]);
    return { id, status: 'pending' };
  }

  /** Sends a test event to one endpoint straight away and reports what came back. */
  async test(id: string) {
    const e: any = await this.db.one(`SELECT * FROM webhook_endpoints WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!e) throw new NotFoundException('Webhook not found');
    const eventId = randomUUID();
    const d: any = await this.db.one(`INSERT INTO webhook_deliveries (company_id, endpoint_id, event_id, event_type, payload) VALUES ($1,$2,$3,'webhook.test',$4::jsonb) RETURNING *`,
      [this.db.companyId, id, eventId, JSON.stringify(await this.envelope(eventId, 'webhook.test', { message: 'This is a test from Tri-OP.' }))]);
    const res = await this.attempt(d, e);
    return { delivery_id: d.id, ...res };
  }

  // ───────── making events ─────────

  private async company() { return this.db.one(`SELECT id, code, name, settings FROM companies WHERE id = $1`, [this.db.companyId]); }
  private async envelope(eventId: string, type: string, data: unknown) {
    const co: any = await this.company();
    return { id: eventId, type, created_at: new Date().toISOString(), company: { id: co?.id, code: co?.code }, data };
  }

  private async snapshot(entity: string, id: string | null | undefined): Promise<any> {
    if (!id) return null;
    switch (entity) {
      case 'plot': { const p: any = await this.db.one(`SELECT p.id, p.plot_number, p.size_sqm, p.price_kobo, p.status, e.id AS estate_id, e.code AS estate_code, e.name AS estate_name FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1`, [id]);
        if (!p) return null; const co: any = await this.company(); return { ...p, size_sqm: Number(p.size_sqm), size_class: sizeClass(p.size_sqm, standardBand(co?.settings)) }; }
      case 'lead': return this.db.one(`SELECT id, name, phone, email, location, ready_for_inspection, source, campaign, stage_key, property_interest, budget_kobo, created_at FROM leads WHERE id = $1`, [id]);
      case 'client': return this.db.one(`SELECT id, name, phone, email, created_at FROM clients WHERE id = $1`, [id]);
      case 'sale': return this.db.one(`SELECT s.id, s.sale_no, s.status, s.client_id, s.plot_id, s.price_kobo, s.deposit_kobo, s.paid_kobo, s.realtor_ref, s.created_at FROM sales s WHERE s.id = $1`, [id]);
      case 'estate': return this.db.one(`SELECT id, code, name, location, status, tripay_estate_ref FROM estates WHERE id = $1`, [id]);
      case 'ticket': return this.db.one(`SELECT id, ticket_no, subject, status, priority, client_id, created_at FROM tickets WHERE id = $1`, [id]);
      case 'realtor': return this.db.one(`SELECT id, name, phone, email, stage, referral_code, tripay_realtor_ref FROM realtors WHERE id = $1`, [id]);
      case 'inspection': return this.db.one(`SELECT i.id, i.inspection_code, i.status, i.result, i.mode, i.source, i.scheduled_date, i.scheduled_time, i.estate_id, e.name AS estate_name, i.lead_id, i.client_id, i.interest_plot_ids FROM site_inspections i JOIN estates e ON e.id = i.estate_id WHERE i.id = $1`, [id]);
      case 'reservation': return this.db.one(`SELECT id, plot_id, status, expires_at, deposit_confirmed FROM reservations WHERE id = $1`, [id]);
      default: return null;
    }
  }

  /** Queues the event for every endpoint listening for it. Runs inside the business transaction, so it exists only if the change does. */
  async emit(type: string, data: unknown) {
    const group = type.split('.')[0] + '.*';
    const targets = await this.db.rows<{ id: string }>(`SELECT id FROM webhook_endpoints WHERE active AND deleted_at IS NULL AND ($1 = ANY(events) OR $2 = ANY(events) OR '*' = ANY(events))`, [type, group]);
    if (!targets.length) return 0;
    const eventId = randomUUID(); const payload = JSON.stringify(await this.envelope(eventId, type, data));
    for (const t of targets) await this.db.query(`INSERT INTO webhook_deliveries (company_id, endpoint_id, event_id, event_type, payload) VALUES ($1,$2,$3,$4,$5::jsonb)`, [this.db.companyId, t.id, eventId, type, payload]);
    return targets.length;
  }

  private async fromAudit(e: AuditEntry) {
    const m = FROM_AUDIT[e.action]; if (!m) return;
    const any = await this.db.one(`SELECT 1 AS x FROM webhook_endpoints WHERE active AND deleted_at IS NULL LIMIT 1`);
    if (!any) return;
    const r = await this.db.attempt(async () => this.emit(m.type, { entity: m.entity, id: e.entityId ?? null, action: e.action, current: m.type.endsWith('.deleted') ? null : await this.snapshot(m.entity, e.entityId), before: e.before ?? undefined, after: e.after ?? undefined, meta: e.meta ?? undefined }));
    if (!r.ok) this.log.warn(`Could not queue webhook for ${e.action}: ${r.error?.message}`);
  }

  // ───────── delivering ─────────

  private async attempt(d: any, e: any): Promise<{ ok: boolean; status?: number; error?: string }> {
    const started = Date.now(); let status: number | undefined, error: string | undefined;
    try {
      await assertSafeUrl(e.url);
      const secret = decryptJson<{ secret: string }>(e.secret_enc).secret; const body = JSON.stringify(d.payload); const ts = String(Math.floor(Date.now() / 1000));
      const sig = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
      const res = await fetch(e.url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', 'user-agent': 'Tri-OP-Webhooks/1', 'x-triop-event': d.event_type, 'x-triop-delivery': d.id, 'x-triop-timestamp': ts, 'x-triop-signature': sig }, body });
      status = res.status; if (!res.ok) error = `The receiver answered ${res.status}`;
    } catch (err: any) { error = String(err?.message ?? err).slice(0, 300); }
    const ok = !error; const attempts = d.attempts + 1; const dead = !ok && attempts >= MAX_ATTEMPTS;
    await this.db.query(
      `UPDATE webhook_deliveries SET attempts = $2, status = $3, last_status_code = $4, last_error = $5, duration_ms = $6, delivered_at = CASE WHEN $7 THEN now() END, next_attempt_at = now() + ($8 || ' seconds')::interval WHERE id = $1`,
      [d.id, attempts, ok ? 'delivered' : dead ? 'failed' : 'pending', status ?? null, error ?? null, Date.now() - started, ok, String(Math.min(2 ** attempts * 5, 3600))]);
    if (ok) await this.db.query(`UPDATE webhook_endpoints SET last_success_at = now(), consecutive_failures = 0 WHERE id = $1`, [e.id]);
    else {
      const f: any = await this.db.one(`UPDATE webhook_endpoints SET last_failure_at = now(), consecutive_failures = consecutive_failures + 1 WHERE id = $1 RETURNING consecutive_failures`, [e.id]);
      if (f && f.consecutive_failures >= AUTO_DISABLE_AFTER) await this.db.query(`UPDATE webhook_endpoints SET active = false, disabled_reason = 'Switched off after too many failures' WHERE id = $1`, [e.id]);
    }
    return { ok, status, error };
  }

  /** Sends what is due, oldest first, with growing waits between tries. Safe to run concurrently. */
  async relayOnce(limit = 50): Promise<{ delivered: number; failed: number }> {
    let delivered = 0, failed = 0;
    await this.db.runAsSystem(async () => {
      const due = await this.db.rows(`SELECT d.*, 0 AS _x FROM webhook_deliveries d WHERE d.status = 'pending' AND d.next_attempt_at <= now() ORDER BY d.created_at LIMIT ${limit} FOR UPDATE OF d SKIP LOCKED`);
      for (const d of due) {
        const e = await this.db.one(`SELECT * FROM webhook_endpoints WHERE id = $1`, [d.endpoint_id]);
        if (!e || e.deleted_at || !e.active) { await this.db.query(`UPDATE webhook_deliveries SET status = 'failed', last_error = 'The webhook is switched off or deleted' WHERE id = $1`, [d.id]); continue; }
        const r = await this.attempt(d, e); if (r.ok) delivered++; else failed++;
      }
    });
    return { delivered, failed };
  }
}
