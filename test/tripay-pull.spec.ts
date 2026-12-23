import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', FIN = 'finance1@triconna.demo';
const KEY = 'tp_pull_key_0123456789';

/** A stand-in for Tri-Pay's read API: /api/payments and /api/purchases answer, /api/transactions refuses the key, everything else is not there. */
describe('Reading from Tri-Pay\'s API', () => {
  let c: Ctx; let tp: http.Server; const calls: string[] = []; let auth = '';
  const payments = Array.from({ length: 130 }, (_, i) => ({ id: `PAY-${i + 1}`, status: i % 3 === 0 ? 'pending' : i % 3 === 1 ? 'paid' : 'failed', amount_kobo: 150_000_00, sale_ref: `SAL-2026-${String(i % 5 + 1).padStart(5, '0')}`, created_at: '2026-12-20T10:00:00Z' }));
  const purchases = [{ id: 'PUR-1', status: 'Awaiting Payment', total_kobo: 500_000_000, external_ref: 'EXT-1' }, { id: 'PUR-2', status: 'paid', total_kobo: 300_000_000, external_ref: 'EXT-2' }];

  beforeAll(async () => {
    tp = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x'); calls.push(req.method + ' ' + u.pathname + u.search); auth = String(req.headers.authorization ?? '');
      res.setHeader('content-type', 'application/json');
      if (u.pathname === '/api/payments') { const page = Number(u.searchParams.get('page') ?? 1), size = Number(u.searchParams.get('page_size') ?? 100); return res.end(JSON.stringify({ data: payments.slice((page - 1) * size, page * size), total: payments.length })); }
      if (u.pathname === '/api/purchases') return res.end(JSON.stringify(purchases));
      if (u.pathname === '/api/transactions') { res.statusCode = 403; return res.end(JSON.stringify({ message: 'This key may not read transactions' })); }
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
    expect(d.found.map((f: any) => f.path).sort()).toEqual(['/api/payments', '/api/purchases']);
    expect(d.found.find((f: any) => f.path === '/api/payments')).toMatchObject({ kind: 'list', fields: expect.arrayContaining(['id', 'status', 'amount_kobo']) });
    expect(d.refused).toEqual(['/api/transactions']);
    expect(d.not_available).toBeGreaterThan(30);
    expect(d.in_use).toEqual({ payments: '/api/payments', purchases: '/api/purchases' });
    expect(calls.every((x) => x.startsWith('GET '))).toBe(true);                         // read-only
    expect((await c.post(FIN, '/integrations/tripay/discover', {})).status).toBe(403);
  });

  it('pulls every page, keeps what it reads, sorts it into awaiting, paid and failed, and is safe to repeat', async () => {
    const r = (await c.post(ADMIN, '/integrations/tripay/pull', {})).body;
    expect(r.pulled).toEqual({ payments: 130, purchases: 2 }); expect(r.errors).toEqual([]);
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    const all = (await c.get(FIN, '/integrations/tripay/pulled')).body;
    expect(all.data).toHaveLength(132);
    const n = (kind: string, bucket: string) => all.counts.find((x: any) => x.kind === kind && x.bucket === bucket)?.n ?? 0;
    expect(n('payment', 'awaiting')).toBe(44); expect(n('payment', 'paid')).toBe(43); expect(n('payment', 'failed')).toBe(43);
    expect(n('purchase', 'awaiting')).toBe(1); expect(n('purchase', 'paid')).toBe(1);
    const awaiting = (await c.get(FIN, '/integrations/tripay/pulled?kind=purchase&bucket=awaiting')).body.data;
    expect(awaiting).toHaveLength(1); expect(awaiting[0]).toMatchObject({ external_id: 'PUR-1', ref: 'EXT-1', amount_kobo: 500000000, status: 'Awaiting Payment' });
    expect(all.last_pull).toMatchObject({ payments: 130, purchases: 2 });
  });

  it('shows a purchase that Tri-OP already knows by its sale number', async () => {
    const sale: any = (await c.db.system(`SELECT sale_no FROM sales LIMIT 1`)).rows[0];
    if (!sale) return;
    payments.push({ id: 'PAY-X', status: 'pending', amount_kobo: 1_000_00, sale_ref: sale.sale_no, created_at: '2026-12-21T10:00:00Z' });
    await c.post(ADMIN, '/integrations/tripay/pull', {});
    const row = (await c.get(FIN, `/integrations/tripay/pulled?kind=payment&bucket=awaiting`)).body.data.find((x: any) => x.external_id === 'PAY-X');
    expect(row.sale_no).toBe(sale.sale_no);
  });
});
