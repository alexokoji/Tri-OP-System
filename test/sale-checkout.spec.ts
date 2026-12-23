import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', PM = 'property@triconna.demo';

/** A lead whose inspection of the estate has been booked and recorded as done, so the sale may go to Tri-Pay. */
async function inspectedLead(c: Ctx, name: string, phone: string, estateId: string) {
  const lead = (await c.post(ADMIN, '/leads', { name, phone })).body;
  const ins = (await c.post(ADMIN, '/inspections', { lead_id: lead.id, estate_id: estateId, date: new Date().toISOString().slice(0, 10), time: '09:00' })).body;
  await c.post(ADMIN, `/inspections/${ins.id}/outcome`, { outcome: 'Visited and liked it', result: 'interested' });
  return lead;
}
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
    const lead = await inspectedLead(c, 'Checkout Buyer', '08055550002', estate.id);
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
    const lead = await inspectedLead(c, 'Held Buyer', '08055550020', estate.id); const p = plots[7];
    expect((await c.post(ADMIN, `/plots/${p.id}/reserve`, { lead_id: lead.id })).status).toBe(201);
    const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [p.id] });
    expect(r.status).toBe(201);
    expect((await c.db.system(`SELECT status FROM plots WHERE id = $1`, [p.id])).rows[0]).toMatchObject({ status: 'available' });
    expect((await pay('post', '/purchases', { inspection_code: r.body.inspection_code, plots: [{ plot_id: p.id }] })).status).toBe(201);
  });

  it('refuses plots that are held for someone else', async () => {
    process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    const a = await inspectedLead(c, 'First Holder', '08055550003', estate.id);
    const b = await inspectedLead(c, 'Second Holder', '08055550004', estate.id);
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
      const lead = await inspectedLead(c, 'No Price', '08055550011', estate.id);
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
      const a = await inspectedLead(c, 'Referred Buyer', '08055550031', estate.id);
      const ok = await c.post(ADMIN, '/sales/checkout', { lead_id: a.id, estate_id: estate.id, plot_ids: [plots[0].id], realtor_id: rs[0].id });
      expect(ok.status).toBe(201);
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + ok.body.subscription_id).set('authorization', `Bearer ${key}`);
      expect(sub.body.data.referral).toMatchObject({ code: 'REFTP1', realtor_id: rs[0].id, tripay_realtor_ref: 'TP-REF-1' });
      const b = await inspectedLead(c, 'Unconfirmed Ref', '08055550032', estate.id);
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
      const lead = await inspectedLead(c, 'Walk In', '08055550041', estate.id);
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
      const lead = await inspectedLead(c, 'Old Form', '08055550051', estate.id);
      const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
      await c.db.system(`UPDATE clients SET profile = jsonb_set(profile, '{website_form,extra}', '{"designation":"Manager"}'::jsonb) WHERE id = $1`, [r.body.client_id]);   // an older form: no plots on it
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + r.body.subscription_id).set('authorization', `Bearer ${key}`);
      expect(sub.body.data.form.extra).toMatchObject({ designation: 'Manager', plots_quantity: 1, plot_1_id: plots[0].id, plots_total_kobo: Number(plots[0].price_kobo), referred: 'no' });
    } finally { await c.app.close(); }
  });
});

describe('The inspection comes first', () => {
  let c: Ctx; let estate: any, plots: any[];
  beforeAll(async () => { c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout'; estate = (await c.get(PM, '/estates')).body.data[0]; plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data; });
  afterAll(async () => { await c.app.close(); });
  const today = new Date().toISOString().slice(0, 10);

  it('does not send a sale to Tri-Pay for someone who has not inspected, and says what to do', async () => {
    const lead = (await c.post(ADMIN, '/leads', { name: 'Not Yet', phone: '08055550061' })).body;
    const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ connected: true, inspection_required: true, booked_code: null });
    expect(r.body.checkout_url).toBeUndefined();
    expect((await c.db.system(`SELECT count(*)::int n FROM clients WHERE phone_norm = '+2348055550061'`)).rows[0]).toMatchObject({ n: 0 });   // nothing was created
    // after booking, it says the visit is waiting
    const ins = (await c.post(ADMIN, '/inspections', { lead_id: lead.id, estate_id: estate.id, date: today, time: '11:00' })).body;
    const waiting = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
    expect(waiting.body).toMatchObject({ inspection_required: true, booked_code: ins.inspection_code });
    // the code of a visit that has not happened is refused
    const early = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id], inspection_code: ins.inspection_code });
    expect(early.status).toBe(422); expect(JSON.stringify(early.body)).toContain('has not been done yet');
    // once it is done, the entered code works and is the subscription itself
    await c.post(ADMIN, `/inspections/${ins.id}/outcome`, { outcome: 'Went round', result: 'interested' });
    const ok = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id], inspection_code: ins.inspection_code.toLowerCase() });
    expect(ok.status).toBe(201); expect(ok.body).toMatchObject({ connected: true, inspection_code: ins.inspection_code, subscription_id: ins.id });
  });

  it('refuses a code that belongs to someone else or to another estate', async () => {
    const a = await inspectedLead(c, 'Code Owner', '08055550062', estate.id);
    const b = (await c.post(ADMIN, '/leads', { name: 'Code Thief', phone: '08055550063' })).body;
    const code = (await c.db.system(`SELECT inspection_code FROM site_inspections WHERE lead_id = $1`, [a.id])).rows[0] as any;
    const r = await c.post(ADMIN, '/sales/checkout', { lead_id: b.id, estate_id: estate.id, plot_ids: [plots[1].id], inspection_code: code.inspection_code });
    expect(r.status).toBe(422); expect(JSON.stringify(r.body)).toContain('belongs to someone else');
    const other = (await c.get(PM, '/estates')).body.data.find((e: any) => e.id !== estate.id);
    const op = (await c.get(PM, `/plots?estate_id=${other.id}&status=available`)).body.data[0];
    const wrong = await c.post(ADMIN, '/sales/checkout', { lead_id: a.id, estate_id: other.id, plot_ids: [op.id], inspection_code: code.inspection_code });
    expect(wrong.status).toBe(422); expect(JSON.stringify(wrong.body)).toContain('different estate');
    const none = await c.post(ADMIN, '/sales/checkout', { lead_id: a.id, estate_id: other.id, plot_ids: [op.id] });
    expect(none.body).toMatchObject({ inspection_required: true });
  });

  it('gives a returning client who already inspected the estate a new code for a new purchase, with no visit', async () => {
    const lead = await inspectedLead(c, 'Returning Buyer', '08055550064', estate.id);
    const first = (await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[2].id] })).body;
    const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
    const buy = (id: string, code: string, plot: string) => (c.http as any).post('/api/v1/purchases').set('authorization', `Bearer ${key}`).send({ inspection_code: code, plots: [{ plot_id: plot }] });
    expect((await buy(first.subscription_id, first.inspection_code, plots[2].id)).status).toBe(201);
    // a second plot, later: no code typed, no new visit
    const second = (await c.post(ADMIN, '/sales/checkout', { client_id: first.client_id, estate_id: estate.id, plot_ids: [plots[3].id] })).body;
    expect(second).toMatchObject({ connected: true }); expect(second.inspection_code).not.toBe(first.inspection_code); expect(second.subscription_id).not.toBe(first.subscription_id);
    expect((await c.db.system(`SELECT outcome FROM site_inspections WHERE id = $1`, [second.subscription_id])).rows[0]).toMatchObject({ outcome: expect.stringContaining('Repeat purchase') });
    expect((await buy(second.subscription_id, second.inspection_code, plots[3].id)).status).toBe(201);
    // and a third time works the same way
    const third = (await c.post(ADMIN, '/sales/checkout', { client_id: first.client_id, estate_id: estate.id, plot_ids: [plots[4].id] })).body;
    expect(third.inspection_code).not.toBe(second.inspection_code);
  });
});

describe('A purchase record is not a visit', () => {
  it('does not count a record Tri-OP made for a purchase as an inspection, and does not complete one by itself', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const lead = (await c.post(ADMIN, '/leads', { name: 'Fake Done', phone: '08055550071' })).body;
      const client = (await c.post(ADMIN, '/clients', { name: 'Fake Done', phone: '08055550071' })).body;
      // what the earlier version left behind: a "completed" record made by Tri-OP for a purchase, never a real visit
      await c.db.system(`INSERT INTO site_inspections (company_id, lead_id, client_id, estate_id, scheduled_date, status, result, outcome, inspection_code, source) SELECT company_id, $1, $2, $3, current_date, 'completed', 'interested', 'Subscription form completed in Tri-OP, sent to Tri-Pay for payment', 'INS-FAKE-0001', 'staff' FROM leads WHERE id = $1`, [lead.id, client.id, estate.id]);
      const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
      expect(r.body).toMatchObject({ inspection_required: true });
      const typed = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id], inspection_code: 'INS-FAKE-0001' });
      expect(typed.status).toBe(422); expect(JSON.stringify(typed.body)).toContain('made for a purchase');
    } finally { await c.app.close(); }
  });
});

describe('The same person on another record', () => {
  it('accepts the code of an inspection booked on another record with the same phone number', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const booked = await inspectedLead(c, 'Same Person', '08055550081', estate.id);              // the visit sits on this lead
      const code = ((await c.db.system(`SELECT inspection_code FROM site_inspections WHERE lead_id = $1`, [booked.id])).rows[0] as any).inspection_code;
      const other = (await c.post(ADMIN, '/clients', { name: 'Same Person', phone: '08055550081' })).body;   // a different record, same phone, not linked
      const r = await c.post(ADMIN, '/sales/checkout', { client_id: other.id, estate_id: estate.id, plot_ids: [plots[0].id], inspection_code: code });
      expect(r.status).toBe(201); expect(r.body).toMatchObject({ connected: true, inspection_code: code });
      const again = await c.post(ADMIN, '/sales/checkout', { client_id: other.id, estate_id: estate.id, plot_ids: [plots[1].id] });
      expect(again.body).toMatchObject({ connected: true });   // and with no code at all: they have inspected this estate
    } finally { await c.app.close(); }
  });
});

describe('Staff forms read the same as website forms', () => {
  it('shows unanswered fields as null, never as empty text', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const lead = await inspectedLead(c, 'Blank Fields', '08055550091', estate.id);
      const first = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] });
      await c.db.system(`UPDATE clients SET profile = jsonb_build_object('title','','gender','','date_of_birth','','marital_status','','next_of_kin', jsonb_build_object('name','Kin','phone','','email',''), 'website_form', jsonb_build_object('terms_accepted', true, 'signature_name','Blank Fields','extra', jsonb_build_object('designation','','purpose_of_purchase','Home'))) WHERE id = $1`, [first.body.client_id]);
      const again = await c.post(ADMIN, '/sales/checkout', { client_id: first.body.client_id, estate_id: estate.id, plot_ids: [plots[0].id] });
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + again.body.subscription_id).set('authorization', `Bearer ${key}`);
      const d = sub.body.data; const all = JSON.stringify(d);
      expect(d.person.profile).toMatchObject({ title: null, gender: null, date_of_birth: null, marital_status: null, next_of_kin: { name: 'Kin', phone: null, email: null } });
      expect(d.form.extra.designation).toBeUndefined(); expect(d.form.extra.purpose_of_purchase).toBe('Home');
      expect(all).not.toContain('"gender":""');
    } finally { await c.app.close(); }
  });
});

describe('The initial deposit is set on the estate', () => {
  it('goes to Tri-Pay for every subscription, website or staff, and shapes the sale\'s schedule', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const read = (id: string) => (c.http as any).get('/api/v1/subscriptions/' + id).set('authorization', `Bearer ${key}`);
      // none set yet: nothing is sent
      const lead0 = await inspectedLead(c, 'No Deposit Set', '08055550121', estate.id);
      const r0 = (await c.post(ADMIN, '/sales/checkout', { lead_id: lead0.id, estate_id: estate.id, plot_ids: [plots[5].id] })).body;
      expect((await read(r0.subscription_id)).body.data.initial_deposit).toBeNull();
      // the estate's deposit is set once
      expect((await c.patch(ADMIN, `/estates/${estate.id}`, { initial_deposit_pct: 25 })).status).toBe(200);
      expect((await c.get(PM, '/estates')).body.data[0].initial_deposit_pct).toBe(25);
      const lead = await inspectedLead(c, 'Deposit Buyer', '08055550101', estate.id);
      const r = await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id, plots[1].id] });   // staff choose nothing
      expect(r.status).toBe(201);
      const total = Number(plots[0].price_kobo) + Number(plots[1].price_kobo); const dep = Math.round(total * 25 / 100 / 100) * 100;
      const sub = await read(r.body.subscription_id);
      expect(sub.body.data.initial_deposit).toEqual({ pct: 25, kobo: dep, total_kobo: total, balance_kobo: total - dep });
      expect(sub.body.data.form.extra).toMatchObject({ initial_deposit_pct: 25, initial_deposit_kobo: dep });
      expect(sub.body.data.estate.initial_deposit_pct).toBe(25);
      // a website customer gets the same, with no staff step
      const phone = '08055550131';
      const booked = await (c.http as any).post('/api/v1/inspections').set('authorization', `Bearer ${(await c.post(ADMIN, '/integrations/api-keys', { name: 'Site', scopes: ['inspections:write', 'clients:write', 'inventory:read'] })).body.key}`)
        .send({ name: 'Web Buyer', phone, email: 'web@example.com', estate_code: estate.code, plot_ids: [plots[2].id], preferred_date: new Date().toISOString().slice(0, 10), preferred_time: '10:00' });
      expect(booked.status).toBe(201);
      const web = await read(booked.body.data.subscription_id);
      expect(web.body.data.initial_deposit).toMatchObject({ pct: 25, total_kobo: Number(plots[2].price_kobo) });
      // Tri-Pay saves the sale with the 12-month plan: the deposit is the estate's 25%, the rest is spread over the plan
      const plan = (sub.body.data.estate.plans as any[]).find((p) => p.months === 12);
      const buy = await (c.http as any).post('/api/v1/purchases').set('authorization', `Bearer ${key}`).send({ inspection_code: r.body.inspection_code, plots: [{ plot_id: plots[0].id, plan_ref: plan.plan_ref }, { plot_id: plots[1].id, plan_ref: plan.plan_ref }] });
      expect(buy.status).toBe(201);
      const sale = buy.body.data.sales[0];
      expect(sale.installments[0].amount_kobo).toBe(Math.round(Number(plots[0].price_kobo) * 25 / 100 / 100) * 100);   // 25% of the plot's list price, the amount the checkout showed before the plan was chosen
      expect(Number(sale.price_kobo)).toBeGreaterThan(Number(plots[0].price_kobo));      // the 12-month plan's interest is on top
      expect(sale.installments).toHaveLength(13);
      expect(sale.installments.reduce((t: number, x: any) => t + Number(x.amount_kobo), 0)).toBe(Number(sale.price_kobo));
    } finally { await c.app.close(); }
  });
});

describe('What Tri-Pay\'s checkout parser needs', () => {
  it('shows a NIN-only client as identification type "nin", and phone numbers as +234', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const lead = await inspectedLead(c, 'Nin Only', '08055550111', estate.id);
      const first = (await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id] })).body;
      const up = await c.patch(ADMIN, `/clients/${first.client_id}`, { profile: { nin: '12345678901', alternate_phone: '08031112222', next_of_kin: { name: 'Kin', phone: '08033334444' } } });
      expect(up.status).toBe(200);
      const sub = await (c.http as any).get('/api/v1/subscriptions/' + first.subscription_id).set('authorization', `Bearer ${key}`);
      const d = sub.body.data;
      expect(d.person.phone).toBe('+2348055550111');
      expect(d.person.profile).toMatchObject({ id_type: 'nin', id_number_masked: expect.stringContaining('*'), alternate_phone: '+2348031112222', next_of_kin: { name: 'Kin', phone: '+2348033334444' } });
    } finally { await c.app.close(); }
  });
});

describe('Interest and the final price come from Tri-Pay', () => {
  it('takes the months, interest and price Tri-Pay sends, with the estate deposit first', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      await c.patch(ADMIN, `/estates/${estate.id}`, { initial_deposit_pct: 20 });
      const buy = (code: string, plot: any) => (c.http as any).post('/api/v1/purchases').set('authorization', `Bearer ${key}`).send({ inspection_code: code, plots: [plot] });
      const mk = async (n: string, ph: string, plot: any) => { const l = await inspectedLead(c, n, ph, estate.id); return (await c.post(ADMIN, '/sales/checkout', { lead_id: l.id, estate_id: estate.id, plot_ids: [plot.id] })).body; };

      // 6 months at 10%: a plan Tri-OP has never heard of, the price and the terms come from Tri-Pay
      const a = await mk('Interest A', '08055550141', plots[0]); const list = Number(plots[0].price_kobo);
      const price = Math.round(list * 1.1 / 100) * 100; const dep = Math.round(list * 20 / 100 / 100) * 100;
      const ok = await buy(a.inspection_code, { plot_id: plots[0].id, plan_ref: 'TP-OWN-6M', plan_name: '6 months', months: 6, interest_pct: 10, price_kobo: price });
      expect(ok.status).toBe(201);
      const sale = ok.body.data.sales[0];
      expect(sale).toMatchObject({ price_kobo: price, list_price_kobo: list, interest_pct: 10, months: 6 });
      expect(sale.installments).toHaveLength(7);
      expect(sale.installments[0].amount_kobo).toBe(dep);                              // the deposit is 20% of the LIST price, already paid before the plan was chosen
      expect(sale.installments.reduce((t: number, x: any) => t + Number(x.amount_kobo), 0)).toBe(price);
      expect(Number(sale.deposit_kobo)).toBe(dep);

      // interest and price that do not agree are refused, nothing is created
      const b = await mk('Interest B', '08055550142', plots[1]);
      const bad = await buy(b.inspection_code, { plot_id: plots[1].id, months: 12, interest_pct: 20, price_kobo: Number(plots[1].price_kobo) });
      expect(bad.status).toBe(422); expect(JSON.stringify(bad.body)).toContain('does not match');
      expect((await c.db.system(`SELECT status FROM plots WHERE id = $1`, [plots[1].id])).rows[0]).toMatchObject({ status: 'available' });

      // Tri-Pay's own instalments are used as they are, when they add up
      const d = await mk('Interest C', '08055550143', plots[2]); const l2 = Number(plots[2].price_kobo); const p2 = Math.round(l2 * 1.2 / 100) * 100; const d2 = Math.round(l2 * 20 / 100 / 100) * 100;
      const rest = p2 - d2; const half = Math.floor(rest / 2 / 100) * 100;
      const rows = [{ due_date: new Date().toISOString().slice(0, 10), amount_kobo: d2 }, { due_date: '2027-03-01', amount_kobo: half }, { due_date: '2027-04-01', amount_kobo: rest - half }];
      const wrong = await buy(d.inspection_code, { plot_id: plots[2].id, interest_pct: 20, price_kobo: p2, installments: [{ ...rows[0] }, { ...rows[1] }] });
      expect(wrong.status).toBe(422); expect(JSON.stringify(wrong.body)).toContain('add up');
      const good = await buy(d.inspection_code, { plot_id: plots[2].id, months: 2, interest_pct: 20, price_kobo: p2, installments: rows });
      expect(good.status).toBe(201);
      expect(good.body.data.sales[0].installments.map((x: any) => x.amount_kobo)).toEqual(rows.map((x) => x.amount_kobo));
      expect(Number(good.body.data.sales[0].price_kobo)).toBe(p2);
    } finally { await c.app.close(); }
  });
});

describe('The form and chosen_plots always agree', () => {
  it('lists the plots in the form exactly as chosen_plots does, even when the form was saved with other plots', async () => {
    const c = await boot(); process.env.TRIPAY_CHECKOUT_URL = 'https://tripay.example/checkout';
    try {
      const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'inventory:read'] })).body.key;
      const estate = (await c.get(PM, '/estates')).body.data[0];
      const plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
      const lead = await inspectedLead(c, 'Agree Plots', '08055550151', estate.id);
      const r = (await c.post(ADMIN, '/sales/checkout', { lead_id: lead.id, estate_id: estate.id, plot_ids: [plots[0].id, plots[1].id] })).body;
      // an older form that names a different plot
      await c.db.system(`UPDATE clients SET profile = jsonb_set(profile, '{website_form,extra}', jsonb_build_object('plot_ids', $2::text, 'plot_1_id', $2::text, 'plots_quantity', 1)) WHERE id = $1`, [r.client_id, plots[9].id]);
      const d = (await (c.http as any).get('/api/v1/subscriptions/' + r.subscription_id).set('authorization', `Bearer ${key}`)).body.data;
      const ids = d.chosen_plots.map((p: any) => p.id);
      expect(d.form.extra.plot_ids.split(',')).toEqual(ids);
      ids.forEach((id: string, i: number) => expect(d.form.extra[`plot_${i + 1}_id`]).toBe(id));
      expect(d.form.extra.plots_quantity).toBe(2);
      expect(d.form.extra.plots_total_kobo).toBe(d.chosen_plots.reduce((t: number, p: any) => t + Number(p.price_kobo), 0));
      expect(d.form.extra).toMatchObject({ estate: estate.name, estate_id: estate.id, estate_code: estate.code });
      expect(d.form.extra.chosen_plots).toContain(`${d.chosen_plots[0].plot_number} (`); expect(d.form.extra.chosen_plots).toContain('sqm, NGN ');
    } finally { await c.app.close(); }
  });
});
