import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';
import { OutboxService } from '../src/platform/outbox/outbox.service';

const ADMIN = 'admin@triconna.demo', TARP = 'tarp.admin@triconna.demo';
const ITEMS = ['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'];
const KEY = 'tp_e2e_api_key_0123456789';

/**
 * Plays Tri-Pay exactly as its developer described it: Bearer API key on every call, the referral check at /api/realtor-referral,
 * POST /v1/events with idempotency-key, x-triop-timestamp (within 5 minutes) and a hex HMAC-SHA256 of "<timestamp>.<raw body>", answers 204 / 400 / 401 / 409.
 */
describe('Tri-Pay end to end, against a stand-in that follows the developer\'s document', () => {
  let c: Ctx; let tp: http.Server; let secret = ''; const got: any[] = []; const referral: string[] = []; const refusals: string[] = [];
  let knownRealtor = '';

  beforeAll(async () => {
    tp = http.createServer((req, res) => {
      const chunks: Buffer[] = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8'); const url = new URL(req.url!, 'http://x'); res.setHeader('content-type', 'application/json');
        if (req.headers.authorization !== `Bearer ${KEY}`) { res.statusCode = 401; return res.end('{"is-valid":false}'); }
        if (req.method === 'GET' && url.pathname === '/api/realtor-referral') { referral.push(url.searchParams.get('realtor-ref-code') ?? ''); return res.end(JSON.stringify({ 'is-valid': url.searchParams.get('realtor-ref-code') === 'HVKN-SHE5' })); }
        if (req.method === 'POST' && url.pathname === '/v1/events') {
          const ts = String(req.headers['x-triop-timestamp'] ?? ''), sig = String(req.headers['x-triop-signature'] ?? ''), key = String(req.headers['idempotency-key'] ?? '');
          const want = createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
          if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300 || sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) { refusals.push('signature'); res.statusCode = 401; return res.end('{}'); }
          let body: any; try { body = JSON.parse(raw); } catch { res.statusCode = 400; return res.end('{}'); }
          if (!body.topic || !body.payload || !key) { res.statusCode = 400; return res.end('{}'); }
          if (body.topic === 'realtor.inducted') { if (body.payload.tripay_realtor_ref !== knownRealtor) { res.statusCode = body.payload.tripay_realtor_ref == null ? 409 : 400; return res.end('{}'); } }
          got.push({ topic: body.topic, key, payload: body.payload, auth: req.headers.authorization }); res.statusCode = 204; return res.end();
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    await new Promise<void>((r) => tp.listen(0, '127.0.0.1', r));
    c = await boot();
  });
  afterAll(async () => { await c.delete(ADMIN, '/integrations/tripay/settings'); await new Promise((r) => tp.close(r)); await c.app.close(); });
  const relay = () => c.app.get(OutboxService).relayOnce(200);
  const base = () => `http://127.0.0.1:${(tp.address() as AddressInfo).port}`;

  it('is connected from one address, a key and a secret, and the connection test goes green', async () => {
    const saved = await c.put(ADMIN, '/integrations/tripay/settings', { base_url: base(), api_key: KEY, generate_webhook_secret: true });
    expect(saved.status).toBe(200); secret = saved.body.new_webhook_secret;
    expect(saved.body).toMatchObject({ referral_url: `${base()}/api/realtor-referral`, checkout_url: `${base()}/checkout` });
    const t = (await c.post(ADMIN, '/integrations/tripay/settings/test')).body;
    expect(t).toMatchObject({ address: true, has_api_key: true, referral: { ok: true } });
    // a wrong key is refused by Tri-Pay and Tri-OP says so in plain words
    await c.put(ADMIN, '/integrations/tripay/settings', { api_key: 'not-the-key-0000000000' });
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test')).body.referral.message).toContain('refused the API key');
    await c.put(ADMIN, '/integrations/tripay/settings', { api_key: KEY });
  });

  it('checks a referral code with Tri-Pay: valid, invalid, and a service problem is not an invalid code', async () => {
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test-referral', { code: 'HVKN-SHE5' })).body).toMatchObject({ valid: true, checked_with: 'tri-pay' });
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test-referral', { code: 'NOPE-CODE' })).body).toMatchObject({ valid: false, checked_with: 'tri-pay' });
    expect(referral).toEqual(expect.arrayContaining(['HVKN-SHE5', 'NOPE-CODE']));
  });

  it('takes Tri-Pay\'s events as documented, and refuses a bad signature, an old timestamp and a missing company code', async () => {
    const ev = { event_id: '0d88c294-c998-43f6-bce3-50cda04dfb89', type: 'realtor.registered', company_code: 'TRC', data: { tripay_realtor_ref: 'TP-E2E-1', name: 'Ngozi E2E', phone: '+2348012340001', email: 'ngozi.e2e@mail.example', referral_code: 'HVKN-SHE5' } };
    const raw = JSON.stringify(ev), ts = String(Math.floor(Date.now() / 1000));
    const sign = (t: string, b: string, s = secret) => createHmac('sha256', s).update(`${t}.${b}`).digest('hex');
    const post = (h: Record<string, string>, b = raw) => c.http.post('/integrations/tripay/webhooks').set('content-type', 'application/json').set(h).send(b);
    expect((await post({ 'x-tripay-timestamp': ts, 'x-tripay-signature': sign(ts, raw, 'wrong-secret-wrong-secret') })).status).toBe(401);
    const old = String(Math.floor(Date.now() / 1000) - 600); expect((await post({ 'x-tripay-timestamp': old, 'x-tripay-signature': sign(old, raw) })).status).toBe(401);
    expect((await post({ 'x-tripay-timestamp': ts })).status).toBe(401);
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test')).body.inbound.last_rejected.reason).toContain('without the x-tripay');   // the console says why events were turned away
    const ok = await post({ 'x-tripay-timestamp': ts, 'x-tripay-signature': sign(ts, raw) });
    expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ status: 'processed', type: 'realtor.registered' });
    expect((await post({ 'x-tripay-timestamp': ts, 'x-tripay-signature': sign(ts, raw) })).body.status).toBe('duplicate');                       // a retry of the same event_id
    const noCo = JSON.stringify({ ...ev, event_id: 'e2e-no-company', company_code: undefined }); expect((await post({ 'x-tripay-timestamp': ts, 'x-tripay-signature': sign(ts, noCo) }, noCo)).status).toBe(400);
  });

  it('inducts the realtor Tri-Pay registered, sends realtor.inducted with the same reference, and takes associate.created and the stage change back', async () => {
    const r = ((await c.get(TARP, '/realtors?q=Ngozi%20E2E')).body.data ?? [])[0];
    expect(r).toMatchObject({ stage: 'entry_registered', tripay_realtor_ref: 'TP-E2E-1' });
    for (const k of ITEMS) await c.post(TARP, `/realtors/${r.id}/checklist/${k}`, {});
    expect((await c.post(TARP, `/realtors/${r.id}/induct`)).status).toBeLessThan(300);
    knownRealtor = 'TP-E2E-1';
    const res = await relay(); expect(res.sent).toBeGreaterThan(0);
    const ind = got.find((g) => g.topic === 'realtor.inducted' && g.payload.realtor_ref === r.id);
    expect(ind).toBeDefined();
    expect(ind.auth).toBe(`Bearer ${KEY}`); expect(ind.key).toBe(`realtor.inducted:${r.id}`);
    expect(ind.payload).toMatchObject({ tripay_realtor_ref: 'TP-E2E-1', name: 'Ngozi E2E', phone: '+2348012340001', email: 'ngozi.e2e@mail.example', source: expect.any(String) });
    expect(ind.payload).toHaveProperty('upline_ref'); expect(ind.payload).toHaveProperty('upline_referral_code');
    expect(refusals).toEqual([]);                                                                                                                 // every request carried a valid signature and time
    expect((await c.webhook('associate.created', { tripay_realtor_ref: 'TP-E2E-1', referral_code: 'HVKN-SHE5' })).status).toBe(200);
    expect((await c.get(TARP, `/realtors/${r.id}`)).body.stage).toBe('inducted');
    expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: 'TP-E2E-1', stage: 'inducted', level: 2 })).status).toBe(200);
    expect((await c.get(TARP, `/realtors/${r.id}`)).body).toMatchObject({ stage: 'inducted' });
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test-referral', { code: 'HVKN-SHE5' })).body).toMatchObject({ valid: true });
  });

  it('holds an induction until Tri-Pay has confirmed the realtor, and says so plainly instead of sending it to be refused', async () => {
    const r = (await c.db.system(`SELECT id FROM realtors WHERE tripay_realtor_ref IS NULL AND induction_requested_at IS NULL LIMIT 1`)).rows[0] as any;
    expect(r).toBeDefined();
    await c.db.system(`UPDATE realtors SET stage = 'ready_for_induction' WHERE id = $1`, [r.id]);
    await c.post(TARP, `/realtors/${r.id}/induct`);
    await relay();
    const row = (await c.db.system(`SELECT status, attempts, last_error FROM outbox WHERE idempotency_key = $1`, [`realtor.inducted:${r.id}`])).rows[0] as any;
    expect(row.status).toBe('pending'); expect(row.attempts).toBe(0); expect(row.last_error).toContain('Waiting for Tri-Pay to confirm');
    expect(got.some((g) => g.topic === 'realtor.inducted' && g.payload.realtor_ref === r.id)).toBe(false);
  });

  it('delivers every other waiting event with a valid signature, time, key and idempotency key', async () => {
    await relay();
    expect(refusals).toEqual([]);
    expect(got.every((g) => g.auth === `Bearer ${KEY}` && g.key)).toBe(true);
  });
});
