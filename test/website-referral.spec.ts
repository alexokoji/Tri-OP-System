import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', TARP = 'tarp.admin@triconna.demo';
const ITEMS = ['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'];

/** A realtor who signs up in Tri-Pay, is inducted here, and whose code the website then checks: every way the website can ask, and what comes back. */
describe('Referral codes on the website, from sign-up in Tri-Pay to the code working on the form', () => {
  let c: Ctx; let siteKey = '', noScopeKey = ''; let tp: http.Server; let tpSays: 'true' | 'false' | 'down' = 'true'; const asked: string[] = [];
  const saved = process.env.TRIPAY_REFERRAL_URL;
  const get = (code: string, key = siteKey, via: 'bearer' | 'x-api-key' = 'bearer') => { const r = c.http.get('/api/v1/referral-codes/' + code); return key ? (via === 'bearer' ? r.set('authorization', `Bearer ${key}`) : r.set('x-api-key', key)) : r; };

  beforeAll(async () => {
    tp = http.createServer((req, res) => { asked.push(new URL(req.url!, 'http://x').searchParams.get('realtor-ref-code') ?? ''); res.setHeader('content-type', 'application/json');
      if (tpSays === 'down') { res.statusCode = 503; return res.end('{"is-valid":false}'); } res.end(JSON.stringify({ 'is-valid': tpSays === 'true' })); });
    await new Promise<void>((r) => tp.listen(0, '127.0.0.1', r));
    c = await boot();
    siteKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Triconna.com', scopes: ['inspections:write', 'clients:write', 'inventory:read'] })).body.key;
    noScopeKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Website without clients scope', scopes: ['inspections:write', 'inventory:read'] })).body.key;
  });
  afterAll(async () => { saved === undefined ? delete process.env.TRIPAY_REFERRAL_URL : (process.env.TRIPAY_REFERRAL_URL = saved); await new Promise((r) => tp.close(r)); await c.app.close(); });

  it('a realtor signs up in Tri-Pay, is inducted in Tri-OP and activated by Tri-Pay: the code is not valid before that, and valid after', async () => {
    await c.webhook('realtor.registered', { tripay_realtor_ref: 'TP-WEB-1', name: 'Hauwa Web', phone: '09052220001', email: 'hauwa.web@mail.example', referral_code: 'HVKN-SHE5' });
    expect((await get('HVKN-SHE5')).body['is-valid']).toBe(false);                                                        // registered, not yet an Associate
    const r = ((await c.get(TARP, '/realtors?q=Hauwa%20Web')).body.data ?? [])[0];
    for (const k of ITEMS) await c.post(TARP, `/realtors/${r.id}/checklist/${k}`, {});
    await c.post(TARP, `/realtors/${r.id}/induct`);
    expect((await get('HVKN-SHE5')).body['is-valid']).toBe(false);                                                        // waiting for Tri-Pay to activate the code
    await c.webhook('associate.created', { tripay_realtor_ref: 'TP-WEB-1', referral_code: 'HVKN-SHE5' });
    const ok = await get('HVKN-SHE5');
    expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ 'is-valid': true, data: { code: 'HVKN-SHE5', valid: true } });
  });

  it('works however the website sends the code and the key', async () => {
    for (const code of ['hvkn-she5', 'Hvkn-She5', '%20HVKN-SHE5%20']) expect((await get(code)).body['is-valid']).toBe(true);
    expect((await get('HVKN-SHE5', siteKey, 'x-api-key')).body['is-valid']).toBe(true);
    expect((await get('NOT-A-CODE')).body['is-valid']).toBe(false);
    expect((await get('HVKN-SHE5', '')).status).toBe(401);                                                                // no key
    expect((await get('HVKN-SHE5', 'wrong-key-123456')).status).toBe(401);
    const noScope = await get('HVKN-SHE5', noScopeKey); expect(noScope.status).toBe(403); expect(JSON.stringify(noScope.body)).toContain('clients:write');   // the key needs this scope
  });

  it('can be called from the website\'s own pages (browser preflight from another address is allowed)', async () => {
    const pre = await c.http.options('/api/v1/referral-codes/HVKN-SHE5').set('origin', 'https://triconna.com').set('access-control-request-method', 'GET').set('access-control-request-headers', 'authorization');
    expect(pre.status).toBeLessThan(300); expect(pre.headers['access-control-allow-origin']).toBeTruthy(); expect(String(pre.headers['access-control-allow-headers'] ?? '').toLowerCase()).toContain('authorization');
    const real = await get('HVKN-SHE5').set('origin', 'https://triconna.com'); expect(real.headers['access-control-allow-origin']).toBeTruthy();
  });

  it('asks Tri-Pay when connected: Tri-Pay\'s yes and no both count, and when Tri-Pay is down Tri-OP\'s own list answers', async () => {
    process.env.TRIPAY_REFERRAL_URL = `http://127.0.0.1:${(tp.address() as AddressInfo).port}/api/realtor-referral`;
    tpSays = 'true'; expect((await get('hvkn-she5')).body['is-valid']).toBe(true); expect(asked).toContain('HVKN-SHE5');   // upper-cased before it is sent to Tri-Pay
    tpSays = 'false'; expect((await get('HVKN-SHE5')).body['is-valid']).toBe(false);
    tpSays = 'down'; expect((await get('HVKN-SHE5')).body['is-valid']).toBe(true);
    delete process.env.TRIPAY_REFERRAL_URL;
  });
});
