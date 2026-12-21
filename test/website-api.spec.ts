import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', SM = 'sales.manager@triconna.demo', PM = 'property@triconna.demo';
const future = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNkYPhfz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('What the website and Tri-Pay send in', () => {
  let c: Ctx; let siteKey: string, payKey: string, readKey: string; let estate: any, other: any; let plots: any[];
  beforeAll(async () => {
    c = await boot();
    siteKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Triconna.com', scopes: ['inspections:write', 'inspections:read', 'clients:write', 'realtors:write', 'leads:write', 'inventory:read'] })).body.key;
    payKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'sales:write', 'sales:read', 'inventory:read'] })).body.key;
    readKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Reader', scopes: ['inventory:read'] })).body.key;
    const all = (await c.get(PM, '/estates')).body.data; estate = all[0]; other = all[1];
    plots = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data;
  });
  afterAll(async () => { await c.app.close(); });
  const post = (key: string, path: string, body: any, idem?: string) => { const r = c.http.post('/api/v1' + path).set('authorization', `Bearer ${key}`); if (idem) r.set('idempotency-key', idem); return r.send(body); };
  const lookup = (code: string) => c.http.get(`/api/v1/inspection-codes/${code}`).set('authorization', `Bearer ${payKey}`);
  const outbound = async (id: string) => (await c.db.system(`SELECT channel FROM outbound_messages WHERE related_type = 'inspection_code' AND related_id = $1`, [id])).rows.map((r: any) => r.channel).sort();

  let code1: string, code2: string, clientId: string;

  it('books an inspection from the website form, makes its code and sends it', async () => {
    expect((await post(readKey, '/inspections', { name: 'Xavier Test', phone: '08040000000', estate_code: estate.code, preferred_date: future(4) })).status).toBe(403);
    const body = { name: 'Chioma Web', phone: '0804 000 1111', email: 'chioma.web@mail.example', location: 'Port Harcourt', estate_code: estate.code.toLowerCase(), plot_ids: [plots[0].id, plots[1].id], preferred_date: future(4), preferred_time: '11:00', mode: 'virtual' };
    const r = await post(siteKey, '/inspections', body, 'book-1');
    expect(r.status).toBe(201);
    code1 = r.body.data.inspection_code;
    expect(code1).toMatch(/^INS-/); expect(r.body.data).toMatchObject({ estate: { code: estate.code }, scheduled_date: future(4), scheduled_time: '11:00', mode: 'virtual', code_sent: true });
    expect(await outbound(r.body.data.inspection_id)).toEqual(['email', 'sms']);
    // the same click again changes nothing
    const again = await post(siteKey, '/inspections', body, 'book-1');
    expect(again.headers['idempotent-replay']).toBe('true'); expect(again.body.data.inspection_code).toBe(code1);
    // the lead is in Sales & CRM, from the website, with location and readiness
    const lead = (await c.get(SM, '/leads?q=Chioma%20Web')).body.data;
    expect(lead).toHaveLength(1); expect(lead[0]).toMatchObject({ source: 'website', location: 'Port Harcourt', ready_for_inspection: true, property_interest: estate.name });
    // what they chose is held against the code
    const d = (await lookup(code1)).body.data;
    expect(d.person).toMatchObject({ type: 'lead', name: 'Chioma Web' }); expect(d.chosen_plots.map((p: any) => p.id).sort()).toEqual([plots[0].id, plots[1].id].sort());
    expect(d.inspection).toMatchObject({ mode: 'virtual', source: 'website', status: 'scheduled' });
    // a second inspection for the same person gets a separate code and reuses the lead
    const second = await post(siteKey, '/inspections', { name: 'Chioma Web', phone: '08040001111', estate_code: other.code, preferred_date: future(9) });
    code2 = second.body.data.inspection_code; expect(code2).not.toBe(code1);
    expect((await c.get(SM, '/leads?q=Chioma%20Web')).body.data).toHaveLength(1);
    expect((await lookup(code2)).body.data.history.inspections.map((x: any) => x.code)).toEqual([code1]);
    // bad input
    expect((await post(siteKey, '/inspections', { name: 'Z Z', phone: '08040002222', estate_code: 'NOPE', preferred_date: future(2) })).status).toBe(404);
    expect((await post(siteKey, '/inspections', { name: 'Z Z', phone: '08040002222', estate_code: estate.code, preferred_date: '2020-01-01' })).status).toBe(400);
    expect((await post(siteKey, '/inspections', { name: 'Z Z', phone: '08040002222', estate_code: estate.code, preferred_date: future(2), plot_ids: [(await c.get(PM, `/plots?estate_id=${other.id}`)).body.data[0].id] })).status).toBe(400);
    expect((await post(siteKey, '/inspections', { name: 'Z Z', phone: '08040002222', preferred_date: future(2) })).status).toBe(400);
  });

  it('takes the live site form as it is sent: capital letters in the gender, and the plots chosen on the plot step', async () => {
    const book = await post(siteKey, '/inspections', { name: 'Live Form', phone: '08040007001', estate_code: estate.code, preferred_date: future(3) });
    const code = book.body.data.inspection_code;
    const payload = { name: 'Live Form', phone: '08040007001', email: 'live.form@mail.example', address: '1 Site Road', gender: 'Female', marital_status: 'Single', date_of_birth: '1990-01-01', signature_name: 'Live Form', terms_accepted: true,
      inspection_code: code, plot_ids: [plots[2].id, plots[3].id], next_of_kin: { name: 'Kin', relationship: 'Sibling', phone: '08040007002' },
      extra: { designation: 'Manager', work_phone: '08040007003', purpose_of_purchase: 'Residential', refund_bank: 'GTBank', refund_account_number: '0123456789', refund_account_name: 'Live Form', maiden_name: 'Old' } };
    const r = await post(siteKey, '/clients', payload);
    expect(r.status).toBe(201);
    const d = (await lookup(code)).body.data;
    expect(d.person.profile.gender).toBe('female');
    expect(d.chosen_plots.map((x: any) => x.id).sort()).toEqual([plots[2].id, plots[3].id].sort());
    expect(d.client_id).toBe(r.body.data.client_id);
    expect(d.form).toMatchObject({ terms_accepted: true, signature_name: 'Live Form', extra: { designation: 'Manager', refund_bank: 'GTBank', plots_quantity: 2 } });
    // a plot someone else holds sends the visitor back to the map with the taken ids
    await c.db.system(`UPDATE plots SET status = 'allocated' WHERE id = $1`, [plots[4].id]);
    const gone = await post(siteKey, '/clients', { ...payload, plot_ids: [plots[2].id, plots[4].id] });
    expect(gone.status).toBe(409); expect(gone.body).toMatchObject({ error: 'plots_taken', takenIds: [plots[4].id] });
    await c.db.system(`UPDATE plots SET status = 'available' WHERE id = $1`, [plots[4].id]);
    // Tri-Pay reads the whole form back from the client record
    const readAuth = `Bearer ${(await c.post(ADMIN, '/integrations/api-keys', { name: 'Pay reads clients', scopes: ['clients:read'] })).body.key}`;
    const full = await c.http.get(`/api/v1/clients/${r.body.data.id}`).set('authorization', readAuth);
    const list = await c.http.get('/api/v1/clients?q=Live%20Form&created_after=2000-01-01').set('authorization', readAuth);
    expect(list.body.data.map((x: any) => x.id)).toContain(r.body.data.client_id);
    expect((await c.http.get('/api/v1/clients?q=Live%20Form&created_after=2999-01-01').set('authorization', readAuth)).body.data).toHaveLength(0);
    expect(full.status).toBe(200);
    expect(full.body.data).toMatchObject({ name: 'Live Form', form: { source: 'website', terms_accepted: true, extra: { designation: 'Manager' } }, profile: { gender: 'female', next_of_kin: { name: 'Kin' } }, inspection_code: code, registration: { terms_signed: true } });
  });

  it('takes the same subscription form inside Tri-OP, so it reads the same as the website one', async () => {
    const r = await c.post(SM, '/clients', { name: 'Desk Client', phone: '08040007101', email: 'desk.client@mail.example', address: '5 Desk Road', profile: { gender: 'male', date_of_birth: '1985-02-02', occupation: 'Engineer', employer: 'Acme', next_of_kin: { name: 'Desk Kin', relationship: 'Spouse', phone: '08040007102' },
      website_form: { signature_name: 'Desk Client', terms_accepted: true, extra: { designation: 'Lead', work_phone: '08040007103', purpose_of_purchase: 'Reselling', refund_bank: 'Zenith', refund_account_number: '1234567890', refund_account_name: 'Desk Client' } } } });
    expect(r.status).toBe(201);
    const p = r.body.profile;
    expect(p.website_form).toMatchObject({ source: 'tri-op', signature_name: 'Desk Client', terms_accepted: true, extra: { purpose_of_purchase: 'Reselling' } }); expect(p.website_form.signed_on).toBeTruthy();
    // saving one answer later keeps the rest of the form
    const u = await c.patch(SM, '/clients/' + r.body.id, { profile: { website_form: { extra: { designation: 'Head' } } } });
    expect(u.status).toBe(200); expect(u.body.profile.website_form.extra).toMatchObject({ designation: 'Head', refund_bank: 'Zenith' }); expect(u.body.profile.website_form.source).toBe('tri-op');
    // a referral code that is not a realtor's is refused
    expect((await c.patch(SM, '/clients/' + r.body.id, { profile: { referral_code: 'NOT-A-REAL-CODE' } })).status).toBe(400);
  });

  it('takes the client form and the passport photo and ID, and ties them to the inspection', async () => {
    const form = { name: 'Chioma Web', phone: '08040001111', email: 'chioma.web@mail.example', address: '9 Aba Road', gender: 'female', date_of_birth: '1991-05-05', marital_status: 'Single', nationality: 'Nigerian', state_of_origin: 'Rivers', occupation: 'Nurse',
      nin: '98765432109', id_type: 'NIN', next_of_kin: { name: 'Ngozi Web', relationship: 'Mother', phone: '08040003333' }, signature_name: 'Chioma Web', terms_accepted: true, inspection_code: code1 };
    const r = await post(siteKey, '/clients', form);
    expect(r.status).toBe(201); clientId = r.body.data.id;
    expect(r.body.data).toMatchObject({ created: true, inspection_code: code1, subscription_id: expect.any(String), inspection: { status: 'scheduled' }, registration: { identification: true, next_of_kin: true, passport_photo: false, id_document: false, terms_signed: true } });
    let d = (await lookup(code1)).body.data;
    expect(d.person).toMatchObject({ type: 'client', id: clientId, name: 'Chioma Web', address: '9 Aba Road' });
    expect(d.person.profile).toMatchObject({ occupation: 'Nurse', nin_masked: '*******2109' }); expect(JSON.stringify(d)).not.toContain('98765432109');
    // uploads
    const up = (path: string, buf: Buffer, name: string) => c.http.post(`/api/v1/clients/${clientId}/${path}`).set('authorization', `Bearer ${siteKey}`).attach('file', buf, name);
    expect((await up('photo', PDF, 'passport.pdf')).status).toBe(400);                           // a photograph must be a picture
    expect((await up('photo', PNG, 'passport.png')).body.data.registration.passport_photo).toBe(true);
    expect((await up('identity-document', PDF, 'nin.pdf')).body.data.registration.id_document).toBe(true);
    expect((await c.get(SM, `/clients/${clientId}`)).body.profile).toMatchObject({ has_nin: true, nin_doc: { name: 'nin.pdf' } });
    // everything the website form carried is on the client's record in Tri-OP (the client page shows it)
    expect((await c.get(SM, `/clients/${clientId}`)).body.profile).toMatchObject({ occupation: 'Nurse', next_of_kin: { name: 'Ngozi Web' }, website_form: { signature_name: 'Chioma Web', terms_accepted: true } });
    // Tri-OP puts the chosen plots' prices (kobo), the totals and the referral answer into form.extra, so the website and Tri-Pay need not look them up
    const ex = (await lookup(code1)).body.data.form.extra;
    expect(ex).toMatchObject({ plots_quantity: 2, currency: 'NGN', referred: 'no', plot_1_id: expect.any(String), plot_1_number: expect.any(String), plot_1_price_kobo: expect.any(Number), plot_2_price_kobo: expect.any(Number) });
    expect(ex.plots_total_kobo).toBe(ex.plot_1_price_kobo + ex.plot_2_price_kobo); expect(ex.referral_code).toBeUndefined();
    expect((await lookup(code1)).body.data.chosen_plots.map((x: any) => x.price_kobo).sort()).toEqual([ex.plot_1_price_kobo, ex.plot_2_price_kobo].sort());
    // a valid realtor referral code comes back as a referral object that names the realtor Tri-Pay knows
    expect((await post(siteKey, '/clients', { ...form, referral_code: 'TARP100' })).status).toBe(201);
    expect((await lookup(code1)).body.data.referral).toMatchObject({ code: 'TARP100', realtor_id: expect.any(String), tripay_realtor_ref: 'TP-RLT-100', realtor_name: expect.any(String) });
    expect((await lookup(code1)).body.data.client_id).toBe(clientId);
    // sending the form again updates the same client
    const upd = await post(siteKey, '/clients', { ...form, occupation: 'Doctor' });
    expect(upd.body.data).toMatchObject({ id: clientId, created: false });
    expect((await lookup(code1)).body.data.person.profile.occupation).toBe('Doctor');
    expect((await post(siteKey, '/clients', { name: 'No Code', phone: '08040004444', inspection_code: 'INS-NOPE-NOPE' })).status).toBe(404);
    expect((await post(siteKey, '/clients', { name: 'Bad Nin', phone: '08040004445', nin: '123' })).status).toBe(400);
  });

  it('sends the inspection code back every time the client form is completed', async () => {
    const msgs = async (phone: string) => (await c.db.system(`SELECT channel FROM outbound_messages WHERE related_type = 'inspection_code' AND related_id = (SELECT id::text FROM site_inspections WHERE inspection_code = $1)`, [phone])).rows.length;
    // 1. a form sent with only where and when: the inspection is booked now and the code comes back, texted and emailed
    const a = await post(siteKey, '/clients', { name: 'Form Only', phone: '08040008001', email: 'form.only@mail.example', inspection: { estate_code: estate.code, preferred_date: future(5), plot_ids: [plots[0].id] } });
    expect(a.status).toBe(201);
    expect(a.body.data.inspection_code).toMatch(/^INS-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(a.body.data).toMatchObject({ code_sent: true, inspection: { status: 'scheduled', scheduled_date: future(5), estate: { code: estate.code } } });
    expect(a.body.data.subscription_id).toBe(a.body.data.inspection.id);
    expect(await msgs(a.body.data.inspection_code)).toBe(2);
    const look = (await lookup(a.body.data.inspection_code)).body.data;
    expect(look.person).toMatchObject({ type: 'client', name: 'Form Only' }); expect(look.chosen_plots.map((p: any) => p.id)).toEqual([plots[0].id]);
    // sending the form again returns the same code and does not book another inspection
    const again = await post(siteKey, '/clients', { name: 'Form Only', phone: '08040008001', inspection: { estate_code: other.code, preferred_date: future(6) } });
    expect(again.body.data.inspection_code).toBe(a.body.data.inspection_code);
    expect((await c.db.system(`SELECT 1 FROM site_inspections WHERE client_id = $1`, [a.body.data.id])).rows).toHaveLength(1);
    // 2. someone who booked on the website earlier and then fills the form without quoting the code still gets it
    const b = await post(siteKey, '/clients', { name: 'Chioma Web', phone: '08040001111' });
    expect(b.body.data.inspection_code).toMatch(/^INS-/);
    // 3. nothing to attach and nowhere to book: the field is there, empty, so the website knows
    const n = await post(siteKey, '/clients', { name: 'Nothing Yet', phone: '08040008002' });
    expect(n.body.data).toMatchObject({ inspection_code: null, inspection: null, code_sent: false });
    // a wrong estate or a past date stops the form instead of silently losing the code
    expect((await post(siteKey, '/clients', { name: 'Bad Estate', phone: '08040008003', inspection: { estate_code: 'NOPE' } })).status).toBe(404);
    expect((await post(siteKey, '/clients', { name: 'Past Date', phone: '08040008004', inspection: { estate_code: estate.code, preferred_date: '2020-01-01' } })).status).toBe(400);
  });

  it('serves the form embed script and frame page to any website, and a published form can be sent from another origin', async () => {
    const js = await c.http.get('/embed/triop-form.js');
    expect(js.status).toBe(200); expect(js.headers['content-type']).toContain('javascript'); expect(js.text).toContain('data-triop-form');
    expect((await c.http.get('/embed/form.html')).status).toBe(200);
    const f = (await c.post(ADMIN, '/forms', { title: 'Embed Enquiry', module: 'crm', fields: [
      { id: 'full_name', type: 'text', label: 'Full name', required: true, map: 'name' }, { id: 'phone_no', type: 'phone', label: 'Phone', required: true, map: 'phone' }], settings: { action: 'crm_lead' } })).body;
    await c.patch(ADMIN, `/forms/${f.id}`, { status: 'published' });
    const r = await c.http.post(`/public/forms/${f.slug}/submit`).set('origin', 'https://estate.example.com').send({ answers: { full_name: 'Embed Person', phone_no: '08040009999' } });
    expect(r.status).toBe(201); expect(r.headers['access-control-allow-origin']).toBe('https://estate.example.com');
    const lead = (await c.get(SM, '/leads?q=Embed%20Person')).body.data;
    expect(lead).toHaveLength(1); expect(lead[0]).toMatchObject({ source: 'website', campaign: 'Embed Enquiry' });
  });

  it('takes a realtor application, once', async () => {
    const app = { name: 'Tunde Aspirant', phone: '08040005555', email: 'tunde.asp@mail.example', city_state: 'Port Harcourt, Rivers', sales_experience: '1 to 3 years', terms_accepted: true };
    expect((await post(siteKey, '/realtors/applications', { ...app, terms_accepted: false })).status).toBe(400);
    const r = await post(siteKey, '/realtors/applications', app);
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ received: true, stage: 'entry_registered', reference: expect.stringMatching(/^[0-9A-F]{8}$/) });
    const row = (await c.db.system(`SELECT name, home_address, application, source FROM realtors WHERE phone_norm LIKE '%8040005555'`)).rows[0] as any;
    expect(row).toMatchObject({ name: 'Tunde Aspirant', home_address: 'Port Harcourt, Rivers', source: 'organic' }); expect(row.application).toMatchObject({ form: 'website', sales_experience: '1 to 3 years' });
    expect((await c.get('rd.manager@triconna.demo', '/realtors?q=Tunde%20Aspirant')).body.data).toHaveLength(1);
    expect((await post(siteKey, '/realtors/applications', app)).body.data).toEqual({ received: true, already_registered: true });
    expect((await post(readKey, '/realtors/applications', app)).status).toBe(403);
  });

  it('lets the company relax the inspection rule', async () => {
    const ins = (await post(siteKey, '/inspections', { name: 'Relaxed Buyer', phone: '08040007777', estate_code: estate.code, preferred_date: future(3) })).body.data.inspection_code;
    await post(siteKey, '/clients', { name: 'Relaxed Buyer', phone: '08040007777', inspection_code: ins });
    const buy = () => post(payKey, '/purchases', { inspection_code: ins, plots: [{ plot_id: plots[5].id }] });
    expect((await buy()).status).toBe(422);
    expect((await c.patch(ADMIN, '/admin/company/settings', { require_inspection_for_purchase: false })).status).toBe(200);
    expect((await buy()).status).toBe(201);
    await c.patch(ADMIN, '/admin/company/settings', { require_inspection_for_purchase: true });
  });

  it('turns an inspection code into purchases on Tri-Pay, only after the inspection', async () => {
    const buy = (body: any, idem?: string) => post(payKey, '/purchases', body, idem);
    expect((await buy({ inspection_code: 'INS-NOPE-NOPE', plots: [{ plot_id: plots[0].id }] })).status).toBe(404);
    expect((await buy({ inspection_code: code1, plots: [{ plot_id: plots[0].id }] })).status).toBe(422);          // not inspected yet
    // the officer records the visit
    const ins = (await c.get(SM, '/inspections')).body.data.find((i: any) => i.inspection_code === code1);
    expect((await c.post(SM, `/inspections/${ins.id}/outcome`, { outcome: 'Happy', result: 'interested' })).status).toBeLessThan(300);
    expect((await lookup(code1)).body.data).toMatchObject({ inspected: true, can_proceed_to_payment: true });
    // a plot from another estate is refused, and so is a code with no client form
    const elsewhere = (await c.get(PM, `/plots?estate_id=${other.id}&status=available`)).body.data[0];
    expect((await buy({ inspection_code: code1, plots: [{ plot_id: elsewhere.id }] })).status).toBe(422);
    const nolead = (await post(siteKey, '/inspections', { name: 'No Form', phone: '08040006666', estate_code: estate.code, preferred_date: future(3) })).body.data.inspection_code;
    const ins2 = (await c.get(SM, '/inspections')).body.data.find((i: any) => i.inspection_code === nolead);
    await c.post(SM, `/inspections/${ins2.id}/outcome`, { outcome: 'ok', result: 'interested' });
    expect((await buy({ inspection_code: nolead, plots: [{ plot_id: plots[2].id }] })).status).toBe(422);
    // two plots, one request: both become sales in the client's name
    const body = { inspection_code: code1, plots: [{ plot_id: plots[0].id }, { plot_id: plots[1].id }], deposit_kobo: 100_000_00, external_ref: 'TP-ORDER-77' };
    const r = await buy(body, 'order-77');
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ client_id: clientId, inspection_code: code1 }); expect(r.body.data.sales).toHaveLength(2);
    expect(r.body.data.sales[0]).toMatchObject({ sale_no: expect.stringMatching(/^SAL/), plot_id: plots[0].id });
    const again = await buy(body, 'order-77');
    expect(again.headers['idempotent-replay']).toBe('true'); expect(again.body.data.sales.map((s: any) => s.sale_id)).toEqual(r.body.data.sales.map((s: any) => s.sale_id));
    const sales = (await c.http.get(`/api/v1/sales?client_id=${clientId}`).set('authorization', `Bearer ${payKey}`)).body.data;
    expect(sales).toHaveLength(2); expect(sales[0]).toMatchObject({ tripay_ref: 'TP-ORDER-77', status: 'active' });
    expect((await c.get(PM, `/plots/${plots[0].id}`)).body.status).toBe('allocated');
    // one Tri-Pay payment for the whole purchase is shared across both sales, and a retry changes nothing
    expect(r.body.data.external_ref).toBe('TP-ORDER-77');
    const amt = 1_000_000_00;
    const ev = { payment_id: 'TP-PAY-ORDER-77-1', purchase_ref: 'TP-ORDER-77', amount_kobo: amt };
    expect((await c.webhook('payment.confirmed', ev, 'evt-order-77-1')).body.status).toBe('processed');
    expect((await c.webhook('payment.confirmed', ev, 'evt-order-77-1')).body.status).toBe('duplicate');
    expect((await c.webhook('payment.confirmed', ev, 'evt-order-77-1b')).status).toBe(200);          // sent again under a new event id: still counted once
    const paid = (await c.http.get(`/api/v1/sales?client_id=${clientId}`).set('authorization', `Bearer ${payKey}`)).body.data.map((x: any) => Number(x.paid_kobo));
    expect(paid.reduce((a: number, b: number) => a + b, 0)).toBe(amt); expect(paid.every((n: number) => n > 0)).toBe(true);
    expect((await c.webhook('payment.confirmed', { ...ev, payment_id: 'TP-PAY-ORDER-77-2', amount_kobo: 900_000_000_00 })).status).toBe(422);
    expect((await c.webhook('payment.confirmed', { ...ev, payment_id: 'TP-PAY-X', purchase_ref: 'NOPE' })).status).toBe(404);
    // the plots are gone from the available list, and the code now shows the purchases
    expect((await lookup(code1)).body.data.history.purchases).toHaveLength(2);
    expect((await buy({ inspection_code: code1, plots: [{ plot_id: plots[0].id }] })).status).toBe(409);           // a plot cannot be sold twice
    // all or nothing: a bad second plot leaves no sale behind
    const before = (await c.http.get('/api/v1/sales').set('authorization', `Bearer ${payKey}`)).body.data.length;
    expect((await buy({ inspection_code: code1, plots: [{ plot_id: plots[3].id }, { plot_id: plots[0].id }] })).status).toBe(409);
    expect((await c.http.get('/api/v1/sales').set('authorization', `Bearer ${payKey}`)).body.data.length).toBe(before);
    expect((await post(siteKey, '/purchases', body)).status).toBe(403);                                            // the website cannot make purchases
    // plans come from Tri-Pay: 1 payment today plus 11 monthly ones, and the deposit is worked out from the plan (deposit_kobo is ignored)
    expect((await c.webhook('plan.template.synced', { estate_ref: estate.code, plans: [
      { plan_ref: 'TP-OUTRIGHT', name: 'Outright', months: 0, deposit_pct: 0, uplift_pct: 0 }, { plan_ref: 'TP-12M', name: '12 months', months: 11, deposit_pct: 8.33, uplift_pct: 10 }] })).status).toBe(200);
    expect((await c.http.get(`/api/v1/estates/${estate.id}`).set('authorization', `Bearer ${payKey}`)).body.data.plans.map((x: any) => x.plan_ref)).toEqual(expect.arrayContaining(['TP-OUTRIGHT', 'TP-12M']));
    const inst = await buy({ inspection_code: code1, plots: [{ plot_id: plots[4].id, plan_ref: 'TP-12M' }], deposit_kobo: 1, external_ref: 'TP-ORDER-78' });
    expect(inst.status).toBe(201);
    const is = inst.body.data.sales[0];
    expect(is.installments).toHaveLength(12); expect(is.installments[0].seq).toBe(1); expect(is.deposit_kobo).toBe(is.installments[0].amount_kobo); expect(is.deposit_kobo).toBeGreaterThan(1);
    expect(is.installments.reduce((a: number, r: any) => a + r.amount_kobo, 0)).toBe(is.price_kobo);
    const out = await buy({ inspection_code: code1, plots: [{ plot_id: plots[6].id, plan_ref: 'TP-OUTRIGHT' }] });
    expect(out.status).toBe(201); expect(out.body.data.sales[0]).toMatchObject({ deposit_kobo: 0, plan_name: 'Outright' }); expect(out.body.data.sales[0].installments).toHaveLength(1);
  });
});

describe('Estate content for the website', () => {
  let c: Ctx; let key: string; let estate: any;
  const PNG2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNkYPhfz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC', 'base64');
  beforeAll(async () => { c = await boot(); key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Site reader', scopes: ['inventory:read'] })).body.key; estate = (await c.get(PM, '/estates')).body.data[0]; });
  afterAll(async () => { await c.app.close(); });
  const api = (path: string) => c.http.get('/api/v1' + path).set('authorization', `Bearer ${key}`);

  it('feeds the description, promo, deposit, inspection days, pictures and plot map from the estate record', async () => {
    const up = await c.patch(PM, `/estates/${estate.id}`, { description: 'A gated estate near the airport.', promo: 'First 10 plots at a special price', inspection_schedule: 'Saturdays, 10am', title_type: 'C of O', initial_deposit_kobo: 200_000_000, website_visible: true });
    expect(up.status).toBe(200);
    const f = (await c.http.post('/files').set('authorization', `Bearer ${await c.as(PM)}`).attach('file', PNG2, 'flyer.png')).body;
    expect((await c.put(PM, `/estates/${estate.id}/gallery`, { file: f.ref, caption: 'Entrance' })).body.gallery).toHaveLength(1);
    const e = (await api(`/estates/${estate.id}`)).body.data;
    expect(e).toMatchObject({ description: 'A gated estate near the airport.', promo: 'First 10 plots at a special price', inspection_schedule: 'Saturdays, 10am', title_type: 'C of O', initial_deposit_kobo: 200_000_000, website_visible: true });
    expect(e.images).toEqual([{ id: f.id, url: `/api/v1/files/${f.id}`, caption: 'Entrance' }]);
    expect(e).toHaveProperty('instalments_available'); expect(e).toHaveProperty('price_from_kobo');
    // the picture itself, with its own type; nothing else can be fetched this way
    const img = await c.http.get(e.images[0].url).set('authorization', `Bearer ${key}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(img.status).toBe(200); expect(img.headers['content-type']).toBe('image/png'); expect(Buffer.compare(img.body, PNG2)).toBe(0);
    const doc = (await c.http.post('/files').set('authorization', `Bearer ${await c.as(PM)}`).attach('file', Buffer.from('%PDF-1.4\n%%EOF'), 'secret.pdf')).body;
    expect((await c.http.get(`/api/v1/files/${doc.id}`).set('authorization', `Bearer ${key}`)).status).toBe(404);
    expect((await c.http.get(`/api/v1/files/${f.id}`)).status).toBe(401);
    // hidden estates drop out of the website list
    await c.patch(PM, `/estates/${estate.id}`, { website_visible: false });
    expect((await api('/estates?visible=true')).body.data.map((x: any) => x.id)).not.toContain(estate.id);
    expect((await api('/estates')).body.data.map((x: any) => x.id)).toContain(estate.id);
    // gallery: remove the picture
    expect((await c.delete(PM, `/estates/${estate.id}/gallery/${f.id}`)).body.gallery).toEqual([]);
    expect((await api(`/estates/${estate.id}`)).body.data.images).toEqual([]);
    expect((await c.delete(PM, `/estates/${estate.id}/gallery/${f.id}`)).status).toBe(404);
  });

  it('gives the plot map: the survey plan and each plot\'s marker and status', async () => {
    const plot = (await c.get(PM, `/plots?estate_id=${estate.id}`)).body.data[0];
    const lay = (await c.http.post('/files').set('authorization', `Bearer ${await c.as(PM)}`).attach('file', PNG2, 'plan.png')).body;
    expect((await c.put(PM, `/estates/${estate.id}/layout`, { file: lay.ref })).status).toBe(200);
    expect((await c.put(PM, `/plots/${plot.id}/position`, { x: 25, y: 40 })).status).toBeLessThan(300);
    const m = (await api(`/estates/${estate.id}/layout`)).body.data;
    expect(m.image).toMatchObject({ url: `/api/v1/files/${lay.id}` });
    expect(m.markers[0]).toMatchObject({ plot_id: plot.id, x: 25, y: 40, status: plot.status, size_class: expect.any(String) });
    expect((await c.http.get(m.image.url).set('authorization', `Bearer ${key}`)).status).toBe(200);
    expect((await api(`/estates/${estate.id}`)).body.data.plot_map_available).toBe(true);
  });
});
