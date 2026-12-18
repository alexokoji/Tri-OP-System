import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { cfg } from '../../config';
import { decryptJson, encryptJson } from '../../common/crypto';
import { normalizePhone } from '../../common/util';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { AfricasTalkingSms, EmailMessage, EmailProvider, LogEmail, LogSms, MemoryEmail, MemorySms, PermanentSendError, SendGridEmail, SmsProvider, SmtpEmail, TermiiSms, TwilioSms } from './providers';
import { renderEmail, smsSegments, toSmsText } from './text';

const BACKOFF_MINUTES = [1, 5, 30, 120, 720];          // after the 1st, 2nd ... failed try
const MAX_ATTEMPTS = BACKOFF_MINUTES.length;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export type DeliveryEvent = { id: string; kind: 'delivered' | 'failed' | 'bounced_hard' | 'bounced_soft' | 'complaint' | 'unsubscribe'; detail?: string };

/**
 * Sends the messages that the rest of the system puts in the outbound queue, by email or SMS, through whichever providers are configured.
 * Failures are retried with growing pauses; bad addresses are not retried; bounces and complaints stop further mail to that address.
 */
@Injectable()
export class MessagingService {
  private log = new Logger('Messaging');
  readonly memory = { email: new MemoryEmail(), sms: new MemorySms() };
  constructor(private db: DbService, private storage: StorageService, private audit: AuditService) {}

  // ───────── Providers ─────────

  get email(): EmailProvider {
    switch (cfg.emailDriver) {
      case 'smtp': return new SmtpEmail();
      case 'sendgrid': return new SendGridEmail();
      case 'memory': return this.memory.email;
      default: return new LogEmail();
    }
  }
  get sms(): SmsProvider {
    switch (cfg.smsDriver) {
      case 'termii': return new TermiiSms();
      case 'africastalking': return new AfricasTalkingSms();
      case 'twilio': return new TwilioSms();
      case 'memory': return this.memory.sms;
      default: return new LogSms();
    }
  }

  private configured() {
    const e = cfg.emailDriver, s = cfg.smsDriver;
    return {
      email: e === 'smtp' ? !!cfg.smtp.host : e === 'sendgrid' ? !!cfg.sendgrid.apiKey : true,
      sms: s === 'termii' ? !!cfg.termii.apiKey : s === 'africastalking' ? !!(cfg.africasTalking.username && cfg.africasTalking.apiKey) : s === 'twilio' ? !!(cfg.twilio.accountSid && cfg.twilio.authToken && cfg.twilio.from) : true,
    };
  }

  // ───────── Queueing ─────────

  /** Adds a message to the queue inside the caller's transaction, so it exists only if the business change commits. */
  async queue(m: { channel: 'email' | 'sms'; to: string; subject?: string; body: string; userId?: string | null; relatedType?: string; relatedId?: string; attachments?: { file_id: string }[]; realtorId?: string; clientId?: string | null; ticketId?: string | null }) {
    return this.db.one(
      `INSERT INTO outbound_messages (company_id, channel, to_address, subject, body, user_id, related_type, related_id, attachments, realtor_id, client_id, ticket_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [this.db.companyId, m.channel, m.to, m.subject ?? null, m.body, m.userId ?? null, m.relatedType ?? null, m.relatedId ?? null, JSON.stringify(m.attachments ?? []), m.realtorId ?? null, m.clientId ?? null, m.ticketId ?? null, this.db.userId || null]);
  }

  // ───────── Delivery ─────────

  /** `inTenant` is for callers already inside a company transaction, where a second (system) connection would wait on it forever. */
  private async companyInfo(cache: Map<string, any>, id: string, inTenant = false) {
    if (!cache.has(id)) {
      const c = inTenant ? await this.db.one(`SELECT name, settings FROM companies WHERE id = $1`, [id]) : (await this.db.system(`SELECT name, settings FROM companies WHERE id = $1`, [id])).rows[0];
      cache.set(id, { name: c?.name ?? 'Tri-OP', from: c?.settings?.email_from ?? cfg.emailFrom, replyTo: c?.settings?.email_reply_to as string | undefined, baseUrl: c?.settings?.public_base_url as string | undefined, senderId: c?.settings?.sms_sender_id ?? cfg.smsSenderId, mail: this.ownSmtp(c?.settings?.mail_smtp) });
    }
    return cache.get(id);
  }

  /** The mail server an administrator entered in the console, with its password opened. Null when none was entered. */
  private ownSmtp(m: any): { host: string; port: number; secure: boolean; user: string; pass: string } | null {
    if (!m?.host) return null;
    let pass = '';
    try { pass = m.pass_enc ? String(decryptJson(m.pass_enc)) : ''; } catch { pass = ''; }
    return { host: String(m.host), port: Number(m.port) || 587, secure: !!m.secure, user: String(m.user ?? ''), pass };
  }

  private async attachmentsOf(m: any): Promise<NonNullable<EmailMessage['attachments']>> {
    const out: NonNullable<EmailMessage['attachments']> = [];
    let total = 0;
    for (const a of (m.attachments ?? []) as { file_id: string }[]) {
      const f = (await this.db.system(`SELECT storage_key, name, content_type, size_bytes FROM files WHERE id = $1 AND company_id = $2`, [a.file_id, m.company_id])).rows[0];
      if (!f) throw new PermanentSendError('An attached file no longer exists');
      total += Number(f.size_bytes);
      if (total > MAX_ATTACHMENT_BYTES) throw new PermanentSendError('The attachments are too large to email (10 MB limit)');
      out.push({ filename: f.name, content: await this.storage.provider.get(f.storage_key), contentType: f.content_type });
    }
    return out;
  }

  private async send(m: any, ctx: any): Promise<{ provider: string; id: string }> {
    if (m.channel === 'email') {
      if (!EMAIL_RE.test(m.to_address)) throw new PermanentSendError('Not a valid email address');
      const { text, html } = renderEmail({ company: ctx.name, title: m.subject ?? ctx.name, body: m.body, ...(m.related_type === 'notification' && ctx.baseUrl ? { button: { label: 'Open Tri-OP', url: ctx.baseUrl } } : {}) });
      const p: EmailProvider = ctx.mail ? new SmtpEmail(ctx.mail) : this.email;
      const r = await p.send({ from: ctx.from, to: m.to_address, replyTo: ctx.replyTo, subject: m.subject ?? ctx.name, text, html, attachments: await this.attachmentsOf(m) });
      return { provider: p.name, id: r.id };
    }
    const to = normalizePhone(m.to_address);
    if (!to) throw new PermanentSendError('Not a valid phone number');
    const text = toSmsText(m.body);
    const p = this.sms;
    const r = await p.send({ to, text, senderId: ctx.senderId });
    return { provider: p.name, id: r.id };
  }

  /**
   * Sends everything that is due, across all companies. The queue rows are claimed and committed first, each message is then sent outside
   * any database transaction, and the result is recorded afterwards, so a crash can never roll back mail that has already gone.
   */
  async dispatchAll(limit = 50): Promise<{ sent: number; retried: number; failed: number; suppressed: number; dead: number }> {
    const out = { sent: 0, retried: 0, failed: 0, suppressed: 0, dead: 0 };
    const claimed = (await this.db.system(
      `UPDATE outbound_messages SET status = 'sending', attempts = attempts + 1, next_attempt_at = now()
        WHERE id IN (SELECT id FROM outbound_messages WHERE status = 'queued' AND channel IN ('email', 'sms') AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT ${Math.min(limit, 500)} FOR UPDATE SKIP LOCKED)
        RETURNING *`)).rows as any[];
    const cache = new Map<string, any>();
    for (const m of claimed) {
      const address = m.channel === 'email' ? String(m.to_address).trim().toLowerCase() : (normalizePhone(m.to_address) ?? m.to_address);
      try {
        if ((await this.db.system(`SELECT 1 FROM message_suppressions WHERE company_id = $1 AND channel = $2 AND address = $3`, [m.company_id, m.channel, address])).rows.length) {
          await this.db.system(`UPDATE outbound_messages SET status = 'suppressed', last_error = 'Address is on the suppression list' WHERE id = $1`, [m.id]);
          out.suppressed++; continue;
        }
        const r = await this.send(m, await this.companyInfo(cache, m.company_id));
        await this.db.system(`UPDATE outbound_messages SET status = 'sent', sent_at = now(), provider = $2, provider_message_id = $3, last_error = NULL WHERE id = $1`, [m.id, r.provider, r.id]);
        out.sent++;
      } catch (e: any) {
        const msg = String(e?.message ?? e).slice(0, 500);
        if (e instanceof PermanentSendError) {
          await this.db.system(`UPDATE outbound_messages SET status = 'failed', last_error = $2 WHERE id = $1`, [m.id, msg]); out.failed++;
        } else if (m.attempts >= MAX_ATTEMPTS) {
          await this.db.system(`UPDATE outbound_messages SET status = 'dead', last_error = $2 WHERE id = $1`, [m.id, msg]); out.dead++;
          this.log.warn(`Message ${m.id} gave up after ${m.attempts} tries: ${msg}`);
        } else {
          await this.db.system(`UPDATE outbound_messages SET status = 'queued', last_error = $2, next_attempt_at = now() + make_interval(mins => $3::int) WHERE id = $1`, [m.id, msg, BACKOFF_MINUTES[m.attempts - 1] ?? 720]); out.retried++;
        }
      }
    }
    // A crash between claiming and recording leaves a row 'sending'; put such rows back after ten minutes
    await this.db.system(`UPDATE outbound_messages SET status = 'queued', last_error = 'Interrupted while sending; retrying' WHERE status = 'sending' AND next_attempt_at < now() - interval '10 minutes'`);
    return out;
  }

  /** Sends one message straight away, for the administrator's test button. Nothing is queued. */
  async sendTest(channel: 'email' | 'sms', to: string) {
    const ctx = await this.companyInfo(new Map(), this.db.companyId, true);
    const m = { channel, to_address: to, subject: 'Tri-OP test message', body: channel === 'email' ? 'This is a test message from Tri-OP. If you can read it, email delivery is working.' : 'Tri-OP test: SMS delivery is working.', company_id: this.db.companyId, attachments: [] };
    try {
      const r = await this.send(m, ctx);
      await this.audit.record({ action: 'messaging.test_sent', entity: 'company', entityId: this.db.companyId, meta: { channel, provider: r.provider } });
      return { sent: true, provider: r.provider, provider_message_id: r.id, ...(channel === 'sms' ? smsSegments(toSmsText(m.body)) : {}) };
    } catch (e: any) {
      return { sent: false, error: String(e?.message ?? e).slice(0, 300) };
    }
  }

  // ───────── Delivery reports from the providers ─────────

  /** Applies delivery reports: delivered, bounced, complained. Called from the provider webhooks, outside any company context. */
  async applyEvents(provider: string, events: DeliveryEvent[]): Promise<{ matched: number; ignored: number }> {
    let matched = 0, ignored = 0;
    for (const ev of events) {
      const id = provider === 'sendgrid' ? ev.id.split('.')[0] : ev.id;           // SendGrid appends ".filter..." to the id it returned when sending
      const m = (await this.db.system(`SELECT id, company_id, channel, to_address, status FROM outbound_messages WHERE provider = $1 AND provider_message_id = $2`, [provider, id])).rows[0];
      if (!m) { ignored++; continue; }
      matched++;
      const address = m.channel === 'email' ? String(m.to_address).trim().toLowerCase() : (normalizePhone(m.to_address) ?? m.to_address);
      const suppress = (reason: string) => this.db.system(`INSERT INTO message_suppressions (company_id, channel, address, reason) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [m.company_id, m.channel, address, reason]);
      switch (ev.kind) {
        case 'delivered': await this.db.system(`UPDATE outbound_messages SET status = 'delivered', delivered_at = now() WHERE id = $1 AND status IN ('sent', 'queued', 'sending')`, [m.id]); break;
        case 'bounced_hard': await this.db.system(`UPDATE outbound_messages SET status = 'bounced', last_error = $2 WHERE id = $1`, [m.id, ev.detail ?? 'Bounced']); await suppress('hard_bounce'); break;
        case 'bounced_soft': case 'failed': await this.db.system(`UPDATE outbound_messages SET status = 'failed', last_error = $2 WHERE id = $1 AND status <> 'delivered'`, [m.id, ev.detail ?? 'Delivery failed']); break;
        case 'complaint': await suppress('spam_complaint'); break;
        case 'unsubscribe': await suppress('unsubscribed'); break;
      }
    }
    return { matched, ignored };
  }

  // ───────── Administration ─────────

  async status() {
    const queue = await this.db.rows<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM outbound_messages GROUP BY status`);
    const cfgd = this.configured();
    const ctx = await this.companyInfo(new Map(), this.db.companyId, true);
    return {
      email: ctx.mail ? { driver: 'smtp', configured: true, from: ctx.from, source: 'admin' } : { driver: cfg.emailDriver, configured: cfgd.email, from: ctx.from, source: 'server' },
      sms: { driver: cfg.smsDriver, configured: cfgd.sms, sender_id: cfg.smsSenderId },
      storage: { driver: cfg.storageDriver },
      queue: Object.fromEntries(queue.map((q) => [q.status, q.n])),
    };
  }

  // ───────── Mail server entered in the Admin console ─────────

  /** What the console shows. The password is never sent back, only whether one is saved. */
  async mailSettings() {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = co?.settings ?? {}, m = s.mail_smtp ?? {};
    const own = !!m.host;
    return {
      source: own ? 'admin' : cfg.emailDriver === 'smtp' && cfg.smtp.host ? 'server' : 'none',
      host: m.host ?? '', port: Number(m.port) || 587, secure: !!m.secure, user: m.user ?? '', has_password: !!m.pass_enc,
      from: s.email_from ?? '', reply_to: s.email_reply_to ?? '', default_from: cfg.emailFrom,
    };
  }

  async saveMailSettings(d: { host: string; port: number; secure: boolean; user: string; pass?: string; clear_password?: boolean; from?: string; reply_to?: string }) {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const prev = co?.settings?.mail_smtp ?? {};
    const host = d.host.trim().toLowerCase();
    if (/[\s/]/.test(host) || /^[a-z]+:/.test(host)) throw new BadRequestException('Enter only the server name, for example smtp.gmail.com, with no http:// and no spaces');
    const pass_enc = d.clear_password ? undefined : d.pass ? encryptJson(d.pass) : prev.pass_enc;
    const mail_smtp = { host, port: d.port, secure: d.secure, user: d.user.trim(), ...(pass_enc ? { pass_enc } : {}) };
    const patch: any = { mail_smtp };
    if (d.from !== undefined) patch.email_from = d.from.trim() || null;
    if (d.reply_to !== undefined) patch.email_reply_to = d.reply_to.trim() || null;
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify(patch)]);
    await this.audit.record({ action: 'messaging.mail_settings_changed', entity: 'company', entityId: this.db.companyId, meta: { host, port: d.port, secure: d.secure, user: mail_smtp.user, password: d.clear_password ? 'removed' : d.pass ? 'changed' : 'unchanged' } });
    return this.mailSettings();
  }

  /** Goes back to the mail server set on the server itself. */
  async clearMailSettings() {
    await this.db.query(`UPDATE companies SET settings = settings - 'mail_smtp' WHERE id = $1`, [this.db.companyId]);
    await this.audit.record({ action: 'messaging.mail_settings_removed', entity: 'company', entityId: this.db.companyId });
    return this.mailSettings();
  }

  async messages(q: { status?: string; channel?: string; limit?: string }) {
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 200);
    return this.db.rows(
      `SELECT id, channel, to_address, subject, left(body, 200) AS body, status, attempts, next_attempt_at, provider, provider_message_id, last_error, related_type, created_at, sent_at, delivered_at
         FROM outbound_messages WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR channel = $2) ORDER BY created_at DESC LIMIT ${limit}`, [q.status ?? null, q.channel ?? null]);
  }

  async retry(id: string) {
    const r = await this.db.query(`UPDATE outbound_messages SET status = 'queued', attempts = 0, next_attempt_at = now(), last_error = NULL WHERE id = $1 AND status IN ('failed', 'dead', 'bounced', 'suppressed')`, [id]);
    if (!r.rowCount) throw new NotFoundException('No failed message with that id');
    return { requeued: true };
  }

  async suppressions() { return this.db.rows(`SELECT id, channel, address, reason, created_at FROM message_suppressions ORDER BY created_at DESC LIMIT 500`); }

  async suppress(channel: 'email' | 'sms', address: string) {
    const a = channel === 'email' ? address.trim().toLowerCase() : normalizePhone(address);
    if (!a || (channel === 'email' && !EMAIL_RE.test(a))) throw new BadRequestException('Not a valid address');
    return this.db.one(`INSERT INTO message_suppressions (company_id, channel, address, reason) VALUES ($1,$2,$3,'manual') ON CONFLICT (company_id, channel, address) DO UPDATE SET reason = EXCLUDED.reason RETURNING *`, [this.db.companyId, channel, a]);
  }

  async unsuppress(id: string) {
    const r = await this.db.query(`DELETE FROM message_suppressions WHERE id = $1`, [id]);
    if (!r.rowCount) throw new NotFoundException('Not on the list');
    return { removed: true };
  }
}
