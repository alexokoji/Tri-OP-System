import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { normalizeEmail, normalizePhone } from '../../common/util';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { CrmService } from '../crm/crm.service';
import { CxService } from '../cx/cx.service';

export const FIELD_TYPES = ['text', 'textarea', 'email', 'phone', 'number', 'date', 'select', 'radio', 'checkboxes', 'checkbox', 'heading', 'paragraph'] as const;
const DISPLAY = ['heading', 'paragraph'];
const CHOICE = ['select', 'radio', 'checkboxes'];
export const MODULES = ['general', 'crm', 'cx', 'hr', 'realtors', 'inventory', 'work', 'learning', 'finance', 'performance'];
/** Which form answers an action reads. */
export const LEAD_MAP = ['name', 'phone', 'email', 'budget', 'property_interest', 'location', 'ready'];
export const TICKET_MAP = ['subject', 'description', 'client_name', 'client_phone', 'client_email'];

/** Conditional logic: a question can be shown only when earlier answers match. */
export const RULE_OPS = ['is', 'is_not', 'contains', 'gt', 'lt', 'is_empty', 'not_empty'] as const;
export type RuleOp = (typeof RULE_OPS)[number];
export interface FormRule { field: string; op: RuleOp; value?: string }
export interface ShowIf { match?: 'all' | 'any'; rules: FormRule[] }
/** Where a visitor goes after sending: a web link (a WhatsApp group, a booking page...) or a file kept with the form (a brochure, a PDF). */
export interface RedirectTarget { type: 'url' | 'file'; url?: string; file_ref?: string; file_id?: string; file_name?: string }
export const PIXEL_EVENTS = ['Lead', 'CompleteRegistration', 'Contact', 'Schedule', 'SubmitApplication', 'Subscribe', 'ViewContent'];

export interface FormField { id: string; type: (typeof FIELD_TYPES)[number]; label: string; required?: boolean; placeholder?: string; help?: string; options?: string[]; map?: string; show_if?: ShowIf | null }
export interface FormSettings {
  submit_label?: string; success_message?: string; action?: 'none' | 'crm_lead' | 'cx_ticket'; notify_user_ids?: string[]; ticket_category?: string; closed_message?: string;
  redirect?: (RedirectTarget & { delay?: number }) | null; redirect_rules?: { when: FormRule; to: RedirectTarget }[]; meta_pixel?: { pixel_id: string; event?: string } | null;
}

const norm = (x: unknown) => (typeof x === 'boolean' ? (x ? 'yes' : 'no') : String(x ?? '').trim().toLowerCase());
const isEmptyValue = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
/** One rule against one answer. Text is compared ignoring capitals and spaces; a list of choices matches when any choice does. */
export function ruleHolds(r: FormRule, v: unknown): boolean {
  switch (r.op) {
    case 'is_empty': return isEmptyValue(v);
    case 'not_empty': return !isEmptyValue(v);
    case 'is': return Array.isArray(v) ? v.some((x) => norm(x) === norm(r.value)) : !isEmptyValue(v) && norm(v) === norm(r.value);
    case 'is_not': return Array.isArray(v) ? !v.some((x) => norm(x) === norm(r.value)) : norm(v) !== norm(r.value);
    case 'contains': return Array.isArray(v) ? v.some((x) => norm(x) === norm(r.value)) : norm(v).includes(norm(r.value));
    case 'gt': { const a = Number(v), b = Number(r.value); return !isEmptyValue(v) && Number.isFinite(a) && Number.isFinite(b) && a > b; }
    case 'lt': { const a = Number(v), b = Number(r.value); return !isEmptyValue(v) && Number.isFinite(a) && Number.isFinite(b) && a < b; }
  }
}
const shownBy = (si: ShowIf | null | undefined, answers: Record<string, unknown>) => !si || !si.rules?.length || (si.match === 'any' ? si.rules.some((r) => ruleHolds(r, answers[r.field])) : si.rules.every((r) => ruleHolds(r, answers[r.field])));
/** Only web links that open in a browser: no javascript: or other schemes. */
const safeUrl = (u: string) => { try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) && u.length <= 500; } catch { return false; } };

const hits = new Map<string, number[]>();

@Injectable()
export class FormsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private crm: CrmService, private cx: CxService, private files: FilesService) {}

  // ───────── the form itself ─────────

  /** Checks the structure of a form (not whether it is ready to publish). */
  validateFields(fields: FormField[], settings: FormSettings) {
    const seen = new Set<string>(); const questions = new Set<string>();
    for (const f of fields) {
      if (seen.has(f.id)) throw new BadRequestException(`Two fields share the id "${f.id}"`);
      if (CHOICE.includes(f.type) && !(f.options && f.options.length)) throw new BadRequestException(`"${f.label}" needs at least one option`);
      if (f.map) {
        const ok = settings.action === 'crm_lead' ? LEAD_MAP : settings.action === 'cx_ticket' ? TICKET_MAP : [];
        if (!ok.includes(f.map)) throw new BadRequestException(`"${f.label}" is linked to "${f.map}", which this form's action does not use`);
      }
      // A question can depend only on questions above it, so a form can never wait on itself.
      for (const r of f.show_if?.rules ?? []) {
        if (!questions.has(r.field)) throw new BadRequestException(`"${f.label}" is shown depending on a question that is not above it`);
        if (['is', 'is_not', 'contains', 'gt', 'lt'].includes(r.op) && (r.value === undefined || r.value === '')) throw new BadRequestException(`"${f.label}": the condition needs a value to compare with`);
      }
      seen.add(f.id); if (!DISPLAY.includes(f.type)) questions.add(f.id);
    }
    this.validateSettings(fields, settings);
  }

  private validateTarget(t: RedirectTarget, what: string) {
    if (t.type === 'url') { if (!t.url || !safeUrl(t.url)) throw new BadRequestException(`${what}: enter a full web address starting with https:// (a WhatsApp group link works)`); }
    else if (t.type === 'file') { if (!t.file_ref && !t.file_id) throw new BadRequestException(`${what}: choose the file to send people to`); }
    else throw new BadRequestException(`${what}: choose a link or a file`);
  }

  private validateSettings(fields: FormField[], s: FormSettings) {
    const questionIds = new Set(fields.filter((f) => !DISPLAY.includes(f.type)).map((f) => f.id));
    if (s.redirect) { this.validateTarget(s.redirect, 'After sending'); }
    for (const [i, rule] of (s.redirect_rules ?? []).entries()) {
      const n = `Redirect rule ${i + 1}`;
      if (!questionIds.has(rule.when.field)) throw new BadRequestException(`${n} depends on a question that is not on this form`);
      if (['is', 'is_not', 'contains', 'gt', 'lt'].includes(rule.when.op) && (rule.when.value === undefined || rule.when.value === '')) throw new BadRequestException(`${n} needs a value to compare with`);
      this.validateTarget(rule.to, n);
    }
    if (s.meta_pixel) {
      if (s.meta_pixel.pixel_id && !/^\d{5,20}$/.test(s.meta_pixel.pixel_id.trim())) throw new BadRequestException('The Meta Pixel ID is the number from Meta Events Manager (digits only)');
      if (s.meta_pixel.event && !PIXEL_EVENTS.includes(s.meta_pixel.event)) throw new BadRequestException('Choose one of the standard Meta events');
    }
  }

  /** Files chosen for a redirect are kept with the form (so they are not cleaned up) and the form remembers only their id and name. */
  private async keepRedirectFiles(formId: string, s: FormSettings, user: AuthUser) {
    const take = async (t: RedirectTarget | null | undefined) => {
      if (!t || t.type !== 'file') return;
      if (t.file_ref) { const f = await this.files.attach(t.file_ref, 'form_redirect', formId, user); t.file_id = f.id; t.file_name = f.name; delete t.file_ref; }
      else if (t.file_id) { const mine = await this.db.one(`SELECT name FROM files WHERE id = $1 AND owner_type = 'form_redirect' AND owner_id = $2`, [t.file_id, formId]); if (!mine) throw new BadRequestException('That file does not belong to this form. Upload it again.'); t.file_name = mine.name; }
      delete t.url;
    };
    await take(s.redirect); for (const r of s.redirect_rules ?? []) await take(r.to);
  }

  /** A form can be published only when it has questions and, if it creates something, the answers that thing needs. */
  private readyToPublish(fields: FormField[], settings: FormSettings) {
    if (!fields.some((f) => !DISPLAY.includes(f.type))) throw new BadRequestException('Add at least one question before publishing');
    const mapped = new Set(fields.map((f) => f.map).filter(Boolean));
    if (settings.action === 'crm_lead') {
      if (!mapped.has('name')) throw new BadRequestException('To create a lead, one question must be linked to the lead\'s name');
      if (!mapped.has('phone') && !mapped.has('email')) throw new BadRequestException('To create a lead, one question must be linked to the phone number or the email');
    }
    if (settings.action === 'cx_ticket' && !mapped.has('subject') && !mapped.has('description')) throw new BadRequestException('To open a ticket, link a question to the subject or the description');
  }

  private shape(r: any) { const { deleted_at, ...x } = r; return x; }

  async list(module?: string) {
    const rows = await this.db.rows(`SELECT f.*, u.full_name AS created_by_name FROM forms f LEFT JOIN users u ON u.id = f.created_by WHERE f.deleted_at IS NULL ${module ? 'AND f.module = $1' : ''} ORDER BY f.created_at DESC`, module ? [module] : []);
    return rows.map((r: any) => this.shape(r));
  }

  async get(id: string) {
    const r = await this.db.one(`SELECT f.*, u.full_name AS created_by_name FROM forms f LEFT JOIN users u ON u.id = f.created_by WHERE f.id = $1 AND f.deleted_at IS NULL`, [id]);
    if (!r) throw new NotFoundException('Form not found');
    return this.shape(r);
  }

  async create(input: { title: string; module: string; description?: string; fields?: FormField[]; settings?: FormSettings }, user: AuthUser) {
    const fields = input.fields ?? [], settings = input.settings ?? { action: 'none' };
    this.validateFields(fields, settings);
    const slug = randomBytes(6).toString('hex');
    const r = await this.db.one(`INSERT INTO forms (company_id, module, slug, title, description, fields, settings, created_by) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) RETURNING id`,
      [this.db.companyId, input.module, slug, input.title.trim(), input.description?.trim() || null, JSON.stringify(fields), JSON.stringify(settings), user.id]);
    if (JSON.stringify(settings).includes('"file_ref"')) { await this.keepRedirectFiles(r!.id, settings, user); await this.db.query(`UPDATE forms SET settings = $2::jsonb WHERE id = $1`, [r!.id, JSON.stringify(settings)]); }
    await this.audit.record({ action: 'form.created', entity: 'form', entityId: r!.id, after: { title: input.title, module: input.module } });
    return this.get(r!.id);
  }

  async update(id: string, patch: { title?: string; module?: string; description?: string; fields?: FormField[]; settings?: FormSettings; status?: 'draft' | 'published' | 'closed' }, user: AuthUser) {
    const before: any = await this.db.one(`SELECT * FROM forms WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Form not found');
    const fields = patch.fields ?? before.fields, settings = { ...before.settings, ...(patch.settings ?? {}) };
    this.validateFields(fields, settings);
    const status = patch.status ?? before.status;
    if (status === 'published') this.readyToPublish(fields, settings);
    await this.keepRedirectFiles(id, settings, user);
    await this.db.query(`UPDATE forms SET title = $2, module = $3, description = $4, fields = $5::jsonb, settings = $6::jsonb, status = $7, updated_at = now() WHERE id = $1`,
      [id, patch.title?.trim() || before.title, patch.module ?? before.module, patch.description !== undefined ? patch.description.trim() || null : before.description, JSON.stringify(fields), JSON.stringify(settings), status]);
    if (status !== before.status) await this.audit.record({ action: `form.${status}`, entity: 'form', entityId: id, meta: { title: before.title } });
    return this.get(id);
  }

  async duplicate(id: string, user: AuthUser) {
    const f = await this.get(id);
    // A copy keeps web-link redirects; an uploaded file belongs to the original form, so the copy needs it chosen again.
    const settings: FormSettings = JSON.parse(JSON.stringify(f.settings ?? {}));
    if (settings.redirect?.type === 'file') settings.redirect = null;
    settings.redirect_rules = (settings.redirect_rules ?? []).filter((r) => r.to.type === 'url');
    return this.create({ title: `${f.title} (copy)`, module: f.module, description: f.description, fields: f.fields, settings }, user);
  }

  /** Deleting hides the form and closes its link. Its submissions are kept. */
  async remove(id: string, user: AuthUser) {
    const f: any = await this.db.one(`SELECT title FROM forms WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!f) throw new NotFoundException('Form not found');
    await this.db.query(`UPDATE forms SET deleted_at = now(), status = 'closed' WHERE id = $1`, [id]);
    await this.audit.record({ action: 'form.deleted', entity: 'form', entityId: id, meta: { title: f.title, by: user.id } });
    return { id, deleted: true };
  }

  // ───────── submissions ─────────

  async submissions(formId: string, status?: string) {
    await this.get(formId);
    return this.db.rows(`SELECT id, data, result, status, created_at FROM form_submissions WHERE form_id = $1 ${status ? 'AND status = $2' : ''} ORDER BY created_at DESC LIMIT 1000`, status ? [formId, status] : [formId]);
  }

  async setSubmissionStatus(formId: string, sid: string, status: string) {
    const r = await this.db.one(`UPDATE form_submissions SET status = $3 WHERE id = $2 AND form_id = $1 RETURNING id, status`, [formId, sid, status]);
    if (!r) throw new NotFoundException('Submission not found');
    return r;
  }

  async removeSubmission(formId: string, sid: string, user: AuthUser) {
    const r = await this.db.one(`DELETE FROM form_submissions WHERE id = $2 AND form_id = $1 RETURNING id`, [formId, sid]);
    if (!r) throw new NotFoundException('Submission not found');
    await this.db.query(`UPDATE forms SET submission_count = greatest(submission_count - 1, 0) WHERE id = $1`, [formId]);
    await this.audit.record({ action: 'form.submission_deleted', entity: 'form', entityId: formId, meta: { submission: sid, by: user.id } });
    return { id: sid, deleted: true };
  }

  async csv(formId: string) {
    const f = await this.get(formId); const rows: any[] = await this.submissions(formId);
    const cols = (f.fields as FormField[]).filter((x) => !DISPLAY.includes(x.type));
    const cell = (v: unknown) => { const s = Array.isArray(v) ? v.join('; ') : v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [['Submitted', 'Status', ...cols.map((c) => c.label)].map(cell).join(',')];
    for (const r of rows) lines.push([new Date(r.created_at).toISOString(), r.status, ...cols.map((c) => cell((r.data as any[]).find((d) => d.id === c.id)?.value))].map(cell).join(','));
    return lines.join('\n');
  }

  // ───────── public ─────────

  private async bySlug(slug: string) {
    return (await this.db.system(`SELECT f.*, c.name AS company_name FROM forms f JOIN companies c ON c.id = f.company_id WHERE f.slug = $1 AND f.deleted_at IS NULL`, [slug])).rows[0];
  }

  /** What the public page shows. A draft or deleted form is not found; a closed one says so. */
  async publicForm(slug: string) {
    const f = await this.bySlug(slug);
    if (!f || f.status === 'draft') throw new NotFoundException('This form is not available');
    const s = (f.settings ?? {}) as FormSettings;
    if (f.status === 'closed') return { closed: true, title: f.title, company: f.company_name, message: s.closed_message || 'This form is no longer accepting responses.' };
    const px = s.meta_pixel?.pixel_id?.trim();
    return { closed: false, title: f.title, description: f.description, company: f.company_name, submit_label: s.submit_label || 'Submit',
      fields: (f.fields as FormField[]).map(({ map, ...x }) => x), meta_pixel: px ? { pixel_id: px, event: s.meta_pixel?.event || 'Lead' } : null };
  }

  /** Cleans and checks what the visitor sent against the form. Anything not asked is ignored. */
  validateAnswers(fields: FormField[], answers: Record<string, unknown>) {
    const out: { id: string; label: string; type: string; value: any }[] = [];
    const bad = (f: FormField, msg: string) => new BadRequestException(`${f.label}: ${msg}`);
    const known: Record<string, unknown> = {};          // the cleaned answers of the questions that were shown, for the conditions below
    for (const f of fields) {
      if (!shownBy(f.show_if, known)) continue;           // a question that is not shown is not asked: not required, and anything sent for it is dropped
      if (DISPLAY.includes(f.type)) continue;
      let v: any = answers?.[f.id];
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || v === false;
      if (empty) { if (f.required && f.type !== 'checkbox') throw bad(f, 'is required'); if (f.required && f.type === 'checkbox') throw bad(f, 'must be ticked'); if (f.type === 'checkbox') v = false; else continue; }
      else switch (f.type) {
        case 'text': v = String(v).trim(); if (v.length > 500) throw bad(f, 'is too long'); break;
        case 'textarea': v = String(v).trim(); if (v.length > 4000) throw bad(f, 'is too long'); break;
        case 'email': v = String(v).trim(); if (!normalizeEmail(v) || !/^\S+@\S+\.\S+$/.test(v) || v.length > 200) throw bad(f, 'is not a valid email address'); break;
        case 'phone': v = String(v).trim(); if (!normalizePhone(v)) throw bad(f, 'is not a valid phone number'); break;
        case 'number': { const n = Number(v); if (!Number.isFinite(n) || Math.abs(n) > 1e15) throw bad(f, 'must be a number'); v = n; break; }
        case 'date': v = String(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw bad(f, 'must be a date'); break;
        case 'select': case 'radio': v = String(v); if (!f.options?.includes(v)) throw bad(f, 'is not one of the choices'); break;
        case 'checkboxes': { const arr = Array.isArray(v) ? v.map(String) : [String(v)]; if (arr.some((x) => !f.options?.includes(x))) throw bad(f, 'has a choice that is not on the list'); v = arr; break; }
        case 'checkbox': v = v === true || v === 'true' || v === 'on' || v === 'yes'; break;
      }
      out.push({ id: f.id, label: f.label, type: f.type, value: v }); known[f.id] = v;
    }
    return out;
  }

  async submitPublic(slug: string, answers: Record<string, unknown>, honeypot: string | undefined, ip: string) {
    const now = Date.now(); const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 20) throw new BadRequestException('Too many submissions; try again in a minute');
    hits.set(ip, [...recent, now]);
    const f = await this.bySlug(slug);
    if (!f || f.status !== 'published') throw new NotFoundException('This form is not accepting responses');
    const s = (f.settings ?? {}) as FormSettings;
    if (honeypot) return { received: true, message: s.success_message || 'Thank you. We have received your response.' };          // bots fill hidden fields; they get a thank-you and nothing is kept
    const data = this.validateAnswers(f.fields, answers ?? {});
    const result = await this.db.runInTenant(f.company_id, undefined, async () => {
      let res: Record<string, string | undefined> | null = null;
      try { res = await this.runAction(f, s, data); } catch (e: any) { res = { error: String(e?.response?.message ?? e?.message ?? 'The action failed').slice(0, 300) }; }
      const sub = await this.db.one(`INSERT INTO form_submissions (company_id, form_id, data, result) VALUES ($1,$2,$3::jsonb,$4::jsonb) RETURNING id`, [f.company_id, f.id, JSON.stringify(data), res ? JSON.stringify(res) : null]);
      await this.db.query(`UPDATE forms SET submission_count = submission_count + 1 WHERE id = $1`, [f.id]);
      const to = new Set<string>([...(s.notify_user_ids ?? []), ...(f.created_by ? [f.created_by] : [])]);
      if (to.size) await this.notifications.notify([...to], { type: 'form.submitted', title: `New response: ${f.title}`, link: { form_id: f.id, submission_id: sub!.id } });
      await this.audit.record({ action: 'form.submitted', entity: 'form', entityId: f.id, meta: { submission: sub!.id, action: s.action ?? 'none', result: res } });
      return res;
    });
    void result;
    return { received: true, message: s.success_message || 'Thank you. We have received your response.', redirect: this.pickRedirect(slug, s, data) };
  }

  /** Where the visitor goes next: the first matching answer rule, otherwise the form's own redirect, otherwise nowhere (they stay on the thank-you message). */
  private pickRedirect(slug: string, s: FormSettings, data: { id: string; value: any }[]) {
    const by: Record<string, unknown> = {}; for (const d of data) by[d.id] = d.value;
    const hit = (s.redirect_rules ?? []).find((r) => ruleHolds(r.when, by[r.when.field]));
    const t = hit?.to ?? s.redirect; if (!t) return null;
    const delay = Math.min(30, Math.max(0, hit ? s.redirect?.delay ?? 3 : (s.redirect as any)?.delay ?? 3));
    if (t.type === 'url' && t.url && safeUrl(t.url)) return { url: t.url, delay };
    if (t.type === 'file' && t.file_id) return { url: `/public/forms/${slug}/file/${t.file_id}`, delay };
    return null;
  }

  /** The file a published form sends people to. Only a file named in this form's own redirect settings can be fetched this way. */
  async publicFile(slug: string, fileId: string) {
    const f = await this.bySlug(slug);
    if (!f || f.status !== 'published') throw new NotFoundException('This file is not available');
    const s = (f.settings ?? {}) as FormSettings;
    const named = [s.redirect, ...(s.redirect_rules ?? []).map((r) => r.to)].some((t) => t?.type === 'file' && t.file_id === fileId);
    if (!named) throw new NotFoundException('This file is not available');
    return this.db.runInTenant(f.company_id, undefined, () => this.files.downloadOwned(fileId, 'form_redirect', f.id));
  }

  /** What a form does with an answer: nothing, or it opens a lead or a ticket. A failure is kept with the submission, never lost. */
  private async runAction(f: any, s: FormSettings, data: { id: string; label: string; value: any }[]) {
    const fields = f.fields as FormField[]; const by: Record<string, any> = {};
    for (const d of data) { const m = fields.find((x) => x.id === d.id)?.map; if (m) by[m] = d.value; }
    const others = data.filter((d) => !fields.find((x) => x.id === d.id)?.map).map((d) => `${d.label}: ${Array.isArray(d.value) ? d.value.join(', ') : typeof d.value === 'boolean' ? (d.value ? 'Yes' : 'No') : d.value}`);
    if (s.action === 'crm_lead') {
      const yes = (v: any) => v === true || /^(yes|y|ready|true)/i.test(String(v ?? ''));
      const lead = await this.crm.capture({ name: String(by.name ?? ''), phone: by.phone ? String(by.phone) : undefined, email: by.email ? String(by.email) : undefined, source: 'website', campaign: f.title,
        budget_kobo: by.budget ? Math.round(Number(by.budget) * 100) : undefined, property_interest: by.property_interest ? String(by.property_interest) : undefined,
        location: by.location ? String(by.location) : undefined, ready_for_inspection: by.ready === undefined ? undefined : yes(by.ready) }, null);
      return { lead_id: lead.id };
    }
    if (s.action === 'cx_ticket') {
      const subject = String(by.subject ?? by.description ?? f.title).slice(0, 200);
      const description = [by.description && by.subject ? String(by.description) : '', ...others].filter(Boolean).join('\n');
      const t = await this.cx.create({ channel: 'web', subject, description: description || undefined, category: s.ticket_category || undefined, requester_name: by.client_name, requester_phone: by.client_phone, requester_email: by.client_email }, null);
      return { ticket_id: t.id };
    }
    return null;
  }
}
