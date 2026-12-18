import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { LedgerService } from '../finance/ledger.service';
import { ReceivablesService } from './receivables.service';

const INVENTORY = '1200', DEV_WIP = '1210', LANDLORD = '2070';

/**
 * Plots and estate development (specification section 13). Spending on an estate still being developed is tagged to it and collected in 1210. When the phase is
 * ready, the cost is spread over the estate's plots and moves to 1200 Inventory; when a plot is sold its cost moves on to cost of sales.
 */
@Injectable()
export class InventoryCostService {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService, private recv: ReceivablesService) {}

  /** One row per plot with its cost and price, and totals per estate. */
  async plots(o: { estate_id?: string } = {}) {
    const rows = await this.db.rows<any>(
      `SELECT p.id, p.plot_number, p.size_sqm, p.status, p.price_kobo, p.cost_kobo, e.id AS estate_id, e.name AS estate, c.name AS client, s.sale_no, s.recognised_at, s.cost_posted_kobo
         FROM plots p JOIN estates e ON e.id = p.estate_id LEFT JOIN sales s ON s.plot_id = p.id AND s.status IN ('active','completed') LEFT JOIN clients c ON c.id = s.client_id
        WHERE ($1::uuid IS NULL OR p.estate_id = $1) ORDER BY e.name, p.plot_number`, [o.estate_id ?? null]);
    const data = rows.map((r) => ({ ...r, price_kobo: Number(r.price_kobo), cost_kobo: r.cost_kobo == null ? null : Number(r.cost_kobo), size_sqm: Number(r.size_sqm), sold: !!r.sale_no, cost_posted_kobo: Number(r.cost_posted_kobo ?? 0),
      held_cost_kobo: r.cost_kobo == null ? 0 : (r.sale_no && r.recognised_at ? Math.max(0, Number(r.cost_kobo) - Number(r.cost_posted_kobo ?? 0)) : Number(r.cost_kobo)) }));
    const by = new Map<string, any>();
    for (const r of data) { const e = by.get(r.estate_id) ?? { estate_id: r.estate_id, estate: r.estate, plots: 0, costed: 0, held_cost_kobo: 0, price_kobo: 0 }; e.plots++; if (r.cost_kobo != null) e.costed++; e.held_cost_kobo += r.held_cost_kobo; e.price_kobo += r.price_kobo; by.set(r.estate_id, e); }
    const bal = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = $1`, [INVENTORY]);
    const registerTotal = data.reduce((s, r) => s + r.held_cost_kobo, 0);
    return { data, by_estate: [...by.values()], control: { register_total_kobo: registerTotal, ledger_1200_kobo: Number(bal!.n), difference_kobo: registerTotal - Number(bal!.n), ok: registerTotal === Number(bal!.n) } };
  }

  /**
   * The estate inventory sheet: for each estate its plots (total, sold, left), the landlord's base price and the agent fee, the market price, the value of what has been sold
   * (realised), the cash received from outright and instalment buyers, the discount given, what instalment buyers still owe (receivable), the value of the unsold plots
   * (unrealised), what is still to be remitted to the landlords for the unsold plots, and what has been remitted (payments to 2070 tagged to the estate).
   */
  async estatePosition() {
    const rows = await this.db.rows<any>(
      `SELECT e.id AS estate_id, e.name, e.code, e.location, e.status AS estate_status, e.base_price_kobo, e.agent_fee_kobo, e.landlord_name,
              count(p.id)::int AS total_plots, count(s.id)::int AS sold,
              coalesce(sum(CASE WHEN s.id IS NULL THEN p.price_kobo END), 0)::bigint AS unrealised_kobo,
              coalesce(round(avg(p.price_kobo)), 0)::bigint AS market_price_kobo,
              coalesce(sum(s.price_kobo), 0)::bigint AS realised_kobo,
              coalesce(sum(CASE WHEN coalesce(s.plan_months, 0) = 0 THEN s.paid_kobo END), 0)::bigint AS outright_kobo,
              coalesce(sum(CASE WHEN coalesce(s.plan_months, 0) > 0 THEN s.paid_kobo END), 0)::bigint AS instalment_kobo,
              coalesce(sum(CASE WHEN s.list_price_kobo > s.price_kobo THEN s.list_price_kobo - s.price_kobo END), 0)::bigint AS discount_kobo,
              coalesce(sum(CASE WHEN s.status = 'active' AND coalesce(s.plan_months, 0) > 0 THEN greatest(s.price_kobo - s.paid_kobo, 0) END), 0)::bigint AS receivable_kobo
         FROM estates e LEFT JOIN plots p ON p.estate_id = e.id LEFT JOIN sales s ON s.plot_id = p.id AND s.status IN ('active', 'completed')
        GROUP BY e.id ORDER BY e.name`);
    const remit = new Map((await this.db.rows<any>(
      `SELECT l.estate_id, coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = $1 AND l.estate_id IS NOT NULL GROUP BY l.estate_id`, [LANDLORD]))
      .map((r) => [r.estate_id, Number(r.n)]));
    const data = rows.map((r) => {
      const total = r.total_plots, sold = r.sold, left = total - sold, base = r.base_price_kobo == null ? null : Number(r.base_price_kobo), fee = r.agent_fee_kobo == null ? null : Number(r.agent_fee_kobo);
      return {
        estate_id: r.estate_id, name: r.name, code: r.code, location: r.location, landlord_name: r.landlord_name,
        status: r.estate_status === 'closed' ? 'closed' : total > 0 && left === 0 ? 'sold_out' : 'selling',
        total_plots: total, plots_sold: sold, plots_remaining: left, pct_sold: total ? sold / total : 0,
        base_price_kobo: base, agent_fee_kobo: fee, total_price_kobo: base == null && fee == null ? null : (base ?? 0) + (fee ?? 0), market_price_kobo: Number(r.market_price_kobo),
        realised_kobo: Number(r.realised_kobo), outright_kobo: Number(r.outright_kobo), instalment_kobo: Number(r.instalment_kobo), discount_kobo: Number(r.discount_kobo),
        unrealised_kobo: Number(r.unrealised_kobo), receivable_kobo: Number(r.receivable_kobo),
        payable_to_landlords_kobo: base == null ? 0 : base * left, remitted_kobo: remit.get(r.estate_id) ?? 0, terms_missing: base == null,
        check: sold + left === total,
      };
    });
    const sum = (k: string) => data.reduce((t, r: any) => t + (r[k] ?? 0), 0);
    const totals = { estates: data.length, selling: data.filter((r) => r.status === 'selling').length, sold_out: data.filter((r) => r.status === 'sold_out').length, total_plots: sum('total_plots'), plots_sold: sum('plots_sold'), plots_remaining: sum('plots_remaining'),
      pct_sold: sum('total_plots') ? sum('plots_sold') / sum('total_plots') : 0, realised_kobo: sum('realised_kobo'), outright_kobo: sum('outright_kobo'), instalment_kobo: sum('instalment_kobo'), discount_kobo: sum('discount_kobo'),
      unrealised_kobo: sum('unrealised_kobo'), receivable_kobo: sum('receivable_kobo'), payable_to_landlords_kobo: sum('payable_to_landlords_kobo'), remitted_kobo: sum('remitted_kobo') };
    return { data, totals };
  }

  /** The landlord's base price per plot, the agent fee on top and the landlord's name, kept on the estate. */
  async setEstateTerms(estateId: string, t: { base_price_kobo?: number | null; agent_fee_kobo?: number | null; landlord_name?: string | null }) {
    const before = await this.db.one<any>(`SELECT id, name, base_price_kobo, agent_fee_kobo, landlord_name FROM estates WHERE id = $1 FOR UPDATE`, [estateId]);
    if (!before) throw new NotFoundException('Estate not found');
    const next = { base_price_kobo: t.base_price_kobo === undefined ? before.base_price_kobo : t.base_price_kobo, agent_fee_kobo: t.agent_fee_kobo === undefined ? before.agent_fee_kobo : t.agent_fee_kobo, landlord_name: t.landlord_name === undefined ? before.landlord_name : (t.landlord_name?.trim() || null) };
    await this.db.query(`UPDATE estates SET base_price_kobo = $2, agent_fee_kobo = $3, landlord_name = $4 WHERE id = $1`, [estateId, next.base_price_kobo, next.agent_fee_kobo, next.landlord_name]);
    await this.audit.record({ action: 'estate.terms_changed', entity: 'estate', entityId: estateId, before: { base_price_kobo: before.base_price_kobo, agent_fee_kobo: before.agent_fee_kobo, landlord_name: before.landlord_name }, after: next });
    return { estate_id: estateId, ...next };
  }

  /** Spending collected in 1210 for each estate, what is still to be spread, and how many plots are waiting for a cost. */
  async development() {
    const rows = await this.db.rows<any>(
      `SELECT e.id AS estate_id, e.name AS estate, e.code, coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint AS balance_kobo, coalesce(sum(l.debit_kobo), 0)::bigint AS spent_kobo,
              (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id) AS plots, (SELECT count(*)::int FROM plots p WHERE p.estate_id = e.id AND p.cost_kobo IS NULL) AS uncosted,
              (SELECT coalesce(sum(a.total_kobo),0)::bigint FROM estate_cost_allocations a WHERE a.estate_id = e.id) AS allocated_kobo
         FROM estates e LEFT JOIN journal_lines l ON l.estate_id = e.id AND l.account_id = (SELECT id FROM accounts WHERE code = $1) GROUP BY e.id ORDER BY e.name`, [DEV_WIP]);
    const untagged = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = $1 AND l.estate_id IS NULL`, [DEV_WIP]);
    const total = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = $1`, [DEV_WIP]);
    return { data: rows.map((r) => ({ ...r, balance_kobo: Number(r.balance_kobo), spent_kobo: Number(r.spent_kobo), allocated_kobo: Number(r.allocated_kobo) })).filter((r) => r.balance_kobo !== 0 || r.spent_kobo !== 0 || r.allocated_kobo !== 0),
      untagged_kobo: Number(untagged!.n), ledger_1210_kobo: Number(total!.n) };
  }

  /**
   * Spreads an estate's development cost over its plots that have no cost yet: equally, or by size. The last plot takes any rounding. One journal moves the
   * total from 1210 to 1200. A plot that was already sold gets its cost of sale posted now.
   */
  async allocate(estateId: string, o: { method: 'equal' | 'size'; note?: string }, userId: string) {
    const e = await this.db.one<any>(`SELECT id, name FROM estates WHERE id = $1`, [estateId]);
    if (!e) throw new NotFoundException('Estate not found');
    const dev = (await this.development()).data.find((r) => r.estate_id === estateId);
    const total = dev?.balance_kobo ?? 0;
    if (total <= 0) throw new ConflictException(`There is no development cost waiting on ${e.name}. Tag the estate's spending to 1210 first.`);
    const plots = await this.db.rows<any>(`SELECT id, plot_number, size_sqm FROM plots WHERE estate_id = $1 AND cost_kobo IS NULL ORDER BY plot_number FOR UPDATE`, [estateId]);
    if (!plots.length) throw new ConflictException(`Every plot on ${e.name} already has a cost`);
    let shares: number[];
    if (o.method === 'size') {
      const sizes = plots.map((p) => Number(p.size_sqm)); const sum = sizes.reduce((a, b) => a + b, 0);
      if (!(sum > 0)) throw new UnprocessableEntityException('The plots have no sizes, so the cost cannot be spread by size');
      shares = sizes.map((z) => Math.floor(total * z / sum));
    } else shares = plots.map(() => Math.floor(total / plots.length));
    shares[shares.length - 1] += total - shares.reduce((a, b) => a + b, 0);
    const alloc = await this.db.one<any>(`INSERT INTO estate_cost_allocations (company_id, estate_id, method, total_kobo, plots_count, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [this.db.companyId, estateId, o.method, total, plots.length, o.note ?? null, userId]);
    await this.ledger.post({ memo: `Allocate ${e.name} development cost to ${plots.length} plots`, sourceType: 'estate_cost_allocation', sourceId: alloc.id,
      lines: [{ account_code: INVENTORY, debit_kobo: total, memo: e.name, estate_id: estateId }, { account_code: DEV_WIP, credit_kobo: total, memo: e.name, estate_id: estateId }] });
    for (const [i, p] of plots.entries()) {
      await this.db.query(`UPDATE plots SET cost_kobo = $2 WHERE id = $1`, [p.id, shares[i]]);
      const sale = await this.db.one<any>(`SELECT id FROM sales WHERE plot_id = $1 AND status IN ('active','completed')`, [p.id]);
      if (sale) await this.recv.postSaleCostIfDue(sale.id);
    }
    await this.audit.record({ action: 'estate.cost_allocated', entity: 'estate', entityId: estateId, after: { total_kobo: total, plots: plots.length, method: o.method, per_plot_kobo: shares[0] }, meta: { by: userId } });
    return { allocation_id: alloc.id, estate: e.name, total_kobo: total, plots: plots.length, method: o.method, per_plot_kobo: shares[0], shares: plots.map((p, i) => ({ plot_number: p.plot_number, cost_kobo: shares[i] })) };
  }

  /** A plot's cost entered directly (plots brought in with opening balances). Nothing is posted: the amount is in 1200 through the opening balances. */
  async setCost(plotId: string, costKobo: number, userId: string) {
    const p = await this.db.one<any>(`SELECT id, plot_number, cost_kobo FROM plots WHERE id = $1 FOR UPDATE`, [plotId]);
    if (!p) throw new NotFoundException('Plot not found');
    if (p.cost_kobo != null) throw new ConflictException('This plot already has a cost');
    await this.db.query(`UPDATE plots SET cost_kobo = $2 WHERE id = $1`, [plotId, costKobo]);
    await this.audit.record({ action: 'plot.cost_set', entity: 'plot', entityId: plotId, after: { cost_kobo: costKobo }, meta: { by: userId, posted: false } });
    return { id: plotId, cost_kobo: costKobo };
  }
}
