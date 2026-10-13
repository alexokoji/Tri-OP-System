import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx, freshPlot } from './helpers';

describe('Inventory and CRM', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('reserves a plot once; a second hold is refused (INV-04)', async () => {
    const plot = await freshPlot(c, 5);
    const ok = await c.post('sales1@triconna.demo', `/plots/${plot.id}/reserve`, {});
    expect(ok.status).toBe(201);
    const again = await c.post('sales2@triconna.demo', `/plots/${plot.id}/reserve`, {});
    expect(again.status).toBe(409);
    const detail = await c.get('property@triconna.demo', `/plots/${plot.id}`);
    expect(detail.body.status).toBe('reserved');
    expect(detail.body.history.map((h: any) => h.to_status)).toContain('reserved');
  });

  it('releases expired reservations without a deposit (INV-03)', async () => {
    const plot = await freshPlot(c, 6);
    const r = await c.post('sales1@triconna.demo', `/plots/${plot.id}/reserve`, { days: 1 });
    await c.db.system(`UPDATE reservations SET expires_at = now() - interval '1 hour' WHERE id = $1`, [r.body.id]);
    await c.app.get(JobsService).tick();
    const detail = await c.get('property@triconna.demo', `/plots/${plot.id}`);
    expect(detail.body.status).toBe('available');
    const res = await c.get('property@triconna.demo', '/reservations?status=expired');
    expect(res.body.data.some((x: any) => x.id === r.body.id)).toBe(true);
  });

  it('keeps a reservation when the deposit is confirmed', async () => {
    const plot = await freshPlot(c, 7);
    const r = await c.post('sales1@triconna.demo', `/plots/${plot.id}/reserve`, { days: 1 });
    await c.db.system(`UPDATE reservations SET expires_at = now() - interval '1 hour', deposit_confirmed = true WHERE id = $1`, [r.body.id]);
    await c.app.get(JobsService).tick();
    expect((await c.get('property@triconna.demo', `/plots/${plot.id}`)).body.status).toBe('reserved');
  });

  it('enforces plot status transitions and requires a reason', async () => {
    const plot = await freshPlot(c, 8);
    const bad = await c.post('property@triconna.demo', `/plots/${plot.id}/status`, { status: 'documented', reason: 'skip ahead' });
    expect(bad.status).toBe(422);
    expect((await c.post('property@triconna.demo', `/plots/${plot.id}/status`, { status: 'withheld' })).status).toBe(400);
    expect((await c.post('property@triconna.demo', `/plots/${plot.id}/status`, { status: 'withheld', reason: 'Boundary dispute' })).status).toBe(201);
    expect((await c.post('property@triconna.demo', `/plots/${plot.id}/status`, { status: 'available', reason: 'Resolved' })).status).toBe(201);
  });

  it('detects duplicate leads by normalised phone and email', async () => {
    const a = await c.post('sales1@triconna.demo', '/leads', { name: 'Test Person', phone: '0803 123 4567', email: 'Test.Person@Example.com' });
    expect(a.status).toBe(201);
    expect(a.body.is_duplicate).toBe(false);
    expect(a.body.phone_norm).toBe('+2348031234567');
    const b = await c.post('sales1@triconna.demo', '/leads', { name: 'T. Person', phone: 'p:+234 803 123 4567' });
    expect(b.body.is_duplicate).toBe(true);
    expect(b.body.duplicate_of).toBe(a.body.id);
    const d = await c.post('sales1@triconna.demo', '/leads', { name: 'Mail Only', email: 'test.person@example.com' });
    expect(d.body.is_duplicate).toBe(true);
    expect((await c.post('sales1@triconna.demo', '/leads', { name: 'No Contact' })).status).toBe(400);
  });

  it('imports leads from CSV and reports bad rows', async () => {
    const csv = 'name,phone,email,source\nCsv One,08011112222,one@example.invalid,website\nCsv Two,,,\nCsv Three,08033334444,,instagram\n';
    const r = await c.post('sales.manager@triconna.demo', '/leads/import', { csv });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ total: 3, created: 2 });
    expect(r.body.failed).toHaveLength(1);
    expect(r.body.failed[0].row).toBe(3);
  });

  it('requires a reason to lose a lead, and blocks winning without a sale', async () => {
    const lead = (await c.post('sales1@triconna.demo', '/leads', { name: 'Lose Me', phone: '08090000001' })).body;
    expect((await c.post('sales1@triconna.demo', `/leads/${lead.id}/stage`, { stage: 'lost' })).status).toBe(400);
    expect((await c.post('sales1@triconna.demo', `/leads/${lead.id}/stage`, { stage: 'won' })).status).toBe(422);
    expect((await c.post('sales1@triconna.demo', `/leads/${lead.id}/stage`, { stage: 'lost', reason: 'Not interested' })).status).toBe(201);
    const d = await c.get('sales1@triconna.demo', `/leads/${lead.id}`);
    expect(d.body.history.map((h: any) => h.to_stage)).toEqual(['new', 'lost']);
    expect(d.body.lost_reason).toBe('Not interested');
  });

  it('converts a lead into a sale in one step: client, plot, ledger and outbox (CRM-07)', async () => {
    const lead = (await c.post('sales1@triconna.demo', '/leads', { name: 'Buyer One', phone: '08090000002' })).body;
    const plot = await freshPlot(c, 10);
    const conv = await c.post('sales1@triconna.demo', `/leads/${lead.id}/convert`, { plot_id: plot.id, plan_ref: 'TP-PLAN-12M', plan_name: '12 months' });
    expect(conv.status).toBe(201);
    expect(conv.body.sale.price_kobo).toBe(plot.price_kobo);
    expect(conv.body.sale.sale_no).toMatch(/^SAL-20\d\d-\d{5}$/);

    expect((await c.get('property@triconna.demo', `/plots/${plot.id}`)).body.status).toBe('allocated');
    const journal = await c.get('finance1@triconna.demo', '/accounting/journals?source_type=sale');
    expect(journal.body.data.some((j: any) => j.memo.includes(conv.body.sale.sale_no))).toBe(true);
    const outbox = await c.get('coo@triconna.demo', '/integrations/outbox');
    expect(outbox.body.data.some((o: any) => o.topic === 'sale.created' && o.payload.sale_ref === conv.body.sale.sale_no)).toBe(true);

    // Same lead again, or the same plot for someone else: refused (INV-04)
    expect((await c.post('sales1@triconna.demo', `/leads/${lead.id}/convert`, { plot_id: plot.id })).status).toBe(409);
    const other = (await c.post('sales1@triconna.demo', '/leads', { name: 'Buyer Two', phone: '08090000003' })).body;
    expect((await c.post('sales1@triconna.demo', `/leads/${other.id}/convert`, { plot_id: plot.id })).status).toBe(409);

    const client = await c.get('cx@triconna.demo', `/clients/${conv.body.client.id}`);
    expect(client.body.sales).toHaveLength(1);
  });

  it('converts a reserved plot only for the lead it is reserved for', async () => {
    const holder = (await c.post('sales1@triconna.demo', '/leads', { name: 'Holder', phone: '08090000004' })).body;
    const other = (await c.post('sales1@triconna.demo', '/leads', { name: 'Interloper', phone: '08090000005' })).body;
    const plot = await freshPlot(c, 11);
    await c.post('sales1@triconna.demo', `/plots/${plot.id}/reserve`, { lead_id: holder.id });
    expect((await c.post('sales1@triconna.demo', `/leads/${other.id}/convert`, { plot_id: plot.id })).status).toBe(409);
    expect((await c.post('sales1@triconna.demo', `/leads/${holder.id}/convert`, { plot_id: plot.id })).status).toBe(201);
    const res = await c.get('property@triconna.demo', '/reservations?status=converted');
    expect(res.body.data.some((r: any) => r.plot_id === plot.id)).toBe(true);
  });

  it('reassigns leads untouched beyond the threshold (CRM-06)', async () => {
    const lead = (await c.post('sales1@triconna.demo', '/leads', { name: 'Stale Lead', phone: '08090000006', assigned_to: (await c.get('sales1@triconna.demo', '/me')).body.id })).body;
    await c.db.system(`UPDATE leads SET last_activity_at = now() - interval '30 hours' WHERE id = $1`, [lead.id]);
    await c.app.get(JobsService).tick();
    const after = await c.get('sales.manager@triconna.demo', `/leads/${lead.id}`);
    expect(after.body.assigned_to).not.toBe(lead.assigned_to);
  });

  it('accepts website leads only with the company form key, rate-limited', async () => {
    expect((await c.http.post('/public/leads').send({ name: 'Web Visitor', phone: '08090000007' })).status).toBe(401);
    expect((await c.http.post('/public/leads').set('x-form-key', 'wrong').send({ name: 'Web Visitor', phone: '08090000007' })).status).toBe(401);
    const key = (await c.get('admin@triconna.demo', '/admin/company')).body.settings.web_form_key;
    const ok = await c.http.post('/public/leads').set('x-form-key', key).send({ name: 'Web Visitor', phone: '08090000007', campaign: 'oct-radio' });
    expect(ok.status).toBe(201);
    const found = await c.get('sales.manager@triconna.demo', '/leads?q=Web%20Visitor');
    expect(found.body.data[0]).toMatchObject({ source: 'website', campaign: 'oct-radio' });
  });

  it('pipeline and call list work for an executive', async () => {
    const p = await c.get('sales1@triconna.demo', '/pipeline');
    expect(p.body.stages.map((s: any) => s.key)).toEqual(['new', 'contacted', 'inspection', 'negotiation', 'reserved', 'won', 'lost']);
    expect((await c.get('sales1@triconna.demo', '/crm/call-list')).status).toBe(200);
  });

  it('attributes realtor-submitted leads and protects them from conflicting claims (RLT-09)', async () => {
    const first = await c.webhook('realtor.lead_submitted', { name: 'Referred Buyer', phone: '08055550001', realtor_ref: 'TARP-A' });
    expect(first.status).toBe(200);
    const found = await c.get('sales.manager@triconna.demo', '/leads?q=Referred%20Buyer');
    expect(found.body.data[0]).toMatchObject({ source: 'realtor', realtor_ref: 'TARP-A' });
    expect(found.body.data[0].protection_until).not.toBeNull();
    // A different realtor submits the same person inside the protection window
    await c.webhook('realtor.lead_submitted', { name: 'Referred Buyer', phone: '0805 555 0001', realtor_ref: 'TARP-B' });
    const all = await c.get('sales.manager@triconna.demo', '/leads?q=Referred%20Buyer');
    const second = all.body.data.find((l: any) => l.realtor_ref === 'TARP-B');
    expect(second.duplicate_of).toBe(found.body.data[0].id);
    expect(second.assigned_to).toBeNull();                          // held for review, not auto-assigned
  });
});
