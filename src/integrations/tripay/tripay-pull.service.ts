import { Injectable, Logger } from '@nestjs/common';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';

const RESOURCES = ['payments', 'purchases', 'transactions', 'orders', 'installments', 'subscriptions', 'sales', 'invoices', 'receipts', 'associates', 'realtors', 'clients', 'estates', 'plans', 'plots', 'commissions'];
const PREFIXES = ['/api', '/api/v1', '/v1'];
const PAYMENT_LIKE = ['payments', 'transactions', 'installments', 'receipts'];
const PURCHASE_LIKE = ['purchases', 'orders', 'subscriptions', 'sales'];
const AWAITING = /^(pending|awaiting|awaiting_payment|awaiting payment|unpaid|not_paid|initiated|initialized|processing|created|open|due|part|partial|partially_paid|in_progress|waiting)$/;
const PAID = /^(paid|success|successful|confirmed|completed|complete|settled|approved|fully_paid|sold)$/;
const FAILED = /^(failed|rejected|cancelled|canceled|expired|declined|abandoned|void|voided|reversed|refunded)$/;

export type Bucket = 'awaiting' | 'paid' | 'failed' | 'other';
export const bucketOf = (status: unknown): Bucket => { const s = String(status ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_'); return PAID.test(s) ? 'paid' : FAILED.test(s) ? 'failed' : AWAITING.test(s) ? 'awaiting' : 'other'; };

const pick = (o: any, keys: string[]) => { for (const k of keys) { const v = o?.[k]; if (v !== undefined && v !== null && v !== '') return v; } return undefined; };
/** Finds the list inside whatever shape Tri-Pay answers with: a bare array, or { data | results | items | payments | purchases | records: [...] }. */
export function extractList(body: any): any[] | null {
  if (Array.isArray(body)) return body;
  for (const k of ['data', 'results', 'items', 'payments', 'purchases', 'records', 'transactions', 'orders']) {
    if (Array.isArray(body?.[k])) return body[k];
    if (body?.[k] && typeof body[k] === 'object') { const inner = extractList(body[k]); if (inner) return inner; }
  }
  return null;
}
/** One record from Tri-Pay, read in the common field names. The raw record is always kept too. */
export function normalize(raw: any) {
  const id = pick(raw, ['id', 'payment_id', 'purchase_id', 'transaction_id', 'reference', 'ref', 'uuid', 'subscription_id']);
  const status = pick(raw, ['status', 'payment_status', 'state']);
  const kobo = pick(raw, ['amount_kobo', 'total_kobo', 'price_kobo', 'paid_kobo']);
  const naira = kobo === undefined ? pick(raw, ['amount', 'total', 'price']) : undefined;
  const amount = kobo !== undefined && isFinite(Number(kobo)) ? Math.round(Number(kobo)) : naira !== undefined && isFinite(Number(naira)) ? Math.round(Number(naira) * 100) : null;
  const ref = pick(raw, ['sale_ref', 'sale_no', 'purchase_ref', 'external_ref', 'order_ref', 'subscription_id', 'reference']);
  const when = pick(raw, ['paid_at', 'confirmed_at', 'created_at', 'createdAt', 'date', 'timestamp']);
  const at = when ? new Date(when) : null;
  return { external_id: id !== undefined ? String(id) : null, status: status !== undefined ? String(status) : null, bucket: bucketOf(status), amount_kobo: amount, ref: ref !== undefined ? String(ref) : null, occurred_at: at && !isNaN(at.getTime()) ? at.toISOString() : null };
}
const shape = (body: any) => {
  const list = extractList(body);
  if (list) return { kind: 'list', count: list.length, fields: list[0] && typeof list[0] === 'object' ? Object.keys(list[0]).slice(0, 40) : [], total: body?.total ?? body?.count ?? body?.pagination?.total ?? body?.meta?.total ?? null };
  if (body && typeof body === 'object') return { kind: 'object', count: null, fields: Object.keys(body).slice(0, 40), total: null };
  return { kind: 'other', count: null, fields: [], total: null };
};

/**
 * Reads from Tri-Pay's API with the saved key, so Tri-OP does not depend on Tri-Pay remembering to send an event. "Check what Tri-Pay shares" tries the
 * likely list addresses (read-only GET) and reports which ones answer; "Pull" reads the payments and purchases lists and keeps them, with a plain bucket
 * (awaiting payment / paid / failed) so unpaid and part-paid purchases can be followed.
 */
@Injectable()
export class TriPayPullService {
  private log = new Logger('TriPayPull');
  private lastRun = 0;
  constructor(private db: DbService, private audit: AuditService) {}

  private headers() { return { accept: 'application/json', ...(cfg.tripayApiKey ? { authorization: `Bearer ${cfg.tripayApiKey}` } : {}) }; }
  private url(path: string, q: Record<string, string> = {}) {
    const u = new URL(/^https?:/.test(path) ? path : `${cfg.tripayBaseUrl.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`);
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    return u;
  }
  ready() { return !!cfg.tripayBaseUrl && !!cfg.tripayApiKey; }

  async probe(path: string) {
    try {
      const res = await fetch(this.url(path), { headers: this.headers(), signal: AbortSignal.timeout(5000) });
      const text = await res.text(); let body: any = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
      const json = body !== null;
      return { path, status: res.status, json, ...(res.ok && json ? shape(body) : { kind: null, count: null, fields: [], total: null }), message: !res.ok && json ? String(body?.message ?? body?.error ?? '').slice(0, 160) : null };
    } catch (e: any) { return { path, status: 0, json: false, kind: null, count: null, fields: [], total: null, message: String(e?.message ?? 'No answer').slice(0, 160) }; }
  }

  /** Tries the likely read addresses and reports what Tri-Pay answers, so we know what it makes available. Nothing is changed in Tri-Pay. */
  async discover() {
    if (!this.ready()) return { ready: false, message: 'Save the Tri-Pay address and API key first (Admin → Integrations → Tri-Pay connection).' };
    const paths = PREFIXES.flatMap((p) => RESOURCES.map((r) => `${p}/${r}`));
    const results: any[] = [];
    for (let i = 0; i < paths.length; i += 12) results.push(...(await Promise.all(paths.slice(i, i + 12).map((p) => this.probe(p)))));
    const found = results.filter((r) => r.status === 200 && r.json);
    const refused = results.filter((r) => r.status === 401 || r.status === 403);
    const resourceOf = (r: any) => r.path.split('/').pop();
    const choose = (names: string[]) => found.filter((r) => names.includes(resourceOf(r)) && r.kind === 'list').sort((a, b) => names.indexOf(resourceOf(a)) - names.indexOf(resourceOf(b)))[0]?.path ?? null;
    const chosen = { payments: choose(PAYMENT_LIKE), purchases: choose(PURCHASE_LIKE) };
    const co: any = await this.db.one(`SELECT settings->'tripay_pull' AS p FROM companies WHERE id = $1`, [this.db.companyId]);
    const paths0 = co?.p?.paths ?? {};
    const use = { payments: paths0.payments || chosen.payments, purchases: paths0.purchases || chosen.purchases };
    const out = { ready: true, at: new Date().toISOString(), tried: results.length, found, refused: refused.map((r) => r.path), not_available: results.filter((r) => r.status === 404).length, other: results.filter((r) => ![200, 401, 403, 404].includes(r.status)).map((r) => ({ path: r.path, status: r.status, message: r.message })), chosen, in_use: use };
    await this.db.query(`UPDATE companies SET settings = jsonb_set(settings, '{tripay_pull}', coalesce(settings->'tripay_pull', '{}'::jsonb) || $2::jsonb, true) WHERE id = $1`, [this.db.companyId, JSON.stringify({ discovery: { at: out.at, found: found.map((f) => ({ path: f.path, kind: f.kind, count: f.count, fields: f.fields })), refused: out.refused }, paths: use })]);
    await this.audit.record({ action: 'integrations.tripay_discovery', entity: 'company', entityId: this.db.companyId, meta: { found: found.map((f) => f.path), refused: out.refused.length } });
    return out;
  }

  async setPaths(paths: { payments?: string; purchases?: string }) {
    const clean = (v?: string) => { const t = (v ?? '').trim(); return t ? (t.startsWith('/') || /^https?:/.test(t) ? t : '/' + t) : ''; };
    const p = { payments: clean(paths.payments), purchases: clean(paths.purchases) };
    await this.db.query(`UPDATE companies SET settings = jsonb_set(settings, '{tripay_pull}', coalesce(settings->'tripay_pull', '{}'::jsonb) || $2::jsonb, true) WHERE id = $1`, [this.db.companyId, JSON.stringify({ paths: p })]);
    return p;
  }

  private async readAll(path: string) {
    const rows: any[] = []; let next: string | null = null; let seenFirst: string | null = null;
    for (let page = 1; page <= 30; page++) {
      const u = next ? this.url(next) : this.url(path, { page: String(page), page_size: '100', limit: '100' });
      const res = await fetch(u, { headers: this.headers(), signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`${path} answered ${res.status}`);
      const body: any = await res.json().catch(() => null); const list = extractList(body);
      if (!list) throw new Error(`${path} did not answer with a list`);
      const first = list[0] ? JSON.stringify(list[0]).slice(0, 200) : null;
      if (page > 1 && first && first === seenFirst) break;                       // the address ignores paging and repeats itself
      if (page === 1) seenFirst = first;
      rows.push(...list);
      const link = body?.next ?? body?.links?.next ?? body?.pagination?.next ?? body?.meta?.next ?? null;
      if (typeof link === 'string' && link) next = link; else { next = null; if (list.length < 100) break; }
    }
    return rows;
  }

  /** Reads Tri-Pay's lists now and keeps them. */
  async pull() {
    if (!this.ready()) return { ready: false, message: 'Save the Tri-Pay address and API key first.' };
    const co: any = await this.db.one(`SELECT settings->'tripay_pull'->'paths' AS paths FROM companies WHERE id = $1`, [this.db.companyId]);
    const paths = co?.paths ?? {};
    if (!paths.payments && !paths.purchases) return { ready: true, pulled: { payments: 0, purchases: 0 }, message: 'No list address is known yet. Press "Check what Tri-Pay shares" first.' };
    const pulled = { payments: 0, purchases: 0 }; const errors: string[] = [];
    for (const [kind, key] of [['payment', 'payments'], ['purchase', 'purchases']] as const) {
      const path = paths[key]; if (!path) continue;
      try {
        for (const raw of await this.readAll(path)) {
          const n = normalize(raw); if (!n.external_id) continue;
          await this.db.query(
            `INSERT INTO tripay_pulled (company_id, kind, external_id, status, bucket, amount_kobo, ref, occurred_at, raw) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
             ON CONFLICT (company_id, kind, external_id) DO UPDATE SET status = EXCLUDED.status, bucket = EXCLUDED.bucket, amount_kobo = EXCLUDED.amount_kobo, ref = EXCLUDED.ref, occurred_at = EXCLUDED.occurred_at, raw = EXCLUDED.raw, pulled_at = now()`,
            [this.db.companyId, kind, n.external_id, n.status, n.bucket, n.amount_kobo, n.ref, n.occurred_at, JSON.stringify(raw)]);
          pulled[key]++;
        }
      } catch (e: any) { errors.push(String(e?.message ?? e).slice(0, 200)); }
    }
    await this.db.query(`UPDATE companies SET settings = jsonb_set(settings, '{tripay_pull}', coalesce(settings->'tripay_pull', '{}'::jsonb) || $2::jsonb, true) WHERE id = $1`, [this.db.companyId, JSON.stringify({ last_pull: { at: new Date().toISOString(), ...pulled, errors } })]);
    return { ready: true, pulled, errors };
  }

  /** Scheduled: every ten minutes, when a key and list addresses are saved. */
  async runJobs() {
    if (!this.ready() || Date.now() - this.lastRun < 10 * 60_000) return null;
    this.lastRun = Date.now();
    try { return await this.pull(); } catch (e: any) { this.log.warn(`Pull failed: ${e?.message}`); return null; }
  }

  async list(q: { kind?: string; bucket?: string }) {
    const w: string[] = ['TRUE']; const p: any[] = [];
    if (q.kind) { p.push(q.kind); w.push(`t.kind = $${p.length}`); }
    if (q.bucket) { p.push(q.bucket); w.push(`t.bucket = $${p.length}`); }
    const rows = await this.db.rows(
      `SELECT t.id, t.kind, t.external_id, t.status, t.bucket, t.amount_kobo, t.ref, t.occurred_at, t.pulled_at, t.raw, s.id AS sale_id, s.sale_no
         FROM tripay_pulled t LEFT JOIN sales s ON t.ref IS NOT NULL AND (s.sale_no = t.ref OR s.tripay_ref = t.ref)
        WHERE ${w.join(' AND ')} ORDER BY coalesce(t.occurred_at, t.pulled_at) DESC LIMIT 500`, p);
    const counts = await this.db.rows(`SELECT kind, bucket, count(*)::int AS n, coalesce(sum(amount_kobo), 0)::bigint AS kobo FROM tripay_pulled GROUP BY kind, bucket`);
    const co: any = await this.db.one(`SELECT settings->'tripay_pull' AS p FROM companies WHERE id = $1`, [this.db.companyId]);
    return { data: rows, counts, discovery: co?.p?.discovery ?? null, paths: co?.p?.paths ?? {}, last_pull: co?.p?.last_pull ?? null, ready: this.ready() };
  }
}
