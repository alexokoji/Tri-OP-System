import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';
import { TriPayPullService } from '../src/integrations/tripay/tripay-pull.service';
import { FinanceService } from '../src/modules/finance/finance.service';

const ADMIN = 'admin@triconna.demo', FIN1 = 'finance1@triconna.demo';
const KEY = 'tp_pull_key_0123456789';

/** A stand-in for Tri-Pay's read API: /api/payments and /api/purchases answer, /api/transactions refuses the key, everything else is not there. */
describe('Reading from Tri-Pay\'s API', () => {
  let c: Ctx; let tp: http.Server; const calls: string[] = []; let auth = ''; let sinceSeen: string | null = null; let eventsOn = false; let newCommission = false; let summaryDown = false;
  const payments = Array.from({ length: 130 }, (_, i) => ({ id: `PAY-${i + 1}`, status: i % 3 === 0 ? 'awaiting_payment' : i % 3 === 1 ? 'paid' : 'pending_confirmation', amount_kobo: 150_000_00, sale_ref: `SAL-2026-${String(i % 5 + 1).padStart(5, '0')}`, created_at: '2026-12-20T10:00:00Z' }));
  const purchases = [{ id: 'PUR-1', status: 'awaiting_deposit', total_kobo: 500_000_000, external_ref: 'EXT-1' }, { id: 'PUR-2', status: 'completed', total_kobo: 300_000_000, external_ref: 'EXT-2' }];

  beforeAll(async () => {
    tp = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x'); calls.push(req.method + ' ' + u.pathname + u.search); auth = String(req.headers.authorization ?? '');
      res.setHeader('content-type', 'application/json');
      if (u.pathname === '/api/v1/payments') { if (u.searchParams.get('updated_since')) sinceSeen = u.searchParams.get('updated_since'); const page = Number(u.searchParams.get('page') ?? 1), size = Number(u.searchParams.get('page_size') ?? 100); return res.end(JSON.stringify({ data: payments.slice((page - 1) * size, page * size), next: page * size < payments.length ? `/api/v1/payments?page=${page + 1}&page_size=${size}` : null })); }
      if (u.pathname === '/api/v1/purchases') return res.end(JSON.stringify({ data: purchases, next: null }));
      if (/^\/api\/v1\/purchases\/[^/]+\/instalments$/.test(u.pathname)) return res.end(JSON.stringify({ data: [{ no: 0, due_date: '2026-12-21', amount_kobo: 100_000_000, paid_kobo: 100_000_000, status: 'paid', payment_ids: ['PAY-1'] }, { no: 1, due_date: '2027-01-21', amount_kobo: 100_000_000, paid_kobo: 0, status: 'overdue', payment_ids: [] }], next: null }));
      if (u.pathname === '/api/v1/commissions') return res.end(JSON.stringify({ data: [...(newCommission ? [{ id: 'COM-NEW', realtor_ref: 'TP-88', amount_kobo: 1_000_00, status: 'calculated', purchase_id: 'PUR-N' }] : []), { id: 'COM-1', realtor_ref: 'TP-88', sale_ref: 'SAL-1', amount_kobo: 5_000_00, status: 'approved', calculated_at: '2026-12-20T10:00:00Z' }, { id: 'COM-2', realtor_ref: 'TP-88', purchase_id: 'PUR-9', amount_kobo: 600_000_00, status: 'paid', calculated_at: '2026-12-23T10:00:00Z' }, { id: 'COM-3', tripay_realtor_ref: 'TP-99', commission_kobo: 100_000_00, status: 'approved', purchase_id: 'PUR-9' }, { id: 'COM-4', amount_kobo: 100_00, status: 'calculated' }, { id: 'COM-5', realtor_ref: 'TP-88', kind: 'direct', rate_pct: 8, base_kobo: 100_000_000, amount_kobo: 8_000_000, status: 'approved', purchase_id: 'PUR-5' }, { id: 'COM-7', realtor_ref: 'TP-55', kind: 'direct', rate_pct: 15, base_kobo: 100_000_000, amount_kobo: 15_000_000, status: 'approved', purchase_id: 'PUR-L3' }, { id: 'COM-8', realtor_ref: 'TP-44', kind: 'upline', rate_pct: 3, base_kobo: 100_000_000, amount_kobo: 3_000_000, status: 'approved', purchase_id: 'PUR-L3', source_realtor_ref: 'TP-55' }, { id: 'COM-6', realtor_ref: 'TP-77', kind: 'upline', rate_pct: 3, base_kobo: 100_000_000, amount_kobo: 3_000_000, status: 'approved', purchase_id: 'PUR-5', source_realtor_ref: 'TP-88' }], next: null }));
      if (u.pathname === '/api/v1/checkouts') return res.end(JSON.stringify({ data: [{ id: 'CHK-1', subscription_id: 'sub-1', status: 'open', last_step: 'plan_chosen', opened_at: '2026-12-21T10:00:00Z' }], next: null }));
      if (u.pathname === '/api/v1/realtors') return res.end(JSON.stringify({ data: [{ tripay_realtor_ref: 'TP-88', name: 'Ada', stage: 'inactive', induction_pending: true, sales_kobo: 0, created_at: '2026-12-01T10:00:00Z' }], next: null }));
      if (u.pathname === '/api/v1/events' && eventsOn) return res.end(JSON.stringify({ data: [{ id: 'EVT-1', type: 'payment.confirmed', delivery_status: 'failed', sent_at: '2026-12-21T10:00:00Z' }], next: null }));
      if (u.pathname === '/api/v1/payments-and-commissions-summary') { if (summaryDown) { res.statusCode = 503; return res.end('{}'); } return res.end(JSON.stringify({ data: { awaiting_approval: 1_300_000, approved_unpaid: 2_500_000, payments_awaiting_confirmation_number: 2, payments_awaiting_confirmation_amount: 15_000_000, number_of_rejected_payments: 1, amount_of_rejected_payments: 5_000_000 } })); }
      if (u.pathname === '/api/v1/plans') return res.end(JSON.stringify({ data: [{ plan_ref: '6M', name: '6 months', months: 6, interest_pct: 10, active: true }], next: null }));
      if (u.pathname === '/api/v1/transactions') { res.statusCode = 403; return res.end(JSON.stringify({ message: 'This key may not read transactions' })); }
      res.statusCode = 404; res.end(JSON.stringify({ message: 'Not found' }));
    });
    await new Promise<void>((r) => tp.listen(0, '127.0.0.1', r));
    c = await boot();
  });
  afterAll(async () => { await c.delete(ADMIN, '/integrations/tripay/settings'); await new Promise((r) => tp.close(r)); await c.app.close(); });

  it('says so plainly when no key is saved', async () => {
    const r = await c.post(ADMIN, '/integrations/tripay/discover', {});
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ ready: false });
  });

  it('finds which lists Tri-Pay shares, which it refuses, and which are missing', async () => {
    await c.put(ADMIN, '/integrations/tripay/settings', { base_url: `http://127.0.0.1:${(tp.address() as AddressInfo).port}`, api_key: KEY });
    const d = (await c.post(ADMIN, '/integrations/tripay/discover', {})).body;
    expect(auth).toBe(`Bearer ${KEY}`);
    expect(d.found.map((f: any) => f.path).sort()).toEqual(['/api/v1/checkouts', '/api/v1/commissions', '/api/v1/payments', '/api/v1/plans', '/api/v1/purchases', '/api/v1/realtors']);
    expect(d.found.find((f: any) => f.path === '/api/v1/payments')).toMatchObject({ kind: 'list', fields: expect.arrayContaining(['id', 'status', 'amount_kobo']) });
    expect(d.refused).toEqual(['/api/v1/transactions']);
    expect(d.not_available).toBeGreaterThan(30);
    expect(d.in_use).toEqual({ payments: '/api/v1/payments', purchases: '/api/v1/purchases' });
    expect(calls.every((x) => x.startsWith('GET '))).toBe(true);                         // read-only
    expect((await c.post(FIN1, '/integrations/tripay/discover', {})).status).toBe(403);
  });

  it('pulls every list, keeps what it reads, groups it, reads only what changed next time, and is safe to repeat', async () => {
    const r = (await c.post(ADMIN, '/integrations/tripay/pull', {})).body;
    expect(r.pulled).toEqual({ payments: 130, purchases: 2, checkouts: 1, commissions: 8, realtors: 1, plans: 1, events: 0 });
    expect(r.commissions.applied).toBe(7); expect(r.commissions.skipped).toHaveLength(1); expect(r.commissions.skipped[0]).toContain('COM-4: no realtor reference');   // said plainly, with the fields seen
    expect(r.lists.find((l: any) => l.key === 'events').error).toBeTruthy(); expect(r.lists.find((l: any) => l.key === 'payments')).toMatchObject({ count: 130, error: null });
    expect(r.errors.every((e: string) => e.includes('events'))).toBe(true);                // /events is not served by this stand-in: reported, the rest still read
    expect(sinceSeen).toBeNull();                                                          // the first read takes everything
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    expect(sinceSeen).toBeNull();                                                          // an incomplete read does not move the checkpoint
    const all = (await c.get(FIN1, '/integrations/tripay/pulled')).body;
    const n = (kind: string, bucket: string) => all.counts.find((x: any) => x.kind === kind && x.bucket === bucket)?.n ?? 0;
    expect(n('payment', 'awaiting')).toBe(87); expect(n('payment', 'paid')).toBe(43);       // awaiting_payment and pending_confirmation both wait
    expect(n('purchase', 'awaiting')).toBe(1); expect(n('purchase', 'paid')).toBe(1);
    expect(n('instalment', 'paid')).toBe(2); expect(n('instalment', 'overdue')).toBe(2);   // two purchases, two schedule rows each
    expect(n('commission', 'awaiting')).toBe(7); expect(n('commission', 'paid')).toBe(1); expect(n('checkout', 'in_progress')).toBe(1);
    const awaiting = (await c.get(FIN1, '/integrations/tripay/pulled?kind=purchase&bucket=awaiting')).body.data;
    expect(awaiting[0]).toMatchObject({ external_id: 'PUR-1', ref: 'EXT-1', amount_kobo: 500000000, status: 'awaiting_deposit' });
    expect((await c.get(FIN1, '/integrations/tripay/pulled?kind=payment&bucket=paid')).body.data[0].in_triop).toBe(false);   // paid in Tri-Pay, not recorded in Tri-OP
    expect(all.last_pull).toMatchObject({ payments: 130, purchases: 2 });
  });

  it('shows a purchase that Tri-OP already knows by its sale number', async () => {
    const sale: any = (await c.db.system(`SELECT sale_no FROM sales LIMIT 1`)).rows[0];
    if (!sale) return;
    payments.push({ id: 'PAY-X', status: 'pending', amount_kobo: 1_000_00, sale_ref: sale.sale_no, created_at: '2026-12-21T10:00:00Z' });
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    const row = (await c.get(FIN1, `/integrations/tripay/pulled?kind=payment&bucket=awaiting`)).body.data.find((x: any) => x.external_id === 'PAY-X');
    expect(row.sale_no).toBe(sale.sale_no);
  });

  it('a scheduled read asks only for what changed; a read started by hand takes everything again', async () => {
    eventsOn = true; sinceSeen = null;
    const first = (await c.post(ADMIN, '/integrations/tripay/pull', {})).body;
    expect(first.errors).toEqual([]); expect(first.pulled.events).toBe(1); expect(first.mode).toBe('Everything');
    expect(sinceSeen).toBeNull();
    const svc = c.app.get(TriPayPullService);
    const run = await c.db.runInTenant((await c.db.system(`SELECT id FROM companies LIMIT 1`)).rows[0].id, undefined, () => svc.pull());
    expect((run as any).errors).toEqual([]);
    expect(sinceSeen).toMatch(/^\d{4}-\d{2}-\d{2}T/);               // the scheduled kind sends updated_since, a few minutes before the last complete read
    sinceSeen = null;
    const again = (await c.post(ADMIN, '/integrations/tripay/pull', {})).body;
    expect(again.mode).toBe('Everything'); expect(sinceSeen).toBeNull();     // by hand: everything, whatever the checkpoint says
    const ev = (await c.get(FIN1, '/integrations/tripay/pulled?kind=event')).body.data[0];
    expect(ev).toMatchObject({ external_id: 'EVT-1', status: 'failed', bucket: 'failed' });
  });

  it('turns the commissions Tri-Pay reports into Tri-OP commissions, and does not tell Tri-Pay about a payout it made itself', async () => {
    const list = (await c.get(FIN1, '/finance/commissions')).body.data;
    const a = list.find((x: any) => x.external_ref === 'COM-1'), b = list.find((x: any) => x.external_ref === 'COM-2');
    expect(a).toMatchObject({ realtor_ref: 'TP-88', status: 'approved' }); expect(Number(a.amount_kobo)).toBe(5_000_00);
    expect(b).toMatchObject({ realtor_ref: 'TP-88', status: 'paid' }); expect(Number(b.amount_kobo)).toBe(600_000_00);
    expect(list.find((x: any) => x.external_ref === 'COM-3')).toMatchObject({ realtor_ref: 'TP-99', status: 'approved' });      // other field names are read too
    expect(list.some((x: any) => x.external_ref === 'COM-4')).toBe(false);
    expect(list.filter((x: any) => x.external_ref === 'COM-2')).toHaveLength(1);             // repeated reads change nothing
    expect((await c.db.system(`SELECT count(*)::int n FROM outbox WHERE topic = 'commission.paid'`)).rows[0]).toMatchObject({ n: 0 });
  });

  it('checks each commission against the policy: the realtor earns their level rate and the upline earns the referral rate on top, never shared', async () => {
    const list = (await c.get(FIN1, '/finance/commissions')).body.data;
    const direct = list.find((x: any) => x.external_ref === 'COM-5'), upline = list.find((x: any) => x.external_ref === 'COM-6');
    expect(direct).toMatchObject({ kind: 'direct', realtor_ref: 'TP-88' }); expect(Number(direct.rate_pct)).toBe(8);
    expect(direct.check_note).toBe('Tri-Pay used 8%, which is not one of the level rates (10%, 12% or 15%).');       // the realtor was short-paid
    expect(upline).toMatchObject({ kind: 'upline', realtor_ref: 'TP-77', source_realtor_ref: 'TP-88', check_note: null });   // 3% is the referral rate, as it should be
    expect(Number(upline.base_kobo)).toBe(Number(direct.base_kobo));                           // the same sale, not a share of the 10%
  });

  it('opening the commissions screen reads what Tri-Pay has just changed, without waiting for the scheduled read', async () => {
    const before = (await c.get(FIN1, '/finance/commissions')).body.data.length;
    await c.db.system(`UPDATE companies SET settings = jsonb_set(settings, '{tripay_pull,last_pull,at}', to_jsonb('2020-01-01T00:00:00Z'::text))`);      // the last read was long ago
    newCommission = true;
    const after = (await c.get(FIN1, '/finance/commissions')).body.data;
    expect(after.length).toBe(before + 1); expect(after.some((x: any) => x.external_ref === 'COM-NEW')).toBe(true);
    const again = (await c.get(FIN1, '/finance/commissions')).body.data;                        // within 15 seconds: no second read
    expect(again.length).toBe(after.length);
  });

  it('an upline earns nothing from a realtor who has reached Level 3 (15%): the award is flagged, however the two commissions arrive', async () => {
    const list = (await c.get(FIN1, '/finance/commissions')).body.data;
    const l3 = list.find((x: any) => x.external_ref === 'COM-7'), up = list.find((x: any) => x.external_ref === 'COM-8');
    expect(l3.check_note).toBeNull();                                         // the Level 3 realtor's own 15% is right
    expect(up.check_note).toContain('an upline earns nothing from a Level 3 realtor');
    const ok = list.find((x: any) => x.external_ref === 'COM-6');             // an upline of a 10% realtor still earns 3%
    expect(ok.check_note).toBeNull();
  });

  it('and the same when the upline award arrives before the realtor\'s own commission', async () => {
    const fin = c.app.get(FinanceService); const co = (await c.db.system(`SELECT id FROM companies LIMIT 1`)).rows[0] as any;
    await c.db.runInTenant(co.id, undefined, async () => {
      await fin.ingestTriPayCommission({ id: 'COM-U9', realtor_ref: 'TP-44', amount_kobo: 3_000_000, sale_ref: 'PUR-ORDER', status: 'calculated', kind: 'upline', rate_pct: 3, base_kobo: 100_000_000, source_realtor_ref: 'TP-66' });
      expect((await c.db.one(`SELECT check_note FROM commission_payouts WHERE external_ref = 'COM-U9'`) as any).check_note).toBeNull();      // nothing yet says TP-66 is at the top rate
      await fin.ingestTriPayCommission({ id: 'COM-D9', realtor_ref: 'TP-66', amount_kobo: 15_000_000, sale_ref: 'PUR-ORDER', status: 'calculated', kind: 'direct', rate_pct: 15, base_kobo: 100_000_000 });
      expect((await c.db.one(`SELECT check_note FROM commission_payouts WHERE external_ref = 'COM-U9'`) as any).check_note).toContain('earns nothing from a Level 3 realtor');
    });
  });

  it('keeps Tri-Pay\'s six totals, and when a later read fails keeps the last good values and says they are out of date', async () => {
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    const ok = (await c.get(FIN1, '/integrations/tripay/pulled')).body.summary;
    expect(ok.data).toEqual({ awaiting_approval: 1_300_000, approved_unpaid: 2_500_000, payments_awaiting_confirmation_number: 2, payments_awaiting_confirmation_amount: 15_000_000, number_of_rejected_payments: 1, amount_of_rejected_payments: 5_000_000 });
    expect(ok.stale).toBeNull();
    summaryDown = true;
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    const bad = (await c.get(FIN1, '/integrations/tripay/pulled')).body.summary;
    expect(bad.data).toEqual(ok.data);                                              // the last good values stay
    expect(bad.stale.error).toContain('503');
    summaryDown = false;
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    expect((await c.get(FIN1, '/integrations/tripay/pulled')).body.summary.stale).toBeNull();
  });

  it('a payment whose receipt was rejected is its own group, with Tri-Pay\'s reason; a replacement moves it back to review', async () => {
    payments.push({ id: 'PAY-REJ', status: 'rejected', amount_kobo: 5_000_000, sale_ref: 'SAL-REJ', created_at: '2026-12-22T10:00:00Z', failure_reason: 'The transfer reference is cut off. Upload the full receipt.' } as any);
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    let row = (await c.get(FIN1, '/integrations/tripay/pulled?kind=payment&bucket=rejected')).body.data.find((x: any) => x.external_id === 'PAY-REJ');
    expect(row).toMatchObject({ status: 'rejected', bucket: 'rejected' }); expect(row.raw.failure_reason).toContain('cut off');
    const p: any = payments.find((x: any) => x.id === 'PAY-REJ'); p.status = 'pending_confirmation'; p.failure_reason = null;
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    row = (await c.get(FIN1, '/integrations/tripay/pulled?kind=payment')).body.data.find((x: any) => x.external_id === 'PAY-REJ');
    expect(row).toMatchObject({ status: 'pending_confirmation', bucket: 'awaiting' });
  });

  it('records in Tri-OP the payments Tri-Pay shows as paid that Tri-OP never heard about, and only once', async () => {
    const sale: any = (await c.db.system(`SELECT s.id, s.sale_no, s.paid_kobo FROM sales s WHERE s.status = 'active' AND s.price_kobo - s.paid_kobo > 50000000 ORDER BY s.sale_no LIMIT 1`)).rows[0];
    expect(sale).toBeTruthy();
    payments.push({ id: 'PAY-APPLY', status: 'paid', amount_kobo: 25_000_000, sale_ref: sale.sale_no, created_at: '2026-12-24T10:00:00Z', paid_at: '2026-12-24T10:05:00Z', receipt_ref: 'RCT-APPLY' } as any);
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    const before = (await c.get(FIN1, '/integrations/tripay/pulled?kind=payment&bucket=paid')).body.data.find((x: any) => x.external_id === 'PAY-APPLY');
    expect(before.in_triop).toBe(false);
    const r = (await c.post(ADMIN, '/integrations/tripay/apply-payments', {})).body;
    expect(r.applied).toBeGreaterThanOrEqual(1);
    expect((await c.db.system(`SELECT amount_kobo FROM client_payments WHERE external_ref = 'PAY-APPLY'`)).rows[0]).toMatchObject({ amount_kobo: 25000000 });
    expect(Number(((await c.db.system(`SELECT paid_kobo FROM sales WHERE id = $1`, [sale.id])).rows[0] as any).paid_kobo)).toBe(Number(sale.paid_kobo) + 25_000_000);
    expect((await c.get(FIN1, '/integrations/tripay/pulled?kind=payment&bucket=paid')).body.data.find((x: any) => x.external_id === 'PAY-APPLY').in_triop).toBe(true);
    const again = (await c.post(ADMIN, '/integrations/tripay/apply-payments', {})).body;
    expect((await c.db.system(`SELECT count(*)::int n FROM client_payments WHERE external_ref = 'PAY-APPLY'`)).rows[0]).toMatchObject({ n: 1 });   // not recorded twice
    expect(again.applied).toBe(0);
  });
});

describe('One Tri-Pay purchase over several plots', () => {
  it('shares Tri-Pay\'s purchase figures between its sales by price instead of showing the whole purchase on each', async () => {
    const c: Ctx = await boot();
    try {
      const sales: any[] = (await c.db.system(`SELECT id, sale_no FROM sales WHERE status = 'active' ORDER BY sale_no LIMIT 2`)).rows;
      await c.db.system(`UPDATE sales SET tripay_ref = 'EXT-SPLIT', plan_months = 3, price_kobo = 550000000 WHERE id = ANY($1::uuid[])`, [sales.map((s) => s.id)]);
      const co: any = (await c.db.system(`SELECT id FROM companies LIMIT 1`)).rows[0];
      await c.db.system(`INSERT INTO tripay_pulled (company_id, kind, external_id, status, bucket, amount_kobo, ref, raw) VALUES ($1, 'purchase', 'PUR-SPLIT', 'in_progress', 'in_progress', 1100000000, 'EXT-SPLIT', $2::jsonb)`,
        [co.id, JSON.stringify({ id: 'PUR-SPLIT', status: 'in_progress', total_kobo: 1100000000, paid_kobo: 440000001, balance_kobo: 659999999, external_ref: 'EXT-SPLIT' })]);
      const book = (await c.get('finance1@triconna.demo', '/finance/collections/book')).body.data.filter((r: any) => r.tripay?.purchase_id === 'PUR-SPLIT');
      expect(book).toHaveLength(2);
      expect(book.map((r: any) => r.tripay.total_kobo)).toEqual([550000000, 550000000]);
      expect(book.reduce((t: number, r: any) => t + r.tripay.paid_kobo, 0)).toBe(440000001);           // the parts add up to Tri-Pay's figure exactly
      expect(book.reduce((t: number, r: any) => t + r.tripay.balance_kobo, 0)).toBe(659999999);
    } finally { await c.app.close(); }
  });
});

describe('Payments Tri-Pay holds for review', () => {
  it('puts a payment with its proof under review into Finance\'s queue, once, without confirming it', async () => {
    const c: Ctx = await boot();
    try {
      const svc = c.app.get(TriPayPullService);
      const sale: any = (await c.db.system(`SELECT s.sale_no, s.company_id FROM sales s WHERE s.status = 'active' ORDER BY sale_no LIMIT 1`)).rows[0];
      await c.db.system(`INSERT INTO tripay_pulled (company_id, kind, external_id, status, bucket, amount_kobo, ref, raw) VALUES ($1, 'payment', 'PAY-REVIEW', 'pending_confirmation', 'awaiting', 100000, $2, $3::jsonb)`,
        [sale.company_id, sale.sale_no, JSON.stringify({ id: 'PAY-REVIEW', status: 'pending_confirmation', amount_kobo: 100000, sale_ref: sale.sale_no, created_at: '2026-12-28T16:41:00Z' })]);
      const n = await c.db.runInTenant(sale.company_id, undefined, () => svc.applyPendingPayments());
      expect(n).toBe(1);
      const row = (await c.db.system(`SELECT status, amount_kobo FROM client_payments WHERE external_ref = 'PAY-REVIEW'`)).rows[0];
      expect(row.status).toBe('pending'); expect(Number(row.amount_kobo)).toBe(100000);
      expect(await c.db.runInTenant(sale.company_id, undefined, () => svc.applyPendingPayments())).toBe(0);
    } finally { await c.app.close(); }
  });
});
