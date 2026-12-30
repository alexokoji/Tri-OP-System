import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', STAFF = 'staff@triconna.demo';

/** A stand-in for Meta's Marketing API: the ad account, and its insights split by day and placement, over two pages. */
describe('Ad platforms (Meta and others)', () => {
  let c: Ctx; let g: http.Server; let camp: any; let other: any; let base = ''; const seen: string[] = []; let currency = 'NGN';
  const day = new Date().toISOString().slice(0, 10);
  const row = (id: string, name: string, platform: string, spend: string, imp: string, clk: string, leads?: string) => ({ campaign_id: id, campaign_name: name, publisher_platform: platform, date_start: day, date_stop: day, spend, impressions: imp, reach: String(Math.round(+imp * 0.8)), clicks: clk, actions: leads ? [{ action_type: 'lead', value: leads }, { action_type: 'link_click', value: clk }] : [{ action_type: 'link_click', value: clk }] });

  beforeAll(async () => {
    g = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x'); seen.push(u.pathname + '?' + u.searchParams.get('fields')); res.setHeader('content-type', 'application/json');
      if (u.searchParams.get('access_token') !== 'TOKEN-OK-1234567890123') { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'Invalid OAuth access token.' } })); }
      if (u.pathname === '/act_555000111') return res.end(JSON.stringify({ name: 'Triconna Ads', currency, account_status: 1 }));
      if (u.pathname === '/act_555000111/insights' && !u.searchParams.get('page')) return res.end(JSON.stringify({ data: [row('9001', `${camp.code} Harvest launch | Meta`, 'facebook', '120000', '40000', '900', '6'), row('9001', `${camp.code} Harvest launch | Meta`, 'instagram', '80000', '30000', '600', '4')], paging: { next: `${base}/act_555000111/insights?page=2&access_token=TOKEN-OK-1234567890123` } }));
      if (u.pathname === '/act_555000111/insights') return res.end(JSON.stringify({ data: [row('9002', 'Brand awareness Dec', 'instagram', '50000', '90000', '300')] }));
      res.statusCode = 404; res.end('{}');
    });
    await new Promise<void>((r) => g.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(g.address() as AddressInfo).port}`; process.env.META_GRAPH_URL = base;
    c = await boot();
    camp = (await c.post(ADMIN, '/marketing/campaigns', { name: 'Harvest launch', status: 'active' })).body;
    other = (await c.post(ADMIN, '/marketing/campaigns', { name: 'Brand push', status: 'active' })).body;
  });
  afterAll(async () => { delete process.env.META_GRAPH_URL; await new Promise((r) => g.close(r)); await c.app.close(); });

  it('says it is not connected, refuses a bad token, and only marketing may connect', async () => {
    expect((await c.get(ADMIN, '/marketing/platforms')).body.meta).toEqual({ connected: false });
    expect((await c.post(ADMIN, '/marketing/platforms/meta/connect', { ad_account_id: 'act_555000111', access_token: 'WRONG-TOKEN-0000000000000' })).status).toBe(502);
    expect((await c.post(STAFF, '/marketing/platforms/meta/connect', { ad_account_id: '555000111', access_token: 'TOKEN-OK-1234567890123' })).status).toBe(403);
    expect((await c.post(ADMIN, '/marketing/platforms/meta/sync', {})).status).toBe(400);
  });

  it('asks for the exchange rate when the ad account spends in another currency', async () => {
    currency = 'USD';
    const r = await c.post(ADMIN, '/marketing/platforms/meta/connect', { ad_account_id: '555000111', access_token: 'TOKEN-OK-1234567890123' });
    expect(r.status).toBe(400); expect(r.body.message).toMatch(/one USD is worth/);
    currency = 'NGN';
  });

  it('connects, reads Meta across pages split by placement, matches by the campaign code in the name, and keeps the token encrypted', async () => {
    const r = await c.post(ADMIN, '/marketing/platforms/meta/connect', { ad_account_id: 'act_555000111', access_token: 'TOKEN-OK-1234567890123' });
    expect(r.status).toBe(201); expect(r.body.meta).toMatchObject({ connected: true, account: 'Triconna Ads', currency: 'NGN' });
    expect(JSON.stringify((await c.db.system(`SELECT settings->'meta' AS m FROM companies`)).rows[0].m)).not.toContain('TOKEN-OK');
    const s = (await c.post(ADMIN, '/marketing/platforms/meta/sync', { days: 7 })).body;
    expect(s).toMatchObject({ saved: 3, unmatched: 1 });
    const by = (await c.get(ADMIN, `/marketing/platforms?campaign_id=${camp.id}`)).body.by_platform;
    const fb = by.find((p: any) => p.platform === 'facebook'), ig = by.find((p: any) => p.platform === 'instagram');
    expect(fb).toMatchObject({ label: 'Facebook', impressions: 40000, clicks: 900, spend_kobo: 12000000, reported_leads: 6, ctr_pct: 2.25, cpc_kobo: 13333 });
    expect(ig).toMatchObject({ impressions: 30000, spend_kobo: 8000000, reported_leads: 4 });
    const m = (await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body.metrics; expect(m.spend_kobo).toBe(20000000);          // Meta's spend counts as the campaign's spend
    expect((await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body.platforms.map((p: any) => p.platform).sort()).toEqual(['facebook', 'instagram']);
  });

  it('reading Meta again changes nothing twice, and a Meta campaign with no code can be linked by hand', async () => {
    await c.post(ADMIN, '/marketing/platforms/meta/sync', { days: 7 });
    expect((await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body.metrics.spend_kobo).toBe(20000000);
    const p = (await c.get(ADMIN, '/marketing/platforms')).body;
    expect(p.unmatched).toEqual([expect.objectContaining({ ext_campaign_id: '9002', name: 'Brand awareness Dec', spend_kobo: 5000000 })]);
    expect((await c.post(ADMIN, '/marketing/platforms/meta/link', { ext_campaign_id: '9002', campaign_id: other.id })).body.linked).toBe(1);
    expect((await c.get(ADMIN, `/marketing/campaigns/${other.id}`)).body.metrics.spend_kobo).toBe(5000000);
    expect((await c.get(ADMIN, '/marketing/platforms')).body.unmatched).toEqual([]);
    await c.post(ADMIN, '/marketing/platforms/meta/sync', { days: 7 });                                       // later reads follow the saved link
    expect((await c.get(ADMIN, '/marketing/platforms')).body.unmatched).toEqual([]);
    expect((await c.get(ADMIN, `/marketing/campaigns/${other.id}`)).body.metrics.spend_kobo).toBe(5000000);
  });

  it('puts leads from a platform next to what it reports, with cost per lead', async () => {
    const key = (await c.get(ADMIN, '/marketing/capture')).body.path;
    for (const [i, src] of ['facebook', 'facebook', 'instagram'].entries()) await c.http.post(key).set('content-type', 'text/plain').send(JSON.stringify({ id: 'AD-' + i, name: 'Lead ' + i, phone: '0803123009' + i, source: src, campaign: camp.code }));
    const by = (await c.get(ADMIN, `/marketing/platforms?campaign_id=${camp.id}`)).body.by_platform;
    expect(by.find((p: any) => p.platform === 'facebook')).toMatchObject({ leads: 2, cost_per_lead_kobo: 6000000 });
    expect(by.find((p: any) => p.platform === 'instagram')).toMatchObject({ leads: 1, cost_per_lead_kobo: 8000000 });
  });

  it('takes other platforms by CSV and by hand, and saves their spend', async () => {
    const csv = `campaign,date,platform,impressions,reach,clicks,spend,leads\n${camp.code},${day},TikTok,100000,70000,2500,"45,000",12\nNOPE,${day},TikTok,1,1,1,1,1\n${camp.code},bad-date,TikTok,1,1,1,1,1\n`;
    const r = (await c.post(ADMIN, '/marketing/platforms/import', { csv })).body;
    expect(r).toMatchObject({ total: 3, saved: 1 }); expect(r.failed).toHaveLength(2);
    const tt = (await c.get(ADMIN, `/marketing/platforms?campaign_id=${camp.id}`)).body.by_platform.find((p: any) => p.platform === 'tiktok');
    expect(tt).toMatchObject({ clicks: 2500, spend_kobo: 4500000, reported_leads: 12 });
    expect((await c.post(ADMIN, '/marketing/platforms/stats', { campaign_id: camp.id, platform: 'Google Ads', impressions: 5000, clicks: 200, leads: 3 })).status).toBe(201);
    const row = (await c.get(ADMIN, '/marketing/platforms')).body.recent.find((x: any) => x.platform === 'tiktok');
    expect((await c.delete(ADMIN, `/marketing/platforms/stats/${row.id}`)).status).toBe(200);
    expect((await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body.metrics.spend_kobo).toBe(20000000);     // its spend went with it
  });

  it('disconnects and forgets the token', async () => {
    expect((await c.post(ADMIN, '/marketing/platforms/meta/disconnect', {})).body.meta).toEqual({ connected: false });
    expect((await c.db.system(`SELECT settings ? 'meta' AS has FROM companies`)).rows[0].has).toBe(false);
  });
});
