import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { cfg } from '../../config';

export interface EmailMessage { from: string; to: string; cc?: string; bcc?: string; inReplyTo?: string; references?: string; replyTo?: string; subject: string; text: string; html?: string; attachments?: { filename: string; content: Buffer; contentType: string }[] }
export interface SmsMessage { to: string; text: string; senderId: string }
export interface SendResult { id: string }

/** The provider refused this message for good (bad address, rejected content); retrying will not help. */
export class PermanentSendError extends Error {}

export interface EmailProvider { readonly name: string; send(m: EmailMessage): Promise<SendResult> }
export interface SmsProvider { readonly name: string; send(m: SmsMessage): Promise<SendResult> }

const mask = (s: string) => (s.length > 60 ? s.slice(0, 57) + '...' : s);

/** "Name <a@b.com>" or "a@b.com" into its parts. */
export function parseAddress(raw: string): { name?: string; email: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(raw);
  return m ? { name: m[1].trim() || undefined, email: m[2].trim() } : { email: raw.trim() };
}

// ───────── Development and test drivers ─────────

export class LogEmail implements EmailProvider {
  readonly name = 'log'; private log = new Logger('Email');
  async send(m: EmailMessage) { this.log.log(`to=${m.to} subject="${mask(m.subject)}" attachments=${m.attachments?.length ?? 0}`); return { id: `log-${randomUUID()}` }; }
}
export class LogSms implements SmsProvider {
  readonly name = 'log'; private log = new Logger('SMS');
  async send(m: SmsMessage) { this.log.log(`to=${m.to} from=${m.senderId} text="${mask(m.text)}"`); return { id: `log-${randomUUID()}` }; }
}

/** Keeps what it was asked to send, and can be told to fail. For tests. */
export class MemoryEmail implements EmailProvider {
  readonly name = 'memory'; readonly sent: (EmailMessage & { id: string })[] = []; failWith: Error | ((m: EmailMessage) => Error | null) | null = null;
  async send(m: EmailMessage) {
    const err = typeof this.failWith === 'function' ? this.failWith(m) : this.failWith;
    if (err) throw err;
    const id = `mem-${randomUUID()}`; this.sent.push({ ...m, id }); return { id };
  }
}
export class MemorySms implements SmsProvider {
  readonly name = 'memory'; readonly sent: (SmsMessage & { id: string })[] = []; failWith: Error | ((m: SmsMessage) => Error | null) | null = null;
  async send(m: SmsMessage) {
    const err = typeof this.failWith === 'function' ? this.failWith(m) : this.failWith;
    if (err) throw err;
    const id = `mem-${randomUUID()}`; this.sent.push({ ...m, id }); return { id };
  }
}

// ───────── Email ─────────

/** Any mail server that speaks SMTP: Google Workspace, Microsoft 365, Zoho, Amazon SES, Mailgun, SendGrid, your own. */
export class SmtpEmail implements EmailProvider {
  readonly name = 'smtp';
  private transport?: any;
  /** `own` is the server set up in the Admin console; without it the SMTP_* settings of the server are used. */
  constructor(private own?: { host: string; port: number; secure: boolean; user: string; pass: string }) {}
  private async t() {
    if (!this.transport) {
      const c = this.own ?? cfg.smtp;
      if (!c.host) throw new Error('Email is not set up: enter the mail server under Admin, Integrations, Email (or set SMTP_HOST on the server)');
      const nodemailer = await import('nodemailer');
      this.transport = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass } : undefined, connectionTimeout: 15000, socketTimeout: 30000 });
    }
    return this.transport;
  }
  async send(m: EmailMessage) {
    try {
      const info = await (await this.t()).sendMail({ from: m.from, to: m.to, cc: m.cc, bcc: m.bcc, inReplyTo: m.inReplyTo, references: m.references, replyTo: m.replyTo, subject: m.subject, text: m.text, html: m.html, attachments: m.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })) });
      return { id: String(info.messageId) };
    } catch (e: any) {
      if (e?.responseCode >= 500 && e.responseCode < 600) throw new PermanentSendError(`The mail server refused the message (${e.responseCode}): ${e.response ?? e.message}`);
      throw e;
    }
  }
}

async function failure(res: Response, what: string): Promise<never> {
  const text = (await res.text().catch(() => '')).slice(0, 300);
  const msg = `${what} responded ${res.status}${text ? `: ${text}` : ''}`;
  throw res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 ? new PermanentSendError(msg) : new Error(msg);
}

/** SendGrid's v3 mail API. The message id comes back in the X-Message-Id header, and delivery events refer to it. */
export class SendGridEmail implements EmailProvider {
  readonly name = 'sendgrid';
  async send(m: EmailMessage) {
    const c = cfg.sendgrid;
    if (!c.apiKey) throw new Error('SendGrid needs SENDGRID_API_KEY');
    const from = parseAddress(m.from), reply = m.replyTo ? parseAddress(m.replyTo) : null;
    const res = await fetch(`${c.baseUrl.replace(/\/$/, '')}/v3/mail/send`, {
      method: 'POST', headers: { authorization: `Bearer ${c.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: m.to }] }], from: { email: from.email, ...(from.name ? { name: from.name } : {}) }, ...(reply ? { reply_to: reply } : {}), subject: m.subject,
        content: [{ type: 'text/plain', value: m.text }, ...(m.html ? [{ type: 'text/html', value: m.html }] : [])],
        ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ content: a.content.toString('base64'), filename: a.filename, type: a.contentType, disposition: 'attachment' })) } : {}),
      }),
    });
    if (!res.ok) return failure(res, 'SendGrid');
    return { id: res.headers.get('x-message-id') ?? `sg-${randomUUID()}` };
  }
}

// ───────── SMS ─────────

/** Termii (Nigeria). Numbers go as digits with the country code and no plus sign. */
export class TermiiSms implements SmsProvider {
  readonly name = 'termii';
  async send(m: SmsMessage) {
    const c = cfg.termii;
    if (!c.apiKey) throw new Error('Termii needs TERMII_API_KEY');
    const res = await fetch(`${c.baseUrl.replace(/\/$/, '')}/api/sms/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: m.to.replace(/^\+/, ''), from: m.senderId, sms: m.text, type: 'plain', channel: c.channel, api_key: c.apiKey }),
    });
    if (!res.ok) return failure(res, 'Termii');
    const body: any = await res.json().catch(() => ({}));
    if (!body.message_id) throw new PermanentSendError(`Termii did not accept the message: ${String(body.message ?? 'no message id returned').slice(0, 200)}`);
    return { id: String(body.message_id) };
  }
}

/** Africa's Talking. A request can name several recipients; each gets its own status. We send to one at a time. */
export class AfricasTalkingSms implements SmsProvider {
  readonly name = 'africastalking';
  async send(m: SmsMessage) {
    const c = cfg.africasTalking;
    if (!c.username || !c.apiKey) throw new Error("Africa's Talking needs AT_USERNAME and AT_API_KEY");
    const form = new URLSearchParams({ username: c.username, to: m.to, message: m.text });
    if (m.senderId) form.set('from', m.senderId);
    const res = await fetch(`${c.baseUrl.replace(/\/$/, '')}/version1/messaging`, { method: 'POST', headers: { apiKey: c.apiKey, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    if (!res.ok) return failure(res, "Africa's Talking");
    const body: any = await res.json().catch(() => ({}));
    const r = body?.SMSMessageData?.Recipients?.[0];
    if (!r) throw new PermanentSendError(`Africa's Talking: ${String(body?.SMSMessageData?.Message ?? 'no recipient status returned').slice(0, 200)}`);
    if (![100, 101, 102].includes(Number(r.statusCode))) {
      const err = `Africa's Talking rejected the number or message (${r.statusCode} ${r.status})`;
      throw Number(r.statusCode) >= 500 ? new Error(err) : new PermanentSendError(err);
    }
    return { id: String(r.messageId) };
  }
}

export class TwilioSms implements SmsProvider {
  readonly name = 'twilio';
  async send(m: SmsMessage) {
    const c = cfg.twilio;
    if (!c.accountSid || !c.authToken || !c.from) throw new Error('Twilio needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM');
    const res = await fetch(`${c.baseUrl.replace(/\/$/, '')}/2010-04-01/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json`, {
      method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${c.accountSid}:${c.authToken}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: m.to, From: c.from, Body: m.text }),
    });
    if (!res.ok) return failure(res, 'Twilio');
    const body: any = await res.json().catch(() => ({}));
    if (!body.sid) throw new Error('Twilio returned no message id');
    return { id: String(body.sid) };
  }
}
