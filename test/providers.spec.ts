import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createTcp, Server as TcpServer } from 'node:net';
import { AfricasTalkingSms, PermanentSendError, SendGridEmail, SmtpEmail, TermiiSms, TwilioSms } from '../src/platform/messaging/providers';

interface Seen { method: string; url: string; headers: IncomingMessage['headers']; body: string }

/** A stand-in for a provider's web API: records each request and answers with whatever the test says. */
async function fake(handler: (req: Seen, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { const s = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() }; seen.push(s); handler(s, res); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => new Promise((r) => server.close(r)) };
}
const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };

const env = (vars: Record<string, string>) => { const old: Record<string, string | undefined> = {}; for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; process.env[k] = v; } return () => { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }; };

describe('SendGrid', () => {
  it('posts the message in SendGrid\'s format and returns its message id', async () => {
    const f = await fake((_r, res) => { res.writeHead(202, { 'x-message-id': 'abc123' }); res.end(); });
    const restore = env({ SENDGRID_API_KEY: 'SG.key', SENDGRID_BASE_URL: f.url });
    try {
      const r = await new SendGridEmail().send({ from: 'Tri-OP <no-reply@triconna.example>', to: 'a@b.com', replyTo: 'help@triconna.example', subject: 'Hello', text: 'plain', html: '<p>html</p>', attachments: [{ filename: 'r.pdf', content: Buffer.from('PDF'), contentType: 'application/pdf' }] });
      expect(r.id).toBe('abc123');
      const req = f.seen[0], body = JSON.parse(req.body);
      expect(req).toMatchObject({ method: 'POST', url: '/v3/mail/send' });
      expect(req.headers.authorization).toBe('Bearer SG.key');
      expect(body).toMatchObject({ personalizations: [{ to: [{ email: 'a@b.com' }] }], from: { email: 'no-reply@triconna.example', name: 'Tri-OP' }, reply_to: { email: 'help@triconna.example' }, subject: 'Hello' });
      expect(body.content).toEqual([{ type: 'text/plain', value: 'plain' }, { type: 'text/html', value: '<p>html</p>' }]);
      expect(body.attachments[0]).toMatchObject({ filename: 'r.pdf', type: 'application/pdf', content: Buffer.from('PDF').toString('base64') });
    } finally { restore(); await f.close(); }
  });
  it('treats client errors as final and server errors as worth retrying', async () => {
    let status = 400;
    const f = await fake((_r, res) => json(res, status, { errors: [{ message: 'The from address does not match a verified Sender Identity' }] }));
    const restore = env({ SENDGRID_API_KEY: 'SG.key', SENDGRID_BASE_URL: f.url });
    const m = { from: 'a@b.com', to: 'c@d.com', subject: 's', text: 't' };
    try {
      await expect(new SendGridEmail().send(m)).rejects.toBeInstanceOf(PermanentSendError);
      status = 429; const e429 = await new SendGridEmail().send(m).catch((e) => e);
      expect(e429).toBeInstanceOf(Error); expect(e429).not.toBeInstanceOf(PermanentSendError);
      status = 503; expect(await new SendGridEmail().send(m).catch((e) => e)).not.toBeInstanceOf(PermanentSendError);
    } finally { restore(); await f.close(); }
  });
  it('says what is missing when it is not configured', async () => {
    const restore = env({ SENDGRID_API_KEY: '' });
    try { await expect(new SendGridEmail().send({ from: 'a@b.com', to: 'c@d.com', subject: 's', text: 't' })).rejects.toThrow(/SENDGRID_API_KEY/); } finally { restore(); }
  });
});

describe('Termii', () => {
  it('sends digits without the plus sign and returns the message id', async () => {
    const f = await fake((_r, res) => json(res, 200, { message_id: 'T-1', message: 'Successfully Sent', balance: 99, user: 'x' }));
    const restore = env({ TERMII_API_KEY: 'tk', TERMII_BASE_URL: f.url, TERMII_CHANNEL: 'dnd' });
    try {
      expect((await new TermiiSms().send({ to: '+2348012345678', text: 'Hi', senderId: 'Triconna' })).id).toBe('T-1');
      expect(f.seen[0]).toMatchObject({ method: 'POST', url: '/api/sms/send' });
      expect(JSON.parse(f.seen[0].body)).toEqual({ to: '2348012345678', from: 'Triconna', sms: 'Hi', type: 'plain', channel: 'dnd', api_key: 'tk' });
    } finally { restore(); await f.close(); }
  });
  it('fails for good when no id comes back or the request is refused', async () => {
    let mode = 'noid';
    const f = await fake((_r, res) => mode === 'noid' ? json(res, 200, { message: 'Insufficient balance' }) : mode === 'bad' ? json(res, 400, { message: 'Invalid sender id' }) : json(res, 500, {}));
    const restore = env({ TERMII_API_KEY: 'tk', TERMII_BASE_URL: f.url });
    const m = { to: '+2348012345678', text: 'Hi', senderId: 'X' };
    try {
      await expect(new TermiiSms().send(m)).rejects.toBeInstanceOf(PermanentSendError);
      mode = 'bad'; await expect(new TermiiSms().send(m)).rejects.toBeInstanceOf(PermanentSendError);
      mode = 'down'; expect(await new TermiiSms().send(m).catch((e) => e)).not.toBeInstanceOf(PermanentSendError);
    } finally { restore(); await f.close(); }
  });
});

describe("Africa's Talking", () => {
  it('sends a form with the API key header and reads the recipient status', async () => {
    const f = await fake((_r, res) => json(res, 201, { SMSMessageData: { Message: 'Sent to 1/1', Recipients: [{ statusCode: 101, number: '+2348012345678', status: 'Success', cost: 'NGN 3', messageId: 'ATXid_1' }] } }));
    const restore = env({ AT_USERNAME: 'triconna', AT_API_KEY: 'atkey', AT_BASE_URL: f.url });
    try {
      expect((await new AfricasTalkingSms().send({ to: '+2348012345678', text: 'Hi there', senderId: 'Triconna' })).id).toBe('ATXid_1');
      expect(f.seen[0].url).toBe('/version1/messaging');
      expect(f.seen[0].headers.apikey).toBe('atkey');
      expect(Object.fromEntries(new URLSearchParams(f.seen[0].body))).toEqual({ username: 'triconna', to: '+2348012345678', message: 'Hi there', from: 'Triconna' });
    } finally { restore(); await f.close(); }
  });
  it('separates bad numbers (final) from gateway trouble (retry)', async () => {
    let code = 403;
    const f = await fake((_r, res) => json(res, 201, { SMSMessageData: { Recipients: [{ statusCode: code, number: '+234', status: 'x', messageId: 'None' }] } }));
    const restore = env({ AT_USERNAME: 'triconna', AT_API_KEY: 'atkey', AT_BASE_URL: f.url });
    const m = { to: '+2348012345678', text: 'Hi', senderId: 'T' };
    try {
      await expect(new AfricasTalkingSms().send(m)).rejects.toBeInstanceOf(PermanentSendError);
      code = 501; expect(await new AfricasTalkingSms().send(m).catch((e) => e)).not.toBeInstanceOf(PermanentSendError);
      code = 100; await expect(new AfricasTalkingSms().send(m)).resolves.toMatchObject({ id: 'None' });
    } finally { restore(); await f.close(); }
  });
});

describe('Twilio', () => {
  it('uses basic auth and a form body', async () => {
    const f = await fake((_r, res) => json(res, 201, { sid: 'SM123', status: 'queued' }));
    const restore = env({ TWILIO_ACCOUNT_SID: 'ACabc', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+15005550006', TWILIO_BASE_URL: f.url });
    try {
      expect((await new TwilioSms().send({ to: '+2348012345678', text: 'Hi', senderId: 'ignored' })).id).toBe('SM123');
      expect(f.seen[0].url).toBe('/2010-04-01/Accounts/ACabc/Messages.json');
      expect(f.seen[0].headers.authorization).toBe('Basic ' + Buffer.from('ACabc:tok').toString('base64'));
      expect(Object.fromEntries(new URLSearchParams(f.seen[0].body))).toEqual({ To: '+2348012345678', From: '+15005550006', Body: 'Hi' });
    } finally { restore(); await f.close(); }
  });
  it('treats a refused request as final', async () => {
    const f = await fake((_r, res) => json(res, 400, { code: 21211, message: 'Invalid To number' }));
    const restore = env({ TWILIO_ACCOUNT_SID: 'ACabc', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+1', TWILIO_BASE_URL: f.url });
    try { await expect(new TwilioSms().send({ to: '+234', text: 'Hi', senderId: '' })).rejects.toBeInstanceOf(PermanentSendError); } finally { restore(); await f.close(); }
  });
});

/** A minimal SMTP server: enough of the conversation to accept (or refuse) one message and keep what it was sent. */
function smtpServer(rejectRcpt = false) {
  const got: { from?: string; to: string[]; data: string }[] = [];
  const server: TcpServer = createTcp((sock) => {
    let mode: 'cmd' | 'data' = 'cmd', cur = { to: [] as string[], data: '', from: undefined as string | undefined }, buf = '';
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d.toString();
      let i: number;
      while (mode === 'cmd' ? (i = buf.indexOf('\r\n')) >= 0 : (i = buf.indexOf('\r\n.\r\n')) >= 0) {
        if (mode === 'cmd') {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^EHLO/i.test(line)) sock.write('250-test\r\n250 8BITMIME\r\n');
          else if (/^MAIL FROM/i.test(line)) { cur.from = /<([^>]*)>/.exec(line)?.[1]; sock.write('250 ok\r\n'); }
          else if (/^RCPT TO/i.test(line)) { if (rejectRcpt) sock.write('550 5.1.1 No such user\r\n'); else { cur.to.push(/<([^>]*)>/.exec(line)![1]); sock.write('250 ok\r\n'); } }
          else if (/^DATA/i.test(line)) { mode = 'data'; sock.write('354 go\r\n'); }
          else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); }
          else sock.write('250 ok\r\n');
        } else {
          cur.data = buf.slice(0, i); buf = buf.slice(i + 5); got.push(cur); cur = { to: [], data: '', from: undefined }; mode = 'cmd'; sock.write('250 queued as TEST1\r\n');
        }
      }
    });
  });
  return new Promise<{ got: typeof got; port: number; close: () => Promise<unknown> }>((r) => server.listen(0, '127.0.0.1', () => r({ got, port: (server.address() as any).port, close: () => new Promise((x) => server.close(x)) })));
}

describe('SMTP', () => {
  it('delivers through a mail server, with text, html and an attachment', async () => {
    const s = await smtpServer();
    const restore = env({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(s.port), SMTP_USER: '', SMTP_SECURE: 'false' });
    try {
      const r = await new SmtpEmail().send({ from: 'Tri-OP <no-reply@triconna.example>', to: 'a@b.com', subject: 'Receipt ₦500', text: 'plain body', html: '<p>html body</p>', attachments: [{ filename: 'receipt.pdf', content: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' }] });
      expect(r.id).toMatch(/^<.+>$/);
      expect(s.got).toHaveLength(1);
      expect(s.got[0]).toMatchObject({ from: 'no-reply@triconna.example', to: ['a@b.com'] });
      expect(s.got[0].data).toContain('plain body');
      expect(s.got[0].data).toContain('html body');
      expect(s.got[0].data).toContain('receipt.pdf');
    } finally { restore(); await s.close(); }
  });
  it('treats a refused recipient as final and an unreachable server as worth retrying', async () => {
    const s = await smtpServer(true);
    const restore = env({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(s.port), SMTP_USER: '' });
    try {
      await expect(new SmtpEmail().send({ from: 'a@b.com', to: 'nobody@b.com', subject: 's', text: 't' })).rejects.toBeInstanceOf(PermanentSendError);
    } finally { await s.close(); }
    process.env.SMTP_PORT = '1';          // nothing listens here
    try {
      const e = await new SmtpEmail().send({ from: 'a@b.com', to: 'c@d.com', subject: 's', text: 't' }).catch((x) => x);
      expect(e?.message).toBeTruthy(); expect(e instanceof PermanentSendError).toBe(false);
    } finally { restore(); }
  });
  it('says what is missing when it is not configured', async () => {
    const restore = env({ SMTP_HOST: '' });
    try { await expect(new SmtpEmail().send({ from: 'a@b.com', to: 'c@d.com', subject: 's', text: 't' })).rejects.toThrow(/SMTP_HOST/); } finally { restore(); }
  });
});
