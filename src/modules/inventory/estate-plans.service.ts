import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';

export interface PlanInput { plan_ref: string; name: string; months: number; deposit_pct: number; uplift_pct: number; active: boolean }

const num = (v: unknown, field: string, min: number, max: number): number => {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n) || n < min || n > max) throw new BadRequestException(`${field} must be a number from ${min} to ${max}`);
  return n;
};

/**
 * INV-05: payment-plan templates and the price list are owned by Tri-Pay and synced in as signed events.
 * Tri-OP keeps a read-only copy per estate. Every handler is idempotent (an upsert), so a retried event changes nothing.
 */
@Injectable()
export class EstatePlansService {
  constructor(private db: DbService, private audit: AuditService) {}

  /** Tri-Pay names an estate by its own reference; the estate code and Tri-OP id are accepted too. */
  async estateByRef(ref: unknown) {
    const r = String(ref ?? '').trim();
    if (!r) throw new BadRequestException('estate_ref is required');
    const e = await this.db.one(
      `SELECT * FROM estates WHERE tripay_estate_ref = $1 OR upper(code) = upper($1) OR id::text = $1 ORDER BY (tripay_estate_ref = $1) DESC NULLS LAST LIMIT 1`, [r]);
    if (!e) throw new NotFoundException(`Unknown estate_ref ${r}`);
    return e;
  }

  /** Entry point for the inbound Tri-Pay event types that belong to this area. */
  async applyEvent(type: string, d: any) {
    switch (type) {
      case 'plan.template.synced': return this.syncPlans(d);
      case 'plan.template.removed': return this.removePlan(d);
      case 'estate.prices.synced': return this.syncPrices(d);
      default: throw new BadRequestException(`Unsupported event type ${type}`);
    }
  }

  private parsePlan(p: any): PlanInput {
    if (!p?.plan_ref || !String(p.plan_ref).trim()) throw new BadRequestException('plan_ref is required');
    if (!p.name || !String(p.name).trim()) throw new BadRequestException('name is required');
    const months = num(p.months ?? 0, 'months', 0, 120);
    if (!Number.isInteger(months)) throw new BadRequestException('months must be a whole number');
    return {
      plan_ref: String(p.plan_ref).trim(), name: String(p.name).trim(), months,
      deposit_pct: months === 0 ? 0 : num(p.deposit_pct ?? 0, 'deposit_pct', 0, 100), uplift_pct: num(p.uplift_pct ?? 0, 'uplift_pct', 0, 1000), active: p.active !== false,
    };
  }

  /** `{ estate_ref, plans: [...] }` or one plan's fields beside `estate_ref`. With `replace_all`, plans not listed are switched off. */
  async syncPlans(d: any) {
    const estate = await this.estateByRef(d?.estate_ref);
    const list: any[] = Array.isArray(d?.plans) ? d.plans : [d];
    if (!list.length) throw new BadRequestException('No plans in the event');
    const plans = list.map((p) => this.parsePlan(p));
    if (new Set(plans.map((p) => p.plan_ref)).size !== plans.length) throw new BadRequestException('plan_ref appears twice in the event');
    let created = 0, updated = 0, pos = 0;
    for (const p of plans) {
      const before = await this.db.one(`SELECT * FROM estate_plans WHERE estate_id = $1 AND plan_ref = $2`, [estate.id, p.plan_ref]);
      await this.db.query(
        `INSERT INTO estate_plans (company_id, estate_id, plan_ref, name, months, deposit_pct, uplift_pct, active, position, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
         ON CONFLICT (estate_id, plan_ref) DO UPDATE SET name = EXCLUDED.name, months = EXCLUDED.months, deposit_pct = EXCLUDED.deposit_pct,
           uplift_pct = EXCLUDED.uplift_pct, active = EXCLUDED.active, synced_at = now()`,
        [this.db.companyId, estate.id, p.plan_ref, p.name, p.months, p.deposit_pct, p.uplift_pct, p.active, pos++]);
      if (before) updated++; else created++;
    }
    let deactivated = 0;
    if (d?.replace_all === true) {
      deactivated = (await this.db.query(`UPDATE estate_plans SET active = false, synced_at = now() WHERE estate_id = $1 AND active AND NOT (plan_ref = ANY($2::text[]))`, [estate.id, plans.map((p) => p.plan_ref)])).rowCount;
    }
    await this.db.query(`UPDATE estates SET plans_synced_at = now() WHERE id = $1`, [estate.id]);
    await this.audit.record({ action: 'estate.plans_synced', entity: 'estate', entityId: estate.id, meta: { source: 'tripay', created, updated, deactivated } });
    return { estate_id: estate.id, created, updated, deactivated };
  }

  async removePlan(d: any) {
    const estate = await this.estateByRef(d?.estate_ref);
    if (!d?.plan_ref) throw new BadRequestException('plan_ref is required');
    const n = (await this.db.query(`UPDATE estate_plans SET active = false, synced_at = now() WHERE estate_id = $1 AND plan_ref = $2 AND active`, [estate.id, String(d.plan_ref)])).rowCount;
    await this.db.query(`UPDATE estates SET plans_synced_at = now() WHERE id = $1`, [estate.id]);
    if (n) await this.audit.record({ action: 'estate.plan_removed', entity: 'estate', entityId: estate.id, meta: { source: 'tripay', plan_ref: d.plan_ref } });
    return { estate_id: estate.id, deactivated: n };
  }

  /**
   * `{ estate_ref, prices: [{ size_sqm, price_kobo }] }`. Plots that are still for sale (available, reserved or withheld) follow the new price;
   * plots in a sale keep theirs, and so does every sale (it holds its own copy of the price).
   */
  async syncPrices(d: any) {
    const estate = await this.estateByRef(d?.estate_ref);
    if (!Array.isArray(d?.prices) || !d.prices.length) throw new BadRequestException('prices must list at least one size');
    const prices = d.prices.map((p: any) => ({ size_sqm: num(p?.size_sqm, 'size_sqm', 0.01, 1e9), price_kobo: num(p?.price_kobo, 'price_kobo', 0, 1e15) }));
    if (prices.some((p: any) => !Number.isInteger(p.price_kobo))) throw new BadRequestException('price_kobo must be a whole number of kobo');
    if (new Set(prices.map((p: any) => p.size_sqm)).size !== prices.length) throw new BadRequestException('A size appears twice in the event');
    let plotsUpdated = 0, changed = 0;
    for (const p of prices) {
      const before = await this.db.one(`SELECT price_kobo FROM estate_prices WHERE estate_id = $1 AND size_sqm = $2`, [estate.id, p.size_sqm]);
      await this.db.query(
        `INSERT INTO estate_prices (company_id, estate_id, size_sqm, price_kobo, synced_at) VALUES ($1,$2,$3,$4, now())
         ON CONFLICT (estate_id, size_sqm) DO UPDATE SET price_kobo = EXCLUDED.price_kobo, synced_at = now()`,
        [this.db.companyId, estate.id, p.size_sqm, p.price_kobo]);
      if (!before || before.price_kobo !== p.price_kobo) changed++;
      plotsUpdated += (await this.db.query(
        `UPDATE plots SET price_kobo = $3 WHERE estate_id = $1 AND size_sqm = $2 AND status IN ('available','reserved','withheld') AND price_kobo <> $3`,
        [estate.id, p.size_sqm, p.price_kobo])).rowCount;
    }
    await this.db.query(`UPDATE estates SET prices_synced_at = now() WHERE id = $1`, [estate.id]);
    await this.audit.record({ action: 'estate.prices_synced', entity: 'estate', entityId: estate.id, meta: { source: 'tripay', sizes: prices.length, changed, plots_updated: plotsUpdated } });
    return { estate_id: estate.id, sizes: prices.length, changed, plots_updated: plotsUpdated };
  }

  private planRow = (r: any) => ({
    id: r.id, estate_id: r.estate_id, plan_ref: r.plan_ref, name: r.name, months: r.months, deposit_pct: Number(r.deposit_pct), uplift_pct: Number(r.uplift_pct), active: r.active, synced_at: r.synced_at,
  });

  /** The estate's plans and price list, as last synced from Tri-Pay. */
  async forEstate(estateId: string, opts: { all?: boolean } = {}) {
    const e = await this.db.one(`SELECT id, plans_synced_at, prices_synced_at FROM estates WHERE id = $1`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    const [plans, prices] = await Promise.all([
      this.db.rows(`SELECT * FROM estate_plans WHERE estate_id = $1 ${opts.all ? '' : 'AND active'} ORDER BY position, months, name`, [estateId]),
      this.db.rows(`SELECT * FROM estate_prices WHERE estate_id = $1 ORDER BY size_sqm`, [estateId]),
    ]);
    return {
      estate_id: estateId, plans: plans.map(this.planRow), prices: prices.map((p: any) => ({ size_sqm: Number(p.size_sqm), price_kobo: p.price_kobo, synced_at: p.synced_at })),
      plans_synced_at: e.plans_synced_at, prices_synced_at: e.prices_synced_at,
    };
  }

  /** Every estate's active plans and prices in one go (the screens load this once). */
  async all() {
    const [plans, prices, estates] = await Promise.all([
      this.db.rows(`SELECT * FROM estate_plans WHERE active ORDER BY estate_id, position, months, name`),
      this.db.rows(`SELECT * FROM estate_prices ORDER BY estate_id, size_sqm`),
      this.db.rows(`SELECT id, plans_synced_at, prices_synced_at FROM estates`),
    ]);
    return estates.map((e: any) => ({
      estate_id: e.id, plans_synced_at: e.plans_synced_at, prices_synced_at: e.prices_synced_at,
      plans: plans.filter((p: any) => p.estate_id === e.id).map(this.planRow),
      prices: prices.filter((p: any) => p.estate_id === e.id).map((p: any) => ({ size_sqm: Number(p.size_sqm), price_kobo: p.price_kobo })),
    }));
  }

  /**
   * The template a sale is made under. A plan reference is checked against the estate's active templates once the estate has any;
   * an estate that has not been synced yet accepts the reference as given (Tri-Pay then publishes the schedule itself).
   */
  async resolve(estateId: string, planRef: string | undefined) {
    if (!planRef) return null;
    const plan = await this.db.one(`SELECT * FROM estate_plans WHERE estate_id = $1 AND plan_ref = $2`, [estateId, planRef]);
    if (plan) {
      if (!plan.active) throw new BadRequestException(`The payment plan ${plan.name} is no longer offered for this estate`);
      return plan;
    }
    const any = await this.db.one(`SELECT 1 FROM estate_plans WHERE estate_id = $1 AND active LIMIT 1`, [estateId]);
    if (any) throw new BadRequestException('That payment plan is not one of this estate\'s plans');
    return null;
  }
}
