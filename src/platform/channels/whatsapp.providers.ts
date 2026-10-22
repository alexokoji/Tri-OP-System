import { Logger } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { PermanentSendError } from '../messaging/providers';
import { ccfg } from './channels.config';

// ───────── Templates: named merge fields in the body, numbered for the provider ─────────

const FIELD = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,29})\s*\}\}/g;

/** The merge fields of a template body, lower case, in order of first use. `{{name}} paid {{amount}}` gives ['name', 'amount']. */
export function templateFields(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(FIELD)) { const f = m[1].toLowerCase(); if (!out.includes(f)) out.push(f); }
  return out;
}

/** Providers refuse line breaks, tabs and long runs of spaces inside a merge value. */
export function cleanValue(v: unknown): string {
  return String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 500);
}

/** The text a person will read: the body with every merge field replaced. */
export function renderTemplate(body: string, values: Record<string, unknown>): string {
  const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k.toLowerCase(), cleanValue(x)]));
  return body.replace(FIELD, (_m, f: string) => v[f.toLowerCase()] ?? '');
}

/** `{{name}} paid {{amount}}` into `{{1}} paid {{2}}`, which is how Meta and Twilio want it. */
export function numberedBody(body: string): string {
  const fields = templateFields(body);
  return body.replace(FIELD, (_m, f: string) => `{{${fields.indexOf(f.toLowerCase()) + 1}}}`);
}

/** The provider's template name from a title: lower case letters, digits and underscores. */
export function templateSlug(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
}

/** The values for a template's fields, in order, checking that every field has one. */
export function paramValues(fields: string[], values: Record<string, unknown>): string[] {
  const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k.toLowerCase(), cleanValue(x)]));
  const missing = fields.filter((f) => !v[f]);
  if (missing.length) throw new PermanentSendError(`The template needs a value for: ${missing.join(', ')}`);
  return fields.map((f) => v[f]);
}

// ───────── Provider interface ─────────

export interface WaTemplateRef { name: string; language: string; params: string[]; providerId?: string | null; rendered: string }
export interface WaMessage { to: string; text?: string; template?: WaTemplateRef }
export interface WaTemplateSubmission { name: string; language: string; category: 'utility' | 'marketing' | 'authentication'; body: string; fields: string[]; examples: Record<string, string> }
export type WaTemplateState = { status: 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled'; reason?: string; providerId?: string };

export interface WhatsappProvider {
  readonly name: string;
  /** False when the credentials this driver needs are missing. */
  configured(): boolean;
  /** What is missing, in words, for the administrator. */
  missing(): string[];
  send(m: WaMessage): Promise<{ id: string }>;
  submitTemplate(t: WaTemplateSubmission): Promise<WaTemplateState>;
  templateStatus(t: { name: string; language: string; providerId?: string | null }): Promise<WaTemplateState | null>;
}

/** The number is not on WhatsApp or cannot receive: stop trying and remember it. */
export class UndeliverableError extends PermanentSendError {}

const digits = (e164: string) => e164.replace(/^\+/, '');

async function problem(res: Response, what: string): Promise<never> {
  const text = (await res.text().catch(() => '')).slice(0, 400);
  let code = '';
  try { const j = JSON.parse(text); code = String(j?.error?.code ?? j?.code ?? ''); } catch { /* not JSON */ }
  const msg = `${what} responded ${res.status}${text ? `: ${text}` : ''}`;
  if (['131026', '63024', '21211', '21614', '63003'].includes(code)) throw new UndeliverableError(msg);
  // 401/403 mean our credentials are wrong: every message would fail, so keep them queued until an administrator fixes the settings
  if (res.status === 401 || res.status === 403) throw new Error(`${what} refused the credentials (${res.status}). Check the WhatsApp settings. ${text.slice(0, 120)}`);
  throw res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 ? new PermanentSendError(msg) : new Error(msg);
}

// ───────── Development and test drivers ─────────

export class LogWhatsapp implements WhatsappProvider {
  readonly name = 'log'; private log = new Logger('WhatsApp');
  configured() { return true; }
  missing() { return []; }
  async send(m: WaMessage) { this.log.log(`to=${m.to} ${m.template ? `template=${m.template.name}` : 'text'} "${(m.template?.rendered ?? m.text ?? '').slice(0, 60)}"`); return { id: `log-${randomUUID()}` }; }
  async submitTemplate(): Promise<WaTemplateState> { return { status: 'pending' }; }
  async templateStatus() { return null; }
}

/** Keeps what it was asked to send, approves templates at once, and can be told to fail. Used in demo mode and by the tests. */
export class MemoryWhatsapp implements WhatsappProvider {
  readonly name = 'memory';
  readonly sent: (WaMessage & { id: string })[] = [];
  readonly submitted: WaTemplateSubmission[] = [];
  failWith: Error | ((m: WaMessage) => Error | null) | null = null;
  approveOnSubmit = true;
  /** Mark a message delivered as soon as it is sent, so the demo shows ticks. Tests switch it off to drive delivery reports themselves. */
  autoDeliver = true;
  configured() { return true; }
  missing() { return []; }
  async send(m: WaMessage) {
    const err = typeof this.failWith === 'function' ? this.failWith(m) : this.failWith;
    if (err) throw err;
    const id = `wamid.mem-${randomUUID()}`; this.sent.push({ ...m, id }); return { id };
  }
  async submitTemplate(t: WaTemplateSubmission): Promise<WaTemplateState> { this.submitted.push(t); return { status: this.approveOnSubmit ? 'approved' : 'pending', providerId: `mem-tpl-${t.name}` }; }
  async templateStatus() { return null; }
}

// ───────── Meta WhatsApp Cloud API ─────────

export class MetaWhatsapp implements WhatsappProvider {
  readonly name = 'meta';
  configured() { return this.missing().length === 0; }
  missing() { const c = ccfg.meta; return [!c.token && 'WHATSAPP_META_TOKEN', !c.phoneNumberId && 'WHATSAPP_META_PHONE_NUMBER_ID', !c.wabaId && 'WHATSAPP_META_WABA_ID', !c.appSecret && 'WHATSAPP_META_APP_SECRET', !c.verifyToken && 'WHATSAPP_META_VERIFY_TOKEN'].filter(Boolean) as string[]; }
  private headers() { return { authorization: `Bearer ${ccfg.meta.token}`, 'content-type': 'application/json' }; }
  private url(path: string) { return `${ccfg.meta.graphUrl.replace(/\/$/, '')}/${path}`; }

  async send(m: WaMessage) {
    const c = ccfg.meta;
    if (!c.token || !c.phoneNumberId) throw new Error('WhatsApp (Meta) needs WHATSAPP_META_TOKEN and WHATSAPP_META_PHONE_NUMBER_ID');
    const body: any = { messaging_product: 'whatsapp', recipient_type: 'individual', to: digits(m.to) };
    if (m.template) {
      body.type = 'template';
      body.template = { name: m.template.name, language: { code: m.template.language }, ...(m.template.params.length ? { components: [{ type: 'body', parameters: m.template.params.map((text) => ({ type: 'text', text })) }] } : {}) };
    } else { body.type = 'text'; body.text = { preview_url: false, body: m.text ?? '' }; }
    const res = await fetch(this.url(`${encodeURIComponent(c.phoneNumberId)}/messages`), { method: 'POST', headers: this.headers(), body: JSON.stringify(body) });
    if (!res.ok) return problem(res, 'WhatsApp (Meta)');
    const j: any = await res.json().catch(() => ({}));
    const id = j?.messages?.[0]?.id;
    if (!id) throw new Error('WhatsApp (Meta) returned no message id');
    return { id: String(id) };
  }

  private state(t: any): WaTemplateState {
    const s = String(t?.status ?? '').toUpperCase();
    return { status: s === 'APPROVED' ? 'approved' : s === 'REJECTED' ? 'rejected' : s === 'PAUSED' ? 'paused' : s === 'DISABLED' ? 'disabled' : 'pending', reason: t?.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : undefined, providerId: t?.id ? String(t.id) : undefined };
  }

  async submitTemplate(t: WaTemplateSubmission): Promise<WaTemplateState> {
    const c = ccfg.meta;
    if (!c.token || !c.wabaId) throw new Error('WhatsApp (Meta) needs WHATSAPP_META_TOKEN and WHATSAPP_META_WABA_ID to submit templates');
    const body = { name: t.name, language: t.language, category: t.category.toUpperCase(), components: [{ type: 'BODY', text: numberedBody(t.body), ...(t.fields.length ? { example: { body_text: [t.fields.map((f) => t.examples[f] || 'sample')] } } : {}) }] };
    const res = await fetch(this.url(`${encodeURIComponent(c.wabaId)}/message_templates`), { method: 'POST', headers: this.headers(), body: JSON.stringify(body) });
    if (!res.ok) return problem(res, 'WhatsApp (Meta) template submission');
    const j: any = await res.json().catch(() => ({}));
    return this.state({ ...j, status: j.status ?? 'PENDING' });
  }

  async templateStatus(t: { name: string; language: string }): Promise<WaTemplateState | null> {
    const c = ccfg.meta;
    if (!c.token || !c.wabaId) throw new Error('WhatsApp (Meta) needs WHATSAPP_META_TOKEN and WHATSAPP_META_WABA_ID');
    const res = await fetch(this.url(`${encodeURIComponent(c.wabaId)}/message_templates?name=${encodeURIComponent(t.name)}&fields=id,name,language,status,rejected_reason`), { headers: this.headers() });
    if (!res.ok) return problem(res, 'WhatsApp (Meta) template lookup');
    const j: any = await res.json().catch(() => ({}));
    const found = (j?.data ?? []).find((x: any) => x.name === t.name && x.language === t.language) ?? (j?.data ?? []).find((x: any) => x.name === t.name);
    return found ? this.state(found) : null;
  }
}

// ───────── Twilio WhatsApp ─────────

export class TwilioWhatsapp implements WhatsappProvider {
  readonly name = 'twilio';
  configured() { return this.missing().length === 0; }
  missing() { const c = ccfg.twilio; return [!c.accountSid && 'TWILIO_ACCOUNT_SID', !c.authToken && 'TWILIO_AUTH_TOKEN', !c.from && 'WHATSAPP_TWILIO_FROM'].filter(Boolean) as string[]; }
  private auth() { const c = ccfg.twilio; return 'Basic ' + Buffer.from(`${c.accountSid}:${c.authToken}`).toString('base64'); }
  private from() { const f = ccfg.twilio.from; return f.startsWith('whatsapp:') ? f : `whatsapp:${f}`; }

  async send(m: WaMessage) {
    const c = ccfg.twilio;
    if (!c.accountSid || !c.authToken || !c.from) throw new Error('WhatsApp (Twilio) needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and WHATSAPP_TWILIO_FROM');
    const form = new URLSearchParams({ To: `whatsapp:${m.to}`, From: this.from() });
    if (m.template) {
      if (!m.template.providerId) throw new PermanentSendError('This template has no Twilio content SID. Submit it for approval first.');
      form.set('ContentSid', m.template.providerId);
      form.set('ContentVariables', JSON.stringify(Object.fromEntries(m.template.params.map((v, i) => [String(i + 1), v]))));
    } else form.set('Body', m.text ?? '');
    const res = await fetch(`${c.baseUrl.replace(/\/$/, '')}/2010-04-01/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json`, { method: 'POST', headers: { authorization: this.auth(), 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    if (!res.ok) return problem(res, 'WhatsApp (Twilio)');
    const j: any = await res.json().catch(() => ({}));
    if (!j.sid) throw new Error('WhatsApp (Twilio) returned no message id');
    return { id: String(j.sid) };
  }

  private state(a: any): WaTemplateState {
    const s = String(a?.status ?? '').toLowerCase();
    return { status: s === 'approved' ? 'approved' : s === 'rejected' ? 'rejected' : s === 'paused' ? 'paused' : s === 'disabled' ? 'disabled' : 'pending', reason: a?.rejection_reason || undefined };
  }

  /** Creates the content template, then asks for WhatsApp approval. The content SID is what messages carry. */
  async submitTemplate(t: WaTemplateSubmission): Promise<WaTemplateState> {
    const c = ccfg.twilio;
    if (!c.accountSid || !c.authToken) throw new Error('WhatsApp (Twilio) needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN');
    const headers = { authorization: this.auth(), 'content-type': 'application/json' };
    const created = await fetch(`${c.contentUrl.replace(/\/$/, '')}/v1/Content`, {
      method: 'POST', headers,
      body: JSON.stringify({ friendly_name: t.name, language: t.language, variables: Object.fromEntries(t.fields.map((f, i) => [String(i + 1), t.examples[f] || 'sample'])), types: { 'twilio/text': { body: numberedBody(t.body) } } }),
    });
    if (!created.ok) return problem(created, 'WhatsApp (Twilio) content');
    const sid = String(((await created.json().catch(() => ({}))) as any).sid ?? '');
    if (!sid) throw new Error('WhatsApp (Twilio) returned no content SID');
    const asked = await fetch(`${c.contentUrl.replace(/\/$/, '')}/v1/Content/${encodeURIComponent(sid)}/ApprovalRequests/whatsapp`, { method: 'POST', headers, body: JSON.stringify({ name: t.name, category: t.category.toUpperCase() }) });
    if (!asked.ok) return problem(asked, 'WhatsApp (Twilio) approval request');
    return { status: 'pending', providerId: sid };
  }

  async templateStatus(t: { providerId?: string | null }): Promise<WaTemplateState | null> {
    const c = ccfg.twilio;
    if (!t.providerId) return null;
    const res = await fetch(`${c.contentUrl.replace(/\/$/, '')}/v1/Content/${encodeURIComponent(t.providerId)}/ApprovalRequests`, { headers: { authorization: this.auth() } });
    if (!res.ok) return problem(res, 'WhatsApp (Twilio) approval lookup');
    const j: any = await res.json().catch(() => ({}));
    return j?.whatsapp ? { ...this.state(j.whatsapp), providerId: t.providerId } : null;
  }
}

// ───────── What the providers send us ─────────

export interface InboundMessage { id: string; from: string; to?: string; name?: string; kind: string; body: string; media: { url?: string; id?: string; type?: string; caption?: string }[]; at?: Date }
export interface StatusReport { id: string; status: 'sent' | 'delivered' | 'read' | 'failed'; code?: string; detail?: string; recipient?: string }
export interface WebhookEvents { messages: InboundMessage[]; statuses: StatusReport[] }

const e164 = (raw: unknown): string => { const d = String(raw ?? '').replace(/^whatsapp:/i, '').replace(/[^\d+]/g, ''); return d ? (d.startsWith('+') ? d : `+${d}`) : ''; };

/** Meta's webhook body: entries of changes, each with received messages and delivery statuses. */
export function parseMeta(body: any): WebhookEvents {
  const out: WebhookEvents = { messages: [], statuses: [] };
  for (const entry of body?.entry ?? []) for (const ch of entry?.changes ?? []) {
    const v = ch?.value ?? {};
    const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [String(c.wa_id), String(c.profile?.name ?? '')]));
    for (const m of v.messages ?? []) {
      const kind = String(m.type ?? 'text');
      const media = ['image', 'document', 'audio', 'video', 'sticker'].includes(kind) && m[kind] ? [{ id: m[kind].id ? String(m[kind].id) : undefined, type: m[kind].mime_type, caption: m[kind].caption }] : [];
      const text = kind === 'text' ? m.text?.body : kind === 'button' ? m.button?.text : kind === 'interactive' ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title) : kind === 'location' ? `Location: ${m.location?.latitude}, ${m.location?.longitude}` : m[kind]?.caption;
      out.messages.push({ id: String(m.id), from: e164(m.from), to: v.metadata?.display_phone_number ? e164(v.metadata.display_phone_number) : undefined, name: names.get(String(m.from)) || undefined, kind, body: String(text ?? (media.length ? `[${kind}]` : '')), media, at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : undefined });
    }
    for (const s of v.statuses ?? []) {
      const st = String(s.status);
      if (!['sent', 'delivered', 'read', 'failed'].includes(st)) continue;
      const err = s.errors?.[0];
      out.statuses.push({ id: String(s.id), status: st as StatusReport['status'], code: err?.code ? String(err.code) : undefined, detail: err ? String(err.title ?? err.message ?? '') : undefined, recipient: s.recipient_id ? e164(s.recipient_id) : undefined });
    }
  }
  return out;
}

/** Twilio posts a form for each received message and for each status change of a message we sent. */
export function parseTwilio(b: any): WebhookEvents {
  const out: WebhookEvents = { messages: [], statuses: [] };
  if (!b || typeof b !== 'object') return out;
  const sid = String(b.MessageSid ?? b.SmsSid ?? '');
  if (!sid) return out;
  const status = String(b.MessageStatus ?? b.SmsStatus ?? '').toLowerCase();
  const media = Array.from({ length: Math.min(Number(b.NumMedia ?? 0) || 0, 10) }, (_, i) => ({ url: b[`MediaUrl${i}`] ? String(b[`MediaUrl${i}`]) : undefined, type: b[`MediaContentType${i}`] ? String(b[`MediaContentType${i}`]) : undefined }));
  if (status === 'received' || b.Body !== undefined && !['sent', 'delivered', 'read', 'failed', 'undelivered', 'queued', 'sending'].includes(status)) {
    out.messages.push({ id: sid, from: e164(b.From), to: b.To ? e164(b.To) : undefined, name: b.ProfileName ? String(b.ProfileName) : undefined, kind: media.length ? 'media' : 'text', body: String(b.Body ?? (media.length ? '[media]' : '')), media });
  } else if (['sent', 'delivered', 'read', 'failed', 'undelivered'].includes(status)) {
    out.statuses.push({ id: sid, status: status === 'undelivered' ? 'failed' : (status as StatusReport['status']), code: b.ErrorCode ? String(b.ErrorCode) : undefined, detail: b.ErrorMessage ? String(b.ErrorMessage) : b.ErrorCode ? `Twilio error ${b.ErrorCode}` : undefined, recipient: b.To ? e164(b.To) : undefined });
  }
  return out;
}

// ───────── Webhook signatures ─────────

const safeEqual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Meta signs the raw body with the app secret: `X-Hub-Signature-256: sha256=<hex>`. */
export function metaSignature(secret: string, raw: string | Buffer): string { return 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'); }
export function verifyMeta(secret: string, raw: string | Buffer, header?: string): boolean { return !!secret && !!header && safeEqual(header, metaSignature(secret, raw)); }

/** Twilio signs the full URL followed by the POST fields sorted by name: base64(HMAC-SHA1(authToken, url + name + value ...)). */
export function twilioSignature(token: string, url: string, params: Record<string, unknown>): string {
  const data = url + Object.keys(params).sort().map((k) => k + String(params[k] ?? '')).join('');
  return createHmac('sha1', token).update(data).digest('base64');
}
export function verifyTwilio(token: string, url: string, params: Record<string, unknown>, header?: string): boolean { return !!token && !!header && safeEqual(header, twilioSignature(token, url, params)); }

/** The keywords that end or restart messages from us. */
export function keywordIntent(text: string): 'stop' | 'start' | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, '');
  if (['stop', 'stop all', 'unsubscribe', 'cancel', 'end', 'quit', 'opt out', 'optout'].includes(t)) return 'stop';
  if (['start', 'unstop', 'subscribe', 'opt in', 'optin'].includes(t)) return 'start';
  return null;
}
