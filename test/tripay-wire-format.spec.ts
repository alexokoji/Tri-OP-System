import http from 'node:http';
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';
import { OutboxService } from '../src/platform/outbox/outbox.service';

const ADMIN = 'admin@triconna.demo', TARP = 'tarp.admin@triconna.demo';
const KEY = 'tp_wire_api_key_0123456789';

/** Records, byte for byte, what Tri-OP sends to Tri-Pay when a realtor is created, so the Tri-Pay developer can compare it with what his server receives. */
describe('What Tri-OP sends to Tri-Pay when a realtor is created', () => {
  let c: Ctx; let tp: http.Server; let secret = ''; const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; raw: string }[] = [];

  beforeAll(async () => {
    tp = http.createServer((req, res) => {
      const chunks: Buffer[] = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, raw: Buffer.concat(chunks).toString('utf8') });
        res.statusCode = 204; res.end();
      });
    });
    await new Promise<void>((r) => tp.listen(0, '127.0.0.1', r));
    c = await boot();
    const saved = await c.put(ADMIN, '/integrations/tripay/settings', { base_url: `http://127.0.0.1:${(tp.address() as AddressInfo).port}/`, api_key: KEY, generate_webhook_secret: true });
    secret = saved.body.new_webhook_secret;
  });
  afterAll(async () => { await c.delete(ADMIN, '/integrations/tripay/settings'); await new Promise((r) => tp.close(r)); await c.app.close(); });

  it('sends one signed POST to <Tri-Pay address>/v1/events with topic realtor.registered', async () => {
    const created = (await c.post(TARP, '/realtors', { name: 'Wire Format Test', phone: '08031234567', email: 'wire@test.example', how_heard: 'Instagram', onboarding_batch: 'Batch 12', address: '12 Admiralty Way, Lekki' })).body;
    expect(created.id).toBeDefined();
    const queued = (await c.db.system(`SELECT topic, status, idempotency_key FROM outbox WHERE idempotency_key = $1`, [`realtor.registered:${created.id}`])).rows[0] as any;
    expect(queued).toMatchObject({ topic: 'realtor.registered', status: 'pending' });

    await c.app.get(OutboxService).relayOnce(200);
    const req = seen.find((s) => s.raw.includes(created.id) && s.raw.includes('realtor.registered'))!;
    expect(req).toBeDefined();
    expect(req.method).toBe('POST'); expect(req.url).toBe('/v1/events');                                        // the trailing slash on the address is handled
    const h = req.headers;
    expect(h['content-type']).toBe('application/json');
    expect(h.authorization).toBe(`Bearer ${KEY}`);
    expect(h['idempotency-key']).toBe(`realtor.registered:${created.id}`);
    const ts = String(h['x-triop-timestamp']);
    expect(Math.abs(Date.now() / 1000 - Number(ts))).toBeLessThan(60);
    expect(h['x-triop-signature']).toBe(createHmac('sha256', secret).update(`${ts}.${req.raw}`).digest('hex'));   // hex HMAC-SHA256 of "<timestamp>.<exact body text>"
    const body = JSON.parse(req.raw);
    expect(Object.keys(body).sort()).toEqual(['payload', 'topic']);
    expect(body.topic).toBe('realtor.registered');
    expect(body.payload).toEqual({
      realtor_ref: created.id, name: 'Wire Format Test', phone: '+2348031234567', email: 'wire@test.example', how_heard: 'Instagram', source: 'organic',
      onboarding_batch: 'Batch 12', address: '12 Admiralty Way, Lekki', upline_ref: null, upline_referral_code: null, created_in: 'tri-op', registered_at: expect.any(String),
    });
    expect((await c.db.system(`SELECT status FROM outbox WHERE idempotency_key = $1`, [`realtor.registered:${created.id}`])).rows[0]).toMatchObject({ status: 'sent' });

    const mask = (v: string) => v.slice(0, 6) + '…(hidden)';
    writeFileSync(process.env.WIRE_OUT || '/tmp/wire-sample.txt',
      `${req.method} ${req.url}\n` + Object.entries({ 'content-type': h['content-type'], authorization: 'Bearer ' + mask(KEY), 'idempotency-key': h['idempotency-key'], 'x-triop-timestamp': ts, 'x-triop-signature': mask(String(h['x-triop-signature'])) }).map(([k, v]) => `${k}: ${v}`).join('\n')
      + `\n\n${JSON.stringify(body, null, 2)}\n`);
  });

  it('shows Finance why a realtor has not reached Tri-Pay: the outbox keeps the reason', async () => {
    await c.put(ADMIN, '/integrations/tripay/settings', { base_url: 'http://127.0.0.1:1' });                     // nothing listens there
    const created = (await c.post(TARP, '/realtors', { name: 'Unreachable Test', phone: '08031234568' })).body;
    await c.app.get(OutboxService).relayOnce(200);
    const row = (await c.get(ADMIN, '/integrations/outbox')).body.data.find((o: any) => o.idempotency_key === `realtor.registered:${created.id}`);
    expect(row.status).toBe('pending'); expect(row.attempts).toBe(1); expect(row.last_error.length).toBeGreaterThan(3);
  });
});
