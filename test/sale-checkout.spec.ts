import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', PM = 'property@triconna.demo';

/** Lead -> subscription form -> plots chosen -> Tri-Pay checkout (plan chosen there) -> Tri-Pay saves the sale here -> lead won. */
describe('Sending a sale to Tri-Pay for the payment plan', () => {
  let c: Ctx; let payKey: string; let estate: any, plots: any[]; const real = process.env.TRIPAY_CHECKOUT_URL;
  const pay = (method: 'get' | 'post', path: string, body?: object) => { const r = (c.http as any)[method]('/api/v1' + path).set('authorization', `Bearer ${payKey}`); return body ? r.send(body) : r; };

  beforeAll(async () => {
    c = await boot();
    payKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
    estate = (await c.get(PM, '/estates')).body.data[0];
    plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
  });
  afterAll(async () => { real === undefined ? delete process.env.TRIPAY_CHECKOUT_URL : (process.env.TRIPAY_CHECKOUT_URL = real); await c.app.close(); });

  it('changes nothing and says so when Tri-Pay checkout is not set up', async () => {
    delete process.env.TRIPAY_CHECKOUT_URL;
    const lead = (await c.post(ADMIN, '/leads', { name: 'No Checkout', phone: '08055550001' })).body;
    const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
    expect(r.status).toBe(201); expect(r.body).toEqual({ connected: false });
    expect((await c.db.system(`SELECT status FROM plots WHERE id = $1`, [plots[0].id])).rows[0]).toMatchObject({ status: 'available' });
  });

  it('leaves the plots available, returns the Tri-Pay link, and Tri-Pay\'s purchase makes the sale and wins the lead', async () => {
    process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    const lead = (await c.post(ADMIN, '/leads', { name: 'Checkout Buyer', phone: '08055550002' })).body;
    const [p1, p2] = plots.slice(0, 2);
    const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [p1.id, p2.id] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ connected: true, plots: 2 });
    expect(r.body.checkout_url).toBe(`https://tripay.example/checkout?id=${r.body.subscription_id}`);
    expect((await c.db.system(`SELECT count(*)::int n FROM plots WHERE id = ANY($1::uuid[]) AND status = 'available'`, [[p1.id, p2.id]])).rows[0]).toMatchObject({ n: 2 });   // untouched, exactly like a website form
    expect((await c.db.system(`SELECT count(*)::int n FROM sales WHERE lead_id = $1`, [lead.id])).rows[0]).toMatchObject({ n: 0 });   // no sale until Tri-Pay saves it

    // pressing the button again re-uses the same subscription
    const again = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [p2.id, p1.id] });
    expect(again.body.subscription_id).toBe(r.body.subscription_id);

    // what Tri-Pay's checkout reads
    const sub = await pay('get', `/subscriptions/${r.body.subscription_id}`);
    expect(sub.status).toBe(200);
    expect(sub.body.data).toMatchObject({ can_proceed_to_payment: true, client_id: r.body.client_id });
    expect(sub.body.data.chosen_plots.every((p: any) => p.status === 'available')).toBe(true);
    expect(sub.body.data.chosen_plots.map((p: any) => p.id).sort()).toEqual([p1.id, p2.id].sort());

    // Tri-Pay saves the sale after the plan is chosen
    const buy = await pay('post', '/purchases', { inspection_code: r.body.inspection_code, plots: [{ plot_id: p1.id }, { plot_id: p2.id }], external_ref: 'TP-PUR-77' });
    expect(buy.status).toBe(201);
    expect(buy.body.data.sales).toHaveLength(2);
    expect((await c.db.system(`SELECT stage_key, client_id FROM leads WHERE id = $1`, [lead.id])).rows[0]).toMatchObject({ stage_key: 'won', client_id: r.body.client_id });
    expect((await c.db.system(`SELECT count(*)::int n FROM sales WHERE client_id = $1 AND tripay_ref = 'TP-PUR-77'`, [r.body.client_id])).rows[0]).toMatchObject({ n: 2 });
    expect((await c.db.system(`SELECT status FROM plots WHERE id = $1`, [p1.id])).rows[0]).toMatchObject({ status: 'allocated' });
  });

  it('lets go of the buyer\'s own hold so the checkout sees the plot as available, and the purchase still works', async () => {
    process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    const lead = (await c.post(ADMIN, '/leads', { name: 'Held Buyer', phone: '08055550020' })).body; const p = plots[7];
    expect((await c.post(ADMIN, `/plots/${p.id}/reserve`, { lead_id: lead.id })).status).toBe(201);
    const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [p.id] });
    expect(r.status).toBe(201);
    expect((await c.db.system(`SELECT status FROM plots WHERE id = $1`, [p.id])).rows[0]).toMatchObject({ status: 'available' });
    expect((await pay('post', '/purchases', { inspection_code: r.body.inspection_code, plots: [{ plot_id: p.id }] })).status).toBe(201);
  });

  it('refuses plots that are held for someone else', async () => {
    process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    const a = (await c.post(ADMIN, '/leads', { name: 'First Holder', phone: '08055550003' })).body;
    const b = (await c.post(ADMIN, '/leads', { name: 'Second Holder', phone: '08055550004' })).body;
    const p = plots[5];
    expect((await c.post(ADMIN, `/plots/${p.id}/reserve`, { lead_id: a.id })).status).toBe(201);
    const clash = await c.post(ADMIN, '/sales/checkout', { lead_id: b.id, estate_id: estate.id, plot_ids: [p.id] });
    expect(clash.status).toBe(409); expect(JSON.stringify(clash.body)).toContain('reserved for someone else');
  });
});

describe('Sending a sale to Tri-Pay: incomplete plots', () => {
  it('names the plot that has no price instead of sending Tri-Pay something it cannot price', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plot = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data[3];
      await c.db.system(`UPDATE plots SET price_kobo = 0 WHERE id = $1`, [plot.id]);
      const lead = (await c.post(ADMIN, '/leads', { name: 'No Price', phone: '08055550011' })).body;
      const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plot.id] });
      expect(r.status).toBe(422); expect(JSON.stringify(r.body)).toContain(`plot ${plot.plot_number} (no price)`);
      expect((await c.db.system(`SELECT status FROM plots WHERE id = $1`, [plot.id])).rows[0]).toMatchObject({ status: 'available' });
    } finally { await c.app.close(); }
  });
});

describe('Sending a sale to Tri-Pay: the referral', () => {
  it('puts the chosen realtor on the form the way Tri-Pay reads it, and refuses one Tri-Pay does not know', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const rs = (await c.db.system(`SELECT id FROM realtors LIMIT 2`)).rows as any[];
      await c.db.system(`UPDATE realtors SET referral_code = 'REFTP1', stage = 'inducted', tripay_realtor_ref = 'TP-REF-1' WHERE id = $1`, [rs[0].id]);
      await c.db.system(`UPDATE realtors SET referral_code = 'REFNO2', stage = 'inducted', tripay_realtor_ref = NULL WHERE id = $1`, [rs[1].id]);
      const a = (await c.post(ADMIN, '/leads', { name: 'Referred Buyer', phone: '08055550031' })).body;
      const ok = await c.post(ADMIN, '/sales/checkout', { lead_id: a.id, estate_id: estate.id, plot_ids: [plots[0].id], realtor_id: rs[0].id });
      expect(ok.status).toBe(201);
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + ok.body.subscription_id).set('authorization', `Bearer ${key}`);
      expect(sub.body.data.referral).toMatchObject({ code: 'REFTP1', realtor_id: rs[0].id, tripay_realtor_ref: 'TP-REF-1' });
      const b = (await c.post(ADMIN, '/leads', { name: 'Unconfirmed Ref', phone: '08055550032' })).body;
      const no = await c.post(ADMIN, '/sales/checkout', { lead_id: b.id, estate_id: estate.id, plot_ids: [plots[1].id], realtor_id: rs[1].id });
      expect(no.status).toBe(422); expect(JSON.stringify(no.body)).toContain('Tri-Pay has not confirmed');
    } finally { await c.app.close(); }
  });
});

describe('Sending a sale to Tri-Pay: walk-in client with no referral', () => {
  it('goes through with a blank referral, and Tri-Pay reads referral as null', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const lead = (await c.post(ADMIN, '/leads', { name: 'Walk In', phone: '08055550041' })).body;
      const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
      expect(r.status).toBe(201);
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + r.body.subscription_id).set('authorization', `Bearer ${key}`);
      expect(sub.status).toBe(200); expect(sub.body.data.referral).toBeNull();
      expect(sub.body.data.form.extra).toMatchObject({ plots_quantity: 1, currency: 'NGN', referred: 'no', plot_1_id: plots[0].id, plot_1_number: plots[0].plot_number, plot_1_price_kobo: Number(plots[0].price_kobo), plots_total_kobo: Number(plots[0].price_kobo) });
      expect((await (c.http as any).post('/api/v1/purchases').set('authorization', `Bearer ${key}`).send({ inspection_code: r.body.inspection_code, plots: [{ plot_id: plots[0].id }] })).status).toBe(201);
    } finally { await c.app.close(); }
  });
});

describe('Older forms', () => {
  it('fills in the chosen plots for a form saved before they were stored on it', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const lead = (await c.post(ADMIN, '/leads', { name: 'Old Form', phone: '08055550051' })).body;
      const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
      await c.db.system(`UPDATE clients SET profile = jsonb_set(profile, '{website_form,extra}', '{"designation":"Manager"}'::jsonb) WHERE id = $1`, [r.body.client_id]);   // an older form: no plots on it
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + r.body.subscription_id).set('authorization', `Bearer ${key}`);
      expect(sub.body.data.form.extra).toMatchObject({ designation: 'Manager', plots_quantity: 1, plot_1_id: plots[0].id, plots_total_kobo: Number(plots[0].price_kobo), referred: 'no' });
    } finally { await c.app.close(); }
  });
});
