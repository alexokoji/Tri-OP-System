import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { cfg, runtimeTriPay } from '../../config';
import { decryptJson, encryptJson } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';

/** The last event from Tri-Pay that was turned away before it could be stored (wrong signature, old time, missing headers), so the connection test can say why events do not arrive. Kept in memory. */
export const triPayDiag: { lastRejected: { at: string; reason: string } | null } = { lastRejected: null };

export interface TriPaySettingsInput { base_url?: string; referral_url?: string; checkout_url?: string; api_key?: string; clear_api_key?: boolean; webhook_secret?: string; generate_webhook_secret?: boolean }

const cleanUrl = (v: string | undefined, label: string) => {
  const t = (v ?? '').trim(); if (!t) return '';
  let u: URL; try { u = new URL(t); } catch { throw new BadRequestException(`${label} must be a full web address, for example https://pay.example.com/...`); }
  if (!/^https?:$/.test(u.protocol)) throw new BadRequestException(`${label} must start with https://`);
  return t;
};

/**
 * The Tri-Pay connection, kept in Tri-OP (Admin console > Integrations) instead of only in server settings: where Tri-Pay lives, the key Tri-OP uses
 * when it calls Tri-Pay, the referral check, the checkout page, and the secret Tri-Pay signs its events with. Keys are stored encrypted and never sent back.
 */
@Injectable()
export class TriPaySettingsService implements OnApplicationBootstrap {
  private log = new Logger('TriPaySettings');
  constructor(private db: DbService, private audit: AuditService) {}

  async onApplicationBootstrap() {
    try {
      const co = (await this.db.system(`SELECT settings FROM companies ORDER BY created_at LIMIT 1`)).rows[0];
      this.apply(co?.settings?.tripay);
    } catch (e: any) { this.log.warn(`Could not load the Tri-Pay settings: ${e?.message}`); }
  }

  private apply(t: any) {
    const read = (b?: string) => { try { return b ? String(decryptJson(b)) : undefined; } catch { return undefined; } };
    runtimeTriPay.baseUrl = t?.base_url || undefined; runtimeTriPay.referralUrl = t?.referral_url || undefined; runtimeTriPay.checkoutUrl = t?.checkout_url || undefined;
    runtimeTriPay.apiKey = read(t?.api_key_enc); runtimeTriPay.webhookSecret = read(t?.webhook_secret_enc);
  }

  /** What the console shows. Keys are never sent back, only whether one is saved and where the value comes from. */
  async view(origin?: string) {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = co?.settings ?? {}, t = s.tripay ?? {};
    const base = (s.public_base_url || origin || 'https://ops.triconna.com').replace(/\/$/, '');
    return {
      base_url: t.base_url ?? '', referral_url: t.referral_url ?? '', checkout_url: t.checkout_url ?? '',
      has_api_key: !!t.api_key_enc, has_webhook_secret: !!t.webhook_secret_enc,
      source: { base_url: t.base_url ? 'admin' : process.env.TRIPAY_BASE_URL ? 'server' : 'none', referral_url: t.referral_url ? 'admin' : process.env.TRIPAY_REFERRAL_URL ? 'server' : 'none',
        checkout_url: t.checkout_url ? 'admin' : process.env.TRIPAY_CHECKOUT_URL ? 'server' : 'none', api_key: t.api_key_enc ? 'admin' : process.env.TRIPAY_API_KEY ? 'server' : 'none',
        webhook_secret: t.webhook_secret_enc ? 'admin' : process.env.TRIPAY_WEBHOOK_SECRET ? 'server' : 'none' },
      webhook_url: `${base}/integrations/tripay/webhooks`,
      company_code: (await this.db.one(`SELECT code FROM companies WHERE id = $1`, [this.db.companyId]))?.code ?? null,
      ...(await this.eventStats()),
    };
  }

  private async eventStats() {
    const r: any = await this.db.one(`SELECT count(*)::int AS n, max(received_at) AS at FROM inbound_events WHERE source = 'tripay'`);
    return { events_received: Number(r?.n ?? 0), last_event_at: r?.at ?? null };
  }

  /** Saves the connection. A new webhook secret is returned once in `new_webhook_secret`, so it can be handed to the Tri-Pay developer. */
  async save(d: TriPaySettingsInput, origin?: string) {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const prev = co?.settings?.tripay ?? {};
    let secret: string | undefined;
    if (d.generate_webhook_secret) secret = randomBytes(32).toString('hex');
    else if (d.webhook_secret?.trim()) { secret = d.webhook_secret.trim(); if (secret.length < 16) throw new BadRequestException('The webhook secret must be at least 16 characters'); }
    const t: any = {
      base_url: d.base_url !== undefined ? cleanUrl(d.base_url, 'The Tri-Pay address').replace(/\/$/, '') : prev.base_url ?? '',
      referral_url: d.referral_url !== undefined ? cleanUrl(d.referral_url, 'The referral check address') : prev.referral_url ?? '',
      checkout_url: d.checkout_url !== undefined ? cleanUrl(d.checkout_url, 'The checkout address') : prev.checkout_url ?? '',
    };
    // One address is enough: Tri-Pay's referral check and checkout live at fixed paths under it, so they are filled in when left empty.
    if (t.base_url) { if (!t.referral_url) t.referral_url = `${t.base_url}/api/realtor-referral`; if (!t.checkout_url) t.checkout_url = `${t.base_url}/checkout`; }
    const apiKey = d.clear_api_key ? undefined : d.api_key?.trim() ? encryptJson(d.api_key.trim()) : prev.api_key_enc;
    if (apiKey) t.api_key_enc = apiKey;
    const sec = secret ? encryptJson(secret) : prev.webhook_secret_enc; if (sec) t.webhook_secret_enc = sec;
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ tripay: t })]);
    this.apply(t);
    await this.audit.record({ action: 'integrations.tripay_settings_changed', entity: 'company', entityId: this.db.companyId, meta: { base_url: t.base_url, referral_url: t.referral_url, checkout_url: t.checkout_url, api_key: d.clear_api_key ? 'removed' : d.api_key ? 'changed' : 'unchanged', webhook_secret: secret ? 'changed' : 'unchanged' } });
    return { ...(await this.view(origin)), ...(secret ? { new_webhook_secret: secret } : {}) };
  }

  /**
   * "Test connection": asks Tri-Pay's referral check about a code that cannot exist, which shows the address is right, the API key is accepted and Tri-Pay is up,
   * without changing anything there. Also reports what Tri-Pay has been sent and has sent to us so far.
   */
  async test() {
    const out: any = { address: false, referral: null as any, events_waiting: 0, events_failed: 0, last_failure: null as string | null };
    out.address = !!cfg.tripayBaseUrl; out.has_api_key = !!cfg.tripayApiKey; out.has_secret = !!(runtimeTriPay.webhookSecret || process.env.TRIPAY_WEBHOOK_SECRET);
    if (!cfg.tripayReferralUrl) out.referral = { ok: false, message: 'No referral check address is set yet.' };
    else {
      try {
        const url = new URL(cfg.tripayReferralUrl); url.searchParams.set('realtor-ref-code', 'TRIOP-CONNECTION-TEST');
        const res = await fetch(url, { headers: { accept: 'application/json', ...(cfg.tripayApiKey ? { authorization: `Bearer ${cfg.tripayApiKey}` } : {}) }, signal: AbortSignal.timeout(8000) });
        const body: any = await res.json().catch(() => null);
        if (res.status === 401 || res.status === 403) out.referral = { ok: false, message: 'Tri-Pay refused the API key. Check that the key saved here is the one Tri-Pay gave you.' };
        else if (res.status === 503) out.referral = { ok: false, message: 'Tri-Pay answered that it is not available right now. Try again in a few minutes.' };
        else if (res.ok && typeof body?.['is-valid'] === 'boolean') out.referral = { ok: true, message: 'Tri-Pay answered and accepted the API key.' };
        else out.referral = { ok: false, message: `Tri-Pay answered in a way Tri-OP does not recognise (status ${res.status}). Check the referral check address.` };
      } catch (e: any) { out.referral = { ok: false, message: 'Tri-Pay could not be reached. Check the address (it must start with https://) and that Tri-Pay is running.' }; }
    }
    const q: any = await this.db.one(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS waiting, count(*) FILTER (WHERE status = 'failed')::int AS failed FROM outbox`);
    out.events_waiting = Number(q?.waiting ?? 0); out.events_failed = Number(q?.failed ?? 0);
    const f: any = await this.db.one(`SELECT last_error FROM outbox WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 1`);
    out.last_failure = f?.last_error ?? null;
    const inb: any = await this.db.one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'failed')::int AS failed, max(received_at) AS at FROM inbound_events WHERE source = 'tripay'`);
    const bad: any = await this.db.one(`SELECT error FROM inbound_events WHERE source = 'tripay' AND status = 'failed' ORDER BY id DESC LIMIT 1`);
    out.inbound = { received: Number(inb?.n ?? 0), failed: Number(inb?.failed ?? 0), last_at: inb?.at ?? null, last_failure: bad?.error ?? null, last_rejected: triPayDiag.lastRejected };
    return out;
  }

  async clear(origin?: string) {
    await this.db.query(`UPDATE companies SET settings = settings - 'tripay' WHERE id = $1`, [this.db.companyId]);
    this.apply(undefined);
    await this.audit.record({ action: 'integrations.tripay_settings_removed', entity: 'company', entityId: this.db.companyId });
    return this.view(origin);
  }

  /** The values now in use (for tests and the status line). */
  inUse() { return { base_url: cfg.tripayBaseUrl, referral_url: cfg.tripayReferralUrl, checkout_url: cfg.tripayCheckoutUrl, has_api_key: !!cfg.tripayApiKey }; }
}
