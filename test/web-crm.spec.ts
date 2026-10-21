import { boot, Ctx, freshPlot } from './helpers';

/** API additions the CRM screens need: client create/edit, sales for existing clients, sale schedules in the list, the web form. */
describe('CRM web interface support', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('creates a client, refuses a duplicate phone and saves details, address and KYC', async () => {
    const a = await c.post('sales1@triconna.demo', '/clients', { name: 'Web Client', phone: '0803 555 0101', address: '2 Marina, Lagos' });
    expect(a.status).toBe(201);
    expect(a.body.address).toBe('2 Marina, Lagos');
    expect((await c.post('sales1@triconna.demo', '/clients', { name: 'Again', phone: '08035550101' })).status).toBe(409);
    const p = await c.patch('sales1@triconna.demo', `/clients/${a.body.id}`, { email: 'web.client@example.invalid', kyc: { 'ID card': true } });
    expect(p.status).toBe(200);
    expect(p.body.kyc).toEqual({ 'ID card': true });
    expect(p.body.address).toBe('2 Marina, Lagos');
    const list = await c.get('sales1@triconna.demo', '/clients');
    expect(list.body.data.find((x: any) => x.id === a.body.id).email).toBe('web.client@example.invalid');
  });

  it('books a sale for an existing client and lists sales with estate and instalments', async () => {
    const client = await c.post('sales1@triconna.demo', '/clients', { name: 'Buyer Two', phone: '08035550202' });
    const plot = await freshPlot(c, 3);
    const r = await c.post('sales1@triconna.demo', '/sales', { client_id: client.body.id, plot_id: plot.id, plan_name: 'Outright' });
    expect(r.status).toBe(201);
    expect(r.body.sale.price_kobo).toBe(plot.price_kobo);
    expect((await c.get('property@triconna.demo', `/plots/${plot.id}`)).body.status).toBe('allocated');
    expect((await c.post('sales1@triconna.demo', '/sales', { client_id: client.body.id, plot_id: plot.id })).status).toBe(409);
    expect((await c.post('cx@triconna.demo', '/sales', { client_id: client.body.id, plot_id: plot.id })).status).toBe(403);
    const sales = await c.get('sales.manager@triconna.demo', '/sales');
    const row = sales.body.data.find((s: any) => s.id === r.body.sale.id);
    expect(row.estate_id).toBeTruthy();
    expect(Array.isArray(row.installments)).toBe(true);
    expect(sales.body.data.some((s: any) => s.installments.length > 0)).toBe(true);
  });

  it('a note does not move a new lead to contacted; a call does', async () => {
    const l = await c.post('sales1@triconna.demo', '/leads', { name: 'Note Lead', phone: '08035550303', assigned_to: undefined });
    await c.post('sales1@triconna.demo', `/leads/${l.body.id}/interactions`, { type: 'note', summary: 'Wants a corner plot' });
    expect((await c.get('sales1@triconna.demo', `/leads/${l.body.id}`)).body.stage_key).toBe('new');
    await c.post('sales1@triconna.demo', `/leads/${l.body.id}/interactions`, { type: 'call', summary: 'Spoke to client' });
    expect((await c.get('sales1@triconna.demo', `/leads/${l.body.id}`)).body.stage_key).toBe('contacted');
  });

  it('shares the web form key with staff and serves the public form', async () => {
    const k = await c.get('sales1@triconna.demo', '/crm/lead-form');
    expect(k.body.key).toBeTruthy();
    expect((await c.http.get('/public/lead-form').set('x-form-key', 'wrong')).status).toBe(401);
    const f = await c.http.get('/public/lead-form').set('x-form-key', k.body.key);
    expect(f.status).toBe(200);
    expect(f.body.estates.length).toBeGreaterThan(0);
    const sent = await c.http.post('/public/leads').set('x-form-key', k.body.key).send({ name: 'Web Visitor', phone: '08035550404', property_interest: f.body.estates[0].name });
    expect(sent.status).toBe(201);
  });
});
