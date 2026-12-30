import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', SM = 'sales.manager@triconna.demo', STAFF = 'staff@triconna.demo';

describe('Landing-page leads (update or insert on the form id)', () => {
  let c: Ctx; let path: string; let camp: any;
  const post = (body: any, p = path, type = 'text/plain') => c.http.post(p).set('content-type', type).send(typeof body === 'string' ? body : JSON.stringify(body));
  const lead = async (id: string) => (await c.db.system(`SELECT * FROM leads WHERE form_ref = $1`, [id])).rows[0];
  beforeAll(async () => {
    c = await boot();
    path = (await c.get(ADMIN, '/marketing/capture')).body.path;
    camp = (await c.post(ADMIN, '/marketing/campaigns', { name: 'Meta Harvest', status: 'active' })).body;
  });
  afterAll(async () => { await c.app.close(); });

  it('gives staff the address, and refuses a wrong key or a role without marketing', async () => {
    expect(path).toMatch(/^\/public\/marketing\/leads\/mk_[A-Za-z0-9_-]{20,}$/);
    expect((await c.get(STAFF, '/marketing/capture')).status).toBe(403);
    expect((await post({ id: 'x' }, '/public/marketing/leads/mk_wrong')).status).toBe(401);
  });

  it('creates the lead on the first step and updates the same lead on the later steps, as plain text', async () => {
    const a = await post({ id: 'L-1001', estate: 'Heritage Residence', name: 'Chidi Obi', phone: '08031230001', lives: 'Nigeria', source: 'Facebook', campaign: camp.code, completed: 'No', tier: 'Incomplete', score: 1 });
    expect(a.status).toBe(200); expect(a.body).toMatchObject({ ok: true, id: 'L-1001', created: true });
    let l = await lead('L-1001');
    expect(l).toMatchObject({ name: 'Chidi Obi', source: 'facebook', stage_key: 'new', tier: 'Incomplete', score: 1, property_interest: 'Heritage Residence', campaign_id: camp.id });
    const b = await post({ id: 'L-1001', pay: 'Instalments', ready: 'Within 3 months', time: 'Weekends' });
    expect(b.body.created).toBe(false);
    const d = await post({ id: 'L-1001', score: 5, tier: 'WARM', completed: 'Yes' });
    expect(d.body.created).toBe(false);
    l = await lead('L-1001');
    expect(Number((await c.db.system(`SELECT count(*) AS n FROM leads WHERE form_ref = 'L-1001'`)).rows[0].n)).toBe(1);
    expect(l).toMatchObject({ name: 'Chidi Obi', score: 5, tier: 'WARM' });
    expect(l.intake).toMatchObject({ lives: 'Nigeria', pay: 'Instalments', ready: 'Within 3 months', time: 'Weekends', completed: 'Yes' });
    expect((await c.get(ADMIN, '/marketing/campaigns/' + camp.id)).body.metrics.leads).toBe(1);        // counted against the campaign it came through
  });

  it('alerts the sales team once, when a lead becomes HOT', async () => {
    const before = Number((await c.db.system(`SELECT count(*) AS n FROM notifications WHERE type = 'lead.hot'`)).rows[0].n);
    await post({ id: 'L-2002', name: 'Amina Bello', phone: '08031230002', lives: 'Abroad', tier: 'COLD', score: 1 });
    expect(Number((await c.db.system(`SELECT count(*) AS n FROM notifications WHERE type = 'lead.hot'`)).rows[0].n)).toBe(before);
    await post({ id: 'L-2002', tier: 'HOT', score: 6, completed: 'Yes' });
    const after = (await c.db.system(`SELECT user_id, title FROM notifications WHERE type = 'lead.hot'`)).rows;
    expect(after.length).toBeGreaterThan(before); expect(after.every((n: any) => n.title === 'HOT lead: Amina Bello')).toBe(true);
    await post({ id: 'L-2002', tier: 'HOT', score: 6 });                                    // sent again: no second alert
    expect((await c.db.system(`SELECT count(*) AS n FROM notifications WHERE type = 'lead.hot'`)).rows[0].n).toBe(after.length);
    expect((await c.get(SM, '/notifications')).body.data.some((n: any) => n.type === 'lead.hot')).toBe(true);
  });

  it('keeps a lead that arrives before the phone number is known, and fills it in later', async () => {
    const a = await post({ id: 'L-3003', estate: 'Heritage Residence' });
    expect(a.body.created).toBe(true); expect((await lead('L-3003')).name).toBe('Website visitor');
    await post({ id: 'L-3003', name: 'Tunde Ade', phone: '+2348031230003' });
    expect(await lead('L-3003')).toMatchObject({ name: 'Tunde Ade', phone_norm: '+2348031230003' });
  });

  it('says plainly what is wrong with a request', async () => {
    expect((await post({ name: 'No id' })).status).toBe(400);
    expect((await post({ id: 'L-9', tier: 'LUKEWARM' })).body.message).toMatch(/HOT, WARM, COLD or Incomplete/);
    expect((await post('not json')).status).toBe(400);
    expect((await post(JSON.stringify({ id: 'L-4004', name: 'Json Lead', phone: '08031230004' }), path, 'application/json')).body.created).toBe(true);
  });

  it('shows the recent leads and test and clear actions to marketing', async () => {
    const info = (await c.get(ADMIN, '/marketing/capture')).body;
    expect(info.counts.total).toBeGreaterThanOrEqual(4); expect(info.counts.hot).toBe(1); expect(info.recent[0]).toHaveProperty('tier');
    expect((await c.post(ADMIN, '/marketing/capture/test', {})).body.ok).toBe(true);
    expect((await c.post(ADMIN, '/marketing/capture/clear-tests', {})).body.removed).toBe(1);
    const rotated = (await c.post(ADMIN, '/marketing/capture/rotate', {})).body;
    expect(rotated.path).not.toBe(path); expect((await post({ id: 'z' })).status).toBe(401);
  });
});
