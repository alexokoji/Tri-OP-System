import { JobsService } from '../src/platform/jobs/jobs.service';
import { NotificationsService } from '../src/platform/notifications/notifications.service';
import { MessagingService } from '../src/platform/messaging/messaging.service';
import { PermanentSendError } from '../src/platform/messaging/providers';
import { boot, Ctx } from './helpers';

const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', HR = 'hr@triconna.demo', ADMIN = 'admin@triconna.demo', COO = 'coo@triconna.demo', PM = 'pm@triconna.demo';
const TOKEN = 'dev-messaging-webhook-secret';

describe('Email and SMS delivery', () => {
  let c: Ctx, svc: MessagingService;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const tenant = async <T>(fn: () => Promise<T>) => c.db.runInTenant(await c.companyId(), undefined, fn);
  const notify = async (who: string[], n: { type: string; title: string; body?: string; critical?: boolean }) => { const ids = await Promise.all(who.map(uid)); await tenant(() => c.app.get(NotificationsService).notify(ids, n)); };
  const queue = async (m: Parameters<MessagingService['queue']>[0]) => (await tenant(() => svc.queue(m)))!.id as string;
  const row = async (id: string) => (await raw(`SELECT * FROM outbound_messages WHERE id = $1`, [id]))[0];
  const due = (id: string) => raw(`UPDATE outbound_messages SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id]);

  beforeAll(async () => {
    c = await boot(); svc = c.app.get(MessagingService);
    await raw(`UPDATE users SET phone = '0803 123 4567' WHERE email = $1`, [S1]);
  });
  beforeEach(async () => {
    await raw(`UPDATE outbound_messages SET status = 'sent' WHERE status IN ('queued', 'sending')`);
    svc.memory.email.sent.length = 0; svc.memory.sms.sent.length = 0; svc.memory.email.failWith = null; svc.memory.sms.failWith = null;
  });
  afterAll(async () => { await c.app.close(); });

  describe('What people are sent', () => {
    it('emails critical notifications, branded, and leaves ordinary ones in the app', async () => {
      await notify([S1], { type: 'test.info', title: 'Just so you know', body: 'Nothing urgent' });
      await notify([S1], { type: 'test.alert', title: 'Action needed: approve the lodgement', body: 'It has been waiting two days.', critical: true });
      const out = await svc.dispatchAll();
      expect(out.sent).toBe(1);
      const mail = svc.memory.email.sent[0];
      expect(mail).toMatchObject({ to: 'sales1@triconna.demo', subject: 'Action needed: approve the lodgement' });
      expect(mail.from).toContain('Tri-OP');
      expect(mail.text).toContain('It has been waiting two days.');
      expect(mail.html).toContain('Triconna Real Estate');
      expect((await c.get(S1, '/notifications')).body.data.map((n: any) => n.title)).toEqual(expect.arrayContaining(['Just so you know', 'Action needed: approve the lodgement']));
    });

    it('records the provider and its message id once sent', async () => {
      await notify([S1], { type: 'test.alert', title: 'Recorded', critical: true });
      await svc.dispatchAll();
      const r = (await raw(`SELECT * FROM outbound_messages WHERE subject = 'Recorded'`))[0];
      expect(r).toMatchObject({ status: 'sent', provider: 'memory', attempts: 1, related_type: 'notification' });
      expect(r.provider_message_id).toBe(svc.memory.email.sent[0].id);
      expect(r.sent_at).toBeTruthy();
    });

    it('sends nothing ordinary to people who have switched everything off, never lets critical alerts be switched off, and obeys a company-wide off switch', async () => {
      expect((await c.http.put('/notifications/preferences').set('authorization', `Bearer ${await c.as(S2)}`).send({ preferences: [{ type_prefix: '*', email: false, sms: false }] })).status).toBe(200);
      await notify([S2], { type: 'test.info', title: 'S2 info' });
      expect((await raw(`SELECT 1 FROM outbound_messages WHERE subject = 'S2 info'`))).toHaveLength(0);
      await notify([S2], { type: 'test.alert', title: 'S2 alert', critical: true });          // PLT-02: critical alerts cannot be switched off
      expect((await raw(`SELECT 1 FROM outbound_messages WHERE subject = 'S2 alert' AND channel = 'email'`))).toHaveLength(1);
      await raw(`UPDATE companies SET settings = settings || '{"external_notifications": false}'::jsonb`);
      await notify([S1], { type: 'test.alert', title: 'Off switch', critical: true });
      await raw(`UPDATE companies SET settings = settings - 'external_notifications'`);
      expect((await raw(`SELECT 1 FROM outbound_messages WHERE subject = 'Off switch'`))).toHaveLength(0);
    });

    it('lets each person choose by kind of notification, the most specific choice winning', async () => {
      const put = async (who: string, preferences: object[]) => c.http.put('/notifications/preferences').set('authorization', `Bearer ${await c.as(who)}`).send({ preferences });
      await put(STAFF, [{ type_prefix: '*', email: true, sms: false }, { type_prefix: 'chat.', email: false, sms: false }]);
      await notify([STAFF], { type: 'task.assigned', title: 'Task for staff' });
      await notify([STAFF], { type: 'chat.mention', title: 'Chat for staff' });
      const subjects = (await raw(`SELECT subject FROM outbound_messages WHERE user_id = $1`, [await uid(STAFF)])).map((r) => r.subject);
      expect(subjects).toContain('Task for staff');
      expect(subjects).not.toContain('Chat for staff');
      const got = await c.get(STAFF, '/notifications/preferences');
      expect(got.body.data).toEqual([{ type_prefix: '*', email: true, sms: false, whatsapp: false }, { type_prefix: 'chat.', email: false, sms: false, whatsapp: false }]);
      expect((await put(STAFF, [{ type_prefix: 'Bad Prefix!', email: true, sms: true }])).status).toBe(400);
      expect((await put(STAFF, [])).body.data).toEqual([]);
    });

    it('texts critical notifications only where the company has turned that on, to numbers it understands', async () => {
      await notify([S1], { type: 'test.alert', title: 'Texts off by default', critical: true });
      expect((await raw(`SELECT 1 FROM outbound_messages WHERE channel = 'sms' AND body LIKE 'Texts off%'`))).toHaveLength(0);
      await raw(`UPDATE companies SET settings = settings || '{"sms_critical": true}'::jsonb`);
      await notify([S1, S2], { type: 'test.alert', title: 'Lodgement of ₦500,000 needs you', body: 'Please approve “today”.', critical: true });
      await raw(`UPDATE companies SET settings = settings - 'sms_critical'`);
      const sms = await raw(`SELECT to_address, body FROM outbound_messages WHERE channel = 'sms' AND body LIKE 'Lodgement%'`);
      expect(sms).toHaveLength(1);          // S2 has no phone number on file
      expect(sms[0].to_address).toBe('+2348031234567');
      await svc.dispatchAll();
      expect(svc.memory.sms.sent[0]).toMatchObject({ to: '+2348031234567', senderId: 'Triconna', text: 'Lodgement of N500,000 needs you: Please approve "today".' });
    });
  });

  describe('Delivery and retries', () => {
    it('delivers messages other modules queue, and leaves WhatsApp ones alone', async () => {
      const a = await queue({ channel: 'email', to: 'Client@Example.com', subject: 'Your allocation letter', body: 'Dear client,\n\nYour allocation letter is ready.', relatedType: 'milestone' });
      const w = (await raw(`INSERT INTO outbound_messages (company_id, channel, to_address, body) SELECT id, 'whatsapp', '+2348000000000', 'hi' FROM companies LIMIT 1 RETURNING id`))[0].id;
      await svc.dispatchAll();
      expect((await row(a)).status).toBe('sent');
      expect(svc.memory.email.sent[0].html).toContain('<p style="margin:0 0 14px;line-height:1.5;font-size:14px">Your allocation letter is ready.</p>');
      expect((await row(w)).status).toBe('queued');
    });

    it('retries a failing send with growing pauses, then gives up', async () => {
      const id = await queue({ channel: 'email', to: 'slow@example.com', subject: 'Flaky', body: 'x' });
      svc.memory.email.failWith = new Error('connection timed out');
      const waits: number[] = [];
      for (let attempt = 1; attempt <= 5; attempt++) {
        const out = await svc.dispatchAll();
        const r = await row(id);
        expect(r.attempts).toBe(attempt);
        if (attempt < 5) {
          expect(out.retried).toBe(1); expect(r.status).toBe('queued');
          waits.push(Math.round((new Date(r.next_attempt_at).getTime() - Date.now()) / 60000));
          expect((await svc.dispatchAll()).sent + (await svc.dispatchAll()).retried).toBe(0);          // not due yet
          await due(id);
        } else { expect(out.dead).toBe(1); expect(r.status).toBe('dead'); }
      }
      expect(waits).toEqual([1, 5, 30, 120]);
      expect((await row(id)).last_error).toContain('timed out');
      expect((await c.post(ADMIN, `/admin/messaging/messages/${id}/retry`)).body.requeued).toBe(true);
      svc.memory.email.failWith = null;
      await svc.dispatchAll();
      expect(await row(id)).toMatchObject({ status: 'sent', attempts: 1 });
    });

    it('recovers when the provider comes back', async () => {
      const id = await queue({ channel: 'email', to: 'back@example.com', subject: 'Eventually', body: 'x' });
      svc.memory.email.failWith = new Error('503');
      await svc.dispatchAll();
      svc.memory.email.failWith = null; await due(id);
      await svc.dispatchAll();
      expect(await row(id)).toMatchObject({ status: 'sent', attempts: 2 });
    });

    it('does not retry what can never work: refused messages, bad addresses, bad numbers', async () => {
      const refused = await queue({ channel: 'email', to: 'nobody@example.com', subject: 'Refused', body: 'x' });
      svc.memory.email.failWith = (m) => m.to === 'nobody@example.com' ? new PermanentSendError('550 no such user') : null;
      const bad = await queue({ channel: 'email', to: 'not-an-email', subject: 'Bad', body: 'x' });
      const phone = await queue({ channel: 'sms', to: '12', body: 'x' });
      const out = await svc.dispatchAll();
      expect(out).toMatchObject({ failed: 3, retried: 0 });
      expect(await row(refused)).toMatchObject({ status: 'failed', attempts: 1 });
      expect((await row(bad)).last_error).toBe('Not a valid email address');
      expect((await row(phone)).last_error).toBe('Not a valid phone number');
    });

    it('puts back messages stuck half-sent after a crash', async () => {
      const id = await queue({ channel: 'email', to: 'crash@example.com', subject: 'Stuck', body: 'x' });
      await raw(`UPDATE outbound_messages SET status = 'sending', next_attempt_at = now() - interval '20 minutes' WHERE id = $1`, [id]);
      await svc.dispatchAll();
      expect((await row(id)).status).toBe('queued');
      await svc.dispatchAll();
      expect((await row(id)).status).toBe('sent');
    });

    it('never sends the same message twice when two dispatchers run together', async () => {
      const ids = await Promise.all([1, 2, 3, 4].map((i) => queue({ channel: 'email', to: `twin${i}@example.com`, subject: `Twin ${i}`, body: 'x' })));
      await Promise.all([svc.dispatchAll(), svc.dispatchAll()]);
      expect(svc.memory.email.sent.filter((m) => m.subject.startsWith('Twin'))).toHaveLength(4);
      for (const id of ids) expect((await row(id)).attempts).toBe(1);
    });

    it('attaches stored files to an email', async () => {
      const pdf = Buffer.from('%PDF-1.7\nreceipt');
      const up = (await c.http.post('/files').set('authorization', `Bearer ${await c.as(PM)}`).attach('file', pdf, 'Receipt.pdf')).body;
      const ok = await queue({ channel: 'email', to: 'client@example.com', subject: 'Your receipt', body: 'Attached.', attachments: [{ file_id: up.id }] });
      const gone = await queue({ channel: 'email', to: 'client@example.com', subject: 'Missing file', body: 'x', attachments: [{ file_id: '00000000-0000-0000-0000-000000000000' }] });
      await svc.dispatchAll();
      const mail = svc.memory.email.sent.find((m) => m.subject === 'Your receipt')!;
      expect(mail.attachments![0]).toMatchObject({ filename: 'Receipt.pdf', contentType: 'application/pdf' });
      expect(mail.attachments![0].content.equals(pdf)).toBe(true);
      expect(await row(ok)).toMatchObject({ status: 'sent' });
      expect(await row(gone)).toMatchObject({ status: 'failed', last_error: 'An attached file no longer exists' });
    });
  });

  describe('Suppression', () => {
    it('stops mail to addresses on the list, and the list is managed by IT', async () => {
      expect((await c.post(HR, '/admin/messaging/suppressions', { channel: 'email', address: 'x@example.com' })).status).toBe(403);
      const s = await c.post(ADMIN, '/admin/messaging/suppressions', { channel: 'email', address: ' Blocked@Example.com ' });
      expect(s.status).toBe(201);
      expect(s.body).toMatchObject({ address: 'blocked@example.com', reason: 'manual' });
      expect((await c.post(ADMIN, '/admin/messaging/suppressions', { channel: 'email', address: 'nonsense' })).status).toBe(400);
      const id = await queue({ channel: 'email', to: 'BLOCKED@example.com', subject: 'Should not go', body: 'x' });
      const out = await svc.dispatchAll();
      expect(out.suppressed).toBe(1);
      expect(await row(id)).toMatchObject({ status: 'suppressed' });
      expect(svc.memory.email.sent).toHaveLength(0);
      const list = (await c.get(ADMIN, '/admin/messaging/suppressions')).body.data;
      expect((await c.http.delete(`/admin/messaging/suppressions/${list[0].id}`).set('authorization', `Bearer ${await c.as(ADMIN)}`)).body.removed).toBe(true);
      expect((await c.post(ADMIN, `/admin/messaging/messages/${id}/retry`)).status).toBe(201);
      await svc.dispatchAll();
      expect((await row(id)).status).toBe('sent');
    });
  });

  describe("Delivery reports from the providers", () => {
    const hook = (provider: string, body: any, token: string | null = TOKEN, form = false) => {
      const req = c.http.post(`/integrations/messaging/events/${provider}${token === null ? '' : `?token=${token}`}`);
      return form ? req.type('form').send(body) : req.send(body);
    };
    const sentWith = async (provider: string, pid: string, channel = 'email', to = 'report@example.com') => {
      const id = await queue({ channel: channel as any, to, subject: 'Report', body: 'x' });
      await raw(`UPDATE outbound_messages SET status = 'sent', provider = $2, provider_message_id = $3 WHERE id = $1`, [id, provider, pid]);
      return id;
    };

    it('needs the shared token', async () => {
      expect((await hook('sendgrid', [], null)).status).toBe(401);
      expect((await hook('sendgrid', [], 'wrong')).status).toBe(401);
      expect((await hook('sendgrid', [])).status).toBe(200);
      expect((await hook('unknown', {})).body).toEqual({ matched: 0, ignored: 0 });
    });

    it('marks SendGrid mail delivered, and suppresses addresses that hard-bounce or complain', async () => {
      const ok = await sentWith('sendgrid', 'sgmsg1', 'email', 'fine@example.com'), bounced = await sentWith('sendgrid', 'sgmsg2', 'email', 'gone@example.com'), spam = await sentWith('sendgrid', 'sgmsg3', 'email', 'angry@example.com');
      const r = await hook('sendgrid', [
        { event: 'delivered', sg_message_id: 'sgmsg1.filter0001.1.1' }, { event: 'bounce', type: 'bounce', reason: '550 mailbox unavailable', sg_message_id: 'sgmsg2.filter0001.1.1' },
        { event: 'spamreport', sg_message_id: 'sgmsg3.filter0001.1.1' }, { event: 'open', sg_message_id: 'sgmsg1.x' }, { event: 'delivered', sg_message_id: 'unknown.filter' },
      ]);
      expect(r.body).toEqual({ matched: 3, ignored: 1 });
      expect(await row(ok)).toMatchObject({ status: 'delivered' });
      expect((await row(ok)).delivered_at).toBeTruthy();
      expect(await row(bounced)).toMatchObject({ status: 'bounced', last_error: '550 mailbox unavailable' });
      expect((await row(spam)).status).toBe('sent');
      const sup = await raw(`SELECT address, reason FROM message_suppressions ORDER BY address`);
      expect(sup).toEqual(expect.arrayContaining([{ address: 'gone@example.com', reason: 'hard_bounce' }, { address: 'angry@example.com', reason: 'spam_complaint' }]));
      const again = await queue({ channel: 'email', to: 'gone@example.com', subject: 'After bounce', body: 'x' });
      await svc.dispatchAll();
      expect((await row(again)).status).toBe('suppressed');
    });

    it('reads Twilio and Africa\'s Talking delivery reports', async () => {
      const a = await sentWith('twilio', 'SMabc', 'sms', '+2348031234567'), b = await sentWith('twilio', 'SMdef', 'sms', '+2348031234568'), t = await sentWith('africastalking', 'ATXid_9', 'sms', '+2348031234569'), u = await sentWith('africastalking', 'ATXid_8', 'sms', '+2348031234560');
      await hook('twilio', { MessageSid: 'SMabc', MessageStatus: 'delivered' }, TOKEN, true);
      await hook('twilio', { MessageSid: 'SMdef', MessageStatus: 'undelivered', ErrorCode: '30003' }, TOKEN, true);
      await hook('africastalking', { id: 'ATXid_9', status: 'Success' }, TOKEN, true);
      await hook('africastalking', { id: 'ATXid_8', status: 'Failed', failureReason: 'InsufficientBalance' }, TOKEN, true);
      expect((await row(a)).status).toBe('delivered');
      expect(await row(b)).toMatchObject({ status: 'failed', last_error: 'Twilio error 30003' });
      expect((await row(t)).status).toBe('delivered');
      expect(await row(u)).toMatchObject({ status: 'failed', last_error: 'InsufficientBalance' });
    });
  });

  describe('Administration', () => {
    it('shows IT how delivery is set up and how the queue stands', async () => {
      await queue({ channel: 'email', to: 'q@example.com', subject: 'Queued one', body: 'x' });
      const s = (await c.get(ADMIN, '/admin/messaging/status')).body;
      expect(s).toMatchObject({ email: { driver: 'memory', configured: true }, sms: { driver: 'memory', configured: true, sender_id: 'Triconna' }, storage: { driver: 'memory' } });
      expect(s.queue.queued).toBeGreaterThanOrEqual(1);
      for (const who of [HR, COO, S1]) expect((await c.get(who, '/admin/messaging/status')).status).toBe(403);
    });

    it('lists messages with their outcome and filters them', async () => {
      const failed = await queue({ channel: 'email', to: 'broken', subject: 'Listed failure', body: 'x' });
      await svc.dispatchAll();
      const l = (await c.get(ADMIN, '/admin/messaging/messages?status=failed&channel=email')).body.data;
      expect(l.find((m: any) => m.id === failed)).toMatchObject({ status: 'failed', last_error: 'Not a valid email address', to_address: 'broken' });
      expect(l.every((m: any) => m.status === 'failed' && m.channel === 'email')).toBe(true);
    });

    it('sends a test message straight away and reports the SMS cost', async () => {
      const e = await c.post(ADMIN, '/admin/messaging/test', { channel: 'email', to: 'it@triconna.example' });
      expect(e.body).toMatchObject({ sent: true, provider: 'memory' });
      expect(svc.memory.email.sent[0]).toMatchObject({ to: 'it@triconna.example', subject: 'Tri-OP test message' });
      const s = await c.post(ADMIN, '/admin/messaging/test', { channel: 'sms', to: '08031234567' });
      expect(s.body).toMatchObject({ sent: true, encoding: 'GSM-7', segments: 1 });
      expect(svc.memory.sms.sent[0].to).toBe('+2348031234567');
      svc.memory.email.failWith = new Error('SMTP login failed');
      expect((await c.post(ADMIN, '/admin/messaging/test', { channel: 'email', to: 'it@triconna.example' })).body).toEqual({ sent: false, error: 'SMTP login failed' });
      expect((await c.post(ADMIN, '/admin/messaging/test', { channel: 'sms', to: 'abcdef' })).body).toMatchObject({ sent: false, error: 'Not a valid phone number' });
      expect((await c.post(HR, '/admin/messaging/test', { channel: 'email', to: 'x@example.com' })).status).toBe(403);
    });

    it('only requeues messages that failed', async () => {
      const id = await queue({ channel: 'email', to: 'fine@example.com', subject: 'Not failed', body: 'x' });
      expect((await c.post(ADMIN, `/admin/messaging/messages/${id}/retry`)).status).toBe(404);
    });
  });

  describe('The scheduler', () => {
    it('sends queued messages on every tick', async () => {
      const id = await queue({ channel: 'email', to: 'tick@example.com', subject: 'On the tick', body: 'x' });
      const out = await c.app.get(JobsService).tick();
      expect((out as any).messaging).toMatchObject({ sent: expect.any(Number) });
      expect((await row(id)).status).toBe('sent');
    });
  });
});
