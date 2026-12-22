import { boot, Ctx } from './helpers';
import { MessagingService } from '../src/platform/messaging/messaging.service';
import { MailService } from '../src/modules/mail/mail.service';

const ADMIN = 'admin@triconna.demo', S1 = 'sales1@triconna.demo', HR = 'hr@triconna.demo', STAFF = 'staff@triconna.demo';
const mime = (o: { from: string; to: string; subject: string; text: string; id: string; inReplyTo?: string; extra?: string }) =>
  `From: ${o.from}\r\nTo: ${o.to}\r\nSubject: ${o.subject}\r\nMessage-ID: <${o.id}>\r\nDate: Mon, 21 Dec 2026 10:00:00 +0100\r\n${o.inReplyTo ? `In-Reply-To: <${o.inReplyTo}>\r\nReferences: <${o.inReplyTo}>\r\n` : ''}${o.extra ?? ''}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${o.text}\r\n`;

describe('Mail: company mailboxes inside Tri-OP', () => {
  let c: Ctx; let mail: MailService; let msg: MessagingService;
  let boxId: string; let uid: Record<string, string> = {};
  beforeAll(async () => {
    c = await boot(); mail = c.app.get(MailService); msg = c.app.get(MessagingService);
    for (const e of [ADMIN, S1, HR, STAFF]) uid[e] = (await c.get(e, '/me')).body.id;
  });
  beforeEach(() => { msg.memory.email.sent.length = 0; msg.memory.email.failWith = null; mail.memory.imap.failWith = null; });
  afterAll(async () => { await c.app.close(); });

  it('lets an administrator enter the mail server once', async () => {
    expect((await c.get(S1, '/mail/server')).status).toBe(403);
    const r = await c.put(ADMIN, '/mail/server', { smtp: { host: 'mail.triconna.com', port: 465, secure: true }, imap: { host: 'mail.triconna.com', port: 993, secure: true } });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ smtp: { host: 'mail.triconna.com', port: 465, secure: true }, imap: { host: 'mail.triconna.com', port: 993 } });
    expect((await c.put(ADMIN, '/mail/server', { smtp: { host: 'https://mail.triconna.com', port: 465, secure: true }, imap: { host: '', port: 993, secure: true } })).status).toBe(400);
  });

  it('adds a mailbox, keeps its password hidden, and shows it only to the people given access', async () => {
    expect((await c.post(S1, '/mail/mailboxes', { address: 'sales@triconna.com' })).status).toBe(403);
    expect((await c.post(ADMIN, '/mail/mailboxes', { address: 'not-an-address' })).status).toBe(400);
    const r = await c.post(ADMIN, '/mail/mailboxes', { address: 'Sales@Triconna.com', display_name: 'Triconna Sales', password: 'p@ss-1', signature: 'Triconna Sales Team', members: [{ user_id: uid[S1], can_send: true }, { user_id: uid[STAFF], can_send: false }] });
    expect(r.status).toBe(201); boxId = r.body.id;
    expect(r.body).toMatchObject({ address: 'sales@triconna.com', has_password: true, members: expect.any(Array) });
    expect(JSON.stringify(r.body)).not.toContain('p@ss-1'); expect(r.body).not.toHaveProperty('pass_enc');
    expect((await c.post(ADMIN, '/mail/mailboxes', { address: 'sales@triconna.com' })).status).toBe(409);
    expect((await c.get(S1, '/mail/mailboxes')).body.data.map((m: any) => m.address)).toContain('sales@triconna.com');
    expect((await c.get(HR, '/mail/mailboxes')).body.data.map((m: any) => m.address)).not.toContain('sales@triconna.com');   // no access, not listed
    // having "manage" is for set-up: it does not open someone else's inbox
    expect((await c.get(ADMIN, '/mail/mailboxes')).body.data).toEqual([]);
    expect((await c.get(ADMIN, '/mail/mailboxes/all')).body.data.find((m: any) => m.id === boxId).members).toHaveLength(2);
    expect((await c.get(ADMIN, `/mail/messages?mailbox_id=${boxId}`)).status).toBe(404);
    expect((await c.get(HR, `/mail/messages?mailbox_id=${boxId}`)).status).toBe(404);
  });

  it('tests the sign-in and says plainly when the password is wrong', async () => {
    expect((await c.post(ADMIN, `/mail/mailboxes/${boxId}/test`)).body).toMatchObject({ smtp: { ok: true }, imap: { ok: true } });
    await c.patch(ADMIN, `/mail/mailboxes/${boxId}`, { password: 'wrong' });
    const bad = (await c.post(ADMIN, `/mail/mailboxes/${boxId}/test`)).body;
    expect(bad.imap.ok).toBe(false); expect(bad.imap.error).toMatch(/refused the sign-in/i); expect(bad.smtp.error).toMatch(/refused the sign-in/i);
    expect((await c.post(S1, `/mail/mailboxes/${boxId}/sync`)).body.error).toMatch(/refused the sign-in/i);
    expect((await c.get(ADMIN, '/mail/mailboxes/all')).body.data.find((m: any) => m.id === boxId).sync_error).toMatch(/refused/i);
    await c.patch(ADMIN, `/mail/mailboxes/${boxId}`, { password: 'p@ss-1' });
  });

  it('reads new mail from the server into the inbox, once, with threads, and counts it unread', async () => {
    mail.memory.imap.deliver('sales@triconna.com', mime({ from: 'Ada Client <ada@example.com>', to: 'sales@triconna.com', subject: 'Question about Achievers Estate', text: 'Is plot 14 still available?', id: 'a1@example.com' }));
    mail.memory.imap.deliver('sales@triconna.com', mime({ from: 'bola@example.com', to: 'sales@triconna.com', subject: 'Hello', text: 'Please call me', id: 'b1@example.com' }), true);
    const s1 = await c.post(S1, `/mail/mailboxes/${boxId}/sync`);
    expect(s1.body).toMatchObject({ new: 2 });
    expect((await c.post(S1, `/mail/mailboxes/${boxId}/sync`)).body).toMatchObject({ new: 0 });                    // nothing is fetched twice
    expect((await c.post(HR, `/mail/mailboxes/${boxId}/sync`)).status).toBe(404);
    const list = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=inbox`)).body.data;
    expect(list).toHaveLength(2);
    const ada = list.find((m: any) => m.from_addr === 'ada@example.com');
    expect(ada).toMatchObject({ from_name: 'Ada Client', subject: 'Question about Achievers Estate', is_read: false, snippet: 'Is plot 14 still available?' });
    expect(list.find((m: any) => m.from_addr === 'bola@example.com').is_read).toBe(true);                       // already read on the server
    expect((await c.get(S1, '/mail/mailboxes')).body.data.find((m: any) => m.id === boxId).unread).toBe(1);
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&unread=true`)).body.data).toHaveLength(1);
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&q=achievers`)).body.data).toHaveLength(1);
    // the people on the mailbox are told
    expect((await c.get(S1, '/notifications')).body.data.some((n: any) => n.type === 'mail.received')).toBe(true);
    // opening a message marks it read
    const open = (await c.get(S1, `/mail/messages/${ada.id}`)).body;
    expect(open).toMatchObject({ body_text: expect.stringContaining('plot 14'), is_read: true, mailbox: { address: 'sales@triconna.com', can_send: true } });
    expect((await c.get(S1, '/mail/mailboxes')).body.data.find((m: any) => m.id === boxId).unread).toBe(0);
    expect((await c.get(HR, `/mail/messages/${ada.id}`)).status).toBe(404);
  });

  it('sends from the mailbox, keeps a copy in Sent, and threads the reply', async () => {
    const ada = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=inbox`)).body.data.find((m: any) => m.from_addr === 'ada@example.com');
    expect((await c.post(STAFF, '/mail/send', { mailbox_id: boxId, to: ['x@example.com'], subject: 'Hi', body: 'Hello' })).status).toBe(403);   // read-only member
    expect((await c.post(HR, '/mail/send', { mailbox_id: boxId, to: ['x@example.com'], subject: 'Hi', body: 'Hello' })).status).toBe(404);
    expect((await c.post(S1, '/mail/send', { mailbox_id: boxId, to: ['nope'], subject: 'Hi', body: 'Hello' })).status).toBe(400);
    expect((await c.post(S1, '/mail/send', { mailbox_id: boxId, to: [], subject: 'Hi', body: 'Hello' })).status).toBe(400);
    const r = await c.post(S1, '/mail/send', { mailbox_id: boxId, to: ['Ada Client <ada@example.com>'], cc: ['boss@example.com'], subject: 'Re: Question about Achievers Estate', body: 'Yes, plot 14 is available.', in_reply_to_id: ada.id });
    expect(r.status).toBe(201); expect(r.body.sent).toBe(true);
    const out = msg.memory.email.sent[0];
    expect(out).toMatchObject({ from: '"Triconna Sales" <sales@triconna.com>', to: '"Ada Client" <ada@example.com>', cc: 'boss@example.com', inReplyTo: '<a1@example.com>' });
    expect(out.text).toContain('Yes, plot 14 is available.'); expect(out.text).toContain('Triconna Sales Team');   // the signature is added
    const sent = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=sent`)).body.data;
    expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ status: 'sent', is_read: true, subject: 'Re: Question about Achievers Estate' });
    const one = (await c.get(S1, `/mail/messages/${sent[0].id}`)).body;
    expect(one.thread.map((t: any) => t.from_addr)).toEqual(['ada@example.com']);                              // the original is in the same conversation
    // a later reply from the client lands in that conversation
    mail.memory.imap.deliver('sales@triconna.com', mime({ from: 'ada@example.com', to: 'sales@triconna.com', subject: 'Re: Question about Achievers Estate', text: 'Great, thanks', id: 'a2@example.com', inReplyTo: 'a1@example.com' }));
    await c.post(S1, `/mail/mailboxes/${boxId}/sync`);
    expect((await c.get(S1, `/mail/messages/${sent[0].id}`)).body.thread).toHaveLength(2);
  });

  it('also reads the Sent folder on the server, so mail sent from the provider\'s own apps shows here, without doubling what was sent from Tri-OP', async () => {
    // sent from Zoho's own app
    mail.memory.imap.deliver('sales@triconna.com', mime({ from: 'Triconna Sales <sales@triconna.com>', to: 'dayo@example.com', subject: 'Sent from Zoho', text: 'Typed in the Zoho app', id: 'zs1@triconna.com' }), true, 'sent');
    // the copy the server keeps of a message that was sent from Tri-OP (same Message-ID as ours)
    const mine = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=sent`)).body.data[0];
    const full = (await c.get(S1, `/mail/messages/${mine.id}`)).body;
    const before = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=sent`)).body.data.length;
    const mid = (await c.db.system(`SELECT message_id FROM mail_messages WHERE id = $1`, [full.id])).rows[0] as any;
    mail.memory.imap.deliver('sales@triconna.com', mime({ from: 'sales@triconna.com', to: 'ada@example.com', subject: full.subject, text: 'copy', id: String(mid.message_id).replace(/^<|>$/g, '') }), true, 'sent');
    const r = await c.post(S1, `/mail/mailboxes/${boxId}/sync`);
    expect(r.body).toMatchObject({ sent: 1 });
    const sent = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=sent`)).body.data;
    expect(sent.length).toBe(before + 1);                                                                       // one new, the copy of ours was not added again
    expect(sent.find((m: any) => m.subject === 'Sent from Zoho')).toMatchObject({ direction: 'out', status: 'sent', is_read: true });
    expect((await c.post(S1, `/mail/mailboxes/${boxId}/sync`)).body).toMatchObject({ new: 0, sent: 0 });
  });

  it('keeps what was written as a draft when the mail server refuses it, and can save and send drafts', async () => {
    msg.memory.email.failWith = Object.assign(new Error('Mailbox full'), { responseCode: 552 });
    const bad = await c.post(S1, '/mail/send', { mailbox_id: boxId, to: ['y@example.com'], subject: 'Offer', body: 'Details inside' });
    expect(bad.status).toBe(201); expect(bad.body).toMatchObject({ sent: false, error: expect.stringMatching(/saved in Drafts/) });
    const drafts = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=drafts`)).body.data;
    expect(drafts).toHaveLength(1); expect(drafts[0]).toMatchObject({ subject: 'Offer', status: 'draft' }); expect(drafts[0].error).toBeTruthy();
    msg.memory.email.failWith = null;
    // fix and send the draft: it leaves Drafts and appears in Sent
    const ok = await c.post(S1, '/mail/send', { mailbox_id: boxId, draft_id: drafts[0].id, to: ['y@example.com'], subject: 'Offer', body: 'Details inside' });
    expect(ok.status).toBe(201);
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=drafts`)).body.data).toHaveLength(0);
    // saving without sending
    const save = await c.post(S1, '/mail/send', { mailbox_id: boxId, to: [], subject: 'Later', body: 'Not yet', save_only: true });
    expect(save.body.saved).toBe(true); expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=drafts`)).body.data).toHaveLength(1);
    expect(msg.memory.email.sent.filter((m) => m.subject === 'Later')).toHaveLength(0);
  });

  it('stars, moves to the bin and deletes for good, and keeps inbound attachments', async () => {
    const att = Buffer.from('%PDF-1.4 hello');
    const boundary = 'BOUND';
    const raw = `From: pat@example.com\r\nTo: sales@triconna.com\r\nSubject: Receipt\r\nMessage-ID: <r1@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n--${boundary}\r\nContent-Type: text/plain\r\n\r\nSee attached\r\n--${boundary}\r\nContent-Type: application/pdf; name="receipt.pdf"\r\nContent-Disposition: attachment; filename="receipt.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${att.toString('base64')}\r\n--${boundary}--\r\n`;
    mail.memory.imap.deliver('sales@triconna.com', raw);
    await c.post(S1, `/mail/mailboxes/${boxId}/sync`);
    const m = (await c.get(S1, `/mail/messages?mailbox_id=${boxId}&q=receipt`)).body.data[0];
    expect(m.attachment_count).toBe(1);
    const full = (await c.get(S1, `/mail/messages/${m.id}`)).body;
    expect(full.attachments[0]).toMatchObject({ name: 'receipt.pdf', type: 'application/pdf' });
    const dl = await c.http.get(`/mail/messages/${m.id}/attachments/0`).set('authorization', `Bearer ${await c.as(S1)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(dl.status).toBe(200); expect(Buffer.compare(dl.body, att)).toBe(0);
    expect((await c.http.get(`/mail/messages/${m.id}/attachments/0`).set('authorization', `Bearer ${await c.as(HR)}`)).status).toBe(404);
    // star it, then bin it, then delete it for good
    await c.patch(S1, `/mail/messages/${m.id}`, { is_starred: true });
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&starred=true`)).body.data.map((x: any) => x.id)).toContain(m.id);
    expect((await c.delete(S1, `/mail/messages/${m.id}`)).body).toEqual({ moved: 'trash' });
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=trash`)).body.data.map((x: any) => x.id)).toContain(m.id);
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=inbox`)).body.data.map((x: any) => x.id)).not.toContain(m.id);
    await c.patch(S1, `/mail/messages/${m.id}`, { folder: 'inbox' });
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&folder=inbox`)).body.data.map((x: any) => x.id)).toContain(m.id);
    await c.delete(S1, `/mail/messages/${m.id}`); expect((await c.delete(S1, `/mail/messages/${m.id}`)).body).toEqual({ removed: true });
    expect((await c.get(S1, `/mail/messages/${m.id}`)).status).toBe(404);
  });

  it('keeps email templates that staff can use and an administrator edits', async () => {
    const list = (await c.get(S1, '/mail/templates')).body.data;
    expect(list.length).toBeGreaterThanOrEqual(4); expect(list.find((t: any) => t.name === 'Welcome').variables).toEqual(expect.arrayContaining(['name', 'company', 'sender_name']));
    expect((await c.post(S1, '/mail/templates', { name: 'Mine', subject: 'x', body: 'y' })).status).toBe(403);
    const t = await c.post(ADMIN, '/mail/templates', { name: 'Document request', category: 'Clients', subject: 'Documents for {{name}}', body: 'Please send your ID, {{name}}.' });
    expect(t.status).toBe(201); expect(t.body.variables).toEqual(['name']);
    expect((await c.post(ADMIN, '/mail/templates', { name: 'Document request' })).status).toBe(409);
    expect((await c.patch(ADMIN, `/mail/templates/${t.body.id}`, { active: false })).body.active).toBe(false);
    expect((await c.get(S1, '/mail/templates')).body.data.map((x: any) => x.name)).not.toContain('Document request');   // switched off
    expect((await c.delete(ADMIN, `/mail/templates/${t.body.id}`)).status).toBe(200);
  });

  it('syncs due mailboxes in the background and records who changed what', async () => {
    await c.db.system(`UPDATE mailboxes SET last_sync_at = now() - interval '10 minutes' WHERE id = $1`, [boxId]);
    mail.memory.imap.deliver('sales@triconna.com', mime({ from: 'zed@example.com', to: 'sales@triconna.com', subject: 'Background', text: 'hi', id: 'z1@example.com' }));
    expect(await c.db.runInTenant(await c.companyId(), undefined, () => mail.syncDue())).toEqual({ synced: 1 });
    expect((await c.get(S1, `/mail/messages?mailbox_id=${boxId}&q=background`)).body.data).toHaveLength(1);
    const audit = (await c.db.system(`SELECT action, meta::text AS meta FROM audit_log WHERE action LIKE 'mail.%'`)).rows as any[];
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['mail.server_changed', 'mail.mailbox_created', 'mail.sent']));
    expect(JSON.stringify(audit)).not.toContain('p@ss-1');
    // removing the mailbox removes its mail
    expect((await c.delete(ADMIN, `/mail/mailboxes/${boxId}`)).status).toBe(200);
    expect((await c.db.system(`SELECT 1 FROM mail_messages WHERE mailbox_id = $1`, [boxId])).rows).toHaveLength(0);
  });
});
