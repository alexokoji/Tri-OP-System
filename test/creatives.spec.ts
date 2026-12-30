import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', RD = 'rd.manager@triconna.demo';

describe('Ad creatives, tracking links and where leads come from', () => {
  let c: Ctx; let camp: any; let formKey: string; let capture: string;
  const post = (body: any) => c.http.post(capture).set('content-type', 'text/plain').send(JSON.stringify(body));
  beforeAll(async () => {
    c = await boot();
    camp = (await c.post(ADMIN, '/marketing/campaigns', { name: 'Heritage Residence launch', status: 'active', landing_url: 'https://triconna.com/heritage' })).body;
    capture = (await c.get(ADMIN, '/marketing/capture')).body.path;
    formKey = (await c.get(ADMIN, '/admin/company')).body.settings.web_form_key;
  });
  afterAll(async () => { await c.app.close(); });

  it('makes the creative once and one tracking link for each place it is posted', async () => {
    const r = await c.post(ADMIN, '/marketing/links/generate', { campaign_id: camp.id, creative: { name: 'Reel 1', type: 'reel' }, channels: ['Instagram', 'Facebook', 'TikTok'] });
    expect(r.status).toBe(201);
    expect(r.body.creative).toMatchObject({ name: 'Reel 1' }); expect(r.body.links.map((l: any) => l.name)).toEqual(['Reel 1 · Instagram', 'Reel 1 · Facebook', 'Reel 1 · TikTok']);
    expect(r.body.links.every((l: any) => l.creative_id === r.body.creative.id && l.utm_content === 'reel-1' && l.destination_url === 'https://triconna.com/heritage')).toBe(true);
    expect((await c.post(ADMIN, '/marketing/links/generate', { campaign_id: camp.id, creative: { name: 'reel 1' }, channels: ['Twitter'] })).status).toBe(409);       // the same creative twice
    expect((await c.post(ADMIN, '/marketing/links/generate', { campaign_id: camp.id, creative: { name: 'Graphic A', type: 'graphic' }, channels: ['Instagram', 'Facebook'] })).status).toBe(201);
    expect((await c.get(ADMIN, `/marketing/links?campaign_id=${camp.id}`)).body[0]).toHaveProperty('creative_name');
  });

  it('counts clicks per creative, and the leads that came through each link, and says which is weak', async () => {
    const links = (await c.get(ADMIN, `/marketing/links?campaign_id=${camp.id}`)).body;
    const by = (n: string) => links.find((l: any) => l.name === n);
    const hit = await c.http.get(`/m/${by('Reel 1 · Instagram').code}`).set('user-agent', 'Mozilla/5.0 (iPhone)').redirects(0);
    expect(hit.status).toBe(302); expect(new URL(hit.headers.location).searchParams.get('ml')).toBe(by('Reel 1 · Instagram').code);
    for (let i = 0; i < 4; i++) await post({ id: 'R1-' + i, name: 'Reel Lead ' + i, phone: '0803100100' + i, link_code: by('Reel 1 · Instagram').code, source: 'instagram' });
    await post({ id: 'G1-0', name: 'Graphic Lead', phone: '08031001099', link_code: by('Graphic A · Facebook').code, source: 'facebook' });
    await c.db.system(`UPDATE mkt_links SET clicks = 100 WHERE id = $1`, [by('Reel 1 · Instagram').id]);          // 100 clicks, 4 leads
    await c.db.system(`UPDATE mkt_links SET clicks = 100 WHERE id = $1`, [by('Graphic A · Facebook').id]);        // 100 clicks, 1 lead
    const cr = (await c.get(ADMIN, `/marketing/creatives?campaign_id=${camp.id}`)).body;
    const reel = cr.find((x: any) => x.name === 'Reel 1'), gfx = cr.find((x: any) => x.name === 'Graphic A');
    expect(reel).toMatchObject({ links: 3, clicks: 100, leads: 4, verdict: 'good' }); expect(reel.conversion_pct).toBe(4);
    expect(gfx).toMatchObject({ clicks: 100, leads: 1, verdict: 'weak' });
    // a creative with few clicks is not judged
    const small = (await c.post(ADMIN, '/marketing/creatives', { campaign_id: camp.id, name: 'Carousel', type: 'carousel' })).body;
    expect((await c.get(ADMIN, `/marketing/creatives?campaign_id=${camp.id}`)).body.find((x: any) => x.id === small.id).verdict).toBe('early');
    expect((await c.get(ADMIN, `/marketing/campaigns/${camp.id}`)).body.creatives).toHaveLength(3);
  });

  it('shows the campaign, the tracking link and the creative on each lead in the CRM', async () => {
    const l = (await c.get(ADMIN, '/leads?q=Reel Lead 0')).body.data[0];
    expect(l).toMatchObject({ campaign_name: 'Heritage Residence launch', campaign_code: camp.code, link_name: 'Reel 1 · Instagram', link_channel: 'Instagram', creative_name: 'Reel 1', creative_type: 'reel' });
  });

  it('switching a creative off stops its links, and a creative that has clicks cannot be deleted', async () => {
    const reel = (await c.get(ADMIN, `/marketing/creatives?campaign_id=${camp.id}`)).body.find((x: any) => x.name === 'Reel 1');
    expect((await c.patch(ADMIN, `/marketing/creatives/${reel.id}`, { active: false })).body.active).toBe(false);
    const k = (await c.get(ADMIN, `/marketing/links?creative_id=${reel.id}`)).body[0];
    expect(k.active).toBe(false); expect((await c.http.get(`/m/${k.code}`).redirects(0)).status).toBe(404);
    expect((await c.delete(ADMIN, `/marketing/creatives/${reel.id}`)).status).toBe(409);
    expect((await c.get(ADMIN, `/marketing/creatives?campaign_id=${camp.id}`)).body.find((x: any) => x.id === reel.id).verdict).toBe('off');
    const empty = (await c.post(ADMIN, '/marketing/creatives', { campaign_id: camp.id, name: 'Unused idea' })).body;
    expect((await c.delete(ADMIN, `/marketing/creatives/${empty.id}`)).status).toBe(200);
  });

  it('works the same for realtor recruitment campaigns: the form link carries the code, and a registration is counted as a recruit', async () => {
    const rc = (await c.post(RD, '/realtors/campaigns', { kind: 'brand', name: 'Realtor recruitment reel', budget_kobo: 100 })).body;
    const dest = `https://ops.example.test/#/f/form-a?k=${formKey}`;
    const r = await c.post(ADMIN, '/marketing/links/generate', { recruit_campaign_id: rc.id, creative: { name: 'Join us reel', type: 'reel' }, channels: ['Instagram'], destination_url: dest });
    expect(r.status).toBe(201); const link = r.body.links[0];
    const hit = await c.http.get(`/m/${link.code}`).set('user-agent', 'Mozilla/5.0 (iPhone)').redirects(0);
    expect(hit.headers.location).toContain(`#/f/form-a?k=${formKey}&ml=${link.code}`);                        // the code travels in the form's own address
    const sign = await c.http.post('/public/realtor-signup').set('x-form-key', formKey).send({ name: 'New Recruit', phone: '08055559911', ml: link.code });
    expect(sign.status).toBe(201);
    const row = (await c.db.system(`SELECT link_id, source_campaign_id FROM realtors WHERE phone_norm = '+2348055559911'`)).rows[0];
    expect(row).toMatchObject({ link_id: link.id, source_campaign_id: rc.id });                               // the link also set the campaign
    const cr = (await c.get(ADMIN, `/marketing/creatives?recruit_campaign_id=${rc.id}`)).body[0];
    expect(cr).toMatchObject({ name: 'Join us reel', recruits: 1, results: 1 });
    expect((await c.get(ADMIN, `/marketing/links?recruit_campaign_id=${rc.id}`)).body[0]).toMatchObject({ recruits: 1, recruit_campaign_name: 'Realtor recruitment reel' });
    expect((await c.delete(ADMIN, `/marketing/links/${link.id}`)).status).toBe(409);                           // a recruit came through it
  });
});
