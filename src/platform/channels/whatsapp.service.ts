import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { normalizePhone } from '../../common/util';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PermanentSendError } from '../messaging/providers';
import { NotificationsService } from '../notifications/notifications.service';
import { PolicyService } from '../rbac/policy.service';
import { ChannelsSeed } from '../../seed/channels.seed';
import { ccfg } from './channels.config';
import {
  InboundMessage, keywordIntent, LogWhatsapp, MemoryWhatsapp, MetaWhatsapp, paramValues, renderTemplate, StatusReport, templateFields, templateSlug,
  TwilioWhatsapp, UndeliverableError, WaTemplateState, WhatsappProvider,
} from './whatsapp.providers';

const BACKOFF_MINUTES = [1, 5, 30, 120, 720];
const MAX_ATTEMPTS = BACKOFF_MINUTES.length;
const WINDOW_HOURS = 24;
/** The name of the template that carries staff alerts to people we have not heard from in the last 24 hours. */
export const ALERT_TEMPLATE = 'notification_alert';

export interface TemplateInput { title?: string; name?: string; language?: string; category?: 'utility' | 'marketing' | 'authentication'; body?: string; examples?: Record<string, string> }
export interface SendInput { client_id?: string; realtor_id?: string; text?: string; template_id?: string; params?: Record<string, string> }

const firstName = (n: string) => String(n ?? '').trim().split(/\s+/)[0] || '';
const preview = (s: string, n = 300) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/**
 * WhatsApp Business as a channel next to email and SMS. Messages join the same delivery queue (outbound_messages, channel 'whatsapp') and
 * are sent by whichever provider is configured: Meta's Cloud API, Twilio, or the in-memory driver used in demo mode and tests. WhatsApp lets
 * a business start a conversation only with an approved template; free text is allowed within 24 hours of the person's last reply.
 */
@Injectable()
export class WhatsappService {
  private log = new Logger('WhatsApp');
  readonly memory = new MemoryWhatsapp();
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private seed: ChannelsSeed) {}

  // ───────── Provider ─────────

  get provider(): WhatsappProvider {
    switch (ccfg.whatsappDriver) {
      case 'meta': return new MetaWhatsapp();
      case 'twilio': return new TwilioWhatsapp();
      case 'memory': return this.memory;
      default: return new LogWhatsapp();
    }
  }

  // ───────── Rules ─────────

  private async optedOut(address: string): Promise<boolean> {
    return !!(await this.db.one(`SELECT 1 FROM whatsapp_optouts WHERE address = $1`, [address]));
  }

  /** WhatsApp's customer-service window: free text is allowed for 24 hours after the person's last message to us. */
  async windowFor(address: string): Promise<{ open: boolean; last_inbound_at: string | null; expires_at: string | null }> {
    const r = await this.db.one<{ at: string }>(`SELECT max(received_at) AS at FROM whatsapp_inbound WHERE from_address = $1`, [address]);
    return this.windowOf(r?.at ?? null);
  }
  private windowOf(at: string | Date | null) {
    if (!at) return { open: false, last_inbound_at: null, expires_at: null };
    const exp = new Date(new Date(at).getTime() + WINDOW_HOURS * 3600_000);
    return { open: exp.getTime() > Date.now(), last_inbound_at: new Date(at).toISOString(), expires_at: exp.toISOString() };
  }

  // ───────── Templates ─────────

  private templateView = (t: any) => ({
    id: t.id, name: t.name, title: t.title, language: t.language, category: t.category, body: t.body, fields: t.params, examples: t.examples, status: t.status,
    provider: t.provider, provider_template_id: t.provider_template_id, rejection_reason: t.rejection_reason, submitted_at: t.submitted_at, decided_at: t.decided_at, created_at: t.created_at,
    ...(t.used !== undefined ? { used: Number(t.used) } : {}),
  });

  async templates(all: boolean) {
    await this.seed.ensure();
    const rows = await this.db.rows(
      `SELECT t.*, (SELECT count(*)::int FROM outbound_messages m WHERE m.template_id = t.id) AS used FROM whatsapp_templates t ${all ? '' : `WHERE t.status = 'approved'`} ORDER BY t.title, t.language`);
    return rows.map(this.templateView);
  }

  private async template(id: string) {
    const t = await this.db.one(`SELECT * FROM whatsapp_templates WHERE id = $1`, [id]);
    if (!t) throw new NotFoundException('Template not found');
    return t;
  }

  private checkBody(body: string) {
    if (/\{\{\s*\d+\s*\}\}/.test(body)) throw new BadRequestException('Name the merge fields with words, for example {{name}}, not numbers. Tri-OP numbers them for WhatsApp.');
    if (/\{\{|\}\}/.test(body.replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]{0,29}\s*\}\}/g, ''))) throw new BadRequestException('A merge field is written {{name}}: letters, digits and underscores only.');
    const t = body.trim();
    if (/^\{\{[^}]+\}\}/.test(t) || /\{\{[^}]+\}\}$/.test(t)) throw new BadRequestException('WhatsApp does not approve a template that starts or ends with a merge field. Add a few words before and after it.');
    if (/\n{3,}/.test(body) || /[\t]/.test(body)) throw new BadRequestException('Use single line breaks and no tabs in a template.');
  }

  async createTemplate(user: AuthUser, i: TemplateInput) {
    const title = (i.title ?? '').trim(), body = (i.body ?? '').trim();
    if (title.length < 2) throw new BadRequestException('Give the template a title');
    if (!body) throw new BadRequestException('Write the message text');
    this.checkBody(body);
    const name = i.name ? i.name.trim().toLowerCase() : templateSlug(title);
    if (!/^[a-z0-9_]{1,100}$/.test(name)) throw new BadRequestException('The template name may use lower case letters, digits and underscores only');
    const fields = templateFields(body);
    const language = i.language || 'en';
    const r = await this.db.attempt(() => this.db.one(
      `INSERT INTO whatsapp_templates (company_id, name, title, language, category, body, params, examples, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, name, title, language, i.category ?? 'utility', body, JSON.stringify(fields), JSON.stringify(Object.fromEntries(Object.entries(i.examples ?? {}).filter(([k]) => fields.includes(k.toLowerCase())))), user.id]));
    if (!r.ok) throw new ConflictException(`There is already a template called ${name} in ${language}`);
    await this.audit.record({ action: 'whatsapp.template_created', entity: 'whatsapp_template', entityId: r.value.id, after: { name, title, category: i.category ?? 'utility' } });
    return this.templateView(r.value);
  }

  async updateTemplate(user: AuthUser, id: string, i: TemplateInput) {
    const t = await this.template(id);
    if (!['draft', 'rejected'].includes(t.status)) throw new ConflictException('Only a draft or a rejected template can be changed. WhatsApp does not allow changing an approved one: write a new template.');
    const body = i.body !== undefined ? i.body.trim() : t.body;
    if (!body) throw new BadRequestException('Write the message text');
    this.checkBody(body);
    const fields = templateFields(body);
    const examples = Object.fromEntries(Object.entries(i.examples ?? t.examples).filter(([k]) => fields.includes(k.toLowerCase())));
    const row = await this.db.one(
      `UPDATE whatsapp_templates SET title = coalesce($2, title), category = coalesce($3, category), body = $4, params = $5, examples = $6, status = 'draft', rejection_reason = NULL, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, i.title?.trim() || null, i.category ?? null, body, JSON.stringify(fields), JSON.stringify(examples)]);
    await this.audit.record({ action: 'whatsapp.template_updated', entity: 'whatsapp_template', entityId: id, before: { body: t.body }, after: { body } });
    return this.templateView(row);
  }

  /** Sends the template to the provider for approval. The in-memory driver approves at once; the real providers answer in minutes to a day. */
  async submitTemplate(user: AuthUser, id: string) {
    const t = await this.template(id);
    if (!['draft', 'rejected'].includes(t.status)) throw new ConflictException(`This template is already ${t.status}`);
    const p = this.provider;
    if (!p.configured()) throw new ConflictException(`WhatsApp is not set up yet. Missing: ${p.missing().join(', ')}`);
    let st: WaTemplateState;
    try {
      st = await p.submitTemplate({ name: t.name, language: t.language, category: t.category, body: t.body, fields: t.params, examples: t.examples });
    } catch (e: any) { throw new BadRequestException(String(e?.message ?? e).slice(0, 400)); }
    const row = await this.db.one(
      `UPDATE whatsapp_templates SET status = $2, provider = $3, provider_template_id = coalesce($4, provider_template_id), rejection_reason = $5, submitted_at = now(), decided_at = CASE WHEN $2 IN ('approved', 'rejected') THEN now() ELSE NULL END, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, st.status, p.name, st.providerId ?? null, st.reason ?? null]);
    await this.audit.record({ action: 'whatsapp.template_submitted', entity: 'whatsapp_template', entityId: id, meta: { provider: p.name, status: st.status } });
    return this.templateView(row);
  }

  /** Asks the provider where the approval stands. */
  async syncTemplate(user: AuthUser, id: string) {
    const t = await this.template(id);
    const p = this.provider;
    if (!t.provider) throw new ConflictException('This template has not been submitted yet');
    let st: WaTemplateState | null;
    try { st = await p.templateStatus({ name: t.name, language: t.language, providerId: t.provider_template_id }); } catch (e: any) { throw new BadRequestException(String(e?.message ?? e).slice(0, 400)); }
    if (!st) return { ...this.templateView(t), checked: false, note: p.name === 'meta' || p.name === 'twilio' ? 'The provider does not list this template' : 'This driver cannot report approvals. Record the decision by hand.' };
    if (st.status === t.status) return { ...this.templateView(t), checked: true };
    const row = await this.db.one(
      `UPDATE whatsapp_templates SET status = $2, rejection_reason = $3, provider_template_id = coalesce($4, provider_template_id), decided_at = CASE WHEN $2 IN ('approved', 'rejected') THEN now() ELSE decided_at END, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, st.status, st.reason ?? null, st.providerId ?? null]);
    await this.audit.record({ action: 'whatsapp.template_synced', entity: 'whatsapp_template', entityId: id, before: { status: t.status }, after: { status: st.status } });
    return { ...this.templateView(row), checked: true };
  }

  /** Records the provider's decision by hand, for when the provider cannot be asked (or approval was done in its own console). */
  async decideTemplate(user: AuthUser, id: string, d: { status: 'approved' | 'rejected' | 'disabled'; reason?: string; provider_template_id?: string }) {
    const t = await this.template(id);
    if (d.status === 'rejected' && !d.reason?.trim()) throw new BadRequestException('Say why it was rejected');
    if (d.status === 'approved' && !['pending', 'draft', 'paused'].includes(t.status)) throw new ConflictException(`A ${t.status} template cannot be approved`);
    const row = await this.db.one(
      `UPDATE whatsapp_templates SET status = $2, rejection_reason = $3, provider_template_id = coalesce($4, provider_template_id), provider = coalesce(provider, $5), decided_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
      [id, d.status, d.status === 'rejected' ? d.reason!.trim() : null, d.provider_template_id ?? null, this.provider.name]);
    await this.audit.record({ action: 'whatsapp.template_decided', entity: 'whatsapp_template', entityId: id, before: { status: t.status }, after: { status: d.status }, meta: { reason: d.reason } });
    return this.templateView(row);
  }

  // ───────── Sending ─────────

  /** Values a template can take from the person being written to and from the sender, without asking. */
  private context(subject: { name?: string }, user: AuthUser | null, company: string) {
    return { name: firstName(subject.name ?? ''), full_name: subject.name ?? '', officer: user ? firstName(user.fullName) : '', sender: user?.fullName ?? '', company };
  }
  private async companyName() { return (await this.db.one<{ name: string }>(`SELECT name FROM companies WHERE id = $1`, [this.db.companyId]))?.name ?? 'Triconna'; }

  /**
   * Puts a message in the delivery queue (inside the caller's transaction). Refuses at once when the person has opted out, when the template is
   * not approved, or when there is no template and no open conversation, because those would only fail later in the queue.
   */
  async queue(m: { to: string; text?: string; templateId?: string | null; values?: Record<string, unknown>; clientId?: string | null; realtorId?: string | null; userId?: string | null; subject?: string; relatedType?: string; relatedId?: string | null; by?: string | null }) {
    const to = normalizePhone(m.to);
    if (!to) throw new BadRequestException('That is not a valid phone number');
    if (await this.optedOut(to)) throw new ConflictException('This person has asked not to receive WhatsApp messages');
    let body = (m.text ?? '').trim(), tplId: string | null = null, values: Record<string, string> | null = null;
    if (m.templateId) {
      const t = await this.template(m.templateId);
      if (t.status !== 'approved') throw new ConflictException(`The template "${t.title}" is ${t.status}. Only approved templates can be sent.`);
      let params: string[];
      try { params = paramValues(t.params, m.values ?? {}); } catch (e: any) { throw new BadRequestException(e.message); }
      values = Object.fromEntries(t.params.map((f: string, i: number) => [f, params[i]]));
      body = renderTemplate(t.body, values); tplId = t.id;
    } else {
      if (!body) throw new BadRequestException('Write a message or choose a template');
      if (body.length > 4000) throw new BadRequestException('A WhatsApp message is at most 4000 characters');
      if (!(await this.windowFor(to)).open) throw new ConflictException('This person has not written to you in the last 24 hours, so WhatsApp only allows an approved template. Choose a template.');
    }
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO outbound_messages (company_id, channel, to_address, subject, body, user_id, related_type, related_id, realtor_id, client_id, template_id, template_params, created_by)
       VALUES ($1,'whatsapp',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [this.db.companyId, to, m.subject ?? null, body, m.userId ?? null, m.relatedType ?? null, m.relatedId ?? null, m.realtorId ?? null, m.clientId ?? null, tplId, values ? JSON.stringify(values) : null, m.by ?? this.db.userId ?? null]);
    this.kick();
    return { id: row!.id, body, template_id: tplId };
  }

  /** Sends what has just been queued without waiting for the next scheduler pass. Not used under the test runner, which drives delivery itself. */
  private kicking = false;
  private kick() {
    if (process.env.JEST_WORKER_ID || this.kicking) return;
    this.kicking = true;
    const t = setTimeout(() => { this.kicking = false; this.dispatchAll(50).catch((e) => this.log.warn(String(e?.message ?? e))); }, 700);
    t.unref?.();
  }

  /** A message to a client from their record (CRM-05): queued, and logged on the client as a WhatsApp interaction. */
  async sendToClient(user: AuthUser, i: SendInput) {
    this.policy.require(user, 'crm', 'edit');
    const c = await this.db.one<any>(`SELECT id, name, phone_norm, assigned_officer_id FROM clients WHERE id = $1 AND deleted_at IS NULL`, [i.client_id]);
    if (!c) throw new NotFoundException('Client not found');
    if (!c.phone_norm) throw new BadRequestException('This client has no phone number');
    const q = await this.queue({ to: c.phone_norm, text: i.text, templateId: i.template_id, values: { ...this.context(c, user, await this.companyName()), ...(i.params ?? {}) }, clientId: c.id, relatedType: 'client', relatedId: c.id });
    await this.db.query(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id, direction) VALUES ($1,$2,'whatsapp',$3,$4,'outbound')`, [this.db.companyId, c.id, preview(q.body), user.id]);
    await this.audit.record({ action: 'whatsapp.sent', entity: 'client', entityId: c.id, meta: { message_id: q.id, template: !!q.template_id } });
    return { queued: true, id: q.id, body: q.body };
  }

  /** A message to one realtor from their drawer; it is part of the realtor's logged messages. */
  async sendToRealtor(user: AuthUser, i: SendInput) {
    this.policy.require(user, 'realtors', 'message');
    const r = await this.db.one<any>(`SELECT id, name, phone_norm FROM realtors WHERE id = $1`, [i.realtor_id]);
    if (!r) throw new NotFoundException('Realtor not found');
    const q = await this.queue({ to: r.phone_norm, text: i.text, templateId: i.template_id, values: { ...this.context(r, user, await this.companyName()), ...(i.params ?? {}) }, realtorId: r.id, relatedType: 'realtor', relatedId: r.id });
    await this.audit.record({ action: 'whatsapp.sent', entity: 'realtor', entityId: r.id, meta: { message_id: q.id, template: !!q.template_id } });
    return { queued: true, id: q.id, body: q.body };
  }

  /** RLT-07: a template message to a stage, batch or source. Every message is logged on the realtor's record; people who opted out are skipped. */
  async bulkToRealtors(user: AuthUser, i: { template_id: string; params?: Record<string, string>; stage?: string; batch?: string; source?: string; realtor_ids?: string[] }) {
    this.policy.require(user, 'realtors', 'message');
    const t = await this.template(i.template_id);
    if (t.status !== 'approved') throw new ConflictException(`The template "${t.title}" is ${t.status}. Only approved templates can be sent.`);
    const rs = await this.db.rows<any>(
      `SELECT id, name, phone_norm FROM realtors WHERE ($1::text IS NULL OR stage = $1) AND ($2::text IS NULL OR onboarding_batch = $2) AND ($3::text IS NULL OR source = $3)
         AND ($4::uuid[] IS NULL OR id = ANY($4::uuid[])) AND stage NOT IN ('exited') LIMIT 2000`, [i.stage ?? null, i.batch ?? null, i.source ?? null, i.realtor_ids ?? null]);
    if (!rs.length) return { queued: 0, skipped: 0, opted_out: 0 };
    const company = await this.companyName();
    const needed = t.params.filter((f: string) => !['name', 'full_name', 'officer', 'sender', 'company'].includes(f) && !(i.params ?? {})[f]);
    if (needed.length) throw new BadRequestException(`The template needs a value for: ${needed.join(', ')}`);
    let queued = 0, skipped = 0, optedOut = 0;
    for (const r of rs) {
      if (!r.phone_norm) { skipped++; continue; }
      if (await this.optedOut(r.phone_norm)) { optedOut++; continue; }
      await this.queue({ to: r.phone_norm, templateId: t.id, values: { ...this.context(r, user, company), ...(i.params ?? {}) }, realtorId: r.id, relatedType: 'bulk', by: user.id });
      queued++;
    }
    await this.audit.record({ action: 'realtor.bulk_message', entity: 'realtor', meta: { channel: 'whatsapp', template: t.name, queued, skipped, opted_out: optedOut, filter: { stage: i.stage, batch: i.batch, source: i.source, realtors: i.realtor_ids?.length } } });
    return { queued, skipped, opted_out: optedOut };
  }

  // ───────── Delivery ─────────

  /**
   * Sends everything that is due. Rows are claimed and committed first, each message is sent outside any transaction, and the result is
   * recorded afterwards, so a crash can never roll back a message that has gone.
   */
  async dispatchAll(limit = 50): Promise<{ sent: number; retried: number; failed: number; suppressed: number; dead: number }> {
    const out = { sent: 0, retried: 0, failed: 0, suppressed: 0, dead: 0 };
    const claimed = (await this.db.system(
      `UPDATE outbound_messages SET status = 'sending', attempts = attempts + 1, next_attempt_at = now()
        WHERE id IN (SELECT id FROM outbound_messages WHERE status = 'queued' AND channel = 'whatsapp' AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT ${Math.min(limit, 500)} FOR UPDATE SKIP LOCKED)
        RETURNING *`)).rows as any[];
    if (!claimed.length) return out;
    const p = this.provider;
    for (const m of claimed) {
      const address = normalizePhone(m.to_address) ?? m.to_address;
      try {
        if ((await this.db.system(`SELECT 1 FROM whatsapp_optouts WHERE company_id = $1 AND address = $2`, [m.company_id, address])).rows.length) {
          await this.db.system(`UPDATE outbound_messages SET status = 'suppressed', last_error = 'The person has opted out of WhatsApp' WHERE id = $1`, [m.id]);
          out.suppressed++; continue;
        }
        if (!p.configured()) throw new Error(`WhatsApp is not set up. Missing: ${p.missing().join(', ')}`);
        const last = (await this.db.system(`SELECT max(received_at) AS at FROM whatsapp_inbound WHERE company_id = $1 AND from_address = $2`, [m.company_id, address])).rows[0]?.at;
        const open = this.windowOf(last ?? null).open;
        const send = await this.shape(m, address, open);
        const r = await p.send(send);
        const delivered = p.name === 'memory' && this.memory.autoDeliver;
        await this.db.system(`UPDATE outbound_messages SET status = $4, sent_at = now(), delivered_at = CASE WHEN $4 = 'delivered' THEN now() ELSE delivered_at END, provider = $2, provider_message_id = $3, last_error = NULL WHERE id = $1`, [m.id, p.name, r.id, delivered ? 'delivered' : 'sent']);
        out.sent++;
      } catch (e: any) {
        const msg = String(e?.message ?? e).slice(0, 500);
        if (e instanceof PermanentSendError) {
          await this.db.system(`UPDATE outbound_messages SET status = 'failed', last_error = $2 WHERE id = $1`, [m.id, msg]); out.failed++;
          if (e instanceof UndeliverableError) await this.db.system(`INSERT INTO whatsapp_optouts (company_id, address, reason) VALUES ($1,$2,'undeliverable') ON CONFLICT DO NOTHING`, [m.company_id, address]);
        } else if (m.attempts >= MAX_ATTEMPTS) {
          await this.db.system(`UPDATE outbound_messages SET status = 'dead', last_error = $2 WHERE id = $1`, [m.id, msg]); out.dead++;
          this.log.warn(`WhatsApp message ${m.id} gave up after ${m.attempts} tries: ${msg}`);
        } else {
          await this.db.system(`UPDATE outbound_messages SET status = 'queued', last_error = $2, next_attempt_at = now() + make_interval(mins => $3::int) WHERE id = $1`, [m.id, msg, BACKOFF_MINUTES[m.attempts - 1] ?? 720]); out.retried++;
        }
      }
    }
    return out;
  }

  /** What to hand the provider for a queued row: a template, or plain text when the conversation is open. */
  private async shape(m: any, address: string, windowOpen: boolean) {
    const tpl = async (id: string) => (await this.db.system(`SELECT * FROM whatsapp_templates WHERE id = $1 AND company_id = $2`, [id, m.company_id])).rows[0];
    if (m.template_id) {
      const t = await tpl(m.template_id);
      if (t && t.status === 'approved') {
        const params = paramValues(t.params, m.template_params ?? {});
        return { to: address, template: { name: t.name, language: t.language, params, providerId: t.provider_template_id, rendered: m.body } };
      }
      if (!windowOpen) throw new PermanentSendError(`The template "${t?.title ?? 'unknown'}" is not approved and the conversation is not open`);
      return { to: address, text: m.body };
    }
    if (windowOpen) return { to: address, text: m.body };
    // A staff alert for someone we have not heard from today goes by the company's alert template, if it has one
    if (m.related_type === 'notification') {
      const t = (await this.db.system(`SELECT * FROM whatsapp_templates WHERE company_id = $1 AND name = $2 AND status = 'approved' ORDER BY language LIMIT 1`, [m.company_id, ALERT_TEMPLATE])).rows[0];
      if (t) {
        const values = { title: m.subject ?? m.body, detail: m.body };
        return { to: address, template: { name: t.name, language: t.language, params: paramValues(t.params, values), providerId: t.provider_template_id, rendered: renderTemplate(t.body, values) } };
      }
    }
    throw new PermanentSendError('No open WhatsApp conversation with this number (they have not written in the last 24 hours) and no approved template was given');
  }

  // ───────── What the provider tells us ─────────

  /** Delivery reports: sent, delivered, read, failed. Outside any company context. */
  async applyStatuses(provider: string, reports: StatusReport[]): Promise<{ matched: number; ignored: number }> {
    let matched = 0, ignored = 0;
    for (const r of reports) {
      const m = (await this.db.system(`SELECT id, company_id, to_address, status FROM outbound_messages WHERE channel = 'whatsapp' AND provider_message_id = $1`, [r.id])).rows[0];
      if (!m) { ignored++; continue; }
      matched++;
      switch (r.status) {
        case 'delivered': await this.db.system(`UPDATE outbound_messages SET status = 'delivered', delivered_at = coalesce(delivered_at, now()) WHERE id = $1 AND status IN ('sent', 'queued', 'sending')`, [m.id]); break;
        case 'read': await this.db.system(`UPDATE outbound_messages SET status = 'delivered', delivered_at = coalesce(delivered_at, now()), read_at = coalesce(read_at, now()) WHERE id = $1`, [m.id]); break;
        case 'failed':
          await this.db.system(`UPDATE outbound_messages SET status = 'failed', last_error = $2 WHERE id = $1 AND status <> 'delivered'`, [m.id, (r.detail || 'Delivery failed') + (r.code ? ` (${r.code})` : '')]);
          if (['131026', '63024', '63003'].includes(r.code ?? '')) await this.db.system(`INSERT INTO whatsapp_optouts (company_id, address, reason) VALUES ($1,$2,'undeliverable') ON CONFLICT DO NOTHING`, [m.company_id, m.to_address]);
          break;
        default: break;                                     // 'sent' is already what we recorded
      }
    }
    return { matched, ignored };
  }

  /** Works out which company, and which client or realtor, a phone number belongs to. */
  private async resolve(from: string, companyId?: string | null) {
    const tail = from.replace(/\D/g, '').slice(-9);
    const lim = companyId ?? null;
    const [clients, realtors, users, recent, leads] = await Promise.all([
      this.db.system(`SELECT id, company_id, name FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR company_id = $2)`, [from, lim]),
      this.db.system(`SELECT id, company_id, name FROM realtors WHERE phone_norm = $1 AND ($2::uuid IS NULL OR company_id = $2)`, [from, lim]),
      this.db.system(`SELECT id, company_id, full_name AS name FROM users WHERE status = 'active' AND phone IS NOT NULL AND right(regexp_replace(phone, '\\D', '', 'g'), 9) = $1 AND ($2::uuid IS NULL OR company_id = $2)`, [tail, lim]),
      this.db.system(`SELECT company_id FROM outbound_messages WHERE channel = 'whatsapp' AND to_address = $1 AND ($2::uuid IS NULL OR company_id = $2) ORDER BY created_at DESC LIMIT 1`, [from, lim]),
      this.db.system(`SELECT id, company_id, name, assigned_to, client_id FROM leads WHERE phone_norm = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR company_id = $2) ORDER BY created_at DESC LIMIT 5`, [from, lim]),
    ]);
    const companies = [recent.rows[0]?.company_id, clients.rows[0]?.company_id, realtors.rows[0]?.company_id, users.rows[0]?.company_id, leads.rows[0]?.company_id, lim].filter(Boolean) as string[];
    let company = companies[0] as string | undefined;
    if (!company) { const all = (await this.db.system(`SELECT id FROM companies`)).rows; if (all.length === 1) company = all[0].id; }
    if (!company) return null;
    const pick = (rows: any[]) => rows.find((r) => r.company_id === company);
    const c = pick(clients.rows), r = pick(realtors.rows), u = pick(users.rows), l = pick(leads.rows);
    // A lead is only used when the number belongs to no client, realtor or staff member.
    const subject = c ? { type: 'client' as const, id: c.id, name: c.name } : r ? { type: 'realtor' as const, id: r.id, name: r.name } : u ? { type: 'user' as const, id: u.id, name: u.name } : l ? { type: 'lead' as const, id: l.id, name: l.name, assignedTo: l.assigned_to as string | null, clientId: l.client_id as string | null } : null;
    return { company, subject, alsoRealtor: c && r ? r : null };
  }

  /**
   * Inbound messages: a reply is logged on the client's or realtor's record, STOP and START change the person's preference, and the person
   * who last wrote to them is told. Safe to call twice for the same message (providers retry).
   */
  async receive(provider: string, messages: InboundMessage[], opts: { companyId?: string | null } = {}): Promise<{ logged: number; opt_out: number; opt_in: number; unmatched: number; duplicates: number }> {
    const out = { logged: 0, opt_out: 0, opt_in: 0, unmatched: 0, duplicates: 0 };
    for (const m of messages) {
      if (!m.from) continue;
      const found = await this.resolve(m.from, opts.companyId);
      if (!found) { this.log.warn(`WhatsApp message from ${m.from} could not be placed in any company`); out.unmatched++; continue; }
      const result = await this.db.runInTenant(found.company, undefined, async () => {
        const intent = keywordIntent(m.body);
        const handled = intent === 'stop' ? 'opt_out' : intent === 'start' ? 'opt_in' : found.subject ? 'logged' : 'unmatched';
        const ins = await this.db.one<{ id: string }>(
          `INSERT INTO whatsapp_inbound (company_id, from_address, to_address, profile_name, kind, body, media, provider, provider_message_id, subject_type, subject_id, handled, received_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (company_id, provider, provider_message_id) DO NOTHING RETURNING id`,
          [found.company, m.from, m.to ?? null, m.name ?? null, m.kind, m.body, JSON.stringify(m.media ?? []), provider, m.id, found.subject?.type ?? null, found.subject?.id ?? null, handled, new Date().toISOString()]);
        if (!ins) return 'duplicate';
        const who = found.subject?.name ?? m.name ?? m.from;
        if (intent === 'stop') {
          await this.db.query(`INSERT INTO whatsapp_optouts (company_id, address, reason) VALUES ($1,$2,'stop') ON CONFLICT (company_id, address) DO UPDATE SET reason = 'stop'`, [found.company, m.from]);
          await this.queueSystemReply(m.from, 'You will no longer receive WhatsApp messages from us. Reply START at any time to receive them again.');
          await this.audit.record({ action: 'whatsapp.opted_out', entity: found.subject?.type ?? 'whatsapp', entityId: found.subject?.id ?? null, meta: { address: m.from, by: 'the person' } });
        } else if (intent === 'start') {
          await this.db.query(`DELETE FROM whatsapp_optouts WHERE address = $1`, [m.from]);
          await this.queueSystemReply(m.from, 'Thank you. You will receive WhatsApp messages from us again. Reply STOP at any time to end them.');
          await this.audit.record({ action: 'whatsapp.opted_in', entity: found.subject?.type ?? 'whatsapp', entityId: found.subject?.id ?? null, meta: { address: m.from, by: 'the person' } });
        } else if (found.subject?.type === 'client') {
          const it = await this.db.one<{ id: string }>(`INSERT INTO interactions (company_id, client_id, type, summary, direction) VALUES ($1,$2,'whatsapp',$3,'inbound') RETURNING id`, [found.company, found.subject.id, preview(m.body || '[attachment]')]);
          await this.db.query(`UPDATE whatsapp_inbound SET interaction_id = $2 WHERE id = $1`, [ins.id, it!.id]);
        } else if (found.subject?.type === 'lead') {
          const it = await this.db.one<{ id: string }>(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, direction) VALUES ($1,$2,$3,'whatsapp',$4,'inbound') RETURNING id`, [found.company, found.subject.id, (found.subject as any).clientId ?? null, preview(m.body || '[attachment]')]);
          await this.db.query(`UPDATE whatsapp_inbound SET interaction_id = $2 WHERE id = $1`, [ins.id, it!.id]);
          await this.db.query(`UPDATE leads SET last_activity_at = now() WHERE id = $1`, [found.subject.id]);
        } else if (found.subject?.type === 'realtor') {
          await this.db.query(`UPDATE realtors SET last_activity_at = now() WHERE id = $1`, [found.subject.id]);
        }
        if (found.alsoRealtor) await this.db.query(`UPDATE realtors SET last_activity_at = now() WHERE id = $1`, [found.alsoRealtor.id]);
        if (found.subject && found.subject.type !== 'user' && !intent) await this.tellTeam(found.subject, who, m.body);
        return handled;
      });
      if (result === 'duplicate') out.duplicates++; else if (result === 'opt_out') out.opt_out++; else if (result === 'opt_in') out.opt_in++; else if (result === 'unmatched') out.unmatched++; else out.logged++;
    }
    return out;
  }

  /** A reply to STOP or START. It is a direct answer inside the open conversation, so plain text is allowed. */
  private async queueSystemReply(to: string, text: string) {
    await this.db.query(`INSERT INTO outbound_messages (company_id, channel, to_address, body, related_type) VALUES ($1,'whatsapp',$2,$3,'whatsapp_keyword')`, [this.db.companyId, to, text]);
  }

  /** The person who wrote last to them, and the client's officer, hear about the reply. */
  private async tellTeam(subject: { type: 'client' | 'realtor' | 'user' | 'lead'; id: string; assignedTo?: string | null }, who: string, body: string) {
    const recipients = new Set<string>();
    if (subject.type === 'lead') {
      if (subject.assignedTo) recipients.add(subject.assignedTo);
      else for (const u of await this.db.rows<any>(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key IN ('sales_manager', 'sales_head') AND u.status = 'active'`)) recipients.add(u.id);
      await this.notifications.notify([...recipients], { type: 'whatsapp.reply', title: `WhatsApp message from lead ${who}`, body: preview(body, 160), link: { lead_id: subject.id } });
      return;
    }
    if (subject.type === 'client') {
      const c = await this.db.one<any>(`SELECT assigned_officer_id FROM clients WHERE id = $1`, [subject.id]);
      if (c?.assigned_officer_id) recipients.add(c.assigned_officer_id);
    }
    const last = await this.db.one<any>(`SELECT created_by FROM outbound_messages WHERE channel = 'whatsapp' AND ${subject.type === 'client' ? 'client_id' : 'realtor_id'} = $1 AND created_by IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [subject.id]);
    if (last?.created_by) recipients.add(last.created_by);
    if (!recipients.size && subject.type === 'realtor') {
      for (const u of await this.db.rows<any>(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key IN ('realtors_development', 'tarp_admin') AND u.status = 'active'`)) recipients.add(u.id);
    }
    await this.notifications.notify([...recipients], { type: 'whatsapp.reply', title: `WhatsApp reply from ${who}`, body: preview(body, 160), link: subject.type === 'client' ? { client_id: subject.id } : { realtor_id: subject.id } });
  }

  // ───────── Conversations ─────────

  /** The WhatsApp thread with one client or realtor: what we sent and what they wrote, oldest first. */
  async conversation(user: AuthUser, q: { client_id?: string; realtor_id?: string }) {
    await this.seed.ensure();
    let phone: string | null = null, name = '', subject: { column: string; id: string };
    if (q.client_id) {
      this.policy.require(user, 'crm', 'view');
      const c = await this.db.one<any>(`SELECT id, name, phone_norm FROM clients WHERE id = $1 AND deleted_at IS NULL`, [q.client_id]);
      if (!c) throw new NotFoundException('Client not found');
      phone = c.phone_norm; name = c.name; subject = { column: 'client_id', id: c.id };
    } else if (q.realtor_id) {
      this.policy.require(user, 'realtors', 'view');
      const r = await this.db.one<any>(`SELECT id, name, phone_norm FROM realtors WHERE id = $1`, [q.realtor_id]);
      if (!r) throw new NotFoundException('Realtor not found');
      phone = r.phone_norm; name = r.name; subject = { column: 'realtor_id', id: r.id };
    } else throw new BadRequestException('Give a client_id or a realtor_id');
    const out = await this.db.rows<any>(
      `SELECT m.id, m.body, m.status, m.last_error, m.created_at, m.sent_at, m.delivered_at, m.read_at, m.related_type, m.attempts, t.title AS template_title, u.full_name AS by_name
         FROM outbound_messages m LEFT JOIN whatsapp_templates t ON t.id = m.template_id LEFT JOIN users u ON u.id = m.created_by
        WHERE m.channel = 'whatsapp' AND (m.${subject.column} = $1 OR ($2::text IS NOT NULL AND m.to_address = $2)) ORDER BY m.created_at DESC LIMIT 200`, [subject.id, phone]);
    const inn = await this.db.rows<any>(
      `SELECT id, body, kind, media, profile_name, received_at, handled FROM whatsapp_inbound WHERE (subject_id = $1 OR ($2::text IS NOT NULL AND from_address = $2)) ORDER BY received_at DESC LIMIT 200`, [subject.id, phone]);
    const messages = [
      ...out.map((m) => ({ id: m.id, direction: 'out' as const, body: m.body, at: m.created_at, status: m.status, sent_at: m.sent_at, delivered_at: m.delivered_at, read_at: m.read_at, error: m.last_error, template: m.template_title ?? null, by: m.by_name ?? (m.related_type === 'whatsapp_keyword' ? 'Automatic reply' : null), automatic: m.related_type === 'bulk' ? 'bulk' : null })),
      ...inn.map((m) => ({ id: m.id, direction: 'in' as const, body: m.body, at: m.received_at, kind: m.kind, media: m.media, from_name: m.profile_name, handled: m.handled })),
    ].sort((a, b) => +new Date(a.at) - +new Date(b.at)).slice(-200);
    const lastIn = inn[0]?.received_at ?? null;
    return { name, phone, opted_out: phone ? await this.optedOut(phone) : false, window: this.windowOf(lastIn), driver: ccfg.whatsappDriver, messages };
  }

  /** Records, on a client's or realtor's behalf, that they do or do not want WhatsApp messages (as they told staff). */
  async setPreference(user: AuthUser, i: { client_id?: string; realtor_id?: string; opted_out: boolean }) {
    let phone: string | null = null, entity = 'client', id = i.client_id ?? '';
    if (i.client_id) {
      this.policy.require(user, 'crm', 'edit');
      phone = (await this.db.one<any>(`SELECT phone_norm FROM clients WHERE id = $1 AND deleted_at IS NULL`, [i.client_id]))?.phone_norm ?? null;
    } else if (i.realtor_id) {
      this.policy.require(user, 'realtors', 'edit');
      entity = 'realtor'; id = i.realtor_id;
      phone = (await this.db.one<any>(`SELECT phone_norm FROM realtors WHERE id = $1`, [i.realtor_id]))?.phone_norm ?? null;
    } else throw new BadRequestException('Give a client_id or a realtor_id');
    if (!phone) throw new NotFoundException('No phone number on that record');
    if (i.opted_out) await this.db.query(`INSERT INTO whatsapp_optouts (company_id, address, reason, created_by) VALUES ($1,$2,'manual',$3) ON CONFLICT (company_id, address) DO UPDATE SET reason = 'manual', created_by = EXCLUDED.created_by`, [this.db.companyId, phone, user.id]);
    else await this.db.query(`DELETE FROM whatsapp_optouts WHERE address = $1`, [phone]);
    await this.audit.record({ action: i.opted_out ? 'whatsapp.opted_out' : 'whatsapp.opted_in', entity, entityId: id, meta: { address: phone, by: user.email } });
    return { opted_out: i.opted_out };
  }

  // ───────── Administration ─────────

  async status() {
    await this.seed.ensure();
    const d = ccfg.whatsappDriver, p = this.provider;
    const [queue, tpl, optouts, inb, unmatched] = await Promise.all([
      this.db.rows<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM outbound_messages WHERE channel = 'whatsapp' GROUP BY status`),
      this.db.rows<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM whatsapp_templates GROUP BY status`),
      this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM whatsapp_optouts`),
      this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM whatsapp_inbound WHERE received_at > now() - interval '24 hours'`),
      this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM whatsapp_inbound WHERE handled = 'unmatched'`),
    ]);
    const co = await this.db.one<{ code: string }>(`SELECT code FROM companies WHERE id = $1`, [this.db.companyId]);
    const base = ccfg.publicUrl || '<your server address>';
    return {
      driver: d, configured: p.configured(), missing: p.missing(), alert_template: ALERT_TEMPLATE,
      webhooks: { meta: `${base}/integrations/whatsapp/meta?company=${co?.code ?? ''}`, twilio: `${base}/integrations/whatsapp/twilio?company=${co?.code ?? ''}`, meta_verify_token_set: !!ccfg.meta.verifyToken || ['memory', 'log'].includes(d) },
      queue: Object.fromEntries(queue.map((q) => [q.status, q.n])), templates: Object.fromEntries(tpl.map((q) => [q.status, q.n])),
      opted_out: optouts?.n ?? 0, replies_24h: inb?.n ?? 0, unmatched: unmatched?.n ?? 0,
      ...(d === 'memory' ? { memory_sent: this.memory.sent.slice(-10).reverse().map((s) => ({ id: s.id, to: s.to, text: s.template ? s.template.rendered : s.text, template: s.template?.name ?? null })) } : {}),
    };
  }

  /** Sends one message straight away to check the provider is set up. Meta only allows a template outside the 24-hour window, so its sample `hello_world` is used when none is chosen. */
  async sendTest(user: AuthUser, i: { to: string; template_id?: string; params?: Record<string, string> }) {
    const to = normalizePhone(i.to);
    if (!to) throw new BadRequestException('That is not a valid phone number');
    const p = this.provider;
    if (!p.configured()) return { sent: false, error: `WhatsApp is not set up. Missing: ${p.missing().join(', ')}` };
    try {
      let msg: Parameters<WhatsappProvider['send']>[0];
      if (i.template_id) {
        const t = await this.template(i.template_id);
        if (t.status !== 'approved') return { sent: false, error: `The template "${t.title}" is ${t.status}` };
        const values = { ...this.context({ name: user.fullName }, user, await this.companyName()), ...(i.params ?? {}) };
        msg = { to, template: { name: t.name, language: t.language, params: paramValues(t.params, values), providerId: t.provider_template_id, rendered: renderTemplate(t.body, values) } };
      } else if (p.name === 'meta') msg = { to, template: { name: 'hello_world', language: 'en_US', params: [], rendered: 'Hello World' } };
      else msg = { to, text: 'Tri-OP test: WhatsApp delivery is working.' };
      const r = await p.send(msg);
      await this.audit.record({ action: 'whatsapp.test_sent', entity: 'company', entityId: this.db.companyId, meta: { provider: p.name } });
      return { sent: true, provider: p.name, provider_message_id: r.id };
    } catch (e: any) {
      return { sent: false, error: String(e?.message ?? e).slice(0, 300) };
    }
  }

  async optouts() {
    return this.db.rows(
      `SELECT o.id, o.address, o.reason, o.created_at, c.name AS client_name, r.name AS realtor_name FROM whatsapp_optouts o
         LEFT JOIN clients c ON c.phone_norm = o.address AND c.deleted_at IS NULL LEFT JOIN realtors r ON r.phone_norm = o.address ORDER BY o.created_at DESC LIMIT 500`);
  }
  async addOptout(user: AuthUser, address: string) {
    const a = normalizePhone(address);
    if (!a) throw new BadRequestException('That is not a valid phone number');
    const row = await this.db.one(`INSERT INTO whatsapp_optouts (company_id, address, reason, created_by) VALUES ($1,$2,'manual',$3) ON CONFLICT (company_id, address) DO UPDATE SET reason = 'manual' RETURNING *`, [this.db.companyId, a, user.id]);
    await this.audit.record({ action: 'whatsapp.opted_out', entity: 'whatsapp', meta: { address: a, by: user.email } });
    return row;
  }
  async removeOptout(user: AuthUser, id: string) {
    const r = await this.db.one<any>(`DELETE FROM whatsapp_optouts WHERE id = $1 RETURNING address`, [id]);
    if (!r) throw new NotFoundException('Not on the list');
    await this.audit.record({ action: 'whatsapp.opted_in', entity: 'whatsapp', meta: { address: r.address, by: user.email } });
    return { removed: true };
  }

  async inbound(q: { handled?: string; limit?: string }) {
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 200);
    return this.db.rows(
      `SELECT i.id, i.from_address, i.profile_name, i.body, i.kind, i.handled, i.subject_type, i.subject_id, i.received_at,
              CASE i.subject_type WHEN 'client' THEN (SELECT name FROM clients WHERE id = i.subject_id) WHEN 'realtor' THEN (SELECT name FROM realtors WHERE id = i.subject_id) WHEN 'user' THEN (SELECT full_name FROM users WHERE id = i.subject_id) WHEN 'lead' THEN (SELECT name FROM leads WHERE id = i.subject_id) END AS subject_name
         FROM whatsapp_inbound i WHERE ($1::text IS NULL OR i.handled = $1) ORDER BY i.received_at DESC LIMIT ${limit}`, [q.handled ?? null]);
  }

  /** Attaches a reply nobody could be matched to onto a client or realtor, and logs it there. */
  async assignInbound(user: AuthUser, id: string, to: { client_id?: string; realtor_id?: string; lead_id?: string }) {
    const m = await this.db.one<any>(`SELECT * FROM whatsapp_inbound WHERE id = $1`, [id]);
    if (!m) throw new NotFoundException('Message not found');
    if (m.handled !== 'unmatched') throw new ConflictException('That message is already on a record');
    if (to.client_id) {
      const c = await this.db.one<any>(`SELECT id FROM clients WHERE id = $1 AND deleted_at IS NULL`, [to.client_id]);
      if (!c) throw new NotFoundException('Client not found');
      const it = await this.db.one<{ id: string }>(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id, direction, at) VALUES ($1,$2,'whatsapp',$3,$4,'inbound',$5) RETURNING id`, [this.db.companyId, c.id, preview(m.body || '[attachment]'), user.id, m.received_at]);
      await this.db.query(`UPDATE whatsapp_inbound SET subject_type = 'client', subject_id = $2, handled = 'logged', interaction_id = $3 WHERE id = $1`, [id, c.id, it!.id]);
    } else if (to.realtor_id) {
      const r = await this.db.one<any>(`SELECT id FROM realtors WHERE id = $1`, [to.realtor_id]);
      if (!r) throw new NotFoundException('Realtor not found');
      await this.db.query(`UPDATE whatsapp_inbound SET subject_type = 'realtor', subject_id = $2, handled = 'logged' WHERE id = $1`, [id, r.id]);
      await this.db.query(`UPDATE realtors SET last_activity_at = now() WHERE id = $1`, [r.id]);
    } else if (to.lead_id) {
      const l = await this.db.one<any>(`SELECT id, client_id FROM leads WHERE id = $1 AND deleted_at IS NULL`, [to.lead_id]);
      if (!l) throw new NotFoundException('Lead not found');
      const it = await this.db.one<{ id: string }>(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id, direction, at) VALUES ($1,$2,$3,'whatsapp',$4,$5,'inbound',$6) RETURNING id`, [this.db.companyId, l.id, l.client_id ?? null, preview(m.body || '[attachment]'), user.id, m.received_at]);
      await this.db.query(`UPDATE whatsapp_inbound SET subject_type = 'lead', subject_id = $2, handled = 'logged', interaction_id = $3 WHERE id = $1`, [id, l.id, it!.id]);
      await this.db.query(`UPDATE leads SET last_activity_at = now() WHERE id = $1`, [l.id]);
    } else throw new BadRequestException('Give a client_id, a realtor_id or a lead_id');
    await this.audit.record({ action: 'whatsapp.reply_assigned', entity: to.client_id ? 'client' : to.lead_id ? 'lead' : 'realtor', entityId: to.client_id ?? to.lead_id ?? to.realtor_id, meta: { message_id: id } });
    return { assigned: true };
  }

  /**
   * Demo and test aid for the in-memory driver: pretends the person wrote back, or that the provider reported delivery or reading.
   * Runs outside the request's transaction (the controller is @NoTx), because inbound handling opens its own company transaction.
   */
  async simulate(user: AuthUser, i: { from?: string; text?: string; message_id?: string; status?: 'delivered' | 'read' | 'failed' }) {
    if (ccfg.whatsappDriver !== 'memory') throw new ForbiddenException('Simulating replies is available only with the in-memory WhatsApp driver');
    if (i.message_id && i.status) {
      const m = (await this.db.system(`SELECT provider, provider_message_id FROM outbound_messages WHERE id = $1 AND company_id = $2 AND channel = 'whatsapp'`, [i.message_id, user.companyId])).rows[0];
      if (!m?.provider_message_id) throw new NotFoundException('That message has not been sent yet');
      return { status: i.status, ...(await this.applyStatuses(m.provider, [{ id: m.provider_message_id, status: i.status, detail: i.status === 'failed' ? 'Simulated failure' : undefined }])) };
    }
    const from = normalizePhone(i.from ?? '');
    if (!from || !i.text?.trim()) throw new BadRequestException('Give the number it comes from and the text');
    return this.receive('memory', [{ id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, from, kind: 'text', body: i.text.trim(), media: [] }], { companyId: user.companyId });
  }
}
