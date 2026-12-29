import { boot, Ctx, freshPlot } from './helpers';

const ADMIN = 'admin@triconna.demo', SM = 'sales.manager@triconna.demo', STAFF = 'staff@triconna.demo';

describe('Marketing campaigns', () => {
  let c: Ctx; let camp: any; let link: any;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('creates a campaign with a readable code, and refuses a clash or a bad date range', async () => {
    const estate = (await c.get(ADMIN, '/estates')).body.data[0];
    const r = await c.post(ADMIN, '/marketing/campaigns', { name: 'Harvest launch', objective: 'sales', status: 'active', start_date: '2026-11-01', end_date: '2026-12-31', budget_kobo: 5_000_000_00, estate_id: estate.id, landing_url: 'https://triconna.com/estates' });
    expect(r.status).toBe(201);
    camp = r.body;
    expect(camp.code).toMatch(/^[A-Z0-9]+-NOV26$/);
    expect((await c.post(ADMIN, '/marketing/campaigns', { name: 'Clash', code: camp.code })).status).toBe(409);
    expect((await c.post(ADMIN, '/marketing/campaigns', { name: 'Backwards', start_date: '2026-12-01', end_date: '2026-11-01' })).status).toBe(400);
    const second = (await c.post(ADMIN, '/marketing/campaigns', { name: 'Harvest launch two', start_date: '2026-11-05', estate_id: estate.id })).body;
    expect(second.code).not.toBe(camp.code);
  });

  it('keeps marketing to those who may see it', async () => {
    expect((await c.get(SM, '/marketing/campaigns')).status).toBe(200);
    expect((await c.post(SM, '/marketing/campaigns', { name: 'Not allowed' })).status).toBe(403);
    expect((await c.get(STAFF, '/marketing/campaigns')).status).toBe(403);
    expect((await c.post(SM, '/marketing/spend', { campaign_id: camp.id, channel: 'Radio', amount_kobo: 1000 })).status).toBe(403);
  });

  it('records spend by hand and by CSV, and shows it against the campaign', async () => {
    expect((await c.post(ADMIN, '/marketing/spend', { campaign_id: camp.id, channel: 'Instagram', amount_kobo: 400_000_00, spend_date: '2026-11-03' })).status).toBe(201);
    const imp = await c.post(ADMIN, '/marketing/spend/import', { csv: `campaign,date,channel,amount\n${camp.code},2026-11-04,Radio,"100,000"\nNOPE,2026-11-04,Radio,5\n${camp.code},2026-11-05,Radio,0\n` });
    expect(imp.body).toMatchObject({ total: 3, added: 1 });
    expect(imp.body.failed).toHaveLength(2);
    const d = (await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body;
    expect(d.metrics.spend_kobo).toBe(500_000_00);
    expect(d.spend_by_channel.map((x: any) => x.channel).sort()).toEqual(['Instagram', 'Radio']);
  });

  it('counts a click on the short link, sends the visitor on with the tracking details, and ignores bots', async () => {
    const r = await c.post(ADMIN, '/marketing/links', { campaign_id: camp.id, name: 'Instagram bio', channel: 'Instagram' });
    expect(r.status).toBe(201); link = r.body;
    const bad = await c.post(ADMIN, '/marketing/links', { campaign_id: camp.id, name: 'No page', channel: 'X', destination_url: 'javascript:alert(1)' });
    expect(bad.status).toBe(400);
    const hit = await c.http.get(`/m/${link.code.toLowerCase()}`).set('user-agent', 'Mozilla/5.0 (iPhone)').redirects(0);
    expect(hit.status).toBe(302);
    const to = new URL(hit.headers.location);
    expect(to.origin + to.pathname).toBe('https://triconna.com/estates');
    expect(to.searchParams.get('utm_campaign')).toBe(camp.code); expect(to.searchParams.get('ml')).toBe(link.code); expect(to.searchParams.get('utm_source')).toBe('instagram');
    await c.http.get(`/m/${link.code}`).set('user-agent', 'facebookexternalhit/1.1').redirects(0);
    expect((await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body.links[0].clicks).toBe(1);
    expect((await c.http.get('/m/ZZZZZZZZ').redirects(0)).status).toBe(404);
    await c.patch(ADMIN, `/marketing/links/${link.id}`, { active: false });
    expect((await c.http.get(`/m/${link.code}`).redirects(0)).status).toBe(404);
    await c.patch(ADMIN, `/marketing/links/${link.id}`, { active: true });
  });

  it('ties leads to the campaign by link code or campaign code, and traces the sale and revenue back with cost per lead and return', async () => {
    const a = (await c.post(ADMIN, '/leads', { name: 'Link Lead', phone: '08077770001', link_code: link.code })).body;
    const b = (await c.post(ADMIN, '/leads', { name: 'Code Lead', phone: '08077770002', campaign: camp.code.toLowerCase() })).body;
    const none = (await c.post(ADMIN, '/leads', { name: 'Other Lead', phone: '08077770003', campaign: 'random text' })).body;
    expect(a.campaign_id).toBe(camp.id); expect(a.link_id).toBe(link.id); expect(b.campaign_id).toBe(camp.id); expect(none.campaign_id).toBeNull();
    const plot = await freshPlot(c);
    const sale = (await c.post(ADMIN, `/leads/${a.id}/convert`, { plot_id: plot.id, price_kobo: 3_000_000_00 })).body.sale;
    expect(sale).toBeTruthy();
    const d = (await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body;
    expect(d.metrics).toMatchObject({ leads: 2, sales: 1, revenue_kobo: 3_000_000_00, spend_kobo: 500_000_00, cost_per_lead_kobo: 250_000_00, cost_per_sale_kobo: 500_000_00, roas: 6, roi_pct: 500, conversion_pct: 50 });
    expect(d.links[0].leads).toBe(1);
    const ov = (await c.get(ADMIN, '/marketing/overview')).body;
    expect(ov.totals.leads).toBeGreaterThanOrEqual(2); expect(ov.totals.revenue_kobo).toBeGreaterThanOrEqual(3_000_000_00);
    expect(ov.unattributed_leads_90d).toBeGreaterThanOrEqual(1);
    const list = (await c.get(ADMIN, '/marketing/campaigns')).body.find((x: any) => x.id === camp.id);
    expect(list.metrics.sales).toBe(1);
  });

  it('accepts a campaign or link code from the website lead API', async () => {
    const key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Website', scopes: ['leads:write'] })).body.key;
    const r = await c.http.post('/api/v1/leads').set('authorization', `Bearer ${key}`).send({ name: 'Web Lead', phone: '08077770009', link_code: link.code });
    expect(r.status).toBe(201);
    const row = (await c.db.system(`SELECT campaign_id, link_id FROM leads WHERE id = $1`, [r.body.data.id])).rows[0];
    expect(row).toMatchObject({ campaign_id: camp.id, link_id: link.id });
  });

  it('plans content, builds an audience, and queues one message per person for a broadcast, once only', async () => {
    const item = await c.post(ADMIN, '/marketing/content', { campaign_id: camp.id, title: 'Launch reel', type: 'reel', channel: 'Instagram', scheduled_for: '2026-11-10' });
    expect(item.status).toBe(201);
    expect((await c.patch(ADMIN, `/marketing/content/${item.body.id}`, { status: 'published' })).body.published_at).toBeTruthy();
    const aud = await c.post(ADMIN, '/marketing/audiences', { name: 'Harvest leads', kind: 'leads', filters: { campaign_ids: [camp.id] } });
    expect(aud.status).toBe(201);
    const pre = await c.post(ADMIN, '/marketing/audiences/preview', { kind: 'leads', filters: { campaign_ids: [camp.id] } });
    expect(pre.body.size).toBe(3);
    await c.db.system(`UPDATE leads SET email = 'link@example.test' WHERE phone_norm IS NOT NULL AND name = 'Link Lead'`);
    const bc = (await c.post(ADMIN, '/marketing/broadcasts', { name: 'Hello', channel: 'email', subject: 'News on {{campaign}}', body: 'Hi {{name}}, our estate is open.', campaign_id: camp.id, audience_id: aud.body.id })).body;
    expect((await c.post(SM, `/marketing/broadcasts/${bc.id}/send`)).status).toBe(403);
    const sent = (await c.post(ADMIN, `/marketing/broadcasts/${bc.id}/send`)).body;
    expect(sent).toMatchObject({ status: 'sent', recipients: 3, queued: 1, skipped: 2 });
    const q = (await c.db.system(`SELECT subject, body FROM outbound_messages WHERE related_id = $1`, [bc.id])).rows;
    expect(q).toHaveLength(1); expect(q[0].body).toBe('Hi Link, our estate is open.'); expect(q[0].subject).toBe(`News on ${camp.name}`);
    expect((await c.post(ADMIN, `/marketing/broadcasts/${bc.id}/send`)).status).toBe(409);
  });

  it('archives a campaign that has history and only deletes an empty one', async () => {
    expect((await c.delete(ADMIN, `/marketing/campaigns/${camp.id}`)).status).toBe(409);
    expect((await c.post(ADMIN, `/marketing/campaigns/${camp.id}/archive`, { archived: true })).body.archived_at).toBeTruthy();
    expect((await c.get(ADMIN, '/marketing/campaigns')).body.some((x: any) => x.id === camp.id)).toBe(false);
    await c.post(ADMIN, `/marketing/campaigns/${camp.id}/archive`, { archived: false });
    const empty = (await c.post(ADMIN, '/marketing/campaigns', { name: 'Empty one' })).body;
    expect((await c.delete(ADMIN, `/marketing/campaigns/${empty.id}`)).status).toBe(200);
  });
});
