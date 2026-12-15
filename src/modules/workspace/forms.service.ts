import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizeEmail, normalizePhone } from '../../common/util';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { cfg } from '../../config';
import { FilesService } from '../../platform/files/files.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { ApiKeysService } from './api-keys.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { CrmService } from '../crm/crm.service';
import { CxService } from '../cx/cx.service';

export const FIELD_TYPES = ['text', 'textarea', 'email', 'phone', 'number', 'date', 'select', 'radio', 'checkboxes', 'checkbox', 'linear_scale', 'file_upload', 'heading', 'paragraph', 'section', 'page_break'] as const;
/** Things that are shown but never answered: headings, text, a titled section, and the start of a new page. */
const DISPLAY = ['heading', 'paragraph', 'section', 'page_break'];
/** Questions a quiz can mark. */
const GRADABLE = ['select', 'radio', 'checkboxes', 'text', 'number', 'linear_scale'];
export const FILE_KINDS = ['image', 'document', 'any'] as const;
const DOC_TYPES = new Set(['application/pdf', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'text/plain', 'text/csv', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']);
export const FONTS: Record<string, string> = {
  system: 'system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif', arial: 'Arial,Helvetica,sans-serif', verdana: 'Verdana,Geneva,sans-serif', trebuchet: '"Trebuchet MS",Helvetica,sans-serif',
  tahoma: 'Tahoma,Geneva,sans-serif', georgia: 'Georgia,"Times New Roman",serif', times: '"Times New Roman",Times,serif', courier: '"Courier New",Courier,monospace',
};
/** Link words that would clash with the site's own addresses. */
export const RESERVED_SLUGS = ['new', 'edit', 'admin', 'api', 'app', 'public', 'embed', 'assets', 'login', 'form', 'forms', 'docs', 'files', 'auth', 'null', 'undefined'];
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A readable link word from a form's name: "Site Visit Booking!" becomes "site-visit-booking". */
export const slugify = (t: string) => String(t ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
/** Digits of a WhatsApp number in international form; a Nigerian number written with a leading 0 gets 234. */
export function waNumber(raw: string): string | null {
  let d = String(raw ?? '').replace(/[^\d]/g, ''); if (d.startsWith('00')) d = d.slice(2); else if (/^0\d{10}$/.test(d)) d = '234' + d.slice(1);
  return /^\d{8,15}$/.test(d) ? d : null;
}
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

export interface FormField {
  id: string; type: (typeof FIELD_TYPES)[number]; label: string; required?: boolean; placeholder?: string; help?: string; options?: string[]; map?: string; show_if?: ShowIf | null;
  scale?: { min: number; max: number; min_label?: string; max_label?: string }; file?: { kinds: (typeof FILE_KINDS)[number]; max_mb?: number };
  points?: number; correct?: string[];
}
export interface ThemeImage { file_ref?: string; file_id?: string; file_name?: string }
/** How a form looks: all optional, an empty theme is the plain form. */
export interface FormTheme {
  header_image?: ThemeImage | null; header_height?: number; header_fit?: 'cover' | 'contain'; header_position?: 'center' | 'top' | 'bottom' | 'left' | 'right';
  logo?: ThemeImage | null; logo_size?: number; logo_align?: 'left' | 'center' | 'right'; logo_over_header?: boolean;
  page_bg?: string; card_bg?: string; header_bg?: string; title_color?: string; section_color?: string; question_color?: string; text_color?: string;
  button_bg?: string; button_color?: string; button_style?: 'solid' | 'outline'; button_radius?: number; button_align?: 'left' | 'center' | 'right' | 'full';
  font?: string; font_size?: number; title_size?: number; section_size?: number; question_size?: number; width?: number; radius?: number;
}
export interface WhatsAppSettings { number?: string; message?: string; show_button?: boolean; button_label?: string; redirect?: boolean; delay?: number }
export interface QuizSettings { enabled?: boolean; show_result?: 'none' | 'score' | 'score_answers'; pass_percent?: number }
export interface FormSettings {
  submit_label?: string; success_message?: string; action?: 'none' | 'crm_lead' | 'cx_ticket'; notify_user_ids?: string[]; ticket_category?: string; closed_message?: string;
  redirect?: (RedirectTarget & { delay?: number }) | null; redirect_rules?: { when: FormRule; to: RedirectTarget }[]; meta_pixel?: { pixel_id: string; event?: string } | null;
  theme?: FormTheme | null; whatsapp?: WhatsAppSettings | null; quiz?: QuizSettings | null;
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

export interface AnswerItem { id: string; label: string; type: string; value: any; points?: number; awarded?: number; correct?: boolean }
const hits = new Map<string, number[]>();
const uploadHits = new Map<string, number[]>();

@Injectable()
export class FormsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private crm: CrmService, private cx: CxService, private files: FilesService, private policy: PolicyService, private keys: ApiKeysService) {
    // Whoever may open the responses of forms may open what people uploaded to them.
    this.files.registerOwner('form_submission', async (user) => this.policy.can(user, 'forms', 'view'));
  }

  // ───────── the form itself ─────────

  /** Checks the structure of a form (not whether it is ready to publish). */
  validateFields(fields: FormField[], settings: FormSettings) {
    const seen = new Set<string>(); const questions = new Set<string>();
    for (const f of fields) {
      if (seen.has(f.id)) throw new BadRequestException(`Two fields share the id "${f.id}"`);
      if (CHOICE.includes(f.type) && !(f.options && f.options.length)) throw new BadRequestException(`"${f.label}" needs at least one option`);
      if (f.type === 'linear_scale') {
        const sc = f.scale; if (!sc || !Number.isInteger(sc.min) || !Number.isInteger(sc.max) || sc.min < 0 || sc.min > 1 || sc.max < 2 || sc.max > 10) throw new BadRequestException(`"${f.label}": a scale starts at 0 or 1 and ends between 2 and 10`);
      }
      if (f.type === 'file_upload' && f.file && !FILE_KINDS.includes(f.file.kinds)) throw new BadRequestException(`"${f.label}": choose which files can be uploaded`);
      if (f.correct?.length) {
        if (!GRADABLE.includes(f.type)) throw new BadRequestException(`"${f.label}": a correct answer can be set only on choice, short answer, number and scale questions`);
        if (CHOICE.includes(f.type) && f.correct.some((c) => !f.options?.includes(c))) throw new BadRequestException(`"${f.label}": the correct answer must be one of its choices`);
        if (f.type === 'linear_scale' && f.correct.some((c) => !(Number.isInteger(Number(c)) && Number(c) >= f.scale!.min && Number(c) <= f.scale!.max))) throw new BadRequestException(`"${f.label}": the correct answer must be a number on the scale`);
        if (f.type !== 'checkboxes' && f.correct.length > 1 && CHOICE.includes(f.type)) throw new BadRequestException(`"${f.label}": only a "choose several" question can have more than one correct choice`);
        if (!(f.points && f.points > 0)) throw new BadRequestException(`"${f.label}": give the question points so it counts in the score`);
      }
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
    this.validateTheme(s.theme);
    if (s.whatsapp) {
      const w = s.whatsapp;
      if (w.number !== undefined && w.number !== '' && !waNumber(w.number)) throw new BadRequestException('The WhatsApp number must be a full phone number, for example 0803 123 4567 or +234 803 123 4567');
      if ((w.show_button || w.redirect) && !waNumber(w.number ?? '')) throw new BadRequestException('Enter the WhatsApp number to use the WhatsApp button or redirect');
      if (w.message && w.message.length > 1000) throw new BadRequestException('The WhatsApp message is too long');
      const known = new Set(['form', ...questionIds]);
      for (const t of (w.message ?? '').matchAll(/\{([a-z0-9_]+)\}/g)) if (!known.has(t[1])) throw new BadRequestException(`The WhatsApp message uses {${t[1]}}, which is not a question on this form`);
    }
    if (s.quiz?.enabled && s.quiz.pass_percent !== undefined && (s.quiz.pass_percent < 0 || s.quiz.pass_percent > 100)) throw new BadRequestException('The pass mark is a percentage from 0 to 100');
    if (s.meta_pixel) {
      if (s.meta_pixel.pixel_id && !/^\d{5,20}$/.test(s.meta_pixel.pixel_id.trim())) throw new BadRequestException('The Meta Pixel ID is the number from Meta Events Manager (digits only)');
      if (s.meta_pixel.event && !PIXEL_EVENTS.includes(s.meta_pixel.event)) throw new BadRequestException('Choose one of the standard Meta events');
    }
  }

  private validateTheme(t: FormTheme | null | undefined) {
    if (!t) return;
    const colour = /^#[0-9a-fA-F]{6}$/;
    for (const k of ['page_bg', 'card_bg', 'header_bg', 'title_color', 'section_color', 'question_color', 'text_color', 'button_bg', 'button_color'] as const) if (t[k] && !colour.test(t[k]!)) throw new BadRequestException('Colours are written like #008C38');
    if (t.font && !FONTS[t.font]) throw new BadRequestException('Choose one of the listed fonts');
    const range = (v: number | undefined, lo: number, hi: number, what: string) => { if (v !== undefined && !(Number.isFinite(v) && v >= lo && v <= hi)) throw new BadRequestException(`${what} must be between ${lo} and ${hi}`); };
    range(t.header_height, 60, 500, 'The banner height'); range(t.logo_size, 20, 240, 'The logo size'); range(t.font_size, 12, 24, 'The text size'); range(t.title_size, 18, 56, 'The title size');
    range(t.section_size, 14, 40, 'The section heading size'); range(t.question_size, 12, 28, 'The question size'); range(t.width, 420, 1000, 'The form width'); range(t.radius, 0, 32, 'The corner roundness'); range(t.button_radius, 0, 32, 'The button roundness');
  }

  /** Pictures for the banner and logo are kept with the form (type 'form_theme'); a picture no longer used is deleted. */
  private async keepThemeFiles(formId: string, s: FormSettings, user: AuthUser) {
    const t = s.theme; const keep: string[] = [];
    for (const k of ['header_image', 'logo'] as const) {
      const im = t?.[k]; if (!im) continue;
      if (im.file_ref) {
        const f = await this.files.assertUsable(im.file_ref, user);
        if (!/^image\/(png|jpeg|gif|webp)$/.test(f.content_type)) throw new BadRequestException('The banner and logo must be PNG, JPG, GIF or WebP pictures');
        await this.files.attach(im.file_ref, 'form_theme', formId, user); im.file_id = f.id; im.file_name = f.name; delete im.file_ref;
      } else if (im.file_id) {
        const mine = await this.db.one(`SELECT name FROM files WHERE id = $1 AND owner_type = 'form_theme' AND owner_id = $2`, [im.file_id, formId]); if (!mine) throw new BadRequestException('That picture does not belong to this form. Upload it again.'); im.file_name = (mine as any).name;
      } else { if (t) t[k] = null; continue; }
      keep.push(im.file_id!);
    }
    await this.files.removeOwned('form_theme', formId, keep);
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
    if (settings.quiz?.enabled && !fields.some((f) => f.correct?.length && f.points)) throw new BadRequestException('A quiz needs at least one question with a correct answer and points');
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
    const slug = await this.freeSlug(slugify(input.title));
    const r = await this.db.one(`INSERT INTO forms (company_id, module, slug, title, description, fields, settings, created_by) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) RETURNING id`,
      [this.db.companyId, input.module, slug, input.title.trim(), input.description?.trim() || null, JSON.stringify(fields), JSON.stringify(settings), user.id]);
    if (JSON.stringify(settings).includes('"file_ref"')) { await this.keepRedirectFiles(r!.id, settings, user); await this.keepThemeFiles(r!.id, settings, user); await this.db.query(`UPDATE forms SET settings = $2::jsonb WHERE id = $1`, [r!.id, JSON.stringify(settings)]); }
    await this.audit.record({ action: 'form.created', entity: 'form', entityId: r!.id, after: { title: input.title, module: input.module } });
    return this.get(r!.id);
  }

  private async slugTaken(slug: string, exceptId?: string) { return !!(await this.db.one<{ t: boolean }>(`SELECT form_slug_taken($1, $2::uuid) AS t`, [slug, exceptId ?? null]))?.t; }

  /** A link word nobody else uses (links are shared by every company on the site). */
  private async freeSlug(base: string, exceptId?: string) {
    let root = base || 'form'; if (root.length < 3 || RESERVED_SLUGS.includes(root)) root = `${root}-form`;
    root = root.slice(0, 56);
    for (let n = 1; n < 500; n++) {
      const cand = n === 1 ? root : `${root}-${n}`;
      if (!(await this.slugTaken(cand, exceptId)) && !RESERVED_SLUGS.includes(cand)) return cand;
    }
    return `${root}-${Date.now().toString(36)}`;
  }

  async update(id: string, patch: { title?: string; slug?: string; module?: string; description?: string; fields?: FormField[]; settings?: FormSettings; status?: 'draft' | 'published' | 'closed' }, user: AuthUser) {
    const before: any = await this.db.one(`SELECT * FROM forms WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Form not found');
    const fields = patch.fields ?? before.fields, settings = { ...before.settings, ...(patch.settings ?? {}) };
    this.validateFields(fields, settings);
    const status = patch.status ?? before.status;
    if (status === 'published') this.readyToPublish(fields, settings);
    // The link stays as it is when the title changes; it changes only when someone with the right asks for a new one.
    let slug = before.slug;
    if (patch.slug !== undefined && patch.slug !== before.slug) {
      slug = patch.slug.trim().toLowerCase();
      if (slug.length < 3 || slug.length > 60 || !SLUG_RE.test(slug)) throw new BadRequestException('The link can use lowercase letters, numbers and single dashes, 3 to 60 characters, for example site-visit-booking');
      if (RESERVED_SLUGS.includes(slug)) throw new BadRequestException(`"${slug}" cannot be used as a link. Choose another word.`);
      if (await this.slugTaken(slug, id)) throw new ConflictException('That link is already used by another form. Choose a different one.');
    }
    await this.keepRedirectFiles(id, settings, user);
    await this.keepThemeFiles(id, settings, user);
    await this.db.query(`UPDATE forms SET title = $2, module = $3, description = $4, fields = $5::jsonb, settings = $6::jsonb, status = $7, slug = $8, updated_at = now() WHERE id = $1`,
      [id, patch.title?.trim() || before.title, patch.module ?? before.module, patch.description !== undefined ? patch.description.trim() || null : before.description, JSON.stringify(fields), JSON.stringify(settings), status, slug]);
    if (slug !== before.slug) await this.audit.record({ action: 'form.link_changed', entity: 'form', entityId: id, before: { slug: before.slug }, after: { slug }, meta: { title: before.title } });
    if (status !== before.status) await this.audit.record({ action: `form.${status}`, entity: 'form', entityId: id, meta: { title: before.title } });
    return this.get(id);
  }

  async duplicate(id: string, user: AuthUser) {
    const f = await this.get(id);
    // A copy keeps web-link redirects; an uploaded file belongs to the original form, so the copy needs it chosen again.
    const settings: FormSettings = JSON.parse(JSON.stringify(f.settings ?? {}));
    if (settings.redirect?.type === 'file') settings.redirect = null;
    if (settings.theme) { settings.theme.header_image = null; settings.theme.logo = null; }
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
    return this.db.rows(`SELECT id, data, result, status, score, max_score, created_at FROM form_submissions WHERE form_id = $1 ${status ? 'AND status = $2' : ''} ORDER BY created_at DESC LIMIT 1000`, status ? [formId, status] : [formId]);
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
    const quiz = !!(f.settings as FormSettings)?.quiz?.enabled;
    const cell = (v: unknown) => { const s = Array.isArray(v) ? v.join('; ') : v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? String((v as any).name ?? '') : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [['Submitted', 'Status', ...(quiz ? ['Score', 'Out of', 'Percent'] : []), ...cols.map((c) => c.label)].map(cell).join(',')];
    for (const r of rows) {
      const pct = r.max_score && Number(r.max_score) > 0 ? Math.round((Number(r.score) / Number(r.max_score)) * 100) : '';
      lines.push([new Date(r.created_at).toISOString(), r.status, ...(quiz ? [r.score ?? '', r.max_score ?? '', pct] : []), ...cols.map((c) => cell((r.data as any[]).find((d) => d.id === c.id)?.value))].map(cell).join(','));
    }
    return lines.join('\n');
  }

  // ───────── public ─────────

  private async bySlug(slug: string) {
    return (await this.db.system(`SELECT f.*, c.name AS company_name FROM forms f JOIN companies c ON c.id = f.company_id WHERE f.slug = $1 AND f.deleted_at IS NULL`, [slug])).rows[0];
  }

  /** The message for the WhatsApp button or redirect. {form} is the form's name; {question_id} is that answer (empty on the button, which is shown before anyone answers). */
  private waLink(w: WhatsAppSettings | null | undefined, title: string, data?: { id: string; value: any }[]) {
    const num = waNumber(w?.number ?? ''); if (!num) return null;
    const by: Record<string, string> = {}; for (const d of data ?? []) by[d.id] = Array.isArray(d.value) ? d.value.join(', ') : d.value && typeof d.value === 'object' ? String(d.value.name ?? '') : typeof d.value === 'boolean' ? (d.value ? 'Yes' : 'No') : String(d.value ?? '');
    const text = (w?.message ?? '').replace(/\{([a-z0-9_]+)\}/g, (_m, k) => (k === 'form' ? title : by[k] ?? '')).replace(/[ \t]+\n/g, '\n').trim().slice(0, 1000);
    return `https://wa.me/${num}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  }

  /** What the public page shows. A draft or deleted form is not found; a closed one says so. */
  async publicForm(slug: string) {
    const f = await this.bySlug(slug);
    if (!f || f.status === 'draft') throw new NotFoundException('This form is not available');
    const s = (f.settings ?? {}) as FormSettings;
    const theme = this.publicTheme(slug, s.theme);
    if (f.status === 'closed') return { closed: true, title: f.title, company: f.company_name, message: s.closed_message || 'This form is no longer accepting responses.', theme };
    const px = s.meta_pixel?.pixel_id?.trim(); const quiz = s.quiz?.enabled ? s.quiz : null;
    const wa = s.whatsapp?.show_button ? this.waLink(s.whatsapp, f.title) : null;
    return { closed: false, slug, title: f.title, description: f.description, company: f.company_name, submit_label: s.submit_label || 'Submit', theme,
      fields: (f.fields as FormField[]).map(({ map, correct, points, ...x }) => (quiz && points ? { ...x, points } : x)), meta_pixel: px ? { pixel_id: px, event: s.meta_pixel?.event || 'Lead' } : null,
      ...(wa ? { whatsapp: { url: wa, label: s.whatsapp?.button_label || 'Chat with us on WhatsApp' } } : {}), ...(quiz ? { quiz: { show_result: quiz.show_result || 'score' } } : {}) };
  }

  /** The look of a form for the public page: colours and sizes as saved, pictures as addresses the page can load. */
  private publicTheme(slug: string, t: FormTheme | null | undefined) {
    if (!t) return null;
    const { header_image, logo, ...rest } = t;
    const url = (im?: ThemeImage | null) => (im?.file_id ? `/public/forms/${slug}/asset/${im.file_id}` : null);
    return { ...rest, font_family: t.font ? FONTS[t.font] : undefined, header_image: url(header_image), logo: url(logo) };
  }

  /** A banner or logo picture. These are meant to be seen by anyone with the link, including while the form is still a draft (so it can be previewed). */
  async publicAsset(slug: string, fileId: string) {
    const f = await this.bySlug(slug);
    const t = (f?.settings as FormSettings | undefined)?.theme;
    if (!f || ![t?.header_image?.file_id, t?.logo?.file_id].includes(fileId)) throw new NotFoundException('This picture is not available');
    return this.db.runInTenant(f.company_id, undefined, () => this.files.downloadOwned(fileId, 'form_theme', f.id));
  }

  /** Cleans and checks what the visitor sent against the form. Anything not asked is ignored. */
  validateAnswers(fields: FormField[], answers: Record<string, unknown>) {
    const out: AnswerItem[] = [];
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
        case 'linear_scale': { const n = Number(v); if (!Number.isInteger(n) || n < (f.scale?.min ?? 1) || n > (f.scale?.max ?? 5)) throw bad(f, `choose a number from ${f.scale?.min ?? 1} to ${f.scale?.max ?? 5}`); v = n; break; }
        case 'file_upload': v = String(v); if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw bad(f, 'the file was not uploaded. Choose it again.'); v = v.toLowerCase(); break;
      }
      out.push({ id: f.id, label: f.label, type: f.type, value: v }); known[f.id] = v;
    }
    return out;
  }

  /** Marks a quiz: each question with a correct answer and points is right or wrong. Only questions the person was shown count. */
  grade(fields: FormField[], data: AnswerItem[]) {
    const by = new Map(data.map((d) => [d.id, d])); const known: Record<string, unknown> = {}; let score = 0, max = 0; const extra: typeof data = [];
    for (const f of fields) {
      if (DISPLAY.includes(f.type) || !shownBy(f.show_if, known)) continue;
      const d = by.get(f.id); if (d) known[f.id] = d.value;
      if (!f.correct?.length || !f.points) continue;
      const v = d?.value; let right = false;
      if (d && !isEmptyValue(v)) {
        if (f.type === 'checkboxes') { const got = new Set((v as string[]).map(norm)), want = new Set(f.correct.map(norm)); right = got.size === want.size && [...want].every((x) => got.has(x)); }
        else right = f.correct.some((c) => (f.type === 'number' || f.type === 'linear_scale') && Number.isFinite(Number(c)) && Number.isFinite(Number(v)) ? Number(c) === Number(v) : norm(c) === norm(v));
      }
      max += f.points; if (right) score += f.points;
      const mark = { points: f.points, awarded: right ? f.points : 0, correct: right };
      if (d) Object.assign(d, mark); else extra.push({ id: f.id, label: f.label, type: f.type, value: '', ...mark });
    }
    data.push(...extra);
    return { score, max };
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
    let quizOut: any = null; let wa: string | null = null;
    await this.db.runInTenant(f.company_id, undefined, async () => {
      // A file question holds the id of a file this form's visitor uploaded; it must be one uploaded to this form and not yet used.
      const claim: string[] = [];
      for (const d of data) if (d.type === 'file_upload') {
        const up: any = await this.db.one(`SELECT id, name, size_bytes FROM files WHERE id = $1 AND owner_type = 'form_upload' AND owner_id = $2`, [d.value, f.id]);
        if (!up) throw new BadRequestException(`${d.label}: the file was not found. Choose it again.`);
        d.value = { file_id: up.id, name: up.name, size: Number(up.size_bytes) }; claim.push(up.id);
      }
      let score: number | null = null, max: number | null = null;
      if (s.quiz?.enabled) { const g = this.grade(f.fields, data); score = g.score; max = g.max; }
      let res: Record<string, string | undefined> | null = null;
      try { res = await this.runAction(f, s, data); } catch (e: any) { res = { error: String(e?.response?.message ?? e?.message ?? 'The action failed').slice(0, 300) }; }
      const sub = await this.db.one(`INSERT INTO form_submissions (company_id, form_id, data, result, score, max_score) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6) RETURNING id`, [f.company_id, f.id, JSON.stringify(data), res ? JSON.stringify(res) : null, score, max]);
      for (const id of claim) await this.db.query(`UPDATE files SET owner_type = 'form_submission', owner_id = $2 WHERE id = $1`, [id, sub!.id]);
      await this.db.query(`UPDATE forms SET submission_count = submission_count + 1 WHERE id = $1`, [f.id]);
      const to = new Set<string>([...(s.notify_user_ids ?? []), ...(f.created_by ? [f.created_by] : [])]);
      if (to.size) await this.notifications.notify([...to], { type: 'form.submitted', title: `New response: ${f.title}`, link: { form_id: f.id, submission_id: sub!.id } });
      await this.audit.record({ action: 'form.submitted', entity: 'form', entityId: f.id, meta: { submission: sub!.id, action: s.action ?? 'none', result: res } });
      if (score !== null && max !== null) {
        const show = s.quiz?.show_result || 'score'; const percent = max > 0 ? Math.round((score / max) * 100) : 0;
        if (show !== 'none') quizOut = { score, max, percent, passed: s.quiz?.pass_percent !== undefined ? percent >= s.quiz.pass_percent : null,
          review: show === 'score_answers' ? data.filter((d) => d.points).map((d) => ({ label: d.label, your_answer: d.value, correct: !!d.correct, points: d.points, awarded: d.awarded, right_answer: (f.fields as FormField[]).find((x) => x.id === d.id)?.correct })) : undefined };
      }
      if (s.whatsapp?.number) wa = this.waLink(s.whatsapp, f.title, data);
    });
    return { received: true, message: s.success_message || 'Thank you. We have received your response.', redirect: this.pickRedirect(slug, s, data, wa), quiz: quizOut ?? undefined, whatsapp_url: wa ?? undefined };
  }

  /** Where the visitor goes next: the first matching answer rule, then WhatsApp if the form is set to open it, otherwise the form's own redirect, otherwise nowhere (they stay on the thank-you message). */
  private pickRedirect(slug: string, s: FormSettings, data: { id: string; value: any }[], wa?: string | null) {
    const by: Record<string, unknown> = {}; for (const d of data) by[d.id] = d.value;
    const hit = (s.redirect_rules ?? []).find((r) => ruleHolds(r.when, by[r.when.field]));
    if (!hit && s.whatsapp?.redirect && wa) return { url: wa, delay: Math.min(30, Math.max(0, s.whatsapp.delay ?? 3)) };
    const t = hit?.to ?? s.redirect; if (!t) return null;
    const delay = Math.min(30, Math.max(0, hit ? s.redirect?.delay ?? 3 : (s.redirect as any)?.delay ?? 3));
    if (t.type === 'url' && t.url && safeUrl(t.url)) return { url: t.url, delay };
    if (t.type === 'file' && t.file_id) return { url: `/public/forms/${slug}/file/${t.file_id}`, delay };
    return null;
  }

  /** A file a visitor attaches to a file question. It is kept private to the form until the response is sent, and deleted after a day if it never is. */
  async publicUpload(slug: string, fieldId: string, file: { originalname: string; buffer: Buffer; size: number } | undefined, ip: string) {
    const now = Date.now(); const recent = (uploadHits.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 12) throw new BadRequestException('Too many uploads; try again in a minute');
    uploadHits.set(ip, [...recent, now]);
    const f = await this.bySlug(slug);
    if (!f || f.status !== 'published') throw new NotFoundException('This form is not accepting responses');
    const q = (f.fields as FormField[]).find((x) => x.id === fieldId && x.type === 'file_upload');
    if (!q) throw new NotFoundException('That question is not on this form');
    const max = Math.min(Math.max(1, q.file?.max_mb ?? 10) * 1048576, cfg.maxUploadBytes);
    if (file && file.buffer.length > max) throw new BadRequestException(`The file is too large. The most allowed is ${Math.floor(max / 1048576)} MB.`);
    return this.db.runInTenant(f.company_id, undefined, async () => {
      const actor = await this.keys.serviceActor();
      const up: any = await this.files.upload(actor as any, file);
      const kind = q.file?.kinds ?? 'any';
      if ((kind === 'image' && !/^image\//.test(up.content_type)) || (kind === 'document' && !DOC_TYPES.has(up.content_type))) {
        await this.files.remove(actor as any, up.id).catch(() => undefined);
        throw new BadRequestException(kind === 'image' ? 'Please upload a picture (PNG, JPG, GIF or WebP).' : 'Please upload a document (PDF, Word, Excel, PowerPoint, CSV or text).');
      }
      await this.files.attach(up.ref, 'form_upload', f.id, actor);
      return { upload_id: up.id, name: up.name, size: up.size_bytes };
    });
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
    const show = (v: any) => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v && typeof v === 'object' ? String(v.name ?? 'file') : v);
    const others = data.filter((d) => !fields.find((x) => x.id === d.id)?.map).map((d) => `${d.label}: ${show(d.value)}`);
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
