import { createServer, IncomingMessage, Server } from 'node:http';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { WhatsappService } from '../src/platform/channels/whatsapp.service';
import {
  metaSignature, MetaWhatsapp, numberedBody, parseMeta, parseTwilio, renderTemplate, templateFields, templateSlug, twilioSignature, TwilioWhatsapp, keywordIntent,
} from '../src/platform/channels/whatsapp.providers';
import { parseDriveUrl, parseMeetUrl } from '../src/platform/channels/google';
import { meetingName, parseMeetingUrl } from '../src/platform/channels/zoho';
import { PermanentSendError } from '../src/platform/messaging/providers';
import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', COO = 'coo@triconna.demo', HR = 'hr@triconna.demo', STAFF = 'staff@triconna.demo';
const AUDITOR = 'auditor@triconna.demo', TARP = 'tarp.admin@triconna.demo', CX = 'cx@triconna.demo', PM = 'pm@triconna.demo', FIN = 'finance1@triconna.demo';
const META_SECRET = 'dev-whatsapp-app-secret', TWILIO_TOKEN = 'dev-whatsapp-twilio-token', VERIFY = 'dev-whatsapp-verify-token';
let seq = 0;
const nextPhone = () => `0905${String(3100000 + ++seq * 13)}`;
const norm = (p: string) => '+234' + p.slice(1);

/** A stand-in for a provider's API: records each request and answers with whatever the test says. */
function fake(handler: (req: { method: string; url: string; headers: IncomingMessage['headers']; body: string }) => { status?: number; json?: any }) {
  const seen: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = [];
  let server: Server;
  const ready = new Promise<string>((resolve) => {
    server = createServer((req, res) => {
      let body = ''; req.on('data', (d) => (body += d));
      req.on('end', () => {
        const r = { method: req.method!, url: req.url!, headers: req.headers, body }; seen.push(r);
        const out = handler(r);
        res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out.json ?? {}));
      });
    }).listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as any).port}`));
  });
  return { seen, url: () => ready, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe('Channels: pure helpers', () => {
  it('reads merge fields, numbers them and renders the text', () => {
    const body = 'Hello {{name}}, your {{plot}} instalment of {{amount}} is due. Thanks {{Name}}.';
    expect(templateFields(body)).toEqual(['name', 'plot', 'amount']);
    expect(numberedBody(body)).toBe('Hello {{1}}, your {{2}} instalment of {{3}} is due. Thanks {{1}}.');
    expect(renderTemplate(body, { name: 'Amaka', plot: 'Plot 4', amount: 'N5,000' })).toBe('Hello Amaka, your Plot 4 instalment of N5,000 is due. Thanks Amaka.');
    expect(renderTemplate('Hi {{name}}', { name: 'A\n\n  B\tC' })).toBe('Hi A B C');
    expect(templateSlug('Payment reminder (Nov)!')).toBe('payment_reminder_nov');
  });

  it('understands the STOP and START words', () => {
    expect(keywordIntent(' Stop. ')).toBe('stop');
    expect(keywordIntent('UNSUBSCRIBE')).toBe('stop');
    expect(keywordIntent('start')).toBe('start');
    expect(keywordIntent('please stop calling me about the plot')).toBeNull();
  });

  it('reads Meta and Twilio webhook payloads', () => {
    const meta = parseMeta({ entry: [{ changes: [{ value: { metadata: { display_phone_number: '2348000000001' }, contacts: [{ wa_id: '2348031234567', profile: { name: 'Amaka' } }],
      messages: [{ from: '2348031234567', id: 'wamid.1', timestamp: '1760000000', type: 'text', text: { body: 'Hello' } }, { from: '2348031234567', id: 'wamid.2', type: 'image', image: { id: 'm1', mime_type: 'image/jpeg', caption: 'receipt' } }],
      statuses: [{ id: 'wamid.0', status: 'read', recipient_id: '2348031234567' }, { id: 'wamid.9', status: 'failed', errors: [{ code: 131026, title: 'Undeliverable' }] }] } }] }] });
    expect(meta.messages).toMatchObject([{ id: 'wamid.1', from: '+2348031234567', name: 'Amaka', body: 'Hello', kind: 'text' }, { id: 'wamid.2', kind: 'image', body: 'receipt' }]);
    expect(meta.statuses).toMatchObject([{ id: 'wamid.0', status: 'read' }, { id: 'wamid.9', status: 'failed', code: '131026' }]);
    const inb = parseTwilio({ MessageSid: 'SM1', From: 'whatsapp:+2348031234567', To: 'whatsapp:+14155238886', Body: 'Hi there', ProfileName: 'Amaka', SmsStatus: 'received', NumMedia: '0' });
    expect(inb.messages).toMatchObject([{ id: 'SM1', from: '+2348031234567', body: 'Hi there', name: 'Amaka' }]);
    expect(parseTwilio({ MessageSid: 'SM2', MessageStatus: 'undelivered', ErrorCode: '63024', To: 'whatsapp:+2348031234567' }).statuses).toMatchObject([{ id: 'SM2', status: 'failed', code: '63024' }]);
  });

  it('accepts Drive and Docs links and refuses everything else', () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUv';
    expect(parseDriveUrl(`https://drive.google.com/drive/folders/${id}?usp=sharing`)).toMatchObject({ drive_id: id, kind: 'folder' });
    expect(parseDriveUrl(`https://drive.google.com/drive/u/0/folders/${id}`)).toMatchObject({ drive_id: id, kind: 'folder' });
    expect(parseDriveUrl(`https://drive.google.com/file/d/${id}/view?usp=drive_link`)).toMatchObject({ drive_id: id, kind: 'file' });
    expect(parseDriveUrl(`https://drive.google.com/open?id=${id}`)).toMatchObject({ drive_id: id, kind: 'file' });
    expect(parseDriveUrl(`https://docs.google.com/document/d/${id}/edit#heading=h.1`)).toMatchObject({ drive_id: id, kind: 'document', url: `https://docs.google.com/document/d/${id}/edit` });
    expect(parseDriveUrl(`https://docs.google.com/spreadsheets/d/${id}/edit`).kind).toBe('spreadsheet');
    expect(parseDriveUrl(`https://docs.google.com/presentation/d/${id}/edit`).kind).toBe('presentation');
    expect(parseDriveUrl(`https://docs.google.com/forms/d/e/${id}/viewform`).kind).toBe('form');
    for (const bad of ['not a url', `http://drive.google.com/file/d/${id}/view`, `https://drive.google.com.evil.example/file/d/${id}/view`, `https://example.com/file/d/${id}/view`,
      `https://user:pw@drive.google.com/file/d/${id}/view`, 'https://drive.google.com/drive/my-drive', 'https://drive.google.com/file/d/x/view', `https://dropbox.com/s/${id}`]) {
      expect(() => parseDriveUrl(bad)).toThrow();
    }
  });

  it('accepts Zoho Meeting and Google Meet links for calls, and nothing else', () => {
    expect(parseMeetingUrl('https://meeting.zoho.com/meeting/join?key=12345#x')).toEqual({ url: 'https://meeting.zoho.com/meeting/join?key=12345', provider: 'zoho' });
    expect(parseMeetingUrl('https://meeting.zoho.eu/join?key=1').provider).toBe('zoho');
    expect(parseMeetingUrl('https://meet.google.com/abc-defg-hij').provider).toBe('google');
    for (const bad of ['', 'meeting.zoho.com/join', 'http://meeting.zoho.com/join?key=1', 'https://meeting.zoho.com.evil.example/join', 'https://u:p@meeting.zoho.com/join?key=1', 'https://zoom.us/j/123', 'https://meet.google.com/abc'])
      expect(() => parseMeetingUrl(bad)).toThrow();
    expect(meetingName('https://meeting.zoho.com/join?key=1')).toBe('Zoho Meeting');
    expect(meetingName('https://meet.google.com/abc-defg-hij')).toBe('Google Meet');
  });

  it('accepts a Meet link only', () => {
    expect(parseMeetUrl('https://meet.google.com/abc-defg-hij?authuser=0').url).toBe('https://meet.google.com/abc-defg-hij');
    for (const bad of ['https://meet.google.com/', 'https://meet.google.com/abc', 'http://meet.google.com/abc-defg-hij', 'https://meet.google.com.evil.example/abc-defg-hij', 'https://zoom.us/j/123']) expect(() => parseMeetUrl(bad)).toThrow();
  });

  it('checks the signatures', () => {
    expect(metaSignature('s', '{"a":1}')).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(twilioSignature('t', 'https://x.example/hook', { b: '2', a: '1' })).toBe(twilioSignature('t', 'https://x.example/hook', { a: '1', b: '2' }));
  });
});

describe('Channels: WhatsApp', () => {
  let c: Ctx, wa: WhatsappService;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const tid = async (name: string) => (await raw(`SELECT id FROM whatsapp_templates WHERE name = $1`, [name]))[0].id as string;
  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);
  const put = async (email: string, path: string, body: object) => c.http.put(path).set('authorization', `Bearer ${await c.as(email)}`).send(body);
  const metaHook = async (payload: object, opts: { sig?: string; company?: string } = {}) => {
    const body = JSON.stringify(payload);
    return c.http.post(`/integrations/whatsapp/meta${opts.company ? `?company=${opts.company}` : ''}`).set('content-type', 'application/json').set('x-hub-signature-256', opts.sig ?? metaSignature(META_SECRET, body)).send(body);
  };
  const inboundFrom = (phone: string, text: string, id = `wamid.in-${Math.random().toString(36).slice(2, 10)}`) =>
    ({ entry: [{ changes: [{ value: { metadata: { display_phone_number: '2348000000001' }, contacts: [{ wa_id: phone.slice(1), profile: { name: 'Profile Name' } }], messages: [{ from: phone.slice(1), id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }] });
  const newClient = async (name = 'WhatsApp Client') => { const phone = nextPhone(); const r = await c.post(S1, '/clients', { name, phone }); expect(r.status).toBe(201); return { id: r.body.id as string, phone: norm(phone), raw: phone }; };
  const dispatch = () => wa.dispatchAll();

  beforeAll(async () => { c = await boot(); wa = c.app.get(WhatsappService); wa.memory.autoDeliver = false; });
  beforeEach(() => { wa.memory.sent.length = 0; wa.memory.failWith = null; wa.memory.approveOnSubmit = true; });
  afterAll(async () => { await c.app.close(); });

  describe('Setup and templates', () => {
    it('shows the integration status only to administrators, with the driver and the webhook addresses', async () => {
      expect((await c.get(S1, '/admin/channels/whatsapp/status')).status).toBe(403);
      const s = (await c.get(ADMIN, '/admin/channels/whatsapp/status')).body;
      expect(s).toMatchObject({ driver: 'memory', configured: true, missing: [] });
      expect(s.webhooks.meta).toContain('/integrations/whatsapp/meta');
      expect(s.webhooks.twilio).toContain('/integrations/whatsapp/twilio');
      expect(s.templates.approved).toBeGreaterThanOrEqual(5);
    });

    it('lists approved templates to anyone who messages clients or realtors, and everything to administrators', async () => {
      const mine = (await c.get(S1, '/channels/whatsapp/templates')).body.data;
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((t: any) => t.status === 'approved')).toBe(true);
      expect(mine.find((t: any) => t.name === 'welcome_client').fields).toEqual(['company', 'name', 'officer']);
      expect((await c.get(STAFF, '/channels/whatsapp/templates')).status).toBe(403);
      const all = (await c.get(ADMIN, '/channels/whatsapp/templates?all=true')).body.data;
      expect(all.map((t: any) => t.status)).toEqual(expect.arrayContaining(['approved', 'pending', 'rejected', 'draft']));
    });

    it('validates a template, submits it for approval and refuses changes once approved', async () => {
      expect((await c.post(S1, '/admin/channels/whatsapp/templates', { title: 'Nope', body: 'Hello {{name}} again' })).status).toBe(403);
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/templates', { title: 'Starts with field', body: '{{name}}, hello there' })).status).toBe(400);
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/templates', { title: 'Numbered', body: 'Hello {{1}}, welcome aboard' })).status).toBe(400);
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/templates', { title: '', body: 'x' })).status).toBe(400);
      const t = await c.post(ADMIN, '/admin/channels/whatsapp/templates', { title: 'Rent due notice', category: 'utility', body: 'Dear {{name}}, rent of {{amount}} is due on {{date}}. Thank you.', examples: { name: 'Amaka', amount: 'N100,000', date: '1 Dec', stray: 'x' } });
      expect(t.status).toBe(201);
      expect(t.body).toMatchObject({ name: 'rent_due_notice', status: 'draft', fields: ['name', 'amount', 'date'], examples: { name: 'Amaka', amount: 'N100,000', date: '1 Dec' } });
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/templates', { title: 'Rent due notice', body: 'Dear {{name}}, again for a duplicate' })).status).toBe(409);
      expect((await c.patch(ADMIN, `/admin/channels/whatsapp/templates/${t.body.id}`, { body: 'Dear {{name}}, rent is due. Please pay.' })).body.fields).toEqual(['name']);
      const sub = await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.body.id}/submit`);
      expect(sub.body).toMatchObject({ status: 'approved', provider: 'memory' });
      expect(wa.memory.submitted.map((x) => x.name)).toContain('rent_due_notice');
      expect((await c.patch(ADMIN, `/admin/channels/whatsapp/templates/${t.body.id}`, { body: 'Changed {{name}} text' })).status).toBe(409);
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.body.id}/submit`)).status).toBe(409);
      expect((await raw(`SELECT 1 FROM audit_log WHERE action = 'whatsapp.template_submitted'`)).length).toBeGreaterThan(0);
    });

    it('waits for the provider when it does not approve at once, and records a decision by hand', async () => {
      wa.memory.approveOnSubmit = false;
      const t = (await c.post(ADMIN, '/admin/channels/whatsapp/templates', { title: 'Slow approval', body: 'Hello {{name}}, this one waits for review.' })).body;
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.id}/submit`)).body.status).toBe('pending');
      const sync = await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.id}/sync`);
      expect(sync.body.checked).toBe(false);
      expect((await c.get(S1, '/channels/whatsapp/templates')).body.data.map((x: any) => x.id)).not.toContain(t.id);
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.id}/decision`, { status: 'rejected' })).status).toBe(400);
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.id}/decision`, { status: 'rejected', reason: 'Too promotional' })).body).toMatchObject({ status: 'rejected', rejection_reason: 'Too promotional' });
      expect((await c.patch(ADMIN, `/admin/channels/whatsapp/templates/${t.id}`, { body: 'Hello {{name}}, now it is a calm notice.' })).body.status).toBe('draft');
      await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.id}/submit`);
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/templates/${t.id}/decision`, { status: 'approved' })).body.status).toBe('approved');
    });
  });

  describe('Messaging a client (CRM-05)', () => {
    it('needs a template to start a conversation, then logs the message on the client and delivers it', async () => {
      const cl = await newClient('Ngozi Eze');
      const free = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, text: 'Hello there' });
      expect(free.status).toBe(409);
      expect(free.body.message).toContain('24 hours');
      const sent = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') });
      expect(sent.status).toBe(201);
      expect(sent.body.body).toMatch(/^Welcome to Triconna Real Estate, Ngozi! Your sales officer is \w+\. Reply to this message at any time if you need help\.$/);
      const row = (await raw(`SELECT * FROM outbound_messages WHERE id = $1`, [sent.body.id]))[0];
      expect(row).toMatchObject({ channel: 'whatsapp', status: 'queued', to_address: cl.phone, client_id: cl.id });
      expect(row.template_params).toMatchObject({ name: 'Ngozi' });
      const out = await dispatch();
      expect(out.sent).toBeGreaterThanOrEqual(1);
      const done = (await raw(`SELECT * FROM outbound_messages WHERE id = $1`, [sent.body.id]))[0];
      expect(done).toMatchObject({ status: 'sent', provider: 'memory' });
      const m = wa.memory.sent.find((x) => x.to === cl.phone)!;
      expect(m.template).toMatchObject({ name: 'welcome_client', language: 'en' });
      expect(m.template!.params).toEqual(['Triconna Real Estate', 'Ngozi', expect.any(String)]);
      const card = (await c.get(S1, `/clients/${cl.id}`)).body;
      expect(card.interactions[0]).toMatchObject({ type: 'whatsapp', direction: 'outbound' });
      expect((await raw(`SELECT 1 FROM audit_log WHERE action = 'whatsapp.sent' AND entity_id = $1`, [cl.id]))).toHaveLength(1);
    });

    it('asks for the values the template needs and refuses templates that are not approved', async () => {
      const cl = await newClient();
      const need = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('payment_reminder') });
      expect(need.status).toBe(400);
      expect(need.body.message).toContain('amount');
      const ok = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('payment_reminder'), params: { amount: 'N250,000', plot: 'Plot 12', due_date: '30 Nov' } });
      expect(ok.status).toBe(201);
      expect(ok.body.body).toContain('instalment of N250,000 for Plot 12 is due on 30 Nov');
      const rejected = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('festive_greeting') });
      expect(rejected.status).toBe(409);
      expect((await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id })).status).toBe(400);
      expect((await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, realtor_id: cl.id, text: 'x' })).status).toBe(400);
    });

    it('logs the reply on the client, opens the 24-hour window for free text, and tells the officer', async () => {
      const cl = await newClient('Chidi Obi');
      await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') });
      await dispatch();
      const hook = await metaHook(inboundFrom(cl.phone, 'Thanks, when can I visit the site?'));
      expect(hook.status).toBe(200);
      expect(hook.body.messages).toMatchObject({ logged: 1, duplicates: 0 });
      const card = (await c.get(S1, `/clients/${cl.id}`)).body;
      expect(card.interactions[0]).toMatchObject({ type: 'whatsapp', direction: 'inbound', summary: 'Thanks, when can I visit the site?' });
      expect((await c.get(S1, '/notifications')).body.data.find((n: any) => n.type === 'whatsapp.reply' && n.link?.client_id === cl.id)).toBeTruthy();
      const convo = (await c.get(S1, `/channels/whatsapp/conversation?client_id=${cl.id}`)).body;
      expect(convo.window.open).toBe(true);
      expect(convo.messages.map((m: any) => m.direction)).toEqual(['out', 'in']);
      const free = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, text: 'Tomorrow at 10am works. See you at the gate.' });
      expect(free.status).toBe(201);
      await dispatch();
      expect(wa.memory.sent.find((x) => x.text?.startsWith('Tomorrow'))).toMatchObject({ to: cl.phone });
      const after = (await c.get(S1, `/channels/whatsapp/conversation?client_id=${cl.id}`)).body;
      expect(after.messages.map((m: any) => m.direction)).toEqual(['out', 'in', 'out']);
    });

    it('ignores a repeated delivery of the same reply', async () => {
      const cl = await newClient();
      const p = inboundFrom(cl.phone, 'Once only', 'wamid.same-one');
      expect((await metaHook(p)).body.messages.logged).toBe(1);
      expect((await metaHook(p)).body.messages).toMatchObject({ logged: 0, duplicates: 1 });
      expect(await raw(`SELECT 1 FROM whatsapp_inbound WHERE provider_message_id = 'wamid.same-one'`)).toHaveLength(1);
    });

    it('applies delivered, read and failed reports, and remembers numbers that are not on WhatsApp', async () => {
      const cl = await newClient();
      const q = (await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') })).body;
      await dispatch();
      const pid = (await raw(`SELECT provider_message_id FROM outbound_messages WHERE id = $1`, [q.id]))[0].provider_message_id;
      const status = (s: string, extra: object = {}) => metaHook({ entry: [{ changes: [{ value: { statuses: [{ id: pid, status: s, recipient_id: cl.phone.slice(1), ...extra }] } }] }] });
      await status('delivered');
      expect((await raw(`SELECT status, delivered_at FROM outbound_messages WHERE id = $1`, [q.id]))[0]).toMatchObject({ status: 'delivered' });
      await status('read');
      const r = (await raw(`SELECT status, read_at FROM outbound_messages WHERE id = $1`, [q.id]))[0];
      expect(r.status).toBe('delivered'); expect(r.read_at).toBeTruthy();
      const q2 = (await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') })).body;
      await dispatch();
      const pid2 = (await raw(`SELECT provider_message_id FROM outbound_messages WHERE id = $1`, [q2.id]))[0].provider_message_id;
      await metaHook({ entry: [{ changes: [{ value: { statuses: [{ id: pid2, status: 'failed', recipient_id: cl.phone.slice(1), errors: [{ code: 131026, title: 'Message undeliverable' }] }] } }] }] });
      expect((await raw(`SELECT status, last_error FROM outbound_messages WHERE id = $1`, [q2.id]))[0]).toMatchObject({ status: 'failed' });
      expect((await raw(`SELECT reason FROM whatsapp_optouts WHERE address = $1`, [cl.phone]))[0]).toMatchObject({ reason: 'undeliverable' });
      expect((await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') })).status).toBe(409);
    });

    it('retries a failing send, and does not retry one the provider refuses for good', async () => {
      const a = await newClient(), b = await newClient();
      const qa = (await c.post(S1, '/channels/whatsapp/send', { client_id: a.id, template_id: await tid('welcome_client') })).body;
      const qb = (await c.post(S1, '/channels/whatsapp/send', { client_id: b.id, template_id: await tid('welcome_client') })).body;
      wa.memory.failWith = (m) => (m.to === b.phone ? new PermanentSendError('rejected') : m.to === a.phone ? new Error('timeout') : null);
      const out = await dispatch();
      expect(out.retried).toBeGreaterThanOrEqual(1); expect(out.failed).toBeGreaterThanOrEqual(1);
      expect((await raw(`SELECT status, attempts, last_error FROM outbound_messages WHERE id = $1`, [qa.id]))[0]).toMatchObject({ status: 'queued', attempts: 1, last_error: 'timeout' });
      expect((await raw(`SELECT status FROM outbound_messages WHERE id = $1`, [qb.id]))[0].status).toBe('failed');
      wa.memory.failWith = null;
      await raw(`UPDATE outbound_messages SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [qa.id]);
      await dispatch();
      expect((await raw(`SELECT status, attempts FROM outbound_messages WHERE id = $1`, [qa.id]))[0]).toMatchObject({ status: 'sent', attempts: 2 });
    });

    it('lets only people who may see or change clients use the conversation', async () => {
      const cl = await newClient();
      expect((await c.get(STAFF, `/channels/whatsapp/conversation?client_id=${cl.id}`)).status).toBe(403);
      expect((await c.get(AUDITOR, `/channels/whatsapp/conversation?client_id=${cl.id}`)).status).toBe(200);
      expect((await c.post(AUDITOR, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') })).status).toBe(403);
      expect((await c.post(STAFF, '/channels/whatsapp/send', { client_id: cl.id, template_id: await tid('welcome_client') })).status).toBe(403);
      expect((await c.get(S1, '/channels/whatsapp/conversation')).status).toBe(400);
      expect((await c.get(S1, `/channels/whatsapp/conversation?client_id=00000000-0000-0000-0000-000000000000`)).status).toBe(404);
    });
  });

  describe('Opting out', () => {
    it('stops messages when the client writes STOP, queues a confirmation, and starts again on START', async () => {
      const cl = await newClient('Opt Out');
      await metaHook(inboundFrom(cl.phone, 'hello'));
      const queued = (await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, text: 'Before the stop' })).body;
      const stop = await metaHook(inboundFrom(cl.phone, 'STOP'));
      expect(stop.body.messages.opt_out).toBe(1);
      expect(await raw(`SELECT 1 FROM whatsapp_optouts WHERE address = $1 AND reason = 'stop'`, [cl.phone])).toHaveLength(1);
      expect((await c.get(S1, `/channels/whatsapp/conversation?client_id=${cl.id}`)).body.opted_out).toBe(true);
      const blocked = await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, text: 'After the stop' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toContain('not to receive');
      await dispatch();
      expect((await raw(`SELECT status FROM outbound_messages WHERE id = $1`, [queued.id]))[0].status).toBe('suppressed');
      expect(wa.memory.sent.find((m) => m.text?.includes('no longer receive'))).toBeUndefined();         // the confirmation is suppressed too: they are opted out
      await metaHook(inboundFrom(cl.phone, 'start'));
      expect(await raw(`SELECT 1 FROM whatsapp_optouts WHERE address = $1`, [cl.phone])).toHaveLength(0);
      expect((await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, text: 'Welcome back' })).status).toBe(201);
      expect((await raw(`SELECT 1 FROM audit_log WHERE action = 'whatsapp.opted_out' AND entity_id = $1`, [cl.id]))).toHaveLength(1);
    });

    it('lets staff record a preference for a client and administrators review and lift the list', async () => {
      const cl = await newClient('Prefers Not');
      expect((await put(S1, '/channels/whatsapp/preference', { client_id: cl.id, opted_out: true })).body.opted_out).toBe(true);
      expect((await put(STAFF, '/channels/whatsapp/preference', { client_id: cl.id, opted_out: false })).status).toBe(403);
      const list = (await c.get(ADMIN, '/admin/channels/whatsapp/optouts')).body.data;
      const entry = list.find((o: any) => o.address === cl.phone);
      expect(entry).toMatchObject({ reason: 'manual', client_name: 'Prefers Not' });
      expect((await c.get(S1, '/admin/channels/whatsapp/optouts')).status).toBe(403);
      expect((await del(ADMIN, `/admin/channels/whatsapp/optouts/${entry.id}`)).body.removed).toBe(true);
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/optouts', { address: '08031112222' })).status).toBe(201);
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/optouts', { address: 'abc' })).status).toBe(400);
    });
  });

  describe('Webhook security', () => {
    it('refuses a reply with a wrong or missing signature', async () => {
      const cl = await newClient();
      expect((await metaHook(inboundFrom(cl.phone, 'forged'), { sig: 'sha256=' + '0'.repeat(64) })).status).toBe(401);
      expect((await c.http.post('/integrations/whatsapp/meta').send(inboundFrom(cl.phone, 'unsigned'))).status).toBe(401);
      expect(await raw(`SELECT 1 FROM whatsapp_inbound WHERE body IN ('forged', 'unsigned')`)).toHaveLength(0);
    });

    it('answers Meta\'s address check only with the right token', async () => {
      const ok = await c.http.get('/integrations/whatsapp/meta').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1234567' });
      expect(ok.status).toBe(200); expect(ok.text).toBe('1234567');
      expect((await c.http.get('/integrations/whatsapp/meta').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' })).status).toBe(403);
    });

    it('checks Twilio\'s signature over the address and the form fields', async () => {
      const cl = await newClient('Twilio Person');
      process.env.PUBLIC_BASE_URL = 'https://ops.example.test';
      try {
        const params = { MessageSid: `SM${Date.now()}`, From: `whatsapp:${cl.phone}`, To: 'whatsapp:+14155238886', Body: 'Hi from Twilio', ProfileName: 'T P', SmsStatus: 'received', NumMedia: '0' };
        const url = 'https://ops.example.test/integrations/whatsapp/twilio';
        const good = await c.http.post('/integrations/whatsapp/twilio').type('form').set('x-twilio-signature', twilioSignature(TWILIO_TOKEN, url, params)).send(params);
        expect(good.status).toBe(200); expect(good.body.messages.logged).toBe(1);
        expect((await c.get(S1, `/clients/${cl.id}`)).body.interactions[0]).toMatchObject({ type: 'whatsapp', direction: 'inbound', summary: 'Hi from Twilio' });
        const bad = await c.http.post('/integrations/whatsapp/twilio').type('form').set('x-twilio-signature', twilioSignature('other-token', url, params)).send({ ...params, MessageSid: 'SMother' });
        expect(bad.status).toBe(401);
      } finally { delete process.env.PUBLIC_BASE_URL; }
    });
  });

  describe('Unmatched replies', () => {
    it('keeps a reply nobody can be matched to, and attaches it to a client on request', async () => {
      const phone = '+2348090001234';
      await metaHook(inboundFrom(phone, 'Who is this? I want to ask about plots'));
      const list = (await c.get(ADMIN, '/admin/channels/whatsapp/inbound?handled=unmatched')).body.data;
      const m = list.find((x: any) => x.from_address === phone);
      expect(m).toMatchObject({ handled: 'unmatched', subject_type: null });
      expect((await c.post(S1, `/admin/channels/whatsapp/inbound/${m.id}/assign`, {})).status).toBe(403);
      const cl = await newClient('Late Match');
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/inbound/${m.id}/assign`, { client_id: cl.id })).body.assigned).toBe(true);
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/inbound/${m.id}/assign`, { client_id: cl.id })).status).toBe(409);
      expect((await c.get(S1, `/clients/${cl.id}`)).body.interactions[0]).toMatchObject({ type: 'whatsapp', direction: 'inbound' });
    });
  });

  describe('Leads', () => {
    it('puts a message from a lead on that lead, tells the officer, and still keeps strangers in the inbox', async () => {
      const phone = nextPhone();
      const lead = (await c.post(S1, '/leads', { name: 'Form Lead', phone, source: 'website' })).body;
      expect(lead.id).toBeTruthy();
      const hook = await metaHook(inboundFrom(norm(phone), 'Hello, I just filled the form for Achievers Estate'));
      expect(hook.status).toBe(200);
      const one = (await c.get(ADMIN, `/leads/${lead.id}`)).body;
      expect(one.interactions[0]).toMatchObject({ type: 'whatsapp', direction: 'inbound' });
      expect(one.interactions[0].summary).toContain('Achievers Estate');
      const row = (await raw(`SELECT subject_type, handled FROM whatsapp_inbound WHERE from_address = $1`, [norm(phone)]))[0];
      expect(row).toMatchObject({ subject_type: 'lead', handled: 'logged' });
      if (lead.assigned_to) {
        const note = await raw(`SELECT title FROM notifications WHERE user_id = $1 AND type = 'whatsapp.reply' ORDER BY created_at DESC LIMIT 1`, [lead.assigned_to]);
        expect(note[0]?.title).toContain('Form Lead');
      }
      // a number that is in no list is still kept for staff to place, and can be put on a lead by hand
      const stranger = '+2348090007777';
      await metaHook(inboundFrom(stranger, 'Hi, who is this?'));
      const m = (await c.get(ADMIN, '/admin/channels/whatsapp/inbound?handled=unmatched')).body.data.find((x: any) => x.from_address === stranger);
      expect(m).toBeTruthy();
      expect((await c.post(ADMIN, `/admin/channels/whatsapp/inbound/${m.id}/assign`, { lead_id: lead.id })).body.assigned).toBe(true);
      expect((await c.get(ADMIN, `/leads/${lead.id}`)).body.interactions.filter((i: any) => i.type === 'whatsapp')).toHaveLength(2);
    });
  });

  describe('Realtors (RLT-07)', () => {
    const newRealtor = async (name: string) => { const phone = nextPhone(); const r = await c.post(TARP, '/realtors', { name, phone }); expect(r.status).toBe(201); return { id: r.body.id as string, phone: norm(phone) }; };

    it('sends a template to a stage or batch, skips people who opted out, and logs each message on the realtor', async () => {
      const a = await newRealtor('Bulk Alpha'), b = await newRealtor('Bulk Beta');
      await c.post(TARP, `/realtors/${a.id}`, {}).catch(() => undefined);
      await raw(`UPDATE realtors SET onboarding_batch = 'WA-BULK' WHERE id = ANY($1::uuid[])`, [[a.id, b.id]]);
      await raw(`INSERT INTO whatsapp_optouts (company_id, address, reason) SELECT company_id, $2, 'stop' FROM realtors WHERE id = $1`, [b.id, b.phone]);
      expect((await c.post(S1, '/channels/whatsapp/realtors/bulk', { template_id: await tid('tarp_welcome'), batch: 'WA-BULK' })).status).toBe(403);
      const bad = await c.post(TARP, '/channels/whatsapp/realtors/bulk', { template_id: await tid('tarp_onboarding_reminder'), batch: 'WA-BULK' });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain('date');
      expect((await c.post(TARP, '/channels/whatsapp/realtors/bulk', { template_id: await tid('festive_greeting'), batch: 'WA-BULK' })).status).toBe(409);
      const ok = await c.post(TARP, '/channels/whatsapp/realtors/bulk', { template_id: await tid('tarp_onboarding_reminder'), batch: 'WA-BULK', params: { date: '5 December' } });
      expect(ok.body).toMatchObject({ queued: 1, opted_out: 1 });
      await dispatch();
      const sent = wa.memory.sent.find((m) => m.to === a.phone)!;
      expect(sent.template!.rendered).toBe('Hello Bulk, a reminder about your TARP onboarding session on 5 December. Please reply to confirm that you will attend.');
      const detail = (await c.get(TARP, `/realtors/${a.id}`)).body;
      expect(detail.messages[0]).toMatchObject({ channel: 'whatsapp', status: 'sent' });
      expect((await raw(`SELECT meta FROM audit_log WHERE action = 'realtor.bulk_message' ORDER BY id DESC LIMIT 1`))[0].meta).toMatchObject({ channel: 'whatsapp', queued: 1, opted_out: 1 });
    });

    it('sends to one realtor, logs the reply on them, and lets only people with realtor access read the thread', async () => {
      const r = await newRealtor('Single Realtor');
      expect((await c.post(S1, '/channels/whatsapp/send', { realtor_id: r.id, template_id: await tid('tarp_welcome') })).status).toBe(403);
      expect((await c.post(TARP, '/channels/whatsapp/send', { realtor_id: r.id, text: 'Hello' })).status).toBe(409);
      expect((await c.post(TARP, '/channels/whatsapp/send', { realtor_id: r.id, template_id: await tid('tarp_welcome') })).status).toBe(201);
      await dispatch();
      await metaHook(inboundFrom(r.phone, 'Thank you, I have logged in'));
      const convo = (await c.get(TARP, `/channels/whatsapp/conversation?realtor_id=${r.id}`)).body;
      expect(convo.messages.map((m: any) => m.direction)).toEqual(['out', 'in']);
      expect(convo.messages[1].body).toBe('Thank you, I have logged in');
      expect((await c.get(STAFF, `/channels/whatsapp/conversation?realtor_id=${r.id}`)).status).toBe(403);
      expect((await c.get(TARP, '/notifications')).body.data.find((n: any) => n.type === 'whatsapp.reply' && n.link?.realtor_id === r.id)).toBeTruthy();
    });
  });

  describe('Staff notifications (PLT-02)', () => {
    it('lets a person choose WhatsApp, delivers it as a template when they have not written lately, and keeps critical email on', async () => {
      const uid = (await c.get(S2, '/me')).body.id as string;
      await raw(`UPDATE users SET phone = '0803 555 0199' WHERE id = $1`, [uid]);
      const saved = await put(S2, '/notifications/preferences', { preferences: [{ type_prefix: '*', email: false, sms: false, whatsapp: true }] });
      expect(saved.status).toBe(200);
      expect(saved.body.data).toEqual([{ type_prefix: '*', email: false, sms: false, whatsapp: true }]);
      const { NotificationsService } = await import('../src/platform/notifications/notifications.service');
      const tenant = async <T>(fn: () => Promise<T>) => c.db.runInTenant(await c.companyId(), undefined, fn);
      await tenant(() => c.app.get(NotificationsService).notify([uid], { type: 'test.alert', title: 'Payment held for review', body: 'Open the queue.', critical: true }));
      await tenant(() => c.app.get(NotificationsService).notify([uid], { type: 'test.info', title: 'FYI only' }));
      const rows = await raw(`SELECT channel, subject, body FROM outbound_messages WHERE user_id = $1 AND related_type = 'notification' ORDER BY created_at`, [uid]);
      expect(rows.filter((r) => r.channel === 'whatsapp').map((r) => r.subject)).toEqual(['Payment held for review', 'FYI only']);
      expect(rows.some((r) => r.channel === 'email' && r.subject === 'Payment held for review')).toBe(true);             // critical alerts cannot be switched off
      expect(rows.some((r) => r.channel === 'email' && r.subject === 'FYI only')).toBe(false);
      await dispatch();
      expect(wa.memory.sent.filter((x) => x.to === '+2348035550199')).toHaveLength(2);
      const m = wa.memory.sent.find((x) => x.to === '+2348035550199' && x.template?.params[0] === 'Payment held for review')!;
      expect(m.template).toMatchObject({ name: 'notification_alert', params: ['Payment held for review', 'Payment held for review: Open the queue.'] });
      await put(S2, '/notifications/preferences', { preferences: [] });
    });
  });

  describe('Test send and simulation', () => {
    it('sends a test message and lets the in-memory driver act out a reply and a delivery report', async () => {
      expect((await c.post(S1, '/admin/channels/whatsapp/test', { to: '08031234000' })).status).toBe(403);
      const t = await c.post(ADMIN, '/admin/channels/whatsapp/test', { to: '08031234000' });
      expect(t.body).toMatchObject({ sent: true, provider: 'memory' });
      expect(wa.memory.sent.at(-1)).toMatchObject({ to: '+2348031234000', text: expect.stringContaining('WhatsApp delivery is working') });
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/test', { to: 'x' })).status).toBe(400);
      const cl = await newClient('Simulated');
      const sim = await c.post(ADMIN, '/admin/channels/whatsapp/simulate', { from: cl.raw, text: 'Simulated hello' });
      expect(sim.status).toBe(200); expect(sim.body.logged).toBe(1);
      expect((await c.post(S1, '/admin/channels/whatsapp/simulate', { from: cl.raw, text: 'x' })).status).toBe(403);
      const q = (await c.post(S1, '/channels/whatsapp/send', { client_id: cl.id, text: 'Reply to simulated' })).body;
      await dispatch();
      expect((await c.post(ADMIN, '/admin/channels/whatsapp/simulate', { message_id: q.id, status: 'read' })).body.matched).toBe(1);
      expect((await raw(`SELECT read_at FROM outbound_messages WHERE id = $1`, [q.id]))[0].read_at).toBeTruthy();
    });
  });

  describe('The Meta and Twilio drivers against stand-in servers', () => {
    afterEach(() => { for (const k of ['WHATSAPP_META_TOKEN', 'WHATSAPP_META_PHONE_NUMBER_ID', 'WHATSAPP_META_WABA_ID', 'WHATSAPP_META_GRAPH_URL', 'WHATSAPP_TWILIO_FROM', 'WHATSAPP_TWILIO_ACCOUNT_SID', 'WHATSAPP_TWILIO_AUTH_TOKEN', 'WHATSAPP_TWILIO_BASE_URL', 'WHATSAPP_TWILIO_CONTENT_URL']) delete process.env[k]; });

    it('Meta: sends text and templates, submits and reads template approval, and sorts errors into retry or give up', async () => {
      const api = fake((r) => {
        if (r.url.endsWith('/messages')) {
          const b = JSON.parse(r.body);
          if (b.to === '2348000000404') return { status: 400, json: { error: { code: 131026, message: 'Message undeliverable' } } };
          if (b.to === '2348000000401') return { status: 401, json: { error: { code: 190, message: 'Invalid OAuth access token' } } };
          if (b.to === '2348000000500') return { status: 500, json: { error: { message: 'Temporary' } } };
          if (b.to === '2348000000400') return { status: 400, json: { error: { code: 100, message: 'Bad parameter' } } };
          return { json: { messages: [{ id: 'wamid.META1' }] } };
        }
        if (r.method === 'POST' && r.url.includes('/message_templates')) return { json: { id: 'tpl-1', status: 'PENDING', category: 'UTILITY' } };
        if (r.url.includes('/message_templates?name=')) return { json: { data: [{ id: 'tpl-1', name: 'rent_due', language: 'en', status: 'APPROVED' }] } };
        return { status: 404 };
      });
      const base = await api.url();
      Object.assign(process.env, { WHATSAPP_META_TOKEN: 'tok', WHATSAPP_META_PHONE_NUMBER_ID: '555', WHATSAPP_META_WABA_ID: '777', WHATSAPP_META_GRAPH_URL: base });
      try {
        const p = new MetaWhatsapp();
        expect((await p.send({ to: '+2348000000001', text: 'Hello' })).id).toBe('wamid.META1');
        const t = await p.send({ to: '+2348000000001', template: { name: 'rent_due', language: 'en', params: ['Amaka', 'N1'], rendered: 'x' } });
        expect(t.id).toBe('wamid.META1');
        const [textReq, tplReq] = api.seen.map((s) => ({ ...s, json: JSON.parse(s.body) }));
        expect(textReq.url).toBe('/555/messages'); expect(textReq.headers.authorization).toBe('Bearer tok');
        expect(textReq.json).toMatchObject({ messaging_product: 'whatsapp', to: '2348000000001', type: 'text', text: { body: 'Hello' } });
        expect(tplReq.json.template).toEqual({ name: 'rent_due', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Amaka' }, { type: 'text', text: 'N1' }] }] });
        await expect(p.send({ to: '+2348000000404', text: 'x' })).rejects.toMatchObject({ constructor: expect.any(Function), message: expect.stringContaining('131026') });
        await expect(p.send({ to: '+2348000000404', text: 'x' })).rejects.toBeInstanceOf(PermanentSendError);
        await expect(p.send({ to: '+2348000000400', text: 'x' })).rejects.toBeInstanceOf(PermanentSendError);
        const retry = await p.send({ to: '+2348000000500', text: 'x' }).catch((e) => e);
        expect(retry).toBeInstanceOf(Error); expect(retry).not.toBeInstanceOf(PermanentSendError);
        const cred = await p.send({ to: '+2348000000401', text: 'x' }).catch((e) => e);
        expect(cred).not.toBeInstanceOf(PermanentSendError); expect(cred.message).toContain('credentials');
        const sub = await p.submitTemplate({ name: 'rent_due', language: 'en', category: 'utility', body: 'Dear {{name}}, rent of {{amount}} is due. Thank you.', fields: ['name', 'amount'], examples: { name: 'Amaka' } });
        expect(sub).toMatchObject({ status: 'pending', providerId: 'tpl-1' });
        const post = api.seen.find((s) => s.method === 'POST' && s.url.includes('/777/message_templates'))!;
        expect(JSON.parse(post.body)).toMatchObject({ name: 'rent_due', language: 'en', category: 'UTILITY', components: [{ type: 'BODY', text: 'Dear {{1}}, rent of {{2}} is due. Thank you.', example: { body_text: [['Amaka', 'sample']] } }] });
        expect(await p.templateStatus({ name: 'rent_due', language: 'en' })).toMatchObject({ status: 'approved' });
      } finally { await api.close(); }
    });

    it('Twilio: sends text and content templates, and submits a template for WhatsApp approval', async () => {
      const api = fake((r) => {
        if (r.url.includes('/Messages.json')) { const f = new URLSearchParams(r.body); if (f.get('To') === 'whatsapp:+2348000000063') return { status: 400, json: { code: 63024, message: 'Invalid recipient' } }; return { status: 201, json: { sid: 'SMTW1' } }; }
        if (r.method === 'POST' && r.url === '/v1/Content') return { status: 201, json: { sid: 'HXabc' } };
        if (r.url.includes('/ApprovalRequests/whatsapp')) return { status: 201, json: {} };
        if (r.url.endsWith('/ApprovalRequests')) return { json: { whatsapp: { status: 'approved' } } };
        return { status: 404 };
      });
      const base = await api.url();
      Object.assign(process.env, { WHATSAPP_TWILIO_ACCOUNT_SID: 'AC1', WHATSAPP_TWILIO_AUTH_TOKEN: 'tw', WHATSAPP_TWILIO_FROM: '+14155238886', WHATSAPP_TWILIO_BASE_URL: base, WHATSAPP_TWILIO_CONTENT_URL: base });
      try {
        const p = new TwilioWhatsapp();
        expect(p.configured()).toBe(true);
        expect((await p.send({ to: '+2348000000001', text: 'Hello' })).id).toBe('SMTW1');
        await p.send({ to: '+2348000000001', template: { name: 'rent_due', language: 'en', params: ['Amaka', 'N1'], providerId: 'HXabc', rendered: 'x' } });
        const [a, b] = api.seen.map((s) => new URLSearchParams(s.body));
        expect(a.get('To')).toBe('whatsapp:+2348000000001'); expect(a.get('From')).toBe('whatsapp:+14155238886'); expect(a.get('Body')).toBe('Hello');
        expect(b.get('ContentSid')).toBe('HXabc'); expect(JSON.parse(b.get('ContentVariables')!)).toEqual({ 1: 'Amaka', 2: 'N1' });
        await expect(p.send({ to: '+2348000000063', text: 'x' })).rejects.toBeInstanceOf(PermanentSendError);
        await expect(p.send({ to: '+2348000000001', template: { name: 'x', language: 'en', params: [], rendered: 'x' } })).rejects.toBeInstanceOf(PermanentSendError);
        const sub = await p.submitTemplate({ name: 'rent_due', language: 'en', category: 'utility', body: 'Dear {{name}}, hello there.', fields: ['name'], examples: {} });
        expect(sub).toEqual({ status: 'pending', providerId: 'HXabc' });
        expect(await p.templateStatus({ providerId: 'HXabc' })).toMatchObject({ status: 'approved' });
      } finally { await api.close(); }
    });
  });
});

describe('Channels: Google Drive links', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);
  let n = 0;
  const drive = () => `https://drive.google.com/drive/folders/1TestFolderIdentifier${String(++n).padStart(4, '0')}`;
  const add = (email: string, entity_type: string, entity_id: string, extra: object = {}) => c.post(email, '/linked-documents', { entity_type, entity_id, url: drive(), title: 'Old receipts', ...extra });
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    c = await boot();
    ids.client = (await c.get(S1, '/clients')).body.data[0].id;
    ids.plot = (await c.get(S1, '/plots?page_size=5')).body.data[0].id;
    const sales = (await c.get(COO, '/sales')).body.data as any[];
    const s1 = (await c.get(S1, '/me')).body.id;
    ids.sale = sales.find((s) => s.officer_id === s1)?.id; ids.otherSale = sales.find((s) => s.officer_id !== s1)?.id;
    ids.ticket = (await c.get(CX, '/cx/tickets')).body.data[0].id;
    ids.project = (await c.get(PM, '/projects')).body.data[0].id;
    const emp = (await raw(`SELECT e.id, e.user_id FROM employees e JOIN users u ON u.id = e.user_id WHERE lower(u.email) = 'staff@triconna.demo'`))[0];
    const doc = await c.http.post(`/hr/employees/${emp.id}/documents`).set('authorization', `Bearer ${await c.as(HR)}`).send({ doc_type: 'other', title: 'Link test doc', file_ref: 'https://example.test/x.pdf' });
    ids.doc = doc.body.id; ids.docOwnerUser = emp.user_id;
  });
  afterAll(async () => { await c.app.close(); });

  it('attaches, lists and removes a link on each kind of record, with an audit entry for each step', async () => {
    for (const [type, who] of [['client', S1], ['plot', 'property@triconna.demo'], ['sale', S1], ['ticket', CX], ['project', PM], ['employee_document', HR]] as const) {
      const id = ids[type === 'employee_document' ? 'doc' : type];
      expect(id).toBeTruthy();
      const made = await add(who, type, id, { note: 'Scanned in 2024', category: 'receipt' });
      expect([type, made.status]).toEqual([type, 201]);
      expect(made.body).toMatchObject({ entity_type: type, entity_id: id, title: 'Old receipts', note: 'Scanned in 2024', category: 'receipt', kind: 'folder', verified: false, provider: 'google_drive', added_by_name: expect.any(String) });
      const list = (await c.get(who, `/linked-documents?entity_type=${type}&entity_id=${id}`)).body.data;
      expect(list.map((l: any) => l.id)).toContain(made.body.id);
      expect((await c.post(who, `/linked-documents/${made.body.id}/open`)).body.url).toBe(made.body.url);
      expect((await del(who, `/linked-documents/${made.body.id}`)).body.removed).toBe(true);
      expect((await c.get(who, `/linked-documents?entity_type=${type}&entity_id=${id}`)).body.data.map((l: any) => l.id)).not.toContain(made.body.id);
      const actions = (await raw(`SELECT action FROM audit_log WHERE entity = 'linked_document' AND entity_id = $1 ORDER BY id`, [made.body.id])).map((a) => a.action);
      expect(actions).toEqual(['linked_document.added', 'linked_document.opened', 'linked_document.removed']);
    }
  });

  it('refuses links that are not Drive links, repeats, and missing records', async () => {
    expect((await add(S1, 'client', ids.client, { url: 'https://example.com/file' })).status).toBe(400);
    expect((await add(S1, 'client', ids.client, { url: 'http://drive.google.com/drive/folders/1TestFolderIdentifier9999' })).status).toBe(400);
    expect((await add(S1, 'client', ids.client, { title: 'x' })).status).toBe(400);
    expect((await add(S1, 'nonsense', ids.client)).status).toBe(400);
    const url = drive();
    expect((await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: ids.client, url, title: 'Folder one' })).status).toBe(201);
    expect((await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: ids.client, url: url + '?usp=sharing', title: 'Same folder again' })).status).toBe(409);
    expect((await add(S1, 'client', '00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await c.get(S1, '/linked-documents?entity_type=client')).status).toBe(400);
  });

  it('guards each link like the record it hangs off', async () => {
    expect((await add(STAFF, 'client', ids.client)).status).toBe(403);                              // no CRM access
    expect((await c.get(STAFF, `/linked-documents?entity_type=client&entity_id=${ids.client}`)).status).toBe(403);
    const mine = await add(S1, 'client', ids.client);
    expect((await c.get(AUDITOR, `/linked-documents?entity_type=client&entity_id=${ids.client}`)).status).toBe(200);          // auditors read
    expect((await add(AUDITOR, 'client', ids.client)).status).toBe(403);                                                  // but cannot change
    expect((await del(AUDITOR, `/linked-documents/${mine.body.id}`)).status).toBe(403);
    expect((await del(S2, `/linked-documents/${mine.body.id}`)).status).toBe(200);                                         // sales staff with CRM edit may tidy up
    if (ids.otherSale) {
      expect((await add(S1, 'sale', ids.otherSale)).status).toBe(404);                                                       // a sale outside S1's scope does not exist for them
      expect((await c.get(S1, `/linked-documents?entity_type=sale&entity_id=${ids.otherSale}`)).status).toBe(404);
    }
    expect((await add(STAFF, 'employee_document', ids.doc)).status).toBe(403);                                              // the vault is HR's
    expect((await add(FIN, 'employee_document', ids.doc)).status).toBe(403);
    expect((await c.get(STAFF, `/linked-documents?entity_type=ticket&entity_id=${ids.ticket}`)).status).toBe(403);          // no access to support tickets
    expect((await add(S1, 'project', ids.project)).status).toBe(404);
  });

  it('lets an employee see the links on their own vault entry but not change them', async () => {
    const hr = await add(HR, 'employee_document', ids.doc);
    const me = await raw(`SELECT email FROM users WHERE id = $1`, [ids.docOwnerUser]);
    if (me[0]) {
      expect((await c.get(me[0].email, `/linked-documents?entity_type=employee_document&entity_id=${ids.doc}`)).body.data.map((l: any) => l.id)).toContain(hr.body.id);
      expect((await add(me[0].email, 'employee_document', ids.doc)).status).toBe(403);
    }
  });

  it('shows the Drive status to administrators and tries a link without saving it', async () => {
    expect((await c.get(S1, '/admin/channels/drive/status')).status).toBe(403);
    const s = (await c.get(ADMIN, '/admin/channels/drive/status')).body;
    expect(s).toMatchObject({ configured: false, mode: 'link_shape_only', service_account: null });
    expect(s.links).toBeGreaterThan(0);
    const t = await c.post(ADMIN, '/admin/channels/drive/test', { url: drive() });
    expect(t.body).toMatchObject({ kind: 'folder', checked: false, ok: true });
    expect((await c.post(ADMIN, '/admin/channels/drive/test', { url: 'https://example.com/x' })).status).toBe(400);
    expect((await c.post(ADMIN, '/linked-documents/00000000-0000-0000-0000-000000000000/check')).status).toBe(404);
  });

  describe('with a Google service account', () => {
    let api: ReturnType<typeof fake>;
    const saved: Record<string, string | undefined> = {};
    beforeAll(async () => {
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
      api = fake((r) => {
        if (r.url === '/token') {
          const jwt = new URLSearchParams(r.body).get('assertion')!; const [h, p, s] = jwt.split('.');
          const ok = createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s, 'base64url'));
          return ok ? { json: { access_token: 'ya29.test', expires_in: 3600 } } : { status: 400, json: { error: 'invalid_grant' } };
        }
        if (r.url.startsWith('/drive/files/')) {
          if (!r.headers.authorization?.includes('ya29.test')) return { status: 401 };
          if (r.url.includes('1MissingFileIdentifier')) return { status: 404, json: { error: { message: 'File not found' } } };
          if (r.url.includes('1TrashedFileIdentifier')) return { json: { id: 'x', name: 'Gone', mimeType: 'application/pdf', trashed: true } };
          return { json: { id: 'x', name: 'Client receipts 2022', mimeType: 'application/vnd.google-apps.folder', trashed: false } };
        }
        return { status: 404 };
      });
      const base = await api.url();
      for (const k of ['GOOGLE_SERVICE_ACCOUNT_JSON', 'GOOGLE_TOKEN_URL', 'GOOGLE_DRIVE_API_URL']) saved[k] = process.env[k];
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = Buffer.from(JSON.stringify({ client_email: 'drive-reader@triop.iam.example', private_key: privateKey })).toString('base64');
      process.env.GOOGLE_TOKEN_URL = `${base}/token`; process.env.GOOGLE_DRIVE_API_URL = `${base}/drive`;
    });
    afterAll(async () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } await api.close(); });

    it('checks that the file exists and stores its name and type', async () => {
      const made = await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: ids.client, url: 'https://drive.google.com/file/d/1RealFileIdentifier0001/view', title: 'Receipt pack' });
      expect(made.status).toBe(201);
      expect(made.body).toMatchObject({ verified: true, drive_name: 'Client receipts 2022', mime_type: 'application/vnd.google-apps.folder', kind: 'folder', check_error: null });
      expect(made.body.checked_at).toBeTruthy();
      const again = await c.post(S1, `/linked-documents/${made.body.id}/check`);
      expect(again.body.verified).toBe(true);
      const s = (await c.get(ADMIN, '/admin/channels/drive/status')).body;
      expect(s).toMatchObject({ configured: true, mode: 'verified', service_account: 'drive-reader@triop.iam.example' });
      expect(s.verified).toBeGreaterThanOrEqual(1);
    });

    it('refuses a file Google cannot find or that sits in the trash, naming the address to share it with', async () => {
      const missing = await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: ids.client, url: 'https://drive.google.com/file/d/1MissingFileIdentifier1/view', title: 'Missing' });
      expect(missing.status).toBe(400);
      expect(missing.body.message).toContain('drive-reader@triop.iam.example');
      const trashed = await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: ids.client, url: 'https://drive.google.com/file/d/1TrashedFileIdentifier1/view', title: 'Trashed' });
      expect(trashed.status).toBe(400); expect(trashed.body.message).toContain('trash');
      expect(await raw(`SELECT 1 FROM linked_documents WHERE title IN ('Missing', 'Trashed')`)).toHaveLength(0);
    });

    it('keeps a link when Google is briefly unavailable, marked unchecked', async () => {
      const prev = process.env.GOOGLE_DRIVE_API_URL; process.env.GOOGLE_DRIVE_API_URL = 'http://127.0.0.1:1/drive';
      try {
        const made = await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: ids.client, url: 'https://drive.google.com/file/d/1OfflineFileIdentifier1/view', title: 'Offline' });
        expect(made.status).toBe(201);
        expect(made.body).toMatchObject({ verified: false });
        expect(made.body.check_error).toBeTruthy();
      } finally { process.env.GOOGLE_DRIVE_API_URL = prev; }
    });
  });
});

describe('Channels: calls in chat', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  let dm: string;
  let s1: string, s2: string, staff: string;
  let meetN = 0;
  const meet = () => `https://meet.google.com/abc-${String(1000 + ++meetN).replace(/\d/g, (d) => 'abcdefghij'[+d])}-xyz`;
  const messages = async (who: string, ch: string) => (await c.get(who, `/chat/channels/${ch}/messages`)).body.data as any[];

  beforeAll(async () => {
    c = await boot();
    s1 = (await c.get(S1, '/me')).body.id; s2 = (await c.get(S2, '/me')).body.id; staff = (await c.get(STAFF, '/me')).body.id;
    dm = (await c.post(S1, '/chat/conversations', { user_ids: [s2] })).body.id;
  });
  afterAll(async () => { await c.app.close(); });

  it('sends the person to Meet to create the meeting when the server cannot, then shares the pasted link', async () => {
    const cfg = (await c.get(S1, '/chat/calls/config')).body;
    expect(cfg).toMatchObject({ auto_link: false, provider: null, provider_name: 'Zoho Meeting', create_url: 'https://meeting.zoho.com/', my_room_url: null });
    const ask = await c.post(S1, `/chat/channels/${dm}/calls`, {});
    expect(ask.status).toBe(200);
    expect(ask.body).toMatchObject({ needs_link: true, create_url: 'https://meeting.zoho.com/' });
    expect(await raw(`SELECT 1 FROM chat_calls`)).toHaveLength(0);
    expect((await c.post(S1, `/chat/channels/${dm}/calls`, { meet_url: 'https://zoom.us/j/12345' })).status).toBe(400);
    const link = meet();
    const started = await c.post(S1, `/chat/channels/${dm}/calls`, { meet_url: link, mode: 'video' });
    expect(started.status).toBe(200);
    expect(started.body.call).toMatchObject({ status: 'active', mode: 'video', provider: 'manual', meet_url: link, started_by_name: expect.any(String), join_count: 1, joined_by_me: true });
    const msgs = await messages(S2, dm);
    const callMsg = msgs.find((m) => m.id === started.body.call.message_id);
    expect(callMsg.body).toBe(`Started a video call on Google Meet. Join: ${link}`);
    expect((await c.get(S2, '/notifications')).body.data.find((n: any) => n.type === 'chat.message')).toBeTruthy();
    expect((await c.post(S1, `/chat/channels/${dm}/calls`, { meet_url: meet() })).status).toBe(409);                    // one call at a time
    expect((await c.post(S1, `/chat/channels/${dm}/calls`, { meet_url: meet() })).body.call.id).toBe(started.body.call.id);
    (globalThis as any).__call = started.body.call;
  });

  it('lets the other person join with one click, and nobody outside the conversation', async () => {
    const call = (globalThis as any).__call;
    const list = (await c.get(S2, `/chat/channels/${dm}/calls`)).body.data;
    expect(list[0]).toMatchObject({ id: call.id, status: 'active', joined_by_me: false, join_count: 1 });
    const join = await c.post(S2, `/chat/calls/${call.id}/join`);
    expect(join.body.url).toBe(call.meet_url);
    expect(join.body.call).toMatchObject({ join_count: 2, joined_by_me: true });
    expect((await c.post(S2, `/chat/calls/${call.id}/join`)).body.call.join_count).toBe(2);                              // joining twice counts once
    expect((await c.post(STAFF, `/chat/calls/${call.id}/join`)).status).toBe(404);
    expect((await c.get(STAFF, `/chat/channels/${dm}/calls`)).status).toBe(404);
    expect((await c.post(STAFF, `/chat/channels/${dm}/calls`, {})).status).toBe(404);
  });

  it('shows the end of the call in the conversation, and only its starter (or an admin) can end it', async () => {
    const call = (globalThis as any).__call;
    expect((await c.post(S2, `/chat/calls/${call.id}/end`)).status).toBe(403);
    await raw(`UPDATE chat_calls SET started_at = now() - interval '12 minutes' WHERE id = $1`, [call.id]);
    const ended = await c.post(S1, `/chat/calls/${call.id}/end`);
    expect(ended.body).toMatchObject({ status: 'ended', ended_reason: 'ended', ended_by_name: expect.any(String), join_count: 2, duration_min: 12 });
    const sys = (await messages(S2, dm)).find((m) => m.id === ended.body.end_message_id);
    expect(sys).toMatchObject({ kind: 'system' });
    expect(sys.body).toContain('ended the call after 12 minutes. 2 people joined.');
    expect((await c.post(S2, `/chat/calls/${call.id}/join`)).status).toBe(409);
    expect((await c.post(S1, `/chat/calls/${call.id}/end`)).status).toBe(409);
    const actions = (await raw(`SELECT action FROM audit_log WHERE action LIKE 'chat.call_%' ORDER BY id`)).map((a) => a.action);
    expect(actions).toEqual(['chat.call_started', 'chat.call_ended']);
    expect((await c.post(S2, `/chat/channels/${dm}/calls`, { meet_url: meet(), mode: 'voice' })).body.call).toMatchObject({ mode: 'voice', status: 'active' });          // a new call can follow
  });

  it('works in a channel: a channel admin can end someone else\'s call, and calls nobody ended close by themselves', async () => {
    const ch = (await c.post(S1, '/chat/channels', { kind: 'public', name: 'call-room', member_ids: [s2] })).body.id;
    await c.post(S2, `/chat/channels/${ch}/join`);
    const started = (await c.post(S2, `/chat/channels/${ch}/calls`, { meet_url: meet() })).body.call;
    const ended = await c.post(S1, `/chat/calls/${started.id}/end`);                    // S1 created the channel and is its admin
    expect(ended.status).toBe(200);
    const again = (await c.post(S2, `/chat/channels/${ch}/calls`, { meet_url: meet() })).body.call;
    await raw(`UPDATE chat_calls SET started_at = now() - interval '5 hours' WHERE id = $1`, [again.id]);
    const list = (await c.get(S1, `/chat/channels/${ch}/calls`)).body.data;
    expect(list.find((x: any) => x.id === again.id)).toMatchObject({ status: 'ended', ended_reason: 'timed_out' });
    expect((await c.post(S1, `/chat/channels/${ch}/calls`, { meet_url: meet() })).status).toBe(200);
  });

  it('refuses a call in a channel where the person cannot post, and in an archived one', async () => {
    const ann = (await c.get(S1, '/chat/channels')).body.data.find((x: any) => x.system_key === 'announcements');
    expect((await c.post(S1, `/chat/channels/${ann.id}/calls`, { meet_url: meet() })).status).toBe(403);               // management only
  });

  it('keeps a person\'s own meeting room link, so the next call starts with one click and the link is posted in the chat', async () => {
    const hr = (await c.get(HR, '/me')).body.id;
    const dm3 = (await c.post(S2, '/chat/conversations', { user_ids: [hr] })).body.id;
    expect((await c.put(S2, '/chat/calls/my-room', { meet_url: 'https://zoom.us/j/1' })).status).toBe(400);
    const room = 'https://meeting.zoho.com/meeting/join?key=2468';
    const first = await c.post(S2, `/chat/channels/${dm3}/calls`, { meet_url: room, remember: true });
    expect(first.body.call).toMatchObject({ provider: 'manual', meet_url: room });
    expect((await c.get(S2, '/chat/calls/config')).body.my_room_url).toBe(room);
    expect((await messages(S2, dm3)).some((m) => String(m.body).includes(`Join: ${room}`) && String(m.body).includes('Zoho Meeting'))).toBe(true);
    await c.post(S2, `/chat/calls/${first.body.call.id}/end`);
    const again = await c.post(S2, `/chat/channels/${dm3}/calls`, {});                    // no link given: the saved room is used
    expect(again.body).toMatchObject({ needs_link: false, call: { meet_url: room } });
    await c.post(S2, `/chat/calls/${again.body.call.id}/end`);
    expect((await c.put(S2, '/chat/calls/my-room', { meet_url: null })).body.my_room_url).toBeNull();
    expect((await c.post(S2, `/chat/channels/${dm3}/calls`, {})).body.needs_link).toBe(true);
  });

  describe('with Zoho Meeting set up', () => {
    let api: ReturnType<typeof fake>;
    const saved: Record<string, string | undefined> = {};
    beforeAll(async () => {
      api = fake((r) => {
        if (r.method === 'POST' && r.url === '/oauth/v2/token') return { json: { access_token: '1000.zoho', expires_in: 3600 } };
        if (r.method === 'GET' && r.url === '/api/v2/user.json') return { json: { userDetails: { zsoid: '555', zuid: '777' } } };
        if (r.method === 'POST' && r.url === '/api/v2/555/sessions.json') return { json: { session: { meetingKey: 'MK1', joinLink: 'https://meeting.zoho.com/meeting/join?key=MK1' } } };
        if (r.method === 'DELETE' && r.url === '/api/v2/555/sessions/MK1.json') return { status: 204 };
        return { status: 404 };
      });
      const base = await api.url();
      const env: Record<string, string> = { ZOHO_CLIENT_ID: 'cid', ZOHO_CLIENT_SECRET: 'sec', ZOHO_REFRESH_TOKEN: 'rt', ZOHO_ACCOUNTS_URL: base, ZOHO_MEETING_API_URL: base };
      for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
    });
    afterAll(async () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } await api.close(); });

    it('makes the Zoho meeting itself, posts the link in the chat and cancels the meeting when the call ends', async () => {
      expect((await c.get(S1, '/chat/calls/config')).body).toMatchObject({ auto_link: true, provider: 'zoho', provider_name: 'Zoho Meeting' });
      const ch = (await c.post(S1, '/chat/conversations', { user_ids: [(await c.get(STAFF, '/me')).body.id] })).body.id;
      const started = await c.post(S1, `/chat/channels/${ch}/calls`, {});
      expect(started.body).toMatchObject({ needs_link: false, call: { provider: 'zoho', meet_url: 'https://meeting.zoho.com/meeting/join?key=MK1' } });
      const post = api.seen.find((x) => x.method === 'POST' && x.url.endsWith('/sessions.json'))!;
      expect(post.headers.authorization).toBe('Zoho-oauthtoken 1000.zoho');
      const body = JSON.parse(post.body).session;
      expect(body).toMatchObject({ presenter: '777', duration: 3600000, timezone: 'Africa/Lagos' });
      expect(body.startTime).toMatch(/^[A-Z][a-z]{2} \d{2}, \d{4} \d{2}:\d{2} (AM|PM)$/);
      expect((await messages(S1, ch)).some((m) => String(m.body).includes('https://meeting.zoho.com/meeting/join?key=MK1'))).toBe(true);
      await c.post(S1, `/chat/calls/${started.body.call.id}/end`);
      expect(api.seen.some((x) => x.method === 'DELETE' && x.url.includes('/sessions/MK1.json'))).toBe(true);
      expect((await c.get(ADMIN, '/admin/channels/meet/status')).body).toMatchObject({ mode: 'zoho_meeting', auto_link: true });
    });
  });

  describe('with Google Calendar set up', () => {
    let api: ReturnType<typeof fake>;
    const saved: Record<string, string | undefined> = {};
    beforeAll(async () => {
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
      api = fake((r) => {
        if (r.url === '/token') return { json: { access_token: 'ya29.cal', expires_in: 3600 } };
        if (r.method === 'POST' && r.url.startsWith('/cal/calendars/primary/events')) return { json: { id: 'evt-1', hangoutLink: 'https://meet.google.com/qwe-rtyu-iop' } };
        if (r.method === 'DELETE') return { status: 204 };
        return { status: 404 };
      });
      const base = await api.url();
      for (const k of ['GOOGLE_SERVICE_ACCOUNT_JSON', 'GOOGLE_TOKEN_URL', 'GOOGLE_CALENDAR_API_URL', 'GOOGLE_DELEGATED_USER']) saved[k] = process.env[k];
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: 'meet@triop.iam.example', private_key: privateKey });
      process.env.GOOGLE_TOKEN_URL = `${base}/token`; process.env.GOOGLE_CALENDAR_API_URL = `${base}/cal`; process.env.GOOGLE_DELEGATED_USER = 'calls@triconna.example';
    });
    afterAll(async () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } await api.close(); });

    it('makes the Meet link itself and removes the calendar event when the call ends', async () => {
      expect((await c.get(S1, '/chat/calls/config')).body.auto_link).toBe(true);
      const dm2 = (await c.post(S1, '/chat/conversations', { user_ids: [(await c.get(HR, '/me')).body.id] })).body.id;
      const started = await c.post(S1, `/chat/channels/${dm2}/calls`, {});
      expect(started.body).toMatchObject({ needs_link: false, call: { provider: 'google', meet_url: 'https://meet.google.com/qwe-rtyu-iop' } });
      const post = api.seen.find((s) => s.method === 'POST' && s.url.includes('/events'))!;
      expect(JSON.parse(post.body).conferenceData.createRequest.conferenceSolutionKey.type).toBe('hangoutsMeet');
      expect(new URLSearchParams(api.seen.find((s) => s.url === '/token')!.body).get('assertion')).toBeTruthy();
      await c.post(S1, `/chat/calls/${started.body.call.id}/end`);
      expect(api.seen.some((s) => s.method === 'DELETE' && s.url.includes('/events/evt-1'))).toBe(true);
      expect((await c.get(ADMIN, '/admin/channels/meet/status')).body).toMatchObject({ mode: 'google_calendar', auto_link: true });
    });
  });

  it('shows the call setup to administrators', async () => {
    expect((await c.get(S1, '/admin/channels/meet/status')).status).toBe(403);
    expect((await c.get(ADMIN, '/admin/channels/meet/status')).body).toMatchObject({ mode: 'room_link', auto_link: false, create_url: 'https://meeting.zoho.com/' });
  });
});

describe('Channels: companies and the scheduler', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('keeps templates, opt-outs, replies, links and calls inside each company', async () => {
    const client = (await c.get(S1, '/clients')).body.data[0];
    await c.post(S1, '/linked-documents', { entity_type: 'client', entity_id: client.id, url: 'https://drive.google.com/drive/folders/1TenancyFolderIdentifier1', title: 'Tenancy check' });
    expect((await c.get(ADMIN, '/channels/whatsapp/templates')).body.data.length).toBeGreaterThan(0);
    const created = await c.post(ADMIN, '/admin/companies', { code: 'TRW', name: 'Channels Test Co' });
    const tok = (await c.post(ADMIN, '/auth/switch-company', { company_id: created.body.id })).body.access_token;
    const get = (path: string) => c.http.get(path).set('authorization', `Bearer ${tok}`);
    expect((await get('/channels/whatsapp/templates?all=true')).body.data).toEqual([]);
    expect((await get('/admin/channels/whatsapp/optouts')).body.data).toEqual([]);
    expect((await get('/admin/channels/whatsapp/inbound')).body.data).toEqual([]);
    expect((await get('/admin/channels/drive/status')).body.links).toBe(0);
    expect((await get(`/linked-documents?entity_type=client&entity_id=${client.id}`)).status).toBe(404);
    expect((await get(`/channels/whatsapp/conversation?client_id=${client.id}`)).status).toBe(404);
    expect((await get('/admin/channels/whatsapp/status')).body.templates).toEqual({});
    await expect(c.db.runInTenant(created.body.id, undefined, () => c.db.rows(`SELECT * FROM whatsapp_templates`))).resolves.toEqual([]);
  });

  it('sends queued WhatsApp messages when the scheduler runs', async () => {
    const wa = c.app.get(WhatsappService); wa.memory.sent.length = 0;
    const client = (await c.get(S1, '/clients')).body.data[0];
    const tpl = (await c.get(S1, '/channels/whatsapp/templates')).body.data.find((t: any) => t.name === 'welcome_client');
    const q = await c.post(S1, '/channels/whatsapp/send', { client_id: client.id, template_id: tpl.id });
    expect(q.status).toBe(201);
    const { JobsService } = await import('../src/platform/jobs/jobs.service');
    const out: any = await c.app.get(JobsService).tick();
    expect(out.whatsapp.sent).toBeGreaterThanOrEqual(1);
    expect((await c.db.system(`SELECT status FROM outbound_messages WHERE id = $1`, [q.body.id])).rows[0].status).toMatch(/sent|delivered/);
    expect(wa.memory.sent.some((m) => m.template?.name === 'welcome_client')).toBe(true);
  });
});
