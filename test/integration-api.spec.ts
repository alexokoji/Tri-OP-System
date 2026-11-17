import { createHmac } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';
import { WebhooksService } from '../src/modules/workspace/webhooks.service';

const ADMIN = 'admin@triconna.demo', PM = 'property@triconna.demo', SM = 'sales.manager@triconna.demo', COO = 'coo@triconna.demo';

describe('Integration API and outgoing webhooks', () => {
  let c: Ctx; let keyAll: { id: string; key: string }, keyLeads: { id: string; key: string };
  beforeAll(async () => {
    process.env.WEBHOOKS_ALLOW_PRIVATE = 'true';
    c = await boot();
    keyAll = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inventory:read', 'sales:read', 'clients:read', 'realtors:read'] })).body;
    keyLeads = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Website', scopes: ['leads:write', 'tickets:write'] })).body;
  });
  afterAll(async () => { delete process.env.WEBHOOKS_ALLOW_PRIVATE; delete process.env.API_RATE_LIMIT; await c.app.close(); });
  const api = (key: string, path: string) => c.http.get('/api/v1' + path).set('authorization', `Bearer ${key}`);

  it('makes keys that are shown once and only admins can manage', async () => {
    expect(keyAll.key).toMatch(/^triop_live_[0-9a-f]{48}$/);
    expect((await c.post(PM, '/integrations/api-keys', { name: 'Nope', scopes: ['inventory:read'] })).status).toBe(403);
    expect((await c.post(ADMIN, '/integrations/api-keys', { name: 'Bad', scopes: ['everything'] })).status).toBe(400);
    expect((await c.post(ADMIN, '/integrations/api-keys', { name: 'Empty', scopes: [] })).status).toBe(400);
    const list = (await c.get(ADMIN, '/integrations/api-keys')).body.data;
    expect(JSON.stringify(list)).not.toContain(keyAll.key); expect(JSON.stringify(list)).not.toContain('key_hash');
    expect(list.find((k: any) => k.id === keyAll.id)).toMatchObject({ name: 'Tri-Pay', prefix: keyAll.key.slice(0, 15), use_count: 0 });
    expect((await c.get(COO, '/audit?action=api_key.created')).body.data.length).toBeGreaterThanOrEqual(2);
  });

  it('answers with the key it was given and refuses the rest', async () => {
    expect((await c.http.get('/api/v1/estates')).status).toBe(401);
    expect((await api('triop_live_wrong', '/estates')).status).toBe(401);
    expect((await c.http.get('/api/v1/estates').set('x-api-key', keyAll.key)).status).toBe(200);
    const me = (await api(keyAll.key, '/me')).body.data;
    expect(me.key.scopes).toEqual(expect.arrayContaining(['inventory:read', 'sales:read'])); expect(me.company.code).toBeTruthy();
    expect((await api(keyLeads.key, '/me')).status).toBe(200);                                  // /me works for any scope
    expect((await api(keyLeads.key, '/estates')).status).toBe(403);                              // but not the data it has no scope for
    expect((await api(keyAll.key, '/clients')).status).toBe(200);
    expect((await c.get(ADMIN, '/integrations/api-keys')).body.data.find((k: any) => k.id === keyAll.id).use_count).toBeGreaterThan(2);
  });

  it('serves estates, plots (with size class), sales, clients and realtors', async () => {
    const est = (await api(keyAll.key, '/estates')).body;
    expect(est.data.length).toBeGreaterThan(0);
    expect(est.data[0]).toMatchObject({ id: expect.any(String), code: expect.any(String), plots_total: expect.any(Number), plots_available: expect.any(Number) });
    expect(Array.isArray(est.data[0].prices)).toBe(true);
    const one = (await api(keyAll.key, `/estates/${est.data[0].id}`)).body.data;
    expect(one).toMatchObject({ id: est.data[0].id }); expect(Array.isArray(one.plans)).toBe(true);
    expect((await api(keyAll.key, '/estates/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const e2 = (await c.post(PM, '/estates', { code: 'apx', name: 'Api Gardens', location: 'Epe' })).body.id;
    await c.post(PM, `/estates/${e2}/plots/bulk`, { plots: [300, 457, 600].map((s, i) => ({ plot_number: 'A' + (i + 1), size_sqm: s, price_kobo: 100_000_000 })) });
    const plots = (await api(keyAll.key, `/plots?estate_id=${e2}`)).body;
    expect(Object.fromEntries(plots.data.map((p: any) => [p.size_sqm, p.size_class]))).toEqual({ 300: 'mini', 457: 'standard', 600: 'premium' });
    expect(plots.standard_plot_sqm).toEqual({ min: 450, max: 465 });
    expect((await api(keyAll.key, `/plots?estate_id=${e2}&size_class=premium`)).body.data.map((p: any) => p.plot_number)).toEqual(['A3']);
    expect((await api(keyAll.key, `/plots?estate_id=${e2}&status=available&page_size=2`)).body).toMatchObject({ has_more: true });
    expect((await api(keyAll.key, `/plots/${plots.data[0].id}`)).body.data).toMatchObject({ estate_code: 'APX' });
    const sales = (await api(keyAll.key, '/sales')).body.data;
    expect(sales.length).toBeGreaterThan(0); expect(sales[0]).toMatchObject({ sale_no: expect.any(String), balance_kobo: expect.anything() });
    const sale = (await api(keyAll.key, `/sales/${sales[0].id}`)).body.data;
    expect(Array.isArray(sale.installments)).toBe(true); expect(Array.isArray(sale.payments)).toBe(true);
    const clients = (await api(keyAll.key, '/clients')).body.data; expect(clients[0]).toHaveProperty('phone');
    expect((await api(keyAll.key, `/clients/${clients[0].id}`)).status).toBe(200);
    expect((await api(keyAll.key, '/realtors')).body.data.length).toBeGreaterThan(0);
    expect((await api(keyAll.key, '/realtors?level=associate')).status).toBe(200);
  });

  it('takes leads and tickets once, however many times they are sent', async () => {
    const send = (idem?: string) => { const r = c.http.post('/api/v1/leads').set('authorization', `Bearer ${keyLeads.key}`); if (idem) r.set('idempotency-key', idem); return r.send({ name: 'Api Lead', phone: '08099990001', location: 'Ikeja', ready_for_inspection: true, budget_kobo: 300_000_000 }); };
    const a = await send('abc-1'); expect(a.status).toBe(201);
    const b = await send('abc-1'); expect(b.status).toBe(201); expect(b.headers['idempotent-replay']).toBe('true'); expect(b.body.data.id).toBe(a.body.data.id);
    expect((await c.get(SM, '/leads?q=Api%20Lead')).body.data.filter((l: any) => l.name === 'Api Lead')).toHaveLength(1);
    expect((await c.get(SM, `/leads/${a.body.data.id}`)).body).toMatchObject({ location: 'Ikeja', ready_for_inspection: true, source: 'website' });
    expect((await c.http.post('/api/v1/leads').set('authorization', `Bearer ${keyAll.key}`).send({ name: 'Nope Lead', phone: '08099990002' })).status).toBe(403);
    expect((await c.http.post('/api/v1/leads').set('authorization', `Bearer ${keyLeads.key}`).send({ name: 'X' })).status).toBe(400);
    const t = await c.http.post('/api/v1/tickets').set('authorization', `Bearer ${keyLeads.key}`).send({ subject: 'Where is my receipt', requester_name: 'Ada', requester_phone: '08099990003' });
    expect(t.status).toBe(201); expect(t.body.data.ticket_no).toMatch(/^TKT/);
  });

  it('revokes a key at once, and limits how fast a key may call', async () => {
    const k = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Temp', scopes: ['inventory:read'] })).body;
    expect((await api(k.key, '/estates')).status).toBe(200);
    expect((await c.patch(ADMIN, `/integrations/api-keys/${k.id}`, { scopes: ['sales:read'] })).body.scopes).toEqual(['sales:read']);
    expect((await api(k.key, '/estates')).status).toBe(403);
    expect((await c.delete(ADMIN, `/integrations/api-keys/${k.id}`)).status).toBe(200);
    expect((await api(k.key, '/sales')).status).toBe(401);
    const lim = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Limited', scopes: ['inventory:read'] })).body;
    process.env.API_RATE_LIMIT = '3';
    const codes: number[] = []; for (let i = 0; i < 5; i++) codes.push((await api(lim.key, '/estates')).status);
    delete process.env.API_RATE_LIMIT;
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  describe('webhooks', () => {
    let server: http.Server; let port: number; const got: { headers: http.IncomingHttpHeaders; body: any; raw: string }[] = []; let status = 200;
    beforeAll(async () => {
      server = http.createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => { got.push({ headers: req.headers, body: JSON.parse(raw || '{}'), raw }); res.statusCode = status; res.end('{}'); }); });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r())); port = (server.address() as AddressInfo).port;
    });
    afterAll(async () => { await new Promise((r) => server.close(r)); });
    const relay = () => c.app.get(WebhooksService).relayOnce();
    let hook: any;

    it('refuses unsafe addresses and unknown events, and keeps the secret out of lists', async () => {
      process.env.WEBHOOKS_ALLOW_PRIVATE = 'false';
      expect((await c.post(ADMIN, '/integrations/webhooks', { name: 'Local', url: `http://127.0.0.1:${port}/x`, events: ['lead.created'] })).status).toBe(400);
      expect((await c.post(ADMIN, '/integrations/webhooks', { name: 'Meta', url: 'https://169.254.169.254/latest', events: ['lead.created'] })).status).toBe(400);
      expect((await c.post(ADMIN, '/integrations/webhooks', { name: 'Plain', url: 'http://example.com/x', events: ['lead.created'] })).status).toBe(400);
      process.env.WEBHOOKS_ALLOW_PRIVATE = 'true';
      expect((await c.post(ADMIN, '/integrations/webhooks', { name: 'Odd', url: `http://127.0.0.1:${port}/x`, events: ['lead.exploded'] })).status).toBe(400);
      expect((await c.post(PM, '/integrations/webhooks', { name: 'Nope', url: `http://127.0.0.1:${port}/x`, events: ['lead.created'] })).status).toBe(403);
      hook = (await c.post(ADMIN, '/integrations/webhooks', { name: 'Website', url: `http://127.0.0.1:${port}/hook`, events: ['lead.*', 'plot.status_changed'] })).body;
      expect(hook.secret).toMatch(/^whsec_[0-9a-f]{48}$/);
      expect(JSON.stringify((await c.get(ADMIN, '/integrations/webhooks')).body)).not.toContain(hook.secret);
    });

    it('sends a signed test event', async () => {
      const r = (await c.post(ADMIN, `/integrations/webhooks/${hook.id}/test`)).body;
      expect(r).toMatchObject({ ok: true, status: 200 });
      const m = got[got.length - 1];
      expect(m.body.type).toBe('webhook.test');
      const expected = createHmac('sha256', hook.secret).update(`${m.headers['x-triop-timestamp']}.${m.raw}`).digest('hex');
      expect(m.headers['x-triop-signature']).toBe(expected);
      expect(m.headers['x-triop-event']).toBe('webhook.test'); expect(m.headers['x-triop-delivery']).toBeTruthy();
    });

    it('queues events when things change and delivers them, retrying what fails', async () => {
      got.length = 0;
      const lead = (await c.post(SM, '/leads', { name: 'Hooked Lead', phone: '08033330001', location: 'Surulere' })).body;
      await c.post(SM, '/leads', { name: 'Hooked Lead Two', phone: '08033330002' });
      const stage = await c.post(SM, `/leads/${lead.id}/stage`, { stage: 'contacted' });
      expect(stage.status).toBeLessThan(300);
      // nothing leaves until the relay runs; then each event goes out once
      expect(got).toHaveLength(0);
      const r1 = await relay(); expect(r1.delivered).toBeGreaterThanOrEqual(3);
      const types = got.map((g) => g.body.type); expect(types.filter((t) => t === 'lead.created')).toHaveLength(2); expect(types).toContain('lead.stage_changed');
      const created = got.find((g) => g.body.type === 'lead.created' && g.body.data.current.name === 'Hooked Lead')!;
      expect(created.body.data).toMatchObject({ entity: 'lead', action: 'lead.created', current: { location: 'Surulere' } });
      expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/); expect(created.body.company.code).toBeTruthy();
      // an event the webhook does not listen for is not sent
      expect(types.some((t) => t.startsWith('client.'))).toBe(false);
      // a receiver that is down: the event waits and is tried again
      got.length = 0; status = 500;
      await c.post(SM, '/leads', { name: 'Hooked Lead Three', phone: '08033330003' });
      await relay();
      const list = (await c.get(ADMIN, `/integrations/webhooks/${hook.id}/deliveries`)).body.data;
      const failing = list.find((d: any) => d.status === 'pending' && d.attempts === 1);
      expect(failing).toMatchObject({ last_status_code: 500, event_type: 'lead.created' });
      expect((await c.get(ADMIN, '/integrations/webhooks')).body.data.find((h: any) => h.id === hook.id).consecutive_failures).toBe(1);
      status = 200; got.length = 0;
      expect((await c.post(ADMIN, `/integrations/webhook-deliveries/${failing.id}/redeliver`)).status).toBe(201);
      expect((await relay()).delivered).toBe(1);
      expect(got[0].body.data.current.name).toBe('Hooked Lead Three');
      expect((await c.get(ADMIN, '/integrations/webhooks')).body.data.find((h: any) => h.id === hook.id)).toMatchObject({ consecutive_failures: 0 });
    });

    it('can be switched off, have its secret changed, and be deleted', async () => {
      const rot = (await c.post(ADMIN, `/integrations/webhooks/${hook.id}/rotate-secret`)).body; expect(rot.secret).not.toBe(hook.secret);
      got.length = 0;
      await c.patch(ADMIN, `/integrations/webhooks/${hook.id}`, { active: false });
      await c.post(SM, '/leads', { name: 'Quiet Lead', phone: '08033330004' }); await relay();
      expect(got).toHaveLength(0);
      await c.patch(ADMIN, `/integrations/webhooks/${hook.id}`, { active: true });
      expect((await c.delete(ADMIN, `/integrations/webhooks/${hook.id}`)).status).toBe(200);
      expect((await c.get(ADMIN, '/integrations/webhooks')).body.data.find((h: any) => h.id === hook.id)).toBeUndefined();
      expect((await c.get(COO, '/audit?action=webhook.deleted')).body.data.length).toBe(1);
    });
  });
});
