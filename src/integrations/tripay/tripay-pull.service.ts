import { Injectable, Logger } from '@nestjs/common';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { FinanceService } from '../../modules/finance/finance.service';

const RESOURCES = ['me', 'payments', 'purchases', 'checkouts', 'events', 'transactions', 'orders', 'installments', 'subscriptions', 'sales', 'invoices', 'receipts', 'associates', 'realtors', 'clients', 'estates', 'plans', 'plots', 'commissions'];
const PREFIXES = ['/api', '/api/v1', '/v1'];
const PAYMENT_LIKE = ['payments', 'transactions', 'installments', 'receipts'];
const PURCHASE_LIKE = ['purchases', 'orders', 'subscriptions', 'sales'];
const AWAITING = /^(pending|pending_confirmation|awaiting|awaiting_payment|awaiting_deposit|unpaid|not_paid|initiated|initialized|processing|created|due|waiting|retrying|queued|upcoming_due)$/;
const PAID = /^(paid|success|successful|confirmed|completed|complete|settled|fully_paid|sold|delivered)$/;
const FAILED = /^(failed|rejected|cancelled|canceled|expired|declined|abandoned|void|voided|reversed|refunded)$/;

const PULLS: [string, string][] = [['payment', 'payments'], ['purchase', 'purchases'], ['checkout', 'checkouts'], ['commission', 'commissions'], ['realtor', 'realtors'], ['plan', 'plans'], ['event', 'events']];
export type Bucket = 'awaiting' | 'in_progress' | 'overdue' | 'paid' | 'failed' | 'rejected' | 'other';
/** Tri-Pay's status word, grouped. Commissions: approved means approved and waiting for payout; paid means paid out. */
export const bucketOf = (status: unknown, kind = ''): Bucket => {
  const s = String(status ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'overdue') return 'overdue';
  if (s === 'rejected' && kind === 'payment') return 'rejected';       // receipt rejected: waiting for a replacement, not a failed payment
  if (s === 'in_progress' || s === 'open' || s === 'part_paid' || s === 'partial' || s === 'partially_paid' || s === 'opened' || s === 'plan_chosen' || s === 'deposit_started') return 'in_progress';
  if (kind === 'commission' && (s === 'approved' || s === 'calculated')) return 'awaiting';
  if (kind === 'checkout' && s === 'completed') return 'paid';
  if (s === 'approved') return 'paid';
  return PAID.test(s) ? 'paid' : FAILED.test(s) ? 'failed' : AWAITING.test(s) ? 'awaiting' : 'other';
};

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
export function normalize(raw: any, kind = '') {
  const id = kind === 'instalment' ? `${raw?.purchase_id}:${raw?.no}` : pick(raw, ['id', 'payment_id', 'purchase_id', 'plan_ref', 'tripay_realtor_ref', 'transaction_id', 'reference', 'ref', 'uuid', 'subscription_id']);
  const status = kind === 'realtor' ? (raw?.induction_pending ? 'pending induction' : pick(raw, ['stage'])) : kind === 'plan' ? (raw?.active === false ? 'inactive' : 'active') : pick(raw, ['status', 'delivery_status', 'payment_status', 'state']);
  const kobo = pick(raw, ['amount_kobo', 'total_kobo', 'price_kobo', 'paid_kobo', 'sales_kobo']);
  const naira = kobo === undefined ? pick(raw, ['amount', 'total', 'price']) : undefined;
  const amount = kobo !== undefined && isFinite(Number(kobo)) ? Math.round(Number(kobo)) : naira !== undefined && isFinite(Number(naira)) ? Math.round(Number(naira) * 100) : null;
  const ref = pick(raw, ['sale_ref', 'sale_no', 'purchase_ref', 'external_ref', 'order_ref', 'purchase_id', 'subscription_id', 'reference', 'plan_ref', 'type']);
  const when = pick(raw, ['paid_at', 'confirmed_at', 'due_date', 'opened_at', 'sent_at', 'calculated_at', 'created_at', 'createdAt', 'date', 'timestamp']);
  const at = when ? new Date(when) : null;
  return { external_id: id !== undefined ? String(id) : null, status: status !== undefined ? String(status) : null, bucket: bucketOf(status, kind), amount_kobo: amount, ref: ref !== undefined ? String(ref) : null, occurred_at: at && !isNaN(at.getTime()) ? at.toISOString() : null };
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
  constructor(private db: DbService, private audit: AuditService, private finance: FinanceService) {}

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

  private lastNote = '';
  private async readAll(path: string, since?: string, quick = false) {
    const rows: any[] = []; this.lastNote = ''; let next: string | null = null; let seenFirst: string | null = null;
    for (let page = 1; page <= (quick ? 3 : 50); page++) {
      const u = next ? this.url(next) : this.url(path, { page: String(page), page_size: '100', ...(since ? { updated_since: since } : {}) });
      const res = await fetch(u, { headers: this.headers(), signal: AbortSignal.timeout(quick ? 6000 : 15000) });
      if (res.status === 403) throw new Error(`${path}: this API key may not read it (403)`);
      if (res.status === 401) throw new Error(`${path}: Tri-Pay refused the API key (401)`);
      if (res.status === 429) throw new Error(`${path}: Tri-Pay asked us to slow down (429); the next scheduled read will continue`);
      if (!res.ok) throw new Error(`${path} answered ${res.status}`);
      const body: any = await res.json().catch(() => null); const list = extractList(body);
      if (page === 1) this.lastNote = JSON.stringify(body ?? null).slice(0, 220);
      if (!list) throw new Error(`${path} did not answer with a list`);
      const first = list[0] ? JSON.stringify(list[0]).slice(0, 200) : null;
      if (page > 1 && !next && first && first === seenFirst) break;              // the address ignores paging and repeats itself
      if (page === 1) seenFirst = first;
      rows.push(...list);
      const link = body?.next ?? body?.links?.next ?? body?.pagination?.next ?? body?.meta?.next ?? null;
      if (typeof link === 'string' && link) next = link; else { next = null; break; }
    }
    return rows;
  }

  /** A commission Tri-Pay reports becomes a commission in Tri-OP (Finance → Commissions, the realtor's network totals). Returns why it was left out, if it was. */
  private async applyCommission(raw: any): Promise<string | null> {
    const first = (keys: string[]) => { for (const k of keys) if (raw?.[k] !== undefined && raw?.[k] !== null && raw?.[k] !== '') return raw[k]; return undefined; };
    const id = first(['id', 'commission_id']);
    const realtor = first(['realtor_ref', 'tripay_realtor_ref', 'realtor_id', 'associate_ref', 'beneficiary_ref', 'payee_ref']);
    let amount = first(['amount_kobo', 'commission_kobo', 'commission_amount_kobo', 'payout_kobo', 'total_kobo']);
    if (amount === undefined) { const k = Object.keys(raw ?? {}).find((x) => /_kobo$/.test(x) && Number.isFinite(Number(raw[x]))); if (k) amount = raw[k]; }
    if (!id) return 'no id';
    if (!realtor) return `no realtor reference (fields seen: ${Object.keys(raw ?? {}).slice(0, 12).join(', ')})`;
    if (!Number.isFinite(Number(amount))) return `no amount in kobo (fields seen: ${Object.keys(raw ?? {}).slice(0, 12).join(', ')})`;
    if (String(raw.status ?? '').toLowerCase() === 'reversed') return 'reversed in Tri-Pay';
    await this.finance.ingestTriPayCommission({ id: String(id), realtor_ref: String(realtor), amount_kobo: Math.round(Number(amount)), sale_ref: first(['sale_ref', 'purchase_ref', 'external_ref', 'purchase_id', 'sale_no']) ?? null, status: raw.status,
      kind: first(['kind', 'type', 'role', 'award']) ?? null, rate_pct: Number.isFinite(Number(first(['rate_pct', 'rate', 'percentage', 'percent']))) ? Number(first(['rate_pct', 'rate', 'percentage', 'percent'])) : null,
      base_kobo: Number.isFinite(Number(first(['base_kobo', 'basis_kobo', 'payment_kobo', 'payment_amount_kobo']))) ? Number(first(['base_kobo', 'basis_kobo', 'payment_kobo', 'payment_amount_kobo'])) : null, source_realtor_ref: first(['source_realtor_ref', 'from_realtor_ref', 'downline_ref', 'referred_realtor_ref']) ?? null });
    return null;
  }

  private async save(kind: string, raw: any) {
    const n = normalize(raw, kind); if (!n.external_id || n.external_id.includes('undefined')) return false;
    await this.db.query(
      `INSERT INTO tripay_pulled (company_id, kind, external_id, status, bucket, amount_kobo, ref, occurred_at, raw) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
       ON CONFLICT (company_id, kind, external_id) DO UPDATE SET status = EXCLUDED.status, bucket = EXCLUDED.bucket, amount_kobo = EXCLUDED.amount_kobo, ref = EXCLUDED.ref, occurred_at = EXCLUDED.occurred_at, raw = EXCLUDED.raw, pulled_at = now()`,
      [this.db.companyId, kind, n.external_id, n.status, n.bucket, n.amount_kobo, n.ref, n.occurred_at, JSON.stringify(raw)]);
    return true;
  }

  /**
   * Tri-Pay's own totals for the finance screens (awaiting approval, approved and unpaid, payments awaiting confirmation, rejected receipts), one request.
   * Each good answer replaces the saved totals for that source; a failed request keeps the last good values and marks them stale. Amounts are integer kobo.
   */
  async refreshSummary(source: 'triop' | 'all' | 'legacy' = 'triop') {
    const FIELDS = ['awaiting_approval', 'approved_unpaid', 'payments_awaiting_confirmation_number', 'payments_awaiting_confirmation_amount', 'number_of_rejected_payments', 'amount_of_rejected_payments'];
    let error: string | null = null; let data: any = null;
    try {
      const res = await fetch(this.url('/api/v1/payments-and-commissions-summary', { source }), { headers: this.headers(), signal: AbortSignal.timeout(8000) });
      if (res.status === 403) error = 'This API key may not read the payments and commissions summary (it needs both the payments and commissions permissions).';
      else if (res.status === 404) error = 'Tri-Pay has not deployed the summary address yet.';
      else if (res.status === 429) error = 'Tri-Pay asked us to slow down (429).';
      else if (!res.ok) error = `Tri-Pay answered ${res.status}.`;
      else { const body: any = await res.json().catch(() => null); data = body?.data ?? null; if (!data || FIELDS.some((f) => !Number.isFinite(Number(data[f])))) { error = 'Tri-Pay answered the summary in a shape Tri-OP does not recognise.'; data = null; } }
    } catch (e: any) { error = `Tri-Pay could not be reached (${String(e?.message ?? e).slice(0, 80)}).`; }
    const co: any = await this.db.one(`SELECT settings->'tripay_pull'->'summary' AS s FROM companies WHERE id = $1`, [this.db.companyId]);
    const prev = co?.s ?? {};
    const next = data ? { ...prev, [source]: { data: Object.fromEntries(FIELDS.map((f) => [f, Number(data[f])])), at: new Date().toISOString() }, stale: null }
                      : { ...prev, stale: { at: new Date().toISOString(), error } };
    await this.db.query(`UPDATE companies SET settings = jsonb_set(settings, '{tripay_pull}', coalesce(settings->'tripay_pull', '{}'::jsonb) || jsonb_build_object('summary', $2::jsonb), true) WHERE id = $1`, [this.db.companyId, JSON.stringify(next)]);
    return error;
  }

  /**
   * Reads Tri-Pay's lists now and keeps them. The first read takes everything; later reads ask only for what changed since the last complete read
   * (with a short overlap). The instalment schedule is read again for every purchase that changed. The checkpoint moves only when every list succeeded.
   */
  async pull(opts: { full?: boolean; quick?: boolean } = {}) {
    if (!this.ready()) return { ready: false, message: 'Save the Tri-Pay address and API key first.' };
    const co: any = await this.db.one(`SELECT settings->'tripay_pull' AS p FROM companies WHERE id = $1`, [this.db.companyId]);
    const paths = co?.p?.paths ?? {}; const checkpoint: string | undefined = opts.full ? undefined : co?.p?.checkpoint;
    const since = checkpoint ? new Date(new Date(checkpoint).getTime() - 5 * 60_000).toISOString() : undefined;
    const startedAt = new Date().toISOString();
    const summaryError = await this.refreshSummary('triop').catch(() => 'The summary could not be read.');
    let me: any = null; try { const mr = await fetch(this.url('/api/v1/me'), { headers: this.headers(), signal: AbortSignal.timeout(8000) }); if (mr.ok) { const mb: any = await mr.json().catch(() => null); me = mb?.data ?? mb; } } catch { /* optional */ }
    const counts: Record<string, number> = {}; const errors: string[] = []; const skipped: string[] = []; let applied = 0; const lists: { key: string; path: string; count: number | null; error: string | null }[] = [];
    for (const [kind, key] of PULLS) {
      const path = paths[key] || `/api/v1/${key}`;
      try {
        const rows = await this.readAll(path, key === 'plans' ? undefined : since, opts.quick); const note = this.lastNote;
        counts[key] = 0; lists.push({ key, path, count: rows.length, error: null, ...(rows.length === 0 ? { answer: note } : {}) } as any);
        for (const raw of rows) {
          if (await this.save(kind, raw)) {
            counts[key]++;
            if (kind === 'commission') { const why = await this.applyCommission(raw).catch((e: any) => `error: ${String(e?.message ?? e).slice(0, 140)}`); if (why) skipped.push(`commission ${raw?.id ?? '?'}: ${why}`); else applied++; }
          }
          if (kind === 'purchase' && raw?.id) {
            try { for (const row of await this.readAll(`${path.replace(/\/$/, '')}/${raw.id}/instalments`, undefined, opts.quick)) await this.save('instalment', { purchase_id: raw.id, sale_ref: raw.external_ref ?? raw.id, ...row }); } catch (e: any) { errors.push(String(e?.message ?? e).slice(0, 160)); }
          }
        }
      } catch (e: any) { const m = String(e?.message ?? e).slice(0, 200); errors.push(m); lists.push({ key, path, count: null, error: m }); }
    }
    try { await this.applyPendingPayments(); } catch (e: any) { this.log.warn(`Pending payments not recorded: ${e?.message}`); }
    const done = { at: startedAt, payments: counts.payments ?? 0, purchases: counts.purchases ?? 0, checkouts: counts.checkouts ?? 0, commissions: counts.commissions ?? 0, realtors: counts.realtors ?? 0, plans: counts.plans ?? 0, events: counts.events ?? 0, errors, commissions_applied: applied, commissions_skipped: skipped.slice(0, 10) };
    await this.db.query(`UPDATE companies SET settings = jsonb_set(settings, '{tripay_pull}', coalesce(settings->'tripay_pull', '{}'::jsonb) || $2::jsonb, true) WHERE id = $1`,
      [this.db.companyId, JSON.stringify({ last_pull: done, ...(errors.length ? {} : { checkpoint: startedAt }) })]);
    return { ready: true, pulled: { payments: done.payments, purchases: done.purchases, checkouts: done.checkouts, commissions: done.commissions, realtors: done.realtors, plans: done.plans, events: done.events }, errors, lists, commissions: { applied, skipped: skipped.slice(0, 10) }, mode: since ? `Only what changed since ${checkpoint}` : 'Everything', me: me ? { name: me.name ?? me.key_name ?? null, scopes: me.scopes ?? null } : null, summary_error: summaryError };
  }

  /**
   * Called when a screen that shows Tri-Pay's data is opened (commissions, the Tri-Pay screen): reads what changed in the last moments, at most once every
   * 15 seconds, so opening or refreshing the page shows what Tri-Pay has now instead of what it had at the last scheduled read. Never fails the page.
   */
  async freshen(maxAgeMs = 15_000) {
    if (!this.ready()) return;
    try {
      const co: any = await this.db.one(`SELECT settings->'tripay_pull'->'last_pull'->>'at' AS at FROM companies WHERE id = $1`, [this.db.companyId]);
      if (co?.at && Date.now() - new Date(co.at).getTime() < maxAgeMs) return;
      await this.pull({ quick: true });
    } catch (e: any) { this.log.warn(`Quick read failed: ${e?.message}`); }
  }

  /** Scheduled: every two minutes, when a key is saved. */
  async runJobs() {
    if (!this.ready() || Date.now() - this.lastRun < 2 * 60_000) return null;
    this.lastRun = Date.now();
    try { return await this.pull(); } catch (e: any) { this.log.warn(`Pull failed: ${e?.message}`); return null; }
  }

  /**
   * Everyone paying by instalments: each Tri-OP sale on a plan, with what Tri-Pay reports for its purchase (total with interest, paid, balance, next due,
   * overdue, and its instalment schedule with statuses). Tri-Pay's figures are the ones shown when they have been read; Tri-OP's own record is the fallback.
   */
  /**
   * Records in Tri-OP the payments Tri-Pay reports as paid that Tri-OP never received an event for, through the same path a payment.confirmed event takes
   * (so the sale, the instalments, the receipt and the ledger follow). One payment at a time, safe to repeat, and each reason for leaving one out is returned.
   */
  async applyPaidPayments() {
    const rows: any[] = await this.db.rows(
      `SELECT t.raw FROM tripay_pulled t WHERE t.kind = 'payment' AND t.bucket = 'paid'
          AND NOT EXISTS (SELECT 1 FROM client_payments cp WHERE cp.external_ref = t.external_id OR cp.external_ref LIKE t.external_id || ':%') ORDER BY coalesce(t.occurred_at, t.pulled_at)`);
    let applied = 0; const skipped: string[] = [];
    for (const { raw } of rows) {
      const id = String(raw.id); const amount = Math.round(Number(raw.amount_kobo)); const ref = raw.sale_ref ? String(raw.sale_ref) : null;
      const paidOn = raw.paid_at ? String(raw.paid_at).slice(0, 10) : undefined;
      if (!Number.isFinite(amount) || amount <= 0) { skipped.push(`${id}: no amount`); continue; }
      try {
        const sale = ref ? await this.db.one(`SELECT id, sale_no FROM sales WHERE sale_no = $1`, [ref]) : null;
        const attempt = await this.db.attempt(async () => {
          if (sale) {
            const pay = await this.finance.recordPending({ payment_id: id, sale_ref: sale.sale_no, amount_kobo: amount, paid_on: paidOn });
            await this.finance.confirmPayment(pay.id, { receipt_ref: raw.receipt_ref ?? null, confirmed_at: raw.paid_at ?? undefined });
          } else await this.finance.confirmPurchasePayment({ payment_id: id, purchase_ref: ref ?? String(raw.purchase_id ?? ''), amount_kobo: amount, paid_on: paidOn, receipt_ref: raw.receipt_ref ?? null, confirmed_at: raw.paid_at ?? undefined });
        });
        if (attempt.ok) applied++; else skipped.push(`${id}: ${String(attempt.error?.response?.message ?? attempt.error?.message ?? 'not recorded').slice(0, 140)}`);
      } catch (e: any) { skipped.push(`${id}: ${String(e?.message ?? e).slice(0, 140)}`); }
    }
    if (applied) await this.audit.record({ action: 'integrations.tripay_payments_recorded', entity: 'company', entityId: this.db.companyId, meta: { applied, skipped: skipped.length } });
    return { applied, skipped: skipped.slice(0, 10), skipped_total: skipped.length };
  }

  /**
   * Payments Tri-Pay holds with the proof under review ("pending confirmation") that Tri-OP never heard about: they are put in Finance's queue here, the
   * same as a payment.pending event, so the client, sale, amount and date are in front of Finance to confirm. Safe to repeat, and never confirms anything.
   */
  async applyPendingPayments() {
    const rows: any[] = await this.db.rows(
      `SELECT t.raw FROM tripay_pulled t WHERE t.kind = 'payment' AND lower(coalesce(t.status, '')) IN ('pending', 'pending_confirmation', 'pending confirmation')
          AND NOT EXISTS (SELECT 1 FROM client_payments cp WHERE cp.external_ref = t.external_id OR cp.external_ref LIKE t.external_id || ':%') ORDER BY coalesce(t.occurred_at, t.pulled_at)`);
    let recorded = 0;
    for (const { raw } of rows) {
      const id = String(raw.id); const amount = Math.round(Number(raw.amount_kobo)); const ref = raw.sale_ref ? String(raw.sale_ref) : null;
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const paidOn = (raw.paid_at ?? raw.created_at) ? String(raw.paid_at ?? raw.created_at).slice(0, 10) : undefined;
      const attempt = await this.db.attempt(async () => {
        const sale = ref ? await this.db.one(`SELECT id, sale_no FROM sales WHERE sale_no = $1`, [ref]) : null;
        if (sale) await this.finance.recordPending({ payment_id: id, sale_ref: sale.sale_no, amount_kobo: amount, paid_on: paidOn });
        else await this.finance.recordPendingPurchasePayment({ payment_id: id, purchase_ref: ref ?? String(raw.purchase_id ?? ''), amount_kobo: amount, paid_on: paidOn });
      });
      if (attempt.ok) recorded++;
    }
    return recorded;
  }

  async instalmentBook() {
    const rows: any[] = await this.db.rows(
      `SELECT s.id, s.sale_no, s.status, s.plan_ref, s.plan_name, s.plan_months, s.plan_uplift_pct, s.plan_deposit_pct, s.price_kobo, s.list_price_kobo, s.paid_kobo, s.deposit_kobo, s.created_at, s.tripay_ref,
              c.id AS client_id, c.name AS client_name, c.phone AS client_phone, p.plot_number, e.name AS estate_name,
              coalesce((SELECT json_agg(json_build_object('seq', i.seq, 'due_date', i.due_date, 'amount_kobo', i.amount_kobo, 'paid_kobo', i.paid_kobo) ORDER BY i.seq) FROM sale_installments i WHERE i.sale_id = s.id), '[]') AS installments,
              tp.raw AS tp_raw
         FROM sales s JOIN clients c ON c.id = s.client_id JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id
         LEFT JOIN LATERAL (SELECT t.raw FROM tripay_pulled t WHERE t.kind = 'purchase' AND (
              (s.tripay_ref IS NOT NULL AND (t.ref = s.tripay_ref OR t.external_id = s.tripay_ref OR t.raw->>'external_ref' = s.tripay_ref))
              OR (jsonb_typeof(t.raw->'plots') = 'array' AND t.raw->'plots' @> jsonb_build_array(jsonb_build_object('sale_ref', s.sale_no)))) ORDER BY t.pulled_at DESC LIMIT 1) tp ON true
        WHERE s.status IN ('active', 'pending', 'completed') AND (coalesce(s.plan_months, 0) > 0 OR (SELECT count(*) FROM sale_installments x WHERE x.sale_id = s.id) > 1)
        ORDER BY s.created_at DESC LIMIT 1000`);
    const ids = [...new Set(rows.map((r) => r.tp_raw?.id).filter(Boolean).map(String))];
    const inst: Record<string, any[]> = {};
    if (ids.length) for (const i of await this.db.rows(`SELECT raw FROM tripay_pulled WHERE kind = 'instalment' AND raw->>'purchase_id' = ANY($1::text[]) ORDER BY (raw->>'no')::int`, [ids])) (inst[String(i.raw.purchase_id)] ??= []).push(i.raw);
    const num = (v: any) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    // One Tri-Pay purchase can cover several plots, each its own sale here. Tri-Pay's figures are for the whole purchase, so each sale gets its share
    // (by its price), and the shares add back up to Tri-Pay's figure exactly: two plots of 5.5M on an 11M purchase show 5.5M each, not 11M each.
    const groups = new Map<string, any[]>();
    for (const r of rows) if (r.tp_raw?.id) { const k = String(r.tp_raw.id); groups.set(k, [...(groups.get(k) ?? []), r]); }
    const share = (r: any, v: number | null): number | null => {
      if (v === null) return null;
      const g = groups.get(String(r.tp_raw.id)) ?? [r]; if (g.length < 2) return v;
      let weights = g.map((x) => Math.max(0, Number(x.price_kobo) || 0)); if (!weights.some((w) => w > 0)) weights = g.map(() => 1);
      const sumW = weights.reduce((a, b) => a + b, 0); const parts = weights.map((w) => Math.floor((v * w) / sumW)); const idx = g.indexOf(r);
      if (idx === g.length - 1) return v - parts.slice(0, -1).reduce((a, b) => a + b, 0);       // the last sale takes the rounding, so the parts add up exactly
      return parts[idx];
    };
    return { data: rows.map((r) => { const { tp_raw, ...rest } = r;
      return { ...rest, tripay: tp_raw ? { purchase_id: String(tp_raw.id), status: tp_raw.status ?? null, total_kobo: share(r, num(tp_raw.total_kobo)), paid_kobo: share(r, num(tp_raw.paid_kobo)), balance_kobo: share(r, num(tp_raw.balance_kobo)),
        next_due_date: tp_raw.next_due_date ?? null, overdue_kobo: share(r, num(tp_raw.overdue_kobo)),
        instalments: (inst[String(tp_raw.id)] ?? []).map((x: any) => ({ ...x, amount_kobo: share(r, num(x.amount_kobo)) ?? x.amount_kobo, ...(x.paid_kobo !== undefined && x.paid_kobo !== null ? { paid_kobo: share(r, num(x.paid_kobo)) } : {}) })) } : null }; }) };
  }

  async list(q: { kind?: string; bucket?: string }) {
    const w: string[] = ['TRUE']; const p: any[] = [];
    if (q.kind) { p.push(q.kind); w.push(`t.kind = $${p.length}`); }
    if (q.bucket) { p.push(q.bucket); w.push(`t.bucket = $${p.length}`); }
    const rows = await this.db.rows(
      `SELECT t.id, t.kind, t.external_id, t.status, t.bucket, t.amount_kobo, t.ref, t.occurred_at, t.pulled_at, t.raw, s.id AS sale_id, s.sale_no,
              (t.kind = 'payment' AND EXISTS (SELECT 1 FROM client_payments cp WHERE cp.external_ref = t.external_id OR cp.external_ref LIKE t.external_id || ':%')) AS in_triop
         FROM tripay_pulled t LEFT JOIN sales s ON t.ref IS NOT NULL AND (s.sale_no = t.ref OR s.tripay_ref = t.ref)
        WHERE ${w.join(' AND ')} ORDER BY coalesce(t.occurred_at, t.pulled_at) DESC LIMIT 500`, p);
    const counts = await this.db.rows(`SELECT kind, bucket, count(*)::int AS n, coalesce(sum(amount_kobo), 0)::bigint AS kobo FROM tripay_pulled GROUP BY kind, bucket`);
    const co: any = await this.db.one(`SELECT settings->'tripay_pull' AS p FROM companies WHERE id = $1`, [this.db.companyId]);
    const sm = co?.p?.summary ?? null;
    return { summary: sm ? { source: 'triop', data: sm.triop?.data ?? null, at: sm.triop?.at ?? null, stale: sm.stale ?? null } : null, data: rows, counts, discovery: co?.p?.discovery ?? null, paths: co?.p?.paths ?? {}, last_pull: co?.p?.last_pull ?? null, ready: this.ready() };
  }
}
