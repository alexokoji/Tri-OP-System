import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { NumberingService } from '../numbering.service';
import { PolicyService } from '../rbac/policy.service';
import { renderDocumentPdf } from './pdf';
import { DEFAULT_TEMPLATES, DOC_TYPE_LABELS, fillTemplate, MERGE_FIELDS, sanitizeHtml, SAMPLE_CONTEXT, textOf } from './templates';

export interface IssueInput {
  type: string;
  sale_id?: string; payment_id?: string; client_id?: string;
  /** Extra merge values, available to the template as {{key}} / {{key.sub}} (for example refund, newClient.name, newPlan). */
  data?: Record<string, any>;
  /** For type "custom" (or to override the template): the title and HTML body written by the calling screen. */
  title?: string; body_html?: string;
  related_type?: string; related_id?: string;
  /** A verification code reserved by the screen so it can show the letter at once; must look like TRC-XXXXXXXX. */
  code?: string;
}

const CODE_RE = /^TRC-[A-Z0-9]{8}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const money = (kobo: number | string | null | undefined) => {
  const n = Number(kobo ?? 0) / 100;
  const abs = Math.abs(n);
  return (n < 0 ? '-' : '') + '₦' + abs.toLocaleString('en-NG', { minimumFractionDigits: Number.isInteger(abs) ? 0 : 2, maximumFractionDigits: 2 });
};
const dateF = (d: string | Date | null | undefined) => d ? new Date(typeof d === 'string' && d.length === 10 ? d + 'T00:00:00Z' : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';

/**
 * PLT-03: branded letters from per-company templates. Issuing freezes the wording, gives it a verification code and a register entry,
 * and the PDF carries a QR code that opens the public verification page. Other areas call issue() for their letters.
 */
@Injectable()
export class DocumentsService {
  constructor(private db: DbService, private audit: AuditService, private numbering: NumberingService, private policy: PolicyService) {}

  // ───────── Templates ─────────

  async ensureTemplates() {
    const have = new Set((await this.db.rows<{ type: string }>(`SELECT type FROM document_templates`)).map((r) => r.type));
    for (const t of DEFAULT_TEMPLATES) {
      if (!have.has(t.type)) await this.db.query(`INSERT INTO document_templates (company_id, type, name, body) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [this.db.companyId, t.type, t.name, t.body]);
    }
  }

  async templates() {
    await this.ensureTemplates();
    const rows = await this.db.rows(`SELECT id, type, name, body, is_default, updated_by, updated_at FROM document_templates ORDER BY name`);
    return { data: rows, merge_fields: MERGE_FIELDS };
  }

  async saveTemplate(type: string, input: { name?: string; body?: string }) {
    await this.ensureTemplates();
    const before = await this.db.one(`SELECT * FROM document_templates WHERE type = $1`, [type]);
    if (!before) throw new NotFoundException('No such template');
    const body = input.body === undefined ? before.body : sanitizeHtml(input.body);
    if (!textOf(body)) throw new BadRequestException('The template is empty');
    const after = await this.db.one(`UPDATE document_templates SET name = $2, body = $3, is_default = false, updated_by = $4, updated_at = now() WHERE type = $1 RETURNING id, type, name, body, is_default, updated_at`,
      [type, input.name ?? before.name, body, this.db.userId || null]);
    await this.audit.record({ action: 'document_template.updated', entity: 'document_template', entityId: before.id, before: { name: before.name, body: before.body }, after: { name: after.name, body: after.body } });
    return after;
  }

  async resetTemplate(type: string) {
    const def = DEFAULT_TEMPLATES.find((t) => t.type === type);
    if (!def) throw new NotFoundException('No such template');
    await this.ensureTemplates();
    const before = await this.db.one(`SELECT * FROM document_templates WHERE type = $1`, [type]);
    const after = await this.db.one(`UPDATE document_templates SET name = $2, body = $3, is_default = true, updated_by = $4, updated_at = now() WHERE type = $1 RETURNING id, type, name, body, is_default, updated_at`, [type, def.name, def.body, this.db.userId || null]);
    await this.audit.record({ action: 'document_template.reset', entity: 'document_template', entityId: before.id, before: { body: before.body }, after: { body: def.body } });
    return after;
  }

  /** Shows a template filled with sample values (or the body being edited), so an editor can see the result before saving. */
  async preview(body: string) {
    const co = await this.company();
    return { html: sanitizeHtml(fillTemplate(sanitizeHtml(body), { ...SAMPLE_CONTEXT, company: { name: co.name, address: co.address } })) };
  }

  // ───────── Merge context ─────────

  private async company() {
    const c = await this.db.one(`SELECT name, settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = (c?.settings ?? {}) as any;
    return { name: c?.name ?? 'Tri-OP', address: s.company_address ?? '', phone: s.company_phone ?? '', email: s.company_email ?? '', baseUrl: s.verify_base_url as string | undefined, publicBase: s.public_base_url as string | undefined };
  }

  private async context(input: IssueInput, user: AuthUser | null) {
    const co = await this.company();
    let sale: any = null, client: any = null, payment: any = null, plot: any = null, estate: any = null, officer: any = null;
    if (input.payment_id) {
      payment = await this.db.one(`SELECT * FROM client_payments WHERE id = $1`, [input.payment_id]);
      if (!payment) throw new NotFoundException('Payment not found');
      input.sale_id ??= payment.sale_id;
    }
    if (input.sale_id) {
      sale = await this.db.one(`SELECT * FROM sales WHERE id = $1`, [input.sale_id]);
      if (!sale) throw new NotFoundException('Sale not found');
      if (user) await this.assertSaleVisible(user, sale.id);
      plot = await this.db.one(`SELECT * FROM plots WHERE id = $1`, [sale.plot_id]);
      estate = plot ? await this.db.one(`SELECT * FROM estates WHERE id = $1`, [plot.estate_id]) : null;
      officer = sale.officer_id ? await this.db.one(`SELECT full_name FROM users WHERE id = $1`, [sale.officer_id]) : null;
      input.client_id ??= sale.client_id;
    }
    if (input.client_id) client = await this.db.one(`SELECT * FROM clients WHERE id = $1`, [input.client_id]);
    if (input.client_id && !client) throw new NotFoundException('Client not found');
    const balance = sale ? sale.price_kobo - sale.paid_kobo : 0;
    const ctx: Record<string, any> = {
      date: dateF(new Date()), company: { name: co.name, address: co.address, phone: co.phone, email: co.email },
      client: { name: client?.name ?? '', phone: client?.phone ?? '', email: client?.email ?? '' },
      sale: sale ? { no: sale.sale_no, totalF: money(sale.price_kobo), paidF: money(sale.paid_kobo), depositF: money(sale.deposit_kobo), dateF: dateF(sale.created_at), plan: sale.plan_name ?? 'as agreed' } : {},
      balanceF: sale ? money(balance) : '', estate: { name: estate?.name ?? '' },
      plotsText: plot ? `${plot.plot_number}${plot.size_sqm ? ` (${Number(plot.size_sqm)} sqm)` : ''}` : '', plot: { number: plot?.plot_number ?? '', sizeSqm: plot ? String(Number(plot.size_sqm)) : '' },
      officer: officer?.full_name ?? '',
      payment: payment ? { amountF: money(payment.amount_kobo), dateF: dateF(payment.paid_on ?? payment.confirmed_at ?? payment.created_at), receiptNo: payment.receipt_ref ?? payment.external_ref } : {},
      refund: money(0), newClient: {}, newPlan: '',
    };
    for (const [k, v] of Object.entries(input.data ?? {})) ctx[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(ctx[k] ?? {}), ...v } : v;
    return { ctx, sale, client, payment, co };
  }

  private async assertSaleVisible(user: AuthUser, saleId: string) {
    const scope = this.policy.scope(user, 'crm', 'view') ?? 'own';
    const sc = this.policy.scopeSql(user, scope, 's.officer_id', 2);
    const ok = await this.db.one(`SELECT 1 FROM sales s WHERE s.id = $1 AND ${sc.sql}`, [saleId, ...sc.params]);
    if (!ok) throw new ForbiddenException('That sale is outside your records');
  }

  // ───────── Issuing ─────────

  private newCode() {
    const b = randomBytes(8);
    return 'TRC-' + Array.from(b, (x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
  }

  /** `baseUrl` is the web address of the app, used to build the link in the QR code (https://host/app/). */
  async issue(input: IssueInput, user: AuthUser | null, baseUrl?: string) {
    let template: { id: string | null; name: string; body: string } | null = null;
    if (input.type !== 'custom' || !input.body_html) {
      await this.ensureTemplates();
      const t = await this.db.one(`SELECT id, name, body FROM document_templates WHERE type = $1`, [input.type]);
      if (!t && !input.body_html) throw new BadRequestException(`There is no template for "${input.type}"`);
      if (t) template = t;
    }
    if (input.type === 'receipt' && input.payment_id) {
      const p = await this.db.one(`SELECT status FROM client_payments WHERE id = $1`, [input.payment_id]);
      if (p && p.status !== 'confirmed') throw new ConflictException('A receipt can only be issued for a confirmed payment');
    }
    if (input.code && !CODE_RE.test(input.code)) throw new BadRequestException('The code must look like TRC-ABCD2345');
    const { ctx, sale, client, payment, co } = await this.context(input, user);
    const title = input.title ?? (input.type === 'custom' ? 'Letter' : template?.name ?? DOC_TYPE_LABELS[input.type] ?? input.type);
    const body = sanitizeHtml(fillTemplate(input.body_html ? sanitizeHtml(input.body_html) : template!.body, ctx));
    const code = input.code ?? this.newCode();
    const refNo = await this.numbering.next('document', 'DOC');
    const base = baseUrl || co.baseUrl || (co.publicBase ? `${co.publicBase.replace(/\/$/, '')}/app` : 'http://localhost:3000/app');
    const verifyUrl = `${base.replace(/\/$/, '')}/#/verify/${code}`;
    const relatedType = input.related_type ?? (payment ? 'payment' : sale ? 'sale' : client ? 'client' : null);
    const relatedId = input.related_id ?? payment?.id ?? sale?.id ?? client?.id ?? null;
    const row = await this.db.attempt(() => this.db.one(
      `INSERT INTO issued_documents (company_id, code, reference_no, type, title, body_html, related_type, related_id, sale_id, client_id, payment_id, sale_no, client_name, verify_url, issued_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, code, refNo, input.type, title, body, relatedType, relatedId, sale?.id ?? null, client?.id ?? null, payment?.id ?? null, sale?.sale_no ?? null, client?.name ?? ctx.client?.name ?? null, verifyUrl, this.db.userId || user?.id || null]));
    if (!row.ok) {
      if (/duplicate|unique/i.test(String(row.error?.message))) {
        if (input.code) {
          const again = await this.db.one(`SELECT * FROM issued_documents WHERE code = $1`, [input.code]);
          if (again && again.company_id === this.db.companyId && again.related_id === relatedId && again.type === input.type) return again;   // the screen retried
          throw new ConflictException('That code is already in use; try again');
        }
        return this.issue(input, user, baseUrl);
      }
      throw row.error;
    }
    await this.audit.record({ action: 'document.issued', entity: 'issued_document', entityId: row.value.id, after: { code, type: input.type, reference_no: refNo, related: `${relatedType}:${relatedId}` } });
    return row.value;
  }

  // ───────── Register ─────────

  /** Rows the person may see: their own scope of issued documents, plus documents on sales they are the officer for. */
  private scopeFilter(user: AuthUser, startIdx: number) {
    const scope = this.policy.scope(user, 'documents', 'view') ?? 'own';
    const a = this.policy.scopeSql(user, scope, 'd.issued_by', startIdx);
    const b = this.policy.scopeSql(user, scope, 's2.officer_id', startIdx);
    return { sql: `(${a.sql} OR d.sale_id IN (SELECT s2.id FROM sales s2 WHERE ${b.sql}))`, params: a.params };
  }

  async register(user: AuthUser, q: { type?: string; q?: string; related_id?: string; sale_id?: string; client_id?: string; status?: string; from?: string; to?: string; page?: number; page_size?: number }) {
    const size = Math.min(Math.max(q.page_size ?? 50, 1), 200), page = Math.max(q.page ?? 1, 1);
    const p: any[] = []; const w: string[] = [];
    const add = (v: any) => { p.push(v); return `$${p.length}`; };
    const sc = this.scopeFilter(user, 1);
    p.push(...sc.params); w.push(sc.sql);
    if (q.type) w.push(`d.type = ${add(q.type)}`);
    if (q.status) w.push(`d.status = ${add(q.status)}`);
    if (q.related_id) w.push(`d.related_id = ${add(q.related_id)}`);
    if (q.sale_id) w.push(`d.sale_id = ${add(q.sale_id)}`);
    if (q.client_id) w.push(`d.client_id = ${add(q.client_id)}`);
    if (q.from) w.push(`d.issued_at >= ${add(q.from)}::date`);
    if (q.to) w.push(`d.issued_at < (${add(q.to)}::date + 1)`);
    if (q.q) { const x = add(`%${q.q.trim().toLowerCase()}%`); w.push(`(lower(d.code) LIKE ${x} OR lower(coalesce(d.client_name,'')) LIKE ${x} OR lower(coalesce(d.sale_no,'')) LIKE ${x} OR lower(d.title) LIKE ${x} OR lower(coalesce(d.reference_no,'')) LIKE ${x})`); }
    const where = w.join(' AND ');
    const total = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM issued_documents d WHERE ${where}`, p))!.n;
    const rows = await this.db.rows(
      `SELECT d.id, d.code, d.reference_no, d.type, d.title, d.related_type, d.related_id, d.sale_id, d.client_id, d.payment_id, d.sale_no, d.client_name, d.status, d.issued_at, d.issued_by, u.full_name AS issued_by_name
         FROM issued_documents d LEFT JOIN users u ON u.id = d.issued_by WHERE ${where} ORDER BY d.issued_at DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, p);
    return { data: rows, total, page, page_size: size };
  }

  async get(user: AuthUser, code: string) {
    const sc = this.scopeFilter(user, 2);
    const row = await this.db.one(
      `SELECT d.*, u.full_name AS issued_by_name FROM issued_documents d LEFT JOIN users u ON u.id = d.issued_by WHERE d.code = $1 AND ${sc.sql}`, [code, ...sc.params]);
    if (!row) throw new NotFoundException('No document with that code');
    return row;
  }

  async void(user: AuthUser, code: string, reason: string) {
    const d = await this.get(user, code);
    if (d.status === 'void') throw new ConflictException('This document is already void');
    await this.db.query(`UPDATE issued_documents SET status = 'void', void_reason = $2, voided_by = $3, voided_at = now() WHERE id = $1`, [d.id, reason, user.id]);
    await this.audit.record({ action: 'document.voided', entity: 'issued_document', entityId: d.id, meta: { code, reason } });
    return { code, status: 'void' };
  }

  async pdf(user: AuthUser, code: string): Promise<{ data: Buffer; name: string }> {
    const d = await this.get(user, code);
    const co = await this.company();
    const data = await renderDocumentPdf({
      company: co, title: d.title, html: d.body_html, code: d.code, referenceNo: d.reference_no, issuedAt: new Date(d.issued_at), verifyUrl: d.verify_url ?? '', status: d.status, issuedBy: d.issued_by_name,
    });
    await this.audit.record({ action: 'document.downloaded', entity: 'issued_document', entityId: d.id, meta: { code } });
    return { data, name: `${d.code}.pdf` };
  }

  // ───────── Public verification (no sign-in) ─────────

  /** What anyone holding the code may learn: that it is genuine, what kind of document, when, and the holder's name shortened. No amounts, contacts or records. */
  async verify(code: string) {
    const d = (await this.db.system(
      `SELECT d.code, d.type, d.title, d.reference_no, d.issued_at, d.status, d.void_reason, d.client_name, c.name AS company_name
         FROM issued_documents d JOIN companies c ON c.id = d.company_id WHERE d.code = $1`, [code.toUpperCase()])).rows[0];
    if (!d) throw new NotFoundException('No document with that code was issued by Triconna');
    return {
      valid: d.status === 'valid', status: d.status, code: d.code, type: d.type, type_label: DOC_TYPE_LABELS[d.type] ?? d.title, title: d.title,
      company: d.company_name, issued_on: new Date(d.issued_at).toISOString().slice(0, 10), reference_no: d.reference_no,
      holder: maskName(d.client_name), ...(d.status === 'void' ? { note: 'This document has been withdrawn and is no longer valid.' } : {}),
    };
  }
}

/** "Adaeze Okafor" becomes "Adaeze O." */
export function maskName(name?: string | null) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts.slice(1).map((p) => p[0].toUpperCase() + '.').join(' ')}`;
}
