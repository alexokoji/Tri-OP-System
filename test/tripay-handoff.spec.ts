import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', PM = 'property@triconna.demo';
const future = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** What Tri-Pay's side of the hand-off needs from Tri-OP: the submitted form by its id, the checkout link, and a referral code that is checked before the form is saved. */
describe('The Tri-Pay checkout hand-off', () => {
  let c: Ctx; let siteKey: string, payKey: string, readKey: string; let estate: any, plots: any[]; let tp: http.Server; const asked: string[] = [];
  const realEnv = { ref: process.env.TRIPAY_REFERRAL_URL, chk: process.env.TRIPAY_CHECKOUT_URL };

  beforeAll(async () => {
    // a stand-in for Tri-Pay's referral check: ZZTP1 is valid there, LOCAL1 is not (even though Tri-OP's own list has it)
    tp = http.createServer((req, res) => {
      const code = new URL(req.url!, 'http://x').searchParams.get('realtor-ref-code') ?? ''; asked.push(code);
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ 'is-valid': code === 'ZZTP1' }));
    });
    await new Promise<void>((r) => tp.listen(0, '127.0.0.1', r));
    c = await boot();
    siteKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Triconna.com', scopes: ['inspections:write', 'clients:write', 'inventory:read'] })).body.key;
    payKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
    readKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Reader', scopes: ['inventory:read'] })).body.key;
    const all = (await c.get(PM, '/estates')).body.data; estate = all[0];
    plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
    const r = (await c.db.system(`SELECT id FROM realtors LIMIT 2`)).rows;
    await c.db.system(`UPDATE realtors SET referral_code = 'LOCAL1', stage = 'inducted' WHERE id = $1`, [r[0].id]);
    await c.db.system(`UPDATE realtors SET referral_code = 'LOCAL2', stage = 'inducted' WHERE id = $1`, [r[1].id]);
    process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
  });
  afterAll(async () => {
    realEnv.ref === undefined ? delete process.env.TRIPAY_REFERRAL_URL : (process.env.TRIPAY_REFERRAL_URL = realEnv.ref);
    realEnv.chk === undefined ? delete process.env.TRIPAY_CHECKOUT_URL : (process.env.TRIPAY_CHECKOUT_URL = realEnv.chk);
    await new Promise((r) => tp.close(r)); await c.app.close();
  });
  const call = (method: 'get' | 'post', key: string, path: string, body?: object) => { const r = (c.http as any)[method]('/api/v1' + path).set('authorization', `Bearer ${key}`); return body ? r.send(body) : r; };

  it('answers "is-valid" for a referral code, from Tri-OP\'s own list when Tri-Pay is not connected', async () => {
    delete process.env.TRIPAY_REFERRAL_URL;
    const ok = await call('get', siteKey, '/referral-codes/local1');
    expect(ok.status).toBe(200); expect(ok.body['is-valid']).toBe(true); expect(ok.body.data).toMatchObject({ code: 'LOCAL1', valid: true });
    expect((await call('get', siteKey, '/referral-codes/NOPE99')).body['is-valid']).toBe(false);
    expect((await call('get', readKey, '/referral-codes/LOCAL1')).status).toBe(403);
    expect((await c.http.get('/api/v1/referral-codes/LOCAL1')).status).toBe(401);
  });

  it('asks Tri-Pay when it is connected, and Tri-Pay has the last word', async () => {
    process.env.TRIPAY_REFERRAL_URL = `http://127.0.0.1:${(tp.address() as AddressInfo).port}/realtors/check`;
    expect((await call('get', siteKey, '/referral-codes/ZZTP1')).body['is-valid']).toBe(true);        // only Tri-Pay knows it
    expect((await call('get', siteKey, '/referral-codes/LOCAL1')).body['is-valid']).toBe(false);      // Tri-OP has it, Tri-Pay says no
    expect(asked).toEqual(['ZZTP1', 'LOCAL1']);
  });

  it('falls back to Tri-OP\'s own list when Tri-Pay cannot be reached', async () => {
    process.env.TRIPAY_REFERRAL_URL = 'http://127.0.0.1:9/never';
    expect((await call('get', siteKey, '/referral-codes/LOCAL2')).body['is-valid']).toBe(true);
    expect((await call('get', siteKey, '/referral-codes/NOPE99')).body['is-valid']).toBe(false);
  });

  let sub: { inspection_id: string; subscription_id: string; inspection_code: string }; let clientId: string;
  it('does not save the subscription form when the referral code is not valid, and saves it when it is', async () => {
    delete process.env.TRIPAY_REFERRAL_URL;
    const ins = await call('post', siteKey, '/inspections', { name: 'Tolu Subscriber', phone: '08066001122', email: 'tolu.sub@mail.example', estate_code: estate.code, plot_ids: [plots[0].id, plots[1].id], preferred_date: future(5), mode: 'physical' });
    expect(ins.status).toBe(201); sub = ins.body.data;
    expect(sub.subscription_id).toBe(sub.inspection_id);
    expect(ins.body.data.checkout_url).toBe(`https://tripay.example/checkout?id=${sub.inspection_id}`);
    const form = { name: 'Tolu Subscriber', phone: '08066001122', email: 'tolu.sub@mail.example', address: '5 Admiralty Way, Lekki', gender: 'female', date_of_birth: '1990-04-02', occupation: 'Engineer', next_of_kin: { name: 'Kemi Subscriber', phone: '08077001122', relationship: 'Sibling' }, signature_name: 'Tolu Subscriber', terms_accepted: true, inspection_code: sub.inspection_code };
    const bad = await call('post', siteKey, '/clients', { ...form, referral_code: 'NOPE99' });
    expect(bad.status).toBe(400); expect(bad.body).toMatchObject({ field: 'referral_code', 'is-valid': false }); expect(JSON.stringify(bad.body)).toContain('not valid');
    expect((await c.db.system(`SELECT count(*)::int AS n FROM clients WHERE phone_norm = '+2348066001122'`)).rows[0].n).toBe(0);       // nothing was saved
    const ok = await call('post', siteKey, '/clients', { ...form, referral_code: ' local1 ' });
    expect(ok.status).toBe(201); clientId = ok.body.data.id;
    expect(ok.body.data).toMatchObject({ subscription_id: sub.inspection_id, checkout_url: `https://tripay.example/checkout?id=${sub.inspection_id}` });
    // a form with no referral code is fine
    expect((await call('post', siteKey, '/clients', { ...form, name: 'Tolu Subscriber' })).status).toBe(201);
  });

  it('returns the whole submitted form by its id, for the checkout page to fill in the customer and purchase', async () => {
    const r = await call('get', payKey, `/subscriptions/${sub.subscription_id}`);
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d).toMatchObject({ subscription_id: sub.subscription_id, code: sub.inspection_code, checkout_url: `https://tripay.example/checkout?id=${sub.subscription_id}` });
    expect(d.person).toMatchObject({ type: 'client', id: clientId, name: 'Tolu Subscriber', email: 'tolu.sub@mail.example', address: '5 Admiralty Way, Lekki' });
    expect(d.person.profile).toMatchObject({ gender: 'female', date_of_birth: '1990-04-02', occupation: 'Engineer' });
    expect(d.person.profile.next_of_kin).toMatchObject({ name: 'Kemi Subscriber' });
    expect(d.referral).toMatchObject({ code: 'LOCAL1' });
    expect(d.form).toMatchObject({ terms_accepted: true, signature_name: 'Tolu Subscriber' });
    expect(d.estate).toMatchObject({ code: estate.code }); expect(d.chosen_plots.map((p: any) => p.id).sort()).toEqual([plots[0].id, plots[1].id].sort());
    expect(d.chosen_plots[0]).toMatchObject({ price_kobo: expect.any(Number), size_sqm: expect.any(Number), status: 'available' });
    expect(JSON.stringify(d)).not.toMatch(/nin_enc|id_number_enc/);
    expect(d).toHaveProperty('can_proceed_to_payment');
  });

  it('is closed to anyone without the right key, and does not confirm ids it does not hold', async () => {
    expect((await call('get', siteKey, `/subscriptions/${sub.subscription_id}`)).status).toBe(403);       // the website key cannot read other people's forms
    expect((await c.http.get(`/api/v1/subscriptions/${sub.subscription_id}`)).status).toBe(401);
    expect((await call('get', payKey, '/subscriptions/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await call('get', payKey, '/subscriptions/not-a-uuid')).status).toBe(400);
  });
});
