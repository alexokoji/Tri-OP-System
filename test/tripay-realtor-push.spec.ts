import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';
import { OutboxService } from '../src/platform/outbox/outbox.service';

const ADMIN = 'admin@triconna.demo', TARP = 'tarp.admin@triconna.demo';
const ITEMS = ['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'];
const KEY = 'tp_push_api_key_0123456789';
let n = 5100;
const phone = () => `0803${String(++n).padStart(7, '0')}`;

/** A realtor created in Tri-OP is told to Tri-Pay (realtor.registered); Tri-Pay answers with its own ID, or confirms later; then induction names the same person. */
describe('Realtors created in Tri-OP are sent to Tri-Pay', () => {
  let c: Ctx; let tp: http.Server; const got: any[] = []; let answer: (topic: string, payload: any) => { status: number; body?: any } = () => ({ status: 204 });

  beforeAll(async () => {
    tp = http.createServer((req, res) => {
      const chunks: Buffer[] = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.headers.authorization !== `Bearer ${KEY}`) { res.statusCode = 401; return res.end('{}'); }
        if (req.method === 'POST' && req.url === '/v1/events') {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); const a = answer(body.topic, body.payload);
          if (a.status < 300) got.push({ topic: body.topic, payload: body.payload, key: String(req.headers['idempotency-key']) });
          res.statusCode = a.status; return res.end(a.body ? JSON.stringify(a.body) : undefined);
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    await new Promise<void>((r) => tp.listen(0, '127.0.0.1', r));
    c = await boot();
    await c.put(ADMIN, '/integrations/tripay/settings', { base_url: `http://127.0.0.1:${(tp.address() as AddressInfo).port}`, api_key: KEY, generate_webhook_secret: true });
  });
  afterAll(async () => { await c.delete(ADMIN, '/integrations/tripay/settings'); await new Promise((r) => tp.close(r)); await c.app.close(); });
  const relay = () => c.app.get(OutboxService).relayOnce(200);
  const register = async (name: string, extra: object = {}) => (await c.post(TARP, '/realtors', { name, phone: phone(), email: `${name.split(' ')[0].toLowerCase()}@push.example`, ...extra })).body;
  const sent = (id: string) => got.filter((g) => g.topic === 'realtor.registered' && g.payload.realtor_ref === id);
  const finishOnboarding = async (id: string) => { for (const k of ITEMS) await c.post(TARP, `/realtors/${id}/checklist/${k}`, {}); };

  it('sends realtor.registered as soon as a realtor is created, and saves the ID Tri-Pay answers with', async () => {
    answer = (_t, p) => p.name === 'Ngozi Push' ? { status: 200, body: { tripay_realtor_ref: 'TP-PUSH-1' } } : { status: 204 };
    const r = await register('Ngozi Push');
    expect(r.stage).toBe('entry_registered');
    const queued = (await c.db.system(`SELECT topic, status FROM outbox WHERE idempotency_key = $1`, [`realtor.registered:${r.id}`])).rows[0] as any;
    expect(queued).toMatchObject({ topic: 'realtor.registered', status: 'pending' });
    await relay();
    const ev = sent(r.id)[0];
    expect(ev.key).toBe(`realtor.registered:${r.id}`);
    expect(ev.payload).toMatchObject({ realtor_ref: r.id, name: 'Ngozi Push', phone: expect.stringMatching(/^\+234/), email: 'ngozi@push.example', created_in: 'tri-op', source: expect.any(String) });
    expect(ev.payload).toHaveProperty('upline_ref'); expect(ev.payload).toHaveProperty('upline_referral_code');
    expect((await c.get(TARP, `/realtors/${r.id}`)).body.tripay_realtor_ref).toBe('TP-PUSH-1');
    // induction then names the same person
    await finishOnboarding(r.id);
    expect((await c.post(TARP, `/realtors/${r.id}/induct`)).status).toBeLessThan(300);
    await relay();
    expect(got.find((g) => g.topic === 'realtor.inducted' && g.payload.realtor_ref === r.id).payload.tripay_realtor_ref).toBe('TP-PUSH-1');
    // inducted in Tri-OP the moment Form C was approved, with a code made here; Tri-Pay was told the code
    const after = (await c.get(TARP, `/realtors/${r.id}`)).body;
    expect(after).toMatchObject({ stage: 'inducted', referral_code: expect.stringMatching(/^[A-Z]{2}\d{6}$/) });
    expect(got.find((g) => g.topic === 'realtor.inducted' && g.payload.realtor_ref === r.id).payload).toMatchObject({ referral_code: after.referral_code, created_in: 'tri-op', inducted: true });
    // Tri-Pay's associate account arrives later with the same code (or even a different one): the realtor stays inducted and keeps the code Tri-OP issued
    expect((await c.webhook('associate.created', { realtor_ref: r.id, tripay_realtor_ref: 'TP-PUSH-1', referral_code: 'OTHER-0001' })).status).toBe(200);
    expect((await c.get(TARP, `/realtors/${r.id}`)).body).toMatchObject({ stage: 'inducted', referral_code: after.referral_code, tripay_realtor_ref: 'TP-PUSH-1' });
  });

  it('when Tri-Pay confirms later with its own realtor.registered, the induction waits and then goes with the same ID', async () => {
    answer = () => ({ status: 204 });                                                   // received, no ID in the answer
    const r = await register('Chidi Later');
    await relay(); expect(sent(r.id)).toHaveLength(1);
    expect((await c.get(TARP, `/realtors/${r.id}`)).body.tripay_realtor_ref).toBeNull();
    await finishOnboarding(r.id); await c.post(TARP, `/realtors/${r.id}/induct`);
    await relay();
    const held = (await c.db.system(`SELECT status, attempts, last_error FROM outbox WHERE idempotency_key = $1`, [`realtor.inducted:${r.id}`])).rows[0] as any;
    expect(held).toMatchObject({ status: 'pending', attempts: 0 }); expect(held.last_error).toContain('Waiting for Tri-Pay');
    expect(got.some((g) => g.topic === 'realtor.inducted' && g.payload.realtor_ref === r.id)).toBe(false);
    // Tri-Pay now confirms: the same realtor, found by the Tri-OP ID we sent. No second realtor is made.
    const before = (await c.get(TARP, '/realtors?q=Chidi')).body.data.length;
    expect((await c.webhook('realtor.registered', { realtor_ref: r.id, tripay_realtor_ref: 'TP-PUSH-2', name: 'Chidi Later', phone: r.phone })).status).toBe(200);
    expect((await c.get(TARP, '/realtors?q=Chidi')).body.data).toHaveLength(before);
    expect((await c.get(TARP, `/realtors/${r.id}`)).body.tripay_realtor_ref).toBe('TP-PUSH-2');
    await c.db.system(`UPDATE outbox SET next_attempt_at = now() WHERE idempotency_key = $1`, [`realtor.inducted:${r.id}`]);
    await relay();
    expect(got.find((g) => g.topic === 'realtor.inducted' && g.payload.realtor_ref === r.id).payload.tripay_realtor_ref).toBe('TP-PUSH-2');
  });

  it('keeps retrying a registration Tri-Pay could not take, and does not send realtors that came from Tri-Pay back to it', async () => {
    answer = (t) => t === 'realtor.registered' ? { status: 503 } : { status: 204 };
    const r = await register('Bola Retry');
    await relay();
    const row = (await c.db.system(`SELECT status, attempts, last_error FROM outbox WHERE idempotency_key = $1`, [`realtor.registered:${r.id}`])).rows[0] as any;
    expect(row).toMatchObject({ status: 'pending', attempts: 1 }); expect(row.last_error).toContain('503');
    answer = () => ({ status: 204 });
    // a realtor who signed up in Tri-Pay is not sent back
    expect((await c.webhook('realtor.registered', { tripay_realtor_ref: 'TP-FROM-TP', name: 'Tari From Tripay', phone: phone() })).status).toBe(200);
    const mine = (await c.get(TARP, '/realtors?q=Tari%20From')).body.data[0];
    expect((await c.db.system(`SELECT count(*)::int AS n FROM outbox WHERE idempotency_key = $1`, [`realtor.registered:${mine.id}`])).rows[0]).toMatchObject({ n: 0 });
  });

  it('sends realtors that existed before the connection with one button, once', async () => {
    const old = (await c.db.system(`INSERT INTO realtors (company_id, name, phone, phone_norm, stage, source) SELECT company_id, 'Old Timer', $1, $2, 'onboarding', 'organic' FROM realtors LIMIT 1 RETURNING id`, ['08030000001', '+2348030000001'])).rows[0] as any;
    answer = () => ({ status: 204 });
    expect((await c.post(TARP, '/integrations/tripay/realtors/sync')).status).toBe(403);                       // administrators only
    const first = (await c.post(ADMIN, '/integrations/tripay/realtors/sync')).body;
    expect(first.queued).toBeGreaterThan(0);
    await relay(); expect(sent(old.id)).toHaveLength(1);
    expect((await c.post(ADMIN, '/integrations/tripay/realtors/sync')).body.queued).toBe(0);
  });
});
