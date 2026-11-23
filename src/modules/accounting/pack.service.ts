import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { DocumentsService } from '../workspace/documents.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { AccountingFoundationService } from './foundation.service';
import { ReportDoc, drawReport, fileName, renderPdf, renderXlsx, signoffLines, stampFooters, Frame } from './report-doc';
import { ReportParams, ReportsService } from './reports.service';

export const PACK_SECTIONS: { key: string; label: string; reports: string[] }[] = [
  { key: 'cover', label: 'Cover & contents', reports: [] }, { key: 'key_figures', label: 'Key figures', reports: ['key_figures'] }, { key: 'income_statement', label: 'Income Statement', reports: ['income_statement'] },
  { key: 'balance_sheet', label: 'Balance Sheet', reports: ['balance_sheet'] }, { key: 'cash_flow', label: 'Cash Flow', reports: ['cash_flow'] }, { key: 'equity', label: 'Changes in Equity', reports: ['equity'] },
  { key: 'trial_balance', label: 'Trial Balance', reports: ['trial_balance'] }, { key: 'fixed_assets', label: 'Fixed Asset Register', reports: ['fixed_assets'] }, { key: 'inventory', label: 'Plots & Inventory', reports: ['inventory'] },
  { key: 'receivables_aging', label: 'Receivables Aging', reports: ['receivables_aging'] }, { key: 'payables_aging', label: 'Payables Aging', reports: ['payables_aging'] }, { key: 'bank_balances', label: 'Cash & Bank Balances', reports: ['bank_balances'] },
  { key: 'bank_reconciliation', label: 'Bank Reconciliations', reports: ['bank_reconciliation'] }, { key: 'expense_report', label: 'Expense Report', reports: ['expense_report'] }, { key: 'tax', label: 'Tax schedules', reports: ['wht_schedule', 'vat_schedule'] },
  { key: 'general_ledger', label: 'General Ledger (all accounts, large)', reports: ['general_ledger'] },
];
const DEFAULT_ON = PACK_SECTIONS.filter((s) => s.key !== 'general_ledger').map((s) => s.key);

export interface PackInput { period: { kind: 'month' | 'quarter' | 'ytd' | 'custom'; month?: string; quarter?: string; from?: string; to?: string }; compare?: 'none' | 'previous' | 'last_year'; estate_id?: string; include?: string[]; comments?: string; format?: 'pdf' | 'xlsx' | 'both' }

/** The management pack (specification section 21): the selected reports in one PDF, one Excel workbook, or both in a ZIP, with accuracy checks and a saved, versioned copy. */
@Injectable()
export class PackService implements OnModuleInit {
  constructor(private db: DbService, private reports: ReportsService, private foundation: AccountingFoundationService, private files: FilesService, private policy: PolicyService, private audit: AuditService, private documents: DocumentsService, private notifications: NotificationsService) {}

  onModuleInit() { this.files.registerOwner('accounting_pack', async (u) => this.policy.can(u, 'accounting', 'view')); }

  /** Month, quarter (2026-Q3 follows the company's financial year), year to date or custom dates, resolved to from and to. */
  async resolvePeriod(p: PackInput['period']): Promise<{ from: string; to: string; label: string }> {
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (p.kind === 'custom') { if (!p.from || !p.to || !iso.test(p.from) || !iso.test(p.to) || p.to < p.from) throw new BadRequestException('Choose a start and an end date'); return { from: p.from, to: p.to, label: `${p.from} to ${p.to}` }; }
    if (p.kind === 'month') {
      const m = p.month ?? today().slice(0, 7); if (!/^\d{4}-\d{2}$/.test(m)) throw new BadRequestException('Choose a month');
      const to = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
      return { from: m + '-01', to, label: m };
    }
    const fy = await this.foundation.fyOf(p.to ?? today());
    if (p.kind === 'ytd') { const to = fy.to < today() ? fy.to : today(); return { from: fy.from, to, label: `${fy.label} to date` }; }
    const q = /^(\d{4})-Q([1-4])$/.exec(p.quarter ?? ''); if (!q) throw new BadRequestException('Choose a quarter like 2027-Q2');
    const start = new Date(Date.UTC(Number(q[1]) - 1, (await this.foundation.fyStartMonth()) - 1 + (Number(q[2]) - 1) * 3, 1)); const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 0));
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), label: `${fy.label.replace('FY', 'FY ')} Q${q[2]}` };
  }

  /** Starts a pack and returns at once: it is built in the background, saved to Documents, and the person is told when it is ready. */
  async build(input: PackInput, user: AuthUser) {
    const per = await this.resolvePeriod(input.period); const format = input.format ?? 'both';
    const version = ((await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM report_packs WHERE from_date = $1 AND to_date = $2`, [per.from, per.to]))!.n) + 1;
    const name = `Triconna_ManagementPack_${per.label.replace(/[^0-9A-Za-z-]+/g, '-')}`;
    const row = await this.db.one<any>(`INSERT INTO report_packs (company_id, version, name, period_label, from_date, to_date, params, checks, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'[]','building',$8) RETURNING id`,
      [this.db.companyId, version, name, per.label, per.from, per.to, JSON.stringify({ ...input, format, resolved: per }), user.id]);
    const companyId = this.db.companyId;
    // the request's own transaction commits first; the build then runs on its own
    setTimeout(() => { void this.run(companyId, row.id, input, per, version, name, format, user); }, 150);
    await this.audit.record({ action: 'pack.requested', entity: 'report_pack', entityId: row.id, meta: { period: per.label, version, by: user.id } });
    return this.get(row.id);
  }

  private async run(companyId: string, id: string, input: PackInput, per: { from: string; to: string; label: string }, version: number, name: string, format: string, user: AuthUser) {
    try {
      await this.db.runInTenant(companyId, user.id, async () => {
        for (let i = 0; i < 40 && !(await this.db.one(`SELECT 1 FROM report_packs WHERE id = $1`, [id])); i++) await new Promise((r) => setTimeout(r, 100));
        const include = new Set(input.include?.length ? input.include : DEFAULT_ON);
        const base: ReportParams = { from: per.from, to: per.to, as_at: per.to, compare: input.compare ?? 'last_year', estate_id: input.estate_id };
        const docs: ReportDoc[] = []; const checks: { label: string; ok: boolean; detail: string }[] = [];
        for (const s of PACK_SECTIONS) {
          if (!include.has(s.key) || s.key === 'cover') continue;
          if (s.key === 'bank_reconciliation') { for (const b of await this.db.rows<any>(`SELECT code FROM accounts WHERE active AND sub_type = 'bank' ORDER BY code`)) docs.push(await this.reports.build('bank_reconciliation', { ...base, bank_code: b.code })); continue; }
          for (const key of s.reports) docs.push(await this.reports.build(key, base));
        }
        for (const d of docs) for (const c of d.checks ?? []) checks.push({ ...c, label: `${d.title}: ${c.label}` });
        const company = (await this.db.one<any>(`SELECT name FROM companies WHERE id = $1`, [companyId]))!.name;
        const frame: Frame = { company, generatedBy: user.fullName ?? 'TriOp', generatedAt: new Date() };
        const out: { pdf?: Buffer; xlsx?: Buffer; zip?: Buffer } = {};
        if (format !== 'xlsx') out.pdf = await this.pdf(docs, frame, per, input.comments, checks, include);
        if (format !== 'pdf') out.xlsx = await this.xlsx(docs, frame, per, input.comments, checks);
        if (format === 'both') out.zip = await this.zip([[`${name}.pdf`, out.pdf!], [`${name}.xlsx`, out.xlsx!]]);
        const stamp = `v${version}`;
        const save = async (buf: Buffer | undefined, ext: string, col: string) => {
          if (!buf) return;
          const up = await this.files.upload(user, { originalname: `${name}_${stamp}.${ext}`, buffer: buf, size: buf.length }, 'management_pack');
          await this.files.attach(up.ref, 'accounting_pack', id, user);
          await this.db.query(`UPDATE report_packs SET ${col} = $2 WHERE id = $1`, [id, up.id]);
        };
        await save(out.pdf, 'pdf', 'pdf_file_id'); await save(out.xlsx, 'xlsx', 'xlsx_file_id'); await save(out.zip, 'zip', 'zip_file_id');
        // a copy in Documents, restricted to the person who asked for it, with the version number in its title
        let libId: string | null = null;
        const main = out.pdf ?? out.xlsx ?? out.zip!; const ext = out.pdf ? 'pdf' : out.xlsx ? 'xlsx' : 'zip';
        try {
          const copy = await this.files.upload(user, { originalname: `${name}_${stamp}.${ext}`, buffer: main, size: main.length }, 'library');
          const doc: any = await this.documents.create({ title: `Management Accounts ${per.label} (${stamp})`, description: `Management pack for ${per.from} to ${per.to}`, category: 'Management accounts', access: 'restricted', file_ref: copy.ref, department_ids: [], user_ids: [user.id] } as any, user);
          libId = doc?.id ?? null;
        } catch { libId = null; }
        await this.db.query(`UPDATE report_packs SET status = 'ready', checks = $2, library_doc_id = $3 WHERE id = $1`, [id, JSON.stringify(checks), libId]);
        await this.audit.record({ action: 'pack.generated', entity: 'report_pack', entityId: id, meta: { period: per.label, version, reports: docs.length, failed_checks: checks.filter((c) => !c.ok).length, by: user.id } });
        await this.notifications.notify([user.id], { type: 'pack.ready', title: `Management pack ${per.label} (${stamp}) is ready`, body: checks.some((c) => !c.ok) ? `${checks.filter((c) => !c.ok).length} accuracy check(s) did not pass.` : 'All accuracy checks passed.', link: { pack_id: id } });
      });
    } catch (e: any) {
      await this.db.runInTenant(companyId, user.id, async () => {
        await this.db.query(`UPDATE report_packs SET status = 'failed', error = $2 WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 500)]);
        await this.notifications.notify([user.id], { type: 'pack.failed', title: `Management pack ${per.label} could not be built`, body: String(e?.message ?? e).slice(0, 200), link: { pack_id: id } });
      }).catch(() => undefined);
    }
  }

  private async pdf(docs: ReportDoc[], frame: Frame, per: { from: string; to: string; label: string }, comments: string | undefined, checks: any[], include: Set<string>): Promise<Buffer> {
    const make = async (pages: number[]) => {
      const pdf = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true }); const chunks: Buffer[] = []; pdf.on('data', (d: Buffer) => chunks.push(d)); const done = new Promise<Buffer>((r) => pdf.on('end', () => r(Buffer.concat(chunks))));
      const w = pdf.page.width - 80;
      if (include.has('cover')) {
        pdf.font('Times-Bold').fontSize(22).fillColor('#111111').text(frame.company.toUpperCase(), 40, 250, { width: w, align: 'center' });
        pdf.font('Times-Bold').fontSize(18).fillColor('#5B2A5E').text('Management Accounts', 40, pdf.y + 12, { width: w, align: 'center' });
        pdf.font('Times-Roman').fontSize(13).fillColor('#111111').text(per.label.includes(' to ') ? `${per.from} to ${per.to}` : `Period: ${per.label}  (${per.from} to ${per.to})`, 40, pdf.y + 12, { width: w, align: 'center' });
        pdf.fontSize(10).fillColor('#555555').text(`Generated ${frame.generatedAt.toISOString().slice(0, 10)} · Prepared by ${frame.generatedBy}`, 40, pdf.y + 10, { width: w, align: 'center' });
        pdf.addPage(); pdf.font('Times-Bold').fontSize(14).fillColor('#5B2A5E').text('Contents', 40, 50);
        pdf.font('Times-Roman').fontSize(10).fillColor('#111111'); docs.forEach((d, i) => { pdf.text(`${d.title}${d.period.startsWith('Bank') ? '' : ''}`, 50, pdf.y + 4, { continued: true, width: w - 60 }); pdf.text(`   ${pages[i] ?? ''}`, { align: 'right' }); });
        if (comments?.trim()) { pdf.moveDown(1.5); pdf.font('Times-Bold').fontSize(12).fillColor('#111111').text('Comments for management', 40, pdf.y); pdf.font('Times-Roman').fontSize(10).text(comments.trim().slice(0, 3000), 40, pdf.y + 4, { width: w }); }
        const bad = checks.filter((c) => !c.ok); pdf.moveDown(1.2); pdf.font('Times-Bold').fontSize(11).text('Accuracy checks', 40, pdf.y);
        pdf.font('Times-Roman').fontSize(9.5).fillColor(bad.length ? '#B00020' : '#111111').text(bad.length ? `${bad.length} check${bad.length === 1 ? '' : 's'} did not pass. The pack is still produced; please review:` : 'All checks passed: the trial balance and balance sheet balance, and the agings agree with their control accounts.', 40, pdf.y + 3, { width: w });
        for (const c of bad) pdf.text(`- ${c.label}: ${c.detail}`, 50, pdf.y + 1, { width: w - 10 });
        pdf.fillColor('#111111');
      }
      const starts: number[] = []; let first = !include.has('cover');
      for (const d of docs) { starts.push((pdf as any).bufferedPageRange().count + (first ? 1 : 1)); drawReport(pdf, d, frame, first); first = false; }
      pdf.addPage(); pdf.font('Times-Bold').fontSize(14).fillColor('#5B2A5E').text('Sign-off', 40, 60); signoffLines(pdf, 40, w);
      stampFooters(pdf, frame); pdf.end(); return { buf: await done, starts };
    };
    const first = await make([]); const second = await make(first.starts);
    return second.buf;
  }

  private async xlsx(docs: ReportDoc[], frame: Frame, per: { from: string; to: string; label: string }, comments: string | undefined, checks: any[]): Promise<Buffer> {
    return renderXlsx(docs, frame, (wb: ExcelJS.Workbook) => {
      const ws = wb.addWorksheet('Cover'); ws.addRow([frame.company.toUpperCase()]).font = { bold: true, size: 14 }; ws.addRow(['Management Accounts']).font = { bold: true, size: 12, color: { argb: 'FF5B2A5E' } };
      ws.addRow([`Period: ${per.label} (${per.from} to ${per.to})`]); ws.addRow([`Generated ${frame.generatedAt.toISOString().slice(0, 10)} · Prepared by ${frame.generatedBy}`]); ws.addRow([]);
      if (comments?.trim()) { ws.addRow(['Comments for management']).font = { bold: true }; ws.addRow([comments.trim()]); ws.addRow([]); }
      ws.addRow(['Accuracy checks']).font = { bold: true }; for (const c of checks) ws.addRow([`${c.ok ? 'OK' : 'CHECK'}: ${c.label}. ${c.detail}`]); ws.addRow([]);
      ws.addRow(['Contents']).font = { bold: true }; for (const d of docs) ws.addRow([d.title]); ws.getColumn(1).width = 110;
    });
  }

  private zip(entries: [string, Buffer][]): Promise<Buffer> {
    return new Promise((resolve, reject) => { const a = archiver('zip', { zlib: { level: 6 } }); const chunks: Buffer[] = []; a.on('data', (d: Buffer) => chunks.push(d)); a.on('end', () => resolve(Buffer.concat(chunks))); a.on('error', reject); for (const [n, b] of entries) a.append(b, { name: n }); void a.finalize(); });
  }

  async list() {
    return (await this.db.rows<any>(`SELECT p.*, u.full_name AS created_by_name FROM report_packs p LEFT JOIN users u ON u.id = p.created_by ORDER BY p.created_at DESC LIMIT 100`)).map((p) => this.shape(p));
  }
  async get(id: string) { const p = await this.db.one<any>(`SELECT p.*, u.full_name AS created_by_name FROM report_packs p LEFT JOIN users u ON u.id = p.created_by WHERE p.id = $1`, [id]); if (!p) throw new NotFoundException('Pack not found'); return this.shape(p); }
  private shape(p: any) {
    const link = (id: string | null) => (id ? `/files/${id}/download` : null);
    return { id: p.id, status: p.status, error: p.error, library_doc_id: p.library_doc_id, version: p.version, name: p.name, period: p.period_label, from: String(p.from_date).slice(0, 10), to: String(p.to_date).slice(0, 10), created_at: p.created_at, created_by_name: p.created_by_name, checks: p.checks, failed_checks: (p.checks as any[]).filter((c) => !c.ok).length, pdf_url: link(p.pdf_file_id), xlsx_url: link(p.xlsx_file_id), zip_url: link(p.zip_file_id), file_name: `${p.name}_v${p.version}` };
  }
}
void fileName; void renderPdf;
