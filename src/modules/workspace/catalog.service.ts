import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { sizeClass, standardBand } from '../inventory/plot-size';

/**
 * How estates and plots are described to other systems (the website, Tri-Pay): the same facts the dashboard shows. One place builds
 * them so every endpoint (estates, plots, inspection codes, purchases) says the same thing.
 */
@Injectable()
export class CatalogService {
  constructor(private db: DbService) {}

  async band() { return standardBand((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings); }

  private static ESTATE = `SELECT e.id, e.code, e.name, e.location, e.status, e.tripay_estate_ref, e.description, e.promo, e.inspection_schedule, e.title_type, e.initial_deposit_kobo, e.initial_deposit_pct::float AS initial_deposit_pct, e.website_visible, e.gallery, e.layout_file_id,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id) AS plots_total,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status = 'available') AS plots_available,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status = 'reserved') AS plots_reserved,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status IN ('allocated','paid','documented')) AS plots_sold,
      coalesce((SELECT json_agg(DISTINCT p.title_type) FROM plots p WHERE p.estate_id = e.id AND p.title_type IS NOT NULL), '[]'::json) AS title_types,
      coalesce((SELECT json_agg(json_build_object('size_sqm', x.size_sqm::float, 'price_kobo', x.price_kobo) ORDER BY x.size_sqm) FROM estate_prices x WHERE x.estate_id = e.id), '[]'::json) AS prices,
      coalesce((SELECT json_agg(json_build_object('plan_ref', pl.plan_ref, 'name', pl.name, 'months', pl.months, 'deposit_pct', pl.deposit_pct::float, 'uplift_pct', pl.uplift_pct::float) ORDER BY pl.months) FROM estate_plans pl WHERE pl.estate_id = e.id AND pl.active), '[]'::json) AS plans`;

  private shape(e: any) {
    const prices = e.prices as { size_sqm: number; price_kobo: number }[]; const plans = e.plans as { months: number }[];
    const { gallery, layout_file_id, ...rest } = e;
    return { ...rest, title_type: rest.title_type ?? ((rest.title_types as string[])[0] ?? null), images: (gallery ?? []).map((g: any) => ({ id: g.file_id, url: `/api/v1/files/${g.file_id}`, caption: g.caption ?? null })), plot_map_available: !!layout_file_id, price_from_kobo: prices.length ? Math.min(...prices.map((p) => Number(p.price_kobo))) : null, instalments_available: plans.some((p) => p.months > 0) };
  }

  async estates(q: { status?: string; visible?: string }, limit: number, offset: number) {
    const w: string[] = ['TRUE']; const p: any[] = [];
    if (q.status) { p.push(q.status); w.push(`e.status = $${p.length}`); }
    if (q.visible === 'true') w.push('e.website_visible');
    const rows = await this.db.rows(`${CatalogService.ESTATE} FROM estates e WHERE ${w.join(' AND ')} ORDER BY e.name LIMIT ${limit} OFFSET ${offset}`, p);
    return rows.map((r: any) => this.shape(r));
  }

  async estate(id: string) {
    const r = await this.db.one(`${CatalogService.ESTATE} FROM estates e WHERE e.id = $1`, [id]);
    if (!r) throw new NotFoundException('Estate not found');
    return this.shape(r);
  }

  /** The survey plan as the website draws it: the picture, and each plot's marker with its status and size class. */
  async layout(estateId: string) {
    const e: any = await this.db.one(`SELECT id, layout_file_id, layout_name FROM estates WHERE id = $1`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    const band = await this.band();
    const markers = await this.db.rows(`SELECT p.id AS plot_id, p.plot_number, b.name AS block, p.size_sqm::float AS size_sqm, p.price_kobo, p.status, p.map_x AS x, p.map_y AS y FROM plots p LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE p.estate_id = $1 AND p.map_x IS NOT NULL AND p.map_y IS NOT NULL ORDER BY length(p.plot_number), p.plot_number`, [estateId]);
    return { estate_id: estateId, image: e.layout_file_id ? { id: e.layout_file_id, url: `/api/v1/files/${e.layout_file_id}`, name: e.layout_name } : null,
      markers: markers.map((m: any) => ({ ...m, x: Number(m.x), y: Number(m.y), size_class: sizeClass(m.size_sqm, band) })) };
  }

  /** Plots by id, as the website and Tri-Pay see them (status, size class, price). */
  async plotsByIds(ids: string[]) {
    if (!ids.length) return [];
    const band = await this.band();
    const rows = await this.db.rows(`SELECT p.id, p.plot_number, b.name AS block, p.size_sqm::float AS size_sqm, p.price_kobo, p.status, p.title_type, e.id AS estate_id, e.code AS estate_code, e.name AS estate_name
        FROM plots p JOIN estates e ON e.id = p.estate_id LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE p.id = ANY($1::uuid[]) ORDER BY e.name, length(p.plot_number), p.plot_number`, [ids]);
    return rows.map((r: any) => ({ ...r, size_class: sizeClass(r.size_sqm, band) }));
  }
}
