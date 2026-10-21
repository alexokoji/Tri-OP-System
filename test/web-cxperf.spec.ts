import { boot, Ctx } from './helpers';

/** Endpoints the web interface's customer experience, performance and reporting screens rely on. */
describe('Web interface support: customer experience, performance and reports', () => {
  let c: Ctx;
  const CX = 'cx@triconna.demo';
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('lists tickets with their owner, sale, resolution time and satisfaction score', async () => {
    const rows = (await c.get(CX, '/cx/tickets?page_size=200')).body.data;
    expect(rows.every((t: any) => 'owner_id' in t && 'sale_id' in t && 'resolved_at' in t && 'category_key' in t)).toBe(true);
    const rated = rows.find((t: any) => t.csat_score !== null);
    expect(rated).toMatchObject({ csat_score: 5, csat_comment: 'Quick and helpful', status: 'closed' });
  });

  it('lets staff record the satisfaction a client gives when a ticket is closed, once', async () => {
    const t = (await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Rating recorded by staff' })).body;
    expect((await c.post(CX, `/cx/tickets/${t.id}/csat`, { score: 4 })).status).toBe(409);
    await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: 'Answered on the phone' });
    await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'closed' });
    const r = await c.post(CX, `/cx/tickets/${t.id}/csat`, { score: 4, comment: 'Fine' });
    expect(r.status).toBe(201);
    expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.csat).toMatchObject({ score: 4, comment: 'Fine' });
    expect((await c.post(CX, `/cx/tickets/${t.id}/csat`, { score: 5 })).status).toBe(409);
    expect((await c.post('sales1@triconna.demo', `/cx/tickets/${t.id}/csat`, { score: 5 })).status).toBe(403);
  });

  it('records NPS answers given to staff and lists surveys and milestone notices', async () => {
    const t = (await c.get(CX, '/cx/tickets?page_size=200')).body.data.find((x: any) => x.client_id && x.sale_id);
    const r = await c.post(CX, '/cx/surveys/nps', { client_id: t.client_id, milestone: 'fully_paid', score: 9 });
    expect(r.status).toBe(201);
    expect(r.body).not.toHaveProperty('token');
    expect((await c.post(CX, '/cx/surveys/nps', { client_id: t.client_id, milestone: 'fully_paid', score: 7 })).status).toBe(409);
    const list = (await c.get(CX, '/cx/surveys')).body.data;
    expect(list.find((x: any) => x.id === r.body.id)).toMatchObject({ score: 9, milestone: 'fully_paid', client: expect.any(String) });
    expect((await c.get(CX, '/cx/notices')).status).toBe(200);
    expect((await c.get('staff@triconna.demo', '/cx/surveys')).status).toBe(403);
  });

  it('includes each report\'s period dates in the register', async () => {
    const r = (await c.get('coo@triconna.demo', '/reports/register')).body.data;
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].period_start).toBeTruthy();
    expect(r[0].period_end).toBeTruthy();
  });
});
