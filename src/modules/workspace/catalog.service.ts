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

  private static ESTATE = `SELECT e.id, e.code, e.name, e.location, e.status, e.tripay_estate_ref,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id) AS plots_total,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status = 'available') AS plots_available,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status = 'reserved') AS plots_reserved,
      (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.status IN ('allocated','paid','documented')) AS plots_sold,
      coalesce((SELECT json_agg(DISTINCT p.title_type) FROM plots p WHERE p.estate_id = e.id AND p.title_type IS NOT NULL), '[]'::json) AS title_types,
      coalesce((SELECT json_agg(json_build_object('size_sqm', x.size_sqm::float, 'price_kobo', x.price_kobo) ORDER BY x.size_sqm) FROM estate_prices x WHERE x.estate_id = e.id), '[]'::json) AS prices,
      coalesce((SELECT json_agg(json_build_object('plan_ref', pl.plan_ref, 'name', pl.name, 'months', pl.months, 'deposit_pct', pl.deposit_pct::float, 'uplift_pct', pl.uplift_pct::float) ORDER BY pl.months) FROM estate_plans pl WHERE pl.estate_id = e.id AND pl.active), '[]'::json) AS plans`;

  private shape(e: any) {
    const prices = e.prices as { size_sqm: number; price_kobo: number }[]; const plans = e.plans as { months: number }[];
    return { ...e, price_from_kobo: prices.length ? Math.min(...prices.map((p) => Number(p.price_kobo))) : null, instalments_available: plans.some((p) => p.months > 0) };
  }

  async estates(q: { status?: string }, limit: number, offset: number) {
    const rows = await this.db.rows(`${CatalogService.ESTATE} FROM estates e ${q.status ? 'WHERE e.status = $1' : ''} ORDER BY e.name LIMIT ${limit} OFFSET ${offset}`, q.status ? [q.status] : []);
    return rows.map((r: any) => this.shape(r));
  }

  async estate(id: string) {
    const r = await this.db.one(`${CatalogService.ESTATE} FROM estates e WHERE e.id = $1`, [id]);
    if (!r) throw new NotFoundException('Estate not found');
    return this.shape(r);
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
