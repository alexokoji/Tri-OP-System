import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { cfg } from '../../config';
import { decryptJson, encryptJson } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { EmailProvider, LogEmail, parseAddress, SmtpEmail } from '../../platform/messaging/providers';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { StorageService } from '../../platform/storage/storage.service';
import { IdleImap, ImapConfig, ImapDriver, MemoryImap, plainMailError, RealImap } from './imap';

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const SYNC_EVERY_MS = 2 * 60_000;
const FIRST_SYNC = 200;                                   // the first time, the most recent 200 messages of each folder
export type Addr = { name?: string; email: string };
type Server = { smtp: { host: string; port: number; secure: boolean }; imap: { host: string; port: number; secure: boolean } };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = (text: string) => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1d2433">${esc(text).replace(/\r?\n/g, '<br>')}</div>`;
const addrLine = (a: Addr) => (a.name ? `"${a.name.replace(/"/g, '')}" <${a.email}>` : a.email);
const snippetOf = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 160);

/**
 * Mail: the company's email addresses, used from inside Tri-OP. An administrator enters the company mail server once, then adds each address
 * (a mailbox) with its password and the staff who may use it. Staff read the inbox here and send from it; every message is kept.
 * Sending goes through the mailbox's own SMTP sign-in and the inbox is read over IMAP, so nothing has to be set up on the mail host's own webmail.
 */
@Injectable()
export class MailService {
  private log = new Logger('Mail');
  readonly memory = { imap: new MemoryImap() };
  constructor(private db: DbService, private audit: AuditService, private messaging: MessagingService, private storage: StorageService, private notifications: NotificationsService) {}

  // ───────── The mail server ─────────

  /** The company's mail server. Outgoing falls back to the email server already entered under Integrations; incoming has no default. */
  async server(): Promise<Server> {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = co?.settings ?? {}, own = s.mail_server ?? {}, legacy = s.mail_smtp ?? {};
    return {
      smtp: { host: own.smtp?.host || legacy.host || cfg.smtp.host || '', port: Number(own.smtp?.port || (own.smtp?.host ? 587 : legacy.port || cfg.smtp.port)) || 587, secure: own.smtp?.host ? !!own.smtp.secure : !!(legacy.host ? legacy.secure : cfg.smtp.secure) },
      imap: { host: own.imap?.host || '', port: Number(own.imap?.port) || 993, secure: own.imap?.host ? own.imap.secure !== false : true },
    };
  }

  private host(h: string, what: string) {
    const v = String(h ?? '').trim().toLowerCase();
    if (!v) return '';
    if (/[\s/]/.test(v) || /^[a-z]+:/.test(v)) throw new BadRequestException(`${what}: enter only the server name, for example mail.yourcompany.com, with no http:// and no spaces`);
    return v;
  }

  async saveServer(d: { smtp: { host: string; port: number; secure: boolean }; imap: { host: string; port: number; secure: boolean } }) {
    const mail_server = { smtp: { host: this.host(d.smtp.host, 'Outgoing server'), port: d.smtp.port, secure: d.smtp.secure }, imap: { host: this.host(d.imap.host, 'Incoming server'), port: d.imap.port, secure: d.imap.secure } };
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ mail_server })]);
    await this.audit.record({ action: 'mail.server_changed', entity: 'company', entityId: this.db.companyId, meta: mail_server });
    return this.server();
  }

  /** The servers and sign-in for one mailbox: its own servers if it has them, otherwise the company's. */
  private async connection(mb: any) {
    const co = await this.server(), own = mb.server ?? {};
    const smtp = own.smtp?.host ? { host: String(own.smtp.host), port: Number(own.smtp.port) || 587, secure: !!own.smtp.secure } : co.smtp;
    const imap = own.imap?.host ? { host: String(own.imap.host), port: Number(own.imap.port) || 993, secure: own.imap.secure !== false } : co.imap;
    const user = mb.login || mb.address;
    let pass = '';
    try { pass = mb.pass_enc ? String(decryptJson(mb.pass_enc)) : ''; } catch { pass = ''; }
    return { smtp, imap, user, pass };
  }

  /** Outgoing sign-in: the mailbox's own, or (when it has no password) the shared sign-in already entered under Integrations. */
  private async smtpAuth(mb: any, c: { user: string; pass: string }) {
    if (c.pass) return { user: c.user, pass: c.pass };
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const m = co?.settings?.mail_smtp;
    if (m?.user && m?.pass_enc) { try { return { user: String(m.user), pass: String(decryptJson(m.pass_enc)) }; } catch { /* fall through */ } }
    return null;
  }

  private emailProvider(smtp: { host: string; port: number; secure: boolean }, auth: { user: string; pass: string } | null): EmailProvider {
    if (cfg.emailDriver === 'memory') return this.messaging.memory.email;
    if (cfg.emailDriver === 'log') return new LogEmail();
    if (!smtp.host) throw new UnprocessableEntityException('The outgoing mail server is not set up yet. An administrator enters it under Mail, Mailboxes.');
    if (!auth) throw new UnprocessableEntityException('This mailbox has no password saved, so it cannot send. An administrator adds it under Mail, Mailboxes.');
    return new SmtpEmail({ host: smtp.host, port: smtp.port, secure: smtp.secure, user: auth.user, pass: auth.pass });
  }

  private get imap(): ImapDriver {
    if (cfg.emailDriver === 'memory') return this.memory.imap;
    if (cfg.emailDriver === 'log') return new IdleImap();
    return new RealImap();
  }

  // ───────── Mailboxes ─────────

  private shape(m: any) {
    const { pass_enc, login, ...rest } = m;
    return { ...rest, login: login ?? '', has_password: !!pass_enc };
  }

  /** The mailboxes this person may open (with their unread counts). */
  async mine(u: AuthUser) {
    const rows = await this.db.rows(
      `SELECT m.*, mm.can_send, (SELECT count(*)::int FROM mail_messages x WHERE x.mailbox_id = m.id AND x.folder = 'inbox' AND NOT x.is_read) AS unread,
              (SELECT count(*)::int FROM mail_messages x WHERE x.mailbox_id = m.id AND x.folder = 'drafts') AS drafts
         FROM mailboxes m JOIN mailbox_members mm ON mm.mailbox_id = m.id AND mm.user_id = $1 WHERE m.active ORDER BY m.address`, [u.id]);
    return rows.map((r: any) => this.shape(r));
  }

  /** Every mailbox with its members, for the people who set mail up. */
  async all() {
    const rows = await this.db.rows(`SELECT m.*, (SELECT count(*)::int FROM mail_messages x WHERE x.mailbox_id = m.id) AS messages FROM mailboxes m ORDER BY m.address`);
    const members = await this.db.rows(`SELECT mm.mailbox_id, mm.user_id, mm.can_send, u.full_name AS name FROM mailbox_members mm JOIN users u ON u.id = mm.user_id ORDER BY u.full_name`);
    return rows.map((r: any) => ({ ...this.shape(r), members: members.filter((x: any) => x.mailbox_id === r.id).map((x: any) => ({ user_id: x.user_id, name: x.name, can_send: x.can_send })) }));
  }

  private async access(u: AuthUser, id: string, send = false) {
    const r: any = await this.db.one(`SELECT m.*, mm.can_send FROM mailboxes m JOIN mailbox_members mm ON mm.mailbox_id = m.id AND mm.user_id = $2 WHERE m.id = $1 AND m.active`, [id, u.id]);
    if (!r) throw new NotFoundException('Mailbox not found');
    if (send && !r.can_send) throw new ForbiddenException('You can read this mailbox but not send from it');
    return r;
  }

  private async setMembers(id: string, members: { user_id: string; can_send: boolean }[]) {
    const ids = [...new Set(members.map((m) => m.user_id))];
    if (ids.length) {
      const ok = await this.db.rows(`SELECT id FROM users WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids]);
      if (ok.length !== ids.length) throw new BadRequestException('One of the people chosen is not a user of this company');
    }
    await this.db.query(`DELETE FROM mailbox_members WHERE mailbox_id = $1`, [id]);
    for (const m of members) await this.db.query(`INSERT INTO mailbox_members (mailbox_id, user_id, company_id, can_send) VALUES ($1,$2,$3,$4) ON CONFLICT (mailbox_id, user_id) DO UPDATE SET can_send = EXCLUDED.can_send`, [id, m.user_id, this.db.companyId, m.can_send]);
  }

  private serverJson(s: any) {
    if (!s) return null;
    const one = (x: any, def: number) => (x?.host ? { host: this.host(x.host, 'Server'), port: Number(x.port) || def, secure: !!x.secure } : undefined);
    const out = { smtp: one(s.smtp, 587), imap: one(s.imap, 993) };
    return out.smtp || out.imap ? out : null;
  }

  async create(d: { address: string; display_name?: string; login?: string; password?: string; signature?: string; server?: any; members?: { user_id: string; can_send: boolean }[] }, u: AuthUser) {
    const address = d.address.trim().toLowerCase();
    if (!EMAIL_RE.test(address)) throw new BadRequestException('That is not a valid email address');
    const dup = await this.db.attempt(() => this.db.one(
      `INSERT INTO mailboxes (company_id, address, display_name, signature, login, pass_enc, server, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, address, d.display_name?.trim() ?? '', d.signature ?? '', d.login?.trim() || null, d.password ? encryptJson(d.password) : null, this.serverJson(d.server) ? JSON.stringify(this.serverJson(d.server)) : null, u.id]));
    if (!dup.ok) throw new ConflictException('That address is already a mailbox');
    await this.setMembers(dup.value.id, d.members ?? []);
    await this.audit.record({ action: 'mail.mailbox_created', entity: 'mailbox', entityId: dup.value.id, after: { address, members: (d.members ?? []).length } });
    return this.one(dup.value.id);
  }

  async update(id: string, d: { address?: string; display_name?: string; login?: string; password?: string; signature?: string; server?: any; active?: boolean; members?: { user_id: string; can_send: boolean }[] }) {
    const mb: any = await this.db.one(`SELECT * FROM mailboxes WHERE id = $1`, [id]);
    if (!mb) throw new NotFoundException('Mailbox not found');
    const set: string[] = []; const p: any[] = [id];
    const add = (col: string, v: any) => { p.push(v); set.push(`${col} = $${p.length}`); };
    if (d.address !== undefined) { const a = d.address.trim().toLowerCase(); if (!EMAIL_RE.test(a)) throw new BadRequestException('That is not a valid email address'); add('address', a); }
    if (d.display_name !== undefined) add('display_name', d.display_name.trim());
    if (d.signature !== undefined) add('signature', d.signature);
    if (d.login !== undefined) add('login', d.login.trim() || null);
    if (d.password) { add('pass_enc', encryptJson(d.password)); set.push('sync_error = NULL'); }
    if (d.server !== undefined) add('server', this.serverJson(d.server) ? JSON.stringify(this.serverJson(d.server)) : null);
    if (d.active !== undefined) add('active', d.active);
    if (set.length) {
      const r = await this.db.attempt(() => this.db.query(`UPDATE mailboxes SET ${set.join(', ')}, updated_at = now() WHERE id = $1`, p));
      if (!r.ok) throw new ConflictException('That address is already a mailbox');
    }
    if (d.members) await this.setMembers(id, d.members);
    await this.audit.record({ action: 'mail.mailbox_updated', entity: 'mailbox', entityId: id, meta: { fields: Object.keys(d).filter((k) => k !== 'password'), password_changed: !!d.password, members: d.members?.length } });
    return this.one(id);
  }

  async remove(id: string) {
    const mb: any = await this.db.one(`SELECT address FROM mailboxes WHERE id = $1`, [id]);
    if (!mb) throw new NotFoundException('Mailbox not found');
    const keys = await this.db.rows(`SELECT attachments FROM mail_messages WHERE mailbox_id = $1 AND attachments <> '[]'::jsonb`, [id]);
    await this.db.query(`DELETE FROM mailboxes WHERE id = $1`, [id]);
    for (const k of keys) for (const a of k.attachments ?? []) if (a.key) await this.storage.provider.delete(a.key).catch(() => undefined);
    await this.audit.record({ action: 'mail.mailbox_deleted', entity: 'mailbox', entityId: id, before: { address: mb.address } });
    return { removed: true };
  }

  private async one(id: string) { return (await this.all()).find((m: any) => m.id === id); }

  /** Signs in to the outgoing and incoming servers with what is saved, and says plainly what failed. */
  async test(id: string) {
    const mb: any = await this.db.one(`SELECT * FROM mailboxes WHERE id = $1`, [id]);
    if (!mb) throw new NotFoundException('Mailbox not found');
    const c = await this.connection(mb);
    const out: any = { smtp: { ok: false }, imap: { ok: false } };
    try {
      if (cfg.emailDriver === 'memory') { if (c.pass === 'wrong') throw new Error('Invalid credentials: login failed'); }
      else if (cfg.emailDriver === 'log') throw new Error('Mail is in demo mode: no mail server is connected on this installation');
      else {
        if (!c.smtp.host) throw new Error('The outgoing mail server is not set up yet');
        const auth = await this.smtpAuth(mb, c);
        if (!auth) throw new Error('No password saved for this mailbox');
        const t = (await import('nodemailer')).createTransport({ host: c.smtp.host, port: c.smtp.port, secure: c.smtp.secure, auth: { user: auth.user, pass: auth.pass }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 });
        await t.verify();
      }
      out.smtp.ok = true;
    } catch (e: any) { out.smtp.error = plainMailError(e); }
    try {
      if (!c.imap.host && cfg.emailDriver !== 'memory') throw new Error('The incoming mail server is not set up yet');
      if (!c.pass) throw new Error('No password saved for this mailbox');
      await this.imap.test({ ...c.imap, user: c.user, pass: c.pass });
      out.imap.ok = true;
    } catch (e: any) { out.imap.error = plainMailError(e); }
    await this.audit.record({ action: 'mail.mailbox_tested', entity: 'mailbox', entityId: id, meta: { smtp: out.smtp.ok, imap: out.imap.ok } });
    return out;
  }

  // ───────── Reading mail from the server ─────────

  private addrs(x: any): Addr[] {
    const list = Array.isArray(x) ? x.flatMap((a: any) => a.value ?? []) : x?.value ?? [];
    return list.filter((a: any) => a?.address).map((a: any) => ({ ...(a.name ? { name: String(a.name) } : {}), email: String(a.address).toLowerCase() }));
  }

  /** Reads one folder of the mailbox on the server (its inbox, or its Sent folder) and stores what is new. Returns how many messages were added. */
  private async pullFolder(mb: any, c: { imap: any; user: string; pass: string }, which: 'inbox' | 'sent', limit: number): Promise<number> {
    const [uidCol, valCol] = which === 'inbox' ? ['last_uid', 'uid_validity'] : ['sent_last_uid', 'sent_uid_validity'];
    const lastUid = Number(mb[uidCol] ?? 0), valid = mb[valCol] == null ? null : Number(mb[valCol]);
    const r = await this.imap.fetchNew({ ...c.imap, user: c.user, pass: c.pass }, { lastUid, uidValidity: valid }, lastUid === 0 ? FIRST_SYNC : limit, which);
    if (which === 'sent' && !r.uidValidity) return 0;                                        // the server has no Sent folder we can find
    const { simpleParser } = require('mailparser');
    const sent = which === 'sent';
    let last = valid != null && r.uidValidity !== valid ? 0 : lastUid, n = 0;
    for (const m of r.mails) {
      try {
        const p = await simpleParser(m.source);
        const messageId: string | null = p.messageId ?? null;
        if (sent && messageId && await this.db.one(`SELECT 1 FROM mail_messages WHERE mailbox_id = $1 AND message_id = $2 AND folder = 'sent'`, [mb.id, messageId])) { last = Math.max(last, m.uid); continue; }   // already kept when sent from here
        const from = this.addrs(p.from)[0];
        const text = String(p.text ?? '').slice(0, 200_000);
        let html: string | null = p.html ? String(p.html).slice(0, 500_000) : null;
        const files: any[] = [];
        for (const a of p.attachments ?? []) {
          if (a.cid && html && a.size <= 1_000_000 && /^image\//.test(a.contentType)) { html = html.split(`cid:${a.cid}`).join(`data:${a.contentType};base64,${a.content.toString('base64')}`); continue; }
          const name = String(a.filename || 'attachment').slice(0, 200);
          if (a.size > MAX_ATTACHMENT_BYTES) { files.push({ name, type: a.contentType, size: a.size, too_large: true }); continue; }
          const key = `mail/${this.db.companyId}/${mb.id}/${randomUUID()}`;
          await this.storage.provider.put(key, a.content, a.contentType || 'application/octet-stream');
          files.push({ name, type: a.contentType || 'application/octet-stream', size: a.size, key });
        }
        const refs: string[] = Array.isArray(p.references) ? p.references : p.references ? [String(p.references)] : [];
        const thread = refs[0] || p.inReplyTo || messageId || null;
        const ins = await this.db.one(
          `INSERT INTO mail_messages (company_id, mailbox_id, folder, direction, message_id, in_reply_to, thread_key, imap_uid, from_name, from_addr, to_addrs, cc_addrs, subject, body_text, body_html, snippet, attachments, is_read, status, message_date)
           VALUES ($1,$2,$18,$19,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$20,$17) ON CONFLICT DO NOTHING RETURNING id`,
          [this.db.companyId, mb.id, messageId, p.inReplyTo ?? null, thread, m.uid, from?.name ?? null, from?.email ?? null, JSON.stringify(this.addrs(p.to)), JSON.stringify(this.addrs(p.cc)),
            String(p.subject ?? '').slice(0, 500), text, html, snippetOf(text || String(p.html ?? '').replace(/<[^>]+>/g, ' ')), JSON.stringify(files), sent ? true : m.seen,
            (p.date instanceof Date && !isNaN(+p.date) ? p.date : new Date()).toISOString(), which, sent ? 'out' : 'in', sent ? 'sent' : 'received']);
        if (ins) n++;
      } catch (e: any) { this.log.warn(`Could not read message ${m.uid} of ${mb.address}: ${e?.message}`); }
      last = Math.max(last, m.uid);
    }
    await this.db.query(`UPDATE mailboxes SET ${uidCol} = $2, ${valCol} = $3 WHERE id = $1`, [mb.id, last, r.uidValidity || null]);
    return n;
  }

  /** Fetches new mail for one mailbox (inbox and Sent folder) and stores it. The person's own "Check for new mail" and the background timer both come here. */
  async sync(id: string, limit = 100): Promise<{ new: number; sent?: number; error?: string }> {
    const mb: any = await this.db.one(`SELECT * FROM mailboxes WHERE id = $1`, [id]);
    if (!mb) throw new NotFoundException('Mailbox not found');
    const c = await this.connection(mb);
    let n = 0, sentN = 0;
    try {
      if (!c.pass) throw new Error('No password saved for this mailbox');
      if (!c.imap.host && cfg.emailDriver !== 'memory' && cfg.emailDriver !== 'log') throw new Error('The incoming mail server is not set up yet');
      n = await this.pullFolder(mb, c, 'inbox', limit);
      try { sentN = await this.pullFolder(mb, c, 'sent', limit); } catch (e: any) { this.log.warn(`Sent folder of ${mb.address} not read: ${e?.message}`); }   // the inbox still counts as synced
      await this.db.query(`UPDATE mailboxes SET last_sync_at = now(), sync_error = NULL WHERE id = $1`, [id]);
      if (n) {
        const members = await this.db.rows(`SELECT user_id FROM mailbox_members WHERE mailbox_id = $1`, [id]);
        await this.notifications.notify(members.map((x: any) => x.user_id), { type: 'mail.received', title: `${n} new ${n === 1 ? 'email' : 'emails'} in ${mb.address}`, link: { mailbox_id: id } });
      }
      return { new: n, sent: sentN };
    } catch (e: any) {
      const error = plainMailError(e);
      await this.db.query(`UPDATE mailboxes SET last_sync_at = now(), sync_error = $2 WHERE id = $1`, [id, error]);
      return { new: n, error };
    }
  }

  async syncMine(u: AuthUser, id: string) { await this.access(u, id); return this.sync(id); }

  /** Background: the mailboxes that have not been read for two minutes, a few at a time so one slow server never holds the rest up. */
  async syncDue(max = 8) {
    if (cfg.emailDriver === 'log') return { synced: 0 };
    const due = await this.db.rows(`SELECT id FROM mailboxes WHERE active AND pass_enc IS NOT NULL AND (last_sync_at IS NULL OR last_sync_at < now() - make_interval(secs => $1)) ORDER BY last_sync_at NULLS FIRST LIMIT ${max}`, [SYNC_EVERY_MS / 1000]);
    for (const m of due) await this.sync(m.id);
    return { synced: due.length };
  }

  // ───────── Messages ─────────

  async list(u: AuthUser, q: { mailbox_id?: string; folder?: string; q?: string; unread?: string; starred?: string; limit?: string; offset?: string }) {
    if (!q.mailbox_id) throw new BadRequestException('Choose a mailbox');
    await this.access(u, q.mailbox_id);
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 200), offset = Math.max(parseInt(q.offset ?? '', 10) || 0, 0);
    const w = ['mailbox_id = $1']; const p: any[] = [q.mailbox_id];
    if (q.starred === 'true') w.push(`is_starred AND folder <> 'trash'`);
    else { p.push(['inbox', 'sent', 'drafts', 'trash'].includes(q.folder ?? '') ? q.folder : 'inbox'); w.push(`folder = $${p.length}`); }
    if (q.unread === 'true') w.push('NOT is_read');
    if (q.q?.trim()) { p.push(`%${q.q.trim().replace(/[%_\\]/g, '\\$&')}%`); w.push(`(subject ILIKE $${p.length} OR from_addr ILIKE $${p.length} OR from_name ILIKE $${p.length} OR snippet ILIKE $${p.length} OR to_addrs::text ILIKE $${p.length})`); }
    const rows = await this.db.rows(
      `SELECT id, folder, direction, from_name, from_addr, to_addrs, subject, snippet, is_read, is_starred, status, error, message_date, jsonb_array_length(attachments) AS attachment_count
         FROM mail_messages WHERE ${w.join(' AND ')} ORDER BY message_date DESC, created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
    return rows;
  }

  private async message(u: AuthUser, id: string) {
    const m: any = await this.db.one(`SELECT * FROM mail_messages WHERE id = $1`, [id]);
    if (!m) throw new NotFoundException('Message not found');
    const mb = await this.access(u, m.mailbox_id);
    return { m, mb };
  }

  /** One message in full, with the rest of its conversation. Opening it marks it read. */
  async get(u: AuthUser, id: string) {
    const { m, mb } = await this.message(u, id);
    if (!m.is_read && m.status !== 'draft') { await this.db.query(`UPDATE mail_messages SET is_read = true WHERE id = $1`, [id]); m.is_read = true; }
    const thread = m.thread_key ? await this.db.rows(`SELECT id, direction, from_name, from_addr, subject, snippet, message_date, folder FROM mail_messages WHERE mailbox_id = $1 AND thread_key = $2 AND id <> $3 AND folder <> 'trash' ORDER BY message_date`, [m.mailbox_id, m.thread_key, id]) : [];
    const { imap_uid, ...rest } = m;
    return { ...rest, attachments: (m.attachments ?? []).map((a: any, i: number) => ({ index: i, name: a.name, type: a.type, size: a.size, too_large: !!a.too_large, ...(m.status === 'draft' && a.file_id ? { file_id: a.file_id } : {}) })), thread, mailbox: { id: mb.id, address: mb.address, display_name: mb.display_name, can_send: mb.can_send } };
  }

  async patch(u: AuthUser, id: string, d: { is_read?: boolean; is_starred?: boolean; folder?: 'inbox' | 'trash' }) {
    const { m } = await this.message(u, id);
    const set: string[] = []; const p: any[] = [id];
    if (d.is_read !== undefined) { p.push(d.is_read); set.push(`is_read = $${p.length}`); }
    if (d.is_starred !== undefined) { p.push(d.is_starred); set.push(`is_starred = $${p.length}`); }
    if (d.folder) {
      if (m.folder === 'drafts') throw new BadRequestException('A draft cannot be moved. Open it to send or delete it.');
      if (d.folder === 'inbox' && m.direction === 'out') p.push('sent'); else p.push(d.folder);
      set.push(`folder = $${p.length}`);
    }
    if (set.length) await this.db.query(`UPDATE mail_messages SET ${set.join(', ')} WHERE id = $1`, p);
    return { id };
  }

  /** The first delete moves a message to the bin; deleting from the bin (or a draft) removes it for good. */
  async removeMessage(u: AuthUser, id: string) {
    const { m } = await this.message(u, id);
    if (m.folder === 'trash' || m.folder === 'drafts') {
      await this.db.query(`DELETE FROM mail_messages WHERE id = $1`, [id]);
      for (const a of m.attachments ?? []) if (a.key) await this.storage.provider.delete(a.key).catch(() => undefined);
      return { removed: true };
    }
    await this.db.query(`UPDATE mail_messages SET folder = 'trash' WHERE id = $1`, [id]);
    return { moved: 'trash' };
  }

  async attachment(u: AuthUser, id: string, index: number) {
    const { m } = await this.message(u, id);
    const a = (m.attachments ?? [])[index];
    if (!a) throw new NotFoundException('Attachment not found');
    if (a.too_large) throw new UnprocessableEntityException('That attachment was too large to keep. Open it in the mail provider\'s own webmail.');
    let key = a.key as string | undefined;
    if (!key && a.file_id) key = (await this.db.one<any>(`SELECT storage_key FROM files WHERE id = $1`, [a.file_id]))?.storage_key;
    if (!key) throw new NotFoundException('Attachment not found');
    return { name: a.name as string, type: (a.type as string) || 'application/octet-stream', data: await this.storage.provider.get(key) };
  }

  // ───────── Writing and sending ─────────

  private recipients(list: string[] | undefined, what: string): Addr[] {
    return (list ?? []).map((x) => parseAddress(x)).map((a) => {
      const email = a.email.trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw new BadRequestException(`${what}: "${a.email}" is not a valid email address`);
      return { ...(a.name ? { name: a.name } : {}), email };
    });
  }

  private async files(list: { file_id: string }[] | undefined) {
    const out: { filename: string; content: Buffer; contentType: string }[] = []; const meta: any[] = []; let total = 0;
    for (const a of list ?? []) {
      const f: any = await this.db.one(`SELECT id, storage_key, name, content_type, size_bytes FROM files WHERE id = $1`, [a.file_id]);
      if (!f) throw new BadRequestException('An attached file no longer exists');
      total += Number(f.size_bytes);
      if (total > MAX_ATTACHMENT_BYTES) throw new BadRequestException('The attachments are too large to email (10 MB in all)');
      out.push({ filename: f.name, content: await this.storage.provider.get(f.storage_key), contentType: f.content_type });
      meta.push({ name: f.name, type: f.content_type, size: Number(f.size_bytes), file_id: f.id });
    }
    return { out, meta };
  }

  /**
   * Sends from a mailbox, or (with save_only) keeps the message as a draft. The message is sent first and recorded in Sent only when the mail server
   * accepted it. If the server refuses, what was written is kept as a draft with the reason, so nothing typed is lost.
   */
  async send(u: AuthUser, d: { mailbox_id: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; body: string; attachments?: { file_id: string }[]; in_reply_to_id?: string; draft_id?: string; template_id?: string; save_only?: boolean }) {
    const mb = await this.access(u, d.mailbox_id, true);
    const to = this.recipients(d.to, 'To'), cc = this.recipients(d.cc, 'Cc'), bcc = this.recipients(d.bcc, 'Bcc');
    if (to.length + cc.length + bcc.length > 50) throw new BadRequestException('At most 50 recipients in one email');
    const subject = (d.subject ?? '').trim().slice(0, 500);
    const { out: attachments, meta } = await this.files(d.attachments);
    let parent: any = null;
    if (d.in_reply_to_id) { parent = await this.db.one(`SELECT message_id, thread_key FROM mail_messages WHERE id = $1 AND mailbox_id = $2`, [d.in_reply_to_id, mb.id]); }
    let draft: any = null;
    if (d.draft_id) { draft = await this.db.one(`SELECT id FROM mail_messages WHERE id = $1 AND mailbox_id = $2 AND folder = 'drafts'`, [d.draft_id, mb.id]); if (!draft) throw new NotFoundException('Draft not found'); }
    const body = d.body ?? '';
    const base = { to_addrs: JSON.stringify(to), cc_addrs: JSON.stringify(cc), bcc_addrs: JSON.stringify(bcc), attachments: JSON.stringify(meta) };

    const saveDraft = async (error?: string) => {
      const vals = [mb.id, subject, body, snippetOf(body), base.to_addrs, base.cc_addrs, base.bcc_addrs, base.attachments, error ?? null, u.id, d.template_id ?? null, parent?.message_id ?? null, parent?.thread_key ?? parent?.message_id ?? null];
      if (draft) {
        await this.db.query(`UPDATE mail_messages SET subject=$2, body_text=$3, snippet=$4, to_addrs=$5, cc_addrs=$6, bcc_addrs=$7, attachments=$8, error=$9, message_date=now() WHERE id = $1`, [draft.id, ...vals.slice(1, 9)]);
        return draft.id as string;
      }
      return (await this.db.one<any>(
        `INSERT INTO mail_messages (company_id, mailbox_id, folder, direction, subject, body_text, snippet, to_addrs, cc_addrs, bcc_addrs, attachments, error, sent_by, template_id, in_reply_to, thread_key, from_addr, from_name, is_read, status)
         VALUES ($14,$1,'drafts','out',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$15,$16,true,'draft') RETURNING id`, [...vals, this.db.companyId, mb.address, mb.display_name || null]))!.id as string;
    };
    if (d.save_only) return { id: await saveDraft(), saved: true };

    if (!to.length) throw new BadRequestException('Add at least one person in To');
    const c = await this.connection(mb);
    const fromAddr = addrLine({ name: mb.display_name || undefined, email: mb.address });
    const full = mb.signature ? `${body}\n\n${mb.signature}` : body;
    try {
      const provider = this.emailProvider(c.smtp, await this.smtpAuth(mb, c));
      const r = await provider.send({
        from: fromAddr, to: to.map(addrLine).join(', '), cc: cc.length ? cc.map(addrLine).join(', ') : undefined, bcc: bcc.length ? bcc.map(addrLine).join(', ') : undefined,
        subject: subject || '(no subject)', text: full, html: toHtml(full), attachments: attachments.length ? attachments : undefined,
        ...(parent?.message_id ? { inReplyTo: parent.message_id, references: [parent.thread_key, parent.message_id].filter((x, i, a) => x && a.indexOf(x) === i).join(' ') } : {}),
      });
      const messageId = /^<.+>$/.test(r.id) ? r.id : `<${r.id}>`;
      if (draft) await this.db.query(`DELETE FROM mail_messages WHERE id = $1`, [draft.id]);
      const row: any = await this.db.one(
        `INSERT INTO mail_messages (company_id, mailbox_id, folder, direction, message_id, in_reply_to, thread_key, from_name, from_addr, to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, snippet, attachments, is_read, status, sent_by, template_id)
         VALUES ($1,$2,'sent','out',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,'sent',$16,$17) RETURNING id`,
        [this.db.companyId, mb.id, messageId, parent?.message_id ?? null, parent?.thread_key ?? parent?.message_id ?? messageId, mb.display_name || null, mb.address, base.to_addrs, base.cc_addrs, base.bcc_addrs,
          subject || '(no subject)', full, toHtml(full), snippetOf(body), base.attachments, u.id, d.template_id ?? null]);
      await this.audit.record({ action: 'mail.sent', entity: 'mail_message', entityId: row.id, meta: { mailbox: mb.address, recipients: to.length + cc.length + bcc.length, subject: subject.slice(0, 120), attachments: meta.length } });
      return { id: row.id, sent: true };
    } catch (e: any) {
      // Not thrown: an error would roll back the request, and the draft with it. The caller reads `sent: false`.
      const reason = e instanceof UnprocessableEntityException ? String(e.message) : plainMailError(e);
      return { id: await saveDraft(reason), sent: false, error: `Not sent. ${reason} What you wrote is saved in Drafts.` };
    }
  }

  // ───────── Templates ─────────

  private vars(t: { subject: string; body: string }) { return [...new Set([...(t.subject + ' ' + t.body).matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)].map((m) => m[1].toLowerCase()))]; }

  /** The first time a company opens its templates it gets a few to start from (it can change or delete them). */
  private async starters() {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    if (co?.settings?.mail_starters) return;
    const T: [string, string, string, string][] = [
      ['Welcome', 'Clients', 'Welcome to {{company}}', 'Dear {{name}},\n\nThank you for choosing {{company}}. We are glad to have you and will be in touch shortly with the next steps.\n\nKind regards,\n{{sender_name}}'],
      ['Inspection confirmation', 'Clients', 'Your site inspection with {{company}}', 'Dear {{name}},\n\nThis confirms your site inspection on {{date}}. Please reply to this email if you need to change the time.\n\nKind regards,\n{{sender_name}}'],
      ['Payment received', 'Finance', 'We have received your payment', 'Dear {{name}},\n\nThank you. We have received your payment and it is being confirmed. You will get your receipt shortly.\n\nKind regards,\n{{sender_name}}'],
      ['Follow-up', 'Sales', 'Following up on your enquiry', 'Dear {{name}},\n\nI am following up on your enquiry. Please let me know a good time to talk.\n\nKind regards,\n{{sender_name}}'],
    ];
    for (const [name, category, subject, body] of T) await this.db.query(`INSERT INTO mail_templates (company_id, name, category, subject, body) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [this.db.companyId, name, category, subject, body]);
    await this.db.query(`UPDATE companies SET settings = settings || '{"mail_starters": true}'::jsonb WHERE id = $1`, [this.db.companyId]);
  }

  async templates(all = false) {
    await this.starters();
    const rows = await this.db.rows(`SELECT id, name, category, subject, body, active, updated_at FROM mail_templates ${all ? '' : 'WHERE active'} ORDER BY category, name`);
    return rows.map((r: any) => ({ ...r, variables: this.vars(r) }));
  }

  async saveTemplate(id: string | null, d: { name?: string; category?: string; subject?: string; body?: string; active?: boolean }, u: AuthUser) {
    if (!id) {
      if (!d.name?.trim()) throw new BadRequestException('Give the template a name');
      const r = await this.db.attempt(() => this.db.one<any>(`INSERT INTO mail_templates (company_id, name, category, subject, body, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [this.db.companyId, d.name!.trim(), d.category?.trim() ?? '', d.subject ?? '', d.body ?? '', d.active ?? true, u.id]));
      if (!r.ok) throw new ConflictException('A template with that name already exists');
      await this.audit.record({ action: 'mail.template_created', entity: 'mail_template', entityId: r.value.id, after: { name: d.name } });
      return (await this.templates(true)).find((t: any) => t.id === r.value.id);
    }
    const set: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries({ name: d.name?.trim(), category: d.category?.trim(), subject: d.subject, body: d.body, active: d.active })) if (v !== undefined) { p.push(v); set.push(`${k} = $${p.length}`); }
    if (!set.length) return (await this.templates(true)).find((t: any) => t.id === id);
    const r = await this.db.attempt(() => this.db.query(`UPDATE mail_templates SET ${set.join(', ')}, updated_at = now() WHERE id = $1`, p));
    if (!r.ok) throw new ConflictException('A template with that name already exists');
    if (!(r.value as any).rowCount) throw new NotFoundException('Template not found');
    await this.audit.record({ action: 'mail.template_updated', entity: 'mail_template', entityId: id });
    return (await this.templates(true)).find((t: any) => t.id === id);
  }

  async removeTemplate(id: string) {
    const r = await this.db.query(`DELETE FROM mail_templates WHERE id = $1`, [id]);
    if (!r.rowCount) throw new NotFoundException('Template not found');
    await this.audit.record({ action: 'mail.template_deleted', entity: 'mail_template', entityId: id });
    return { removed: true };
  }
}

/** Reads each mailbox's new mail every two minutes on a server that stays up. */
@Injectable()
export class MailBackground implements OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger('MailJobs');
  private timer?: NodeJS.Timeout; private running = false;
  constructor(private db: DbService, private svc: MailService) {}
  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.MAIL_JOBS === 'off') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e?.stack || String(e))), 60_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async tick() {
    if (this.running) return; this.running = true;
    try { for (const c of (await this.db.system<{ id: string }>(`SELECT id FROM companies`)).rows) await this.db.runInTenant(c.id, undefined, () => this.svc.syncDue()); } finally { this.running = false; }
  }
}
