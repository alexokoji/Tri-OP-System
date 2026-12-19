import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', TARP = 'tarp.admin@triconna.demo';
const ITEMS = ['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'];

describe('The Tri-Pay connection and realtors who sign up in Tri-Pay', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('keeps the connection in Tri-OP: addresses shown, keys stored and never sent back, a new webhook secret shown once and then used', async () => {
    const before = await c.get(ADMIN, '/integrations/tripay/settings');
    expect(before.status).toBe(200); expect(before.body.webhook_url).toMatch(/\/integrations\/tripay\/webhooks$/); expect(before.body.has_api_key).toBe(false);
    expect((await c.put(ADMIN, '/integrations/tripay/settings', { referral_url: 'not a url' })).status).toBe(400);
    const saved = await c.put(ADMIN, '/integrations/tripay/settings', { referral_url: 'https://pay.example.test/referral/check', checkout_url: 'https://pay.example.test/checkout', api_key: 'tp_live_key_123456', generate_webhook_secret: true });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ referral_url: 'https://pay.example.test/referral/check', checkout_url: 'https://pay.example.test/checkout', has_api_key: true, has_webhook_secret: true });
    expect(saved.body.new_webhook_secret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(saved.body)).not.toContain('tp_live_key_123456');
    const again = await c.get(ADMIN, '/integrations/tripay/settings');
    expect(again.body.new_webhook_secret).toBeUndefined(); expect(again.body.has_api_key).toBe(true);
    // events signed with the new secret are accepted (the helper signs with whatever secret is in use)
    expect((await c.webhook('plan.template.removed', { estate_ref: 'none' })).status).not.toBe(401);
    // back to the server's own settings
    const cleared = await c.delete(ADMIN, '/integrations/tripay/settings');
    expect(cleared.body).toMatchObject({ referral_url: '', has_api_key: false });
    // only people who manage settings may see it
    expect((await c.get(TARP, '/integrations/tripay/settings')).status).toBe(403);
  });

  it('records a realtor who signed up in Tri-Pay for onboarding here, and does not let them earn until Form C is approved', async () => {
    const ev = { tripay_realtor_ref: 'TP-NEW-1', name: 'Ada From TriPay', phone: '09051230001', email: 'ada.tripay@mail.example', referral_code: 'ADATP01' };
    expect((await c.webhook('realtor.registered', ev)).status).toBe(200);
    const list = (await c.get(TARP, '/realtors?q=Ada%20From')).body;
    const r = (list.data ?? list).find((x: any) => x.name === 'Ada From TriPay');
    expect(r).toMatchObject({ stage: 'entry_registered', tripay_realtor_ref: 'TP-NEW-1' });
    // the same sign-up twice is one realtor
    await c.webhook('realtor.registered', ev, 'evt-again');
    expect(((await c.get(TARP, '/realtors?q=Ada%20From')).body.data ?? []).filter((x: any) => x.name === 'Ada From TriPay')).toHaveLength(1);
    // not an Associate yet: the code is not valid on a client form
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test-referral', { code: 'ADATP01' })).body).toMatchObject({ valid: false });
    // Tri-Pay making the account early does not skip onboarding
    await c.webhook('associate.created', { tripay_realtor_ref: 'TP-NEW-1', referral_code: 'ADATP01' });
    expect((await c.get(TARP, `/realtors/${r.id}`)).body.stage).toBe('entry_registered');
    // Tri-OP onboarding, then Form C: now Tri-Pay is told, with its own reference for them
    for (const k of ITEMS) await c.post(TARP, `/realtors/${r.id}/checklist/${k}`, {});
    expect((await c.post(TARP, `/realtors/${r.id}/induct`)).status).toBeLessThan(300);
    const sent = (await c.db.system(`SELECT payload FROM outbox WHERE topic = 'realtor.inducted' ORDER BY id DESC LIMIT 1`)).rows[0].payload;
    expect(sent).toMatchObject({ realtor_ref: r.id, tripay_realtor_ref: 'TP-NEW-1' });
    await c.webhook('associate.created', { tripay_realtor_ref: 'TP-NEW-1', referral_code: 'ADATP01' });
    expect((await c.get(TARP, `/realtors/${r.id}`)).body.stage).toBe('inducted');
    expect((await c.post(ADMIN, '/integrations/tripay/settings/test-referral', { code: 'ADATP01' })).body).toMatchObject({ valid: true });
  });

  it('records an unknown realtor sent as associate.created for onboarding too', async () => {
    expect((await c.webhook('associate.created', { tripay_realtor_ref: 'TP-NEW-2', referral_code: 'BOLATP02', name: 'Bola Two', phone: '09051230002' })).status).toBe(200);
    const bola = ((await c.get(TARP, '/realtors?q=Bola%20Two')).body.data ?? []).find((x: any) => x.name === 'Bola Two');
    expect(bola).toMatchObject({ stage: 'entry_registered' });
  });
});
