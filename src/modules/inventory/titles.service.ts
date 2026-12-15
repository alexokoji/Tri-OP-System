import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { pageOf, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { InventoryService, TITLE_DOCS } from './inventory.service';

export const DEFAULT_TITLE_TYPES = ['C of O', "Governor's Consent", 'Deed of Assignment', 'Survey plan only'];
export const TITLE_STATUS = ['pending', 'in_progress', 'issued'] as const;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD').nullable();
export const titleDocShape = z.object({
  status: z.enum(TITLE_STATUS).optional(), expected_date: date.optional(), issued_date: date.optional(),
  reference: z.string().max(120).nullable().optional(), notes: z.string().max(500).nullable().optional(),
});
export type TitleDocInput = z.infer<typeof titleDocShape>;

/** The third document is a C of O unless the plot's title type is a Governor's Consent. */
export const cofoLabel = (titleType: string | null | undefined) => (/consent/i.test(titleType ?? '') ? "Governor's Consent" : 'C of O');
const LABEL: Record<string, (t: string | null) => string> = { survey: () => 'Survey plan', deed: () => 'Deed of assignment', cofo: cofoLabel };

/**
 * INV-08: title documentation per plot. Fully paid plots carry three documents (survey plan, deed of assignment, C of O or Governor's Consent),
 * each with a status, an expected date and an issued date. When all three are issued the plot becomes Documented and the client is told.
 */
@Injectable()
export class TitlesService {
  constructor(private db: DbService, private audit: AuditService, private inventory: InventoryService) {}

  /** The documentation types an estate or plot can be set to (the Title document list). The company can add its own; these are the starting ones. */
  async types(): Promise<string[]> {
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const custom = co?.settings?.title_types;
    return Array.isArray(custom) && custom.length ? custom.map(String) : [...DEFAULT_TITLE_TYPES];
  }

  async setTypes(input: string[], by: string) {
    const clean: string[] = [];
    for (const t of input.map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean)) if (!clean.some((c) => c.toLowerCase() === t.toLowerCase())) clean.push(t);
    if (!clean.length) throw new BadRequestException('Keep at least one documentation type');
    const before = await this.types();
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ title_types: clean })]);
    await this.audit.record({ action: 'inventory.title_types_changed', entity: 'company', entityId: this.db.companyId, before: { types: before }, after: { types: clean }, meta: { by } });
    return clean;
  }

  private shape(rows: any[], titleType: string | null) {
    const docs: Record<string, any> = {};
    for (const k of TITLE_DOCS) {
      const r = rows.find((x) => x.doc_type === k);
      docs[k] = { label: LABEL[k](titleType), status: r?.status ?? 'pending', expected_date: r?.expected_date ?? null, issued_date: r?.issued_date ?? null, reference: r?.reference ?? null, notes: r?.notes ?? null };
    }
    return docs;
  }

  /** Plots that reached fully paid before title tracking existed get their three pending documents the first time they are looked at. */
  private async heal() {
    await this.db.query(
      `INSERT INTO plot_titles (company_id, plot_id, doc_type)
       SELECT p.company_id, p.id, d.doc FROM plots p CROSS JOIN (VALUES ('survey'), ('deed'), ('cofo')) AS d(doc)
        WHERE p.status IN ('fully_paid','documented') ON CONFLICT (plot_id, doc_type) DO NOTHING`);
  }

  /** The Title documents tab: every fully paid or documented plot with its three documents. */
  async list(q: Record<string, string>) {
    await this.heal();
    const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size || 200) });
    const w = [`p.status IN ('fully_paid','documented')`]; const p: any[] = [];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.estate_id) add('p.estate_id = ?', q.estate_id);
    if (q.plot_status) add('p.status = ?', q.plot_status);
    if (q.doc_status) {
      if (!(TITLE_STATUS as readonly string[]).includes(q.doc_status)) throw new BadRequestException('doc_status must be pending, in_progress or issued');
      add('EXISTS (SELECT 1 FROM plot_titles t WHERE t.plot_id = p.id AND t.status = ?)', q.doc_status);
    }
    if (q.q) { p.push(`%${q.q}%`); w.push(`(p.plot_number ILIKE $${p.length} OR e.name ILIKE $${p.length} OR c.name ILIKE $${p.length} OR s.sale_no ILIKE $${p.length})`); }
    const plots = await this.db.rows(
      `SELECT p.id, p.plot_number, p.title_type, p.status AS plot_status, p.estate_id, e.name AS estate_name, b.name AS block, s.id AS sale_id, s.sale_no, c.id AS client_id, c.name AS client_name
         FROM plots p JOIN estates e ON e.id = p.estate_id LEFT JOIN phases_blocks b ON b.id = p.block_id
         LEFT JOIN sales s ON s.plot_id = p.id AND s.status IN ('active','completed') LEFT JOIN clients c ON c.id = s.client_id
        WHERE ${w.join(' AND ')} ORDER BY e.name, length(p.plot_number), p.plot_number LIMIT ${limit} OFFSET ${offset}`, p);
    const titles = plots.length ? await this.db.rows(`SELECT * FROM plot_titles WHERE plot_id = ANY($1::uuid[])`, [plots.map((x: any) => x.id)]) : [];
    return plots.map((x: any) => ({ ...x, docs: this.shape(titles.filter((t: any) => t.plot_id === x.id), x.title_type) }));
  }

  /** One plot's documents (the plot drawer). Plots that have not reached fully paid have none yet. */
  async forPlot(plotId: string) {
    const plot = await this.db.one(`SELECT p.id, p.plot_number, p.status, p.title_type FROM plots p WHERE p.id = $1`, [plotId]);
    if (!plot) throw new NotFoundException('Plot not found');
    const tracked = ['fully_paid', 'documented'].includes(plot.status);
    if (tracked) await this.inventory.ensureTitleRows(plotId);
    const rows = tracked ? await this.db.rows(`SELECT * FROM plot_titles WHERE plot_id = $1`, [plotId]) : [];
    return { plot_id: plotId, plot_number: plot.plot_number, plot_status: plot.status, tracked, docs: tracked ? this.shape(rows, plot.title_type) : null };
  }

  /**
   * Sets any of the three documents. Issuing needs an issued date (today if none is given); an issued document keeps its date.
   * When the last one is issued on a fully paid plot, the plot moves to Documented, which tells the client ("document ready").
   */
  async update(plotId: string, input: Partial<Record<(typeof TITLE_DOCS)[number], TitleDocInput>>, actorId: string) {
    const plot = await this.db.one(`SELECT * FROM plots WHERE id = $1 FOR UPDATE`, [plotId]);
    if (!plot) throw new NotFoundException('Plot not found');
    if (!['fully_paid', 'documented'].includes(plot.status)) throw new ConflictException('Title documents are tracked once the plot is fully paid');
    await this.inventory.ensureTitleRows(plotId);
    const before = await this.db.rows(`SELECT * FROM plot_titles WHERE plot_id = $1`, [plotId]);
    for (const k of TITLE_DOCS) {
      const d = input[k]; if (!d) continue;
      const cur = before.find((r: any) => r.doc_type === k)!;
      const status = d.status ?? cur.status;
      if (plot.status === 'documented' && cur.status === 'issued' && status !== 'issued') throw new ConflictException(`This plot is Documented. The ${LABEL[k](plot.title_type)} cannot be reopened.`);
      const expected = d.expected_date !== undefined ? d.expected_date : cur.expected_date;
      let issued = d.issued_date !== undefined ? d.issued_date : cur.issued_date;
      if (status === 'issued') issued = issued ?? today();
      else issued = null;
      if (issued && issued > today()) throw new BadRequestException(`The ${LABEL[k](plot.title_type)} cannot be issued in the future`);
      await this.db.query(
        `UPDATE plot_titles SET status = $3, expected_date = $4, issued_date = $5, reference = $6, notes = $7, updated_by = $8, updated_at = now() WHERE plot_id = $1 AND doc_type = $2`,
        [plotId, k, status, expected, issued, d.reference !== undefined ? d.reference : cur.reference, d.notes !== undefined ? d.notes : cur.notes, actorId]);
      if (status !== cur.status || issued !== cur.issued_date) {
        await this.audit.record({ action: 'plot.title_updated', entity: 'plot', entityId: plotId, before: { doc: k, status: cur.status, issued_date: cur.issued_date }, after: { doc: k, status, issued_date: issued } });
      }
    }
    const rows = await this.db.rows(`SELECT * FROM plot_titles WHERE plot_id = $1`, [plotId]);
    const all = TITLE_DOCS.every((k) => rows.find((r: any) => r.doc_type === k)?.status === 'issued');
    let documented = plot.status === 'documented';
    if (all && plot.status === 'fully_paid') {
      await this.inventory.transition(plotId, 'documented', 'All title documents issued');
      documented = true;
    }
    return { plot_id: plotId, plot_status: documented ? 'documented' : plot.status, docs: this.shape(rows, plot.title_type) };
  }
}
