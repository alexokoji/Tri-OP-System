import { Injectable } from '@nestjs/common';
import { normalizePhone } from '../../common/util';
import { DbService } from '../../db/db.service';
import { FinanceService } from '../../modules/finance/finance.service';
import { LedgerService } from '../../modules/finance/ledger.service';
import { InventoryService } from '../../modules/inventory/inventory.service';
import { AuditService } from '../audit/audit.service';
import { NumberingService } from '../numbering.service';
import { OutboxService } from '../outbox/outbox.service';
import { eachRow, ImportHandler, newPlan } from './import.types';
import { dateOf, koboOf, pick, splitCell, truthy } from './tables';

const num = (t: string) => { const m = String(t ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/); return m ? Number(m[0]) : NaN; };
const norm = (s: string) => String(s ?? '').toLowerCase().replace(/\bestate\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const SOLD_STATES = ['allocated', 'fully_paid', 'documented'];
const DOCUMENTED = /documented|issued|received|collected|c\s*of\s*o|deed|governor|survey|ready|done|complete/i;
const SKIP_SHEET = /search|panel|lookup|summary|dashboard|instruction|readme/i;

function plotStatus(text: string): 'available' | 'reserved' | 'sold' | null {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return 'available';
  if (/^(available|avail|free|open|unsold|vacant)/.test(t)) return 'available';
  if (/^(reserved|hold|on hold)/.test(t)) return 'reserved';
  if (/^(sold|allocated|paid|fully paid|taken|bought)/.test(t)) return 'sold';
  return null;
}

function estateCode(name: string, taken: Set<string>): string {
  const words = name.replace(/\bestate\b/i, '').trim().split(/\s+/).filter(Boolean);
  let base = (words.length <= 1 ? (words[0] ?? 'EST').slice(0, 3) : words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('')).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (base.length < 2) base = (base + 'EST').slice(0, 3);
  let code = base; let n = 1;
  while (taken.has(code)) code = `${base}${++n}`;
  taken.add(code);
  return code;
}

/** "Outright", "3 months", "6 mo", "12 Months" → plan label; null when it cannot be understood. */
function planOf(text: string): { name: string; months: number } | null {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || /outright|full|one.?off|cash/.test(t)) return { name: 'Outright', months: 0 };
  const m = t.match(/(\d{1,2})/);
  return m && [3, 6, 12].includes(Number(m[1])) ? { name: `${m[1]} months`, months: Number(m[1]) } : null;
}

const slugSource = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'migrated';

/**
 * Section 8.3: the three spreadsheets that hold Triconna's records are moved in here. Each importer checks first (dry run, with a report), applies the
 * cleaning rules from the Brief, and can be run again safely. Clients are not messaged about milestones that happened before Tri-OP.
 */
@Injectable()
export class MigrationService {
  constructor(private db: DbService, private audit: AuditService, private inventory: InventoryService, private finance: FinanceService, private ledger: LedgerService, private outbox: OutboxService, private numbering: NumberingService) {}

  handlers(): Record<string, ImportHandler> {
    return {
      'migration.plots': this.plotsHandler(),
      'migration.sales': this.salesHandler(),
      'migration.realtors': this.realtorsHandler(),
    };
  }

  // ───────── 1. Land Allocation Database ─────────

  private plotsHandler(): ImportHandler {
    const db = this.db;
    return {
      kind: 'migration.plots', label: 'Land Allocation Database',
      about: 'Estates, plots, statuses, owners, price sold and documentation status. One tab per estate (or an Estate column). "20 & 25" in a plot cell becomes one plot per row; the search panel tab is skipped.',
      columns: ['estate', 'plot_number', 'size_sqm', 'status', 'owner', 'price_sold', 'documentation_status', 'price_list'], example: ['Achievers Estate', '20 & 25', '500', 'Sold', 'Adaeze Okafor', '4500000', 'Pending', '4500000'],
      plan: async (sheets, { user }) => {
        const plan = newPlan(); const seen = new Set<string>();
        const estatesNow = await db.rows<any>(`SELECT id, code, name FROM estates`);
        const taken = new Set<string>(estatesNow.map((e) => e.code)); const newEstates = new Map<string, string>(); const counts = { available: 0, reserved: 0, sold: 0 };
        for (const sh of sheets) {
          if (SKIP_SHEET.test(sh.name)) { plan.summary.skipped_sheets = [...(plan.summary.skipped_sheets ?? []), sh.name]; continue; }
          for (let i = 0; i < sh.rows.length; i++) {
            const r = sh.rows[i], n = sh.rowNos[i], s = sh.name;
            if (Object.values(r).some((v) => /^#(N\/A|REF!|VALUE!|NAME\?)/i.test(v))) { plan.warn(s, n, `row ${n}`, 'Row contains a broken lookup (#N/A) and was not migrated'); continue; }
            const estateName = pick(r, 'estate', 'estate_name', 'project') || (sheets.length > 1 || !/^sheet\d*$/i.test(sh.name) ? sh.name : '');
            const plotCell = pick(r, 'plot_number', 'plot_no', 'plot_nos', 'plot', 'plots', 'number', 'no');
            if (!estateName) { plan.err(s, n, `row ${n}`, 'Estate is missing (use an Estate column or one tab per estate)'); continue; }
            const plotNos = splitCell(plotCell);
            if (!plotNos.length) { plan.err(s, n, `${estateName}`, 'Plot number is missing'); continue; }
            const sizeCell = pick(r, 'size_sqm', 'size', 'sqm', 'plot_size', 'area'); const sizes = splitCell(sizeCell, false);
            const priceCell = pick(r, 'price_sold', 'sold_price', 'price_sold_', 'amount_sold'); const prices = splitCell(priceCell, false);
            const listCell = pick(r, 'price_list', 'list_price', 'price'); const lists = splitCell(listCell, false);
            const status = plotStatus(pick(r, 'status', 'plot_status'));
            if (!status) { plan.err(s, n, `${estateName} ${plotNos.join(' & ')}`, `Status "${pick(r, 'status', 'plot_status')}" is not Available, Reserved or Sold`); continue; }
            const owner = pick(r, 'owner', 'client', 'allocated_to', 'name', 'owner_name');
            const doc = pick(r, 'documentation_status', 'documentation', 'doc_status', 'documents');
            const eKey = norm(estateName);
            const known = estatesNow.find((e) => norm(e.name) === eKey || norm(e.code) === eKey);
            if (!known && !newEstates.has(eKey)) newEstates.set(eKey, estateName);
            for (const [k, no] of plotNos.entries()) {
              const label = `${known?.name ?? estateName} ${no}`;
              const pick1 = (arr: string[]) => (arr.length === plotNos.length ? arr[k] : arr.length === 1 ? arr[0] : arr.length ? null : '');
              const sizeT = pick1(sizes); const size = sizeT === null ? NaN : num(sizeT);
              if (!(size > 0)) { plan.err(s, n, label, sizeT === null ? 'The number of sizes does not match the number of plots in the cell' : `Size "${sizeT ?? ''}" is not a number above zero`); continue; }
              const pT = pick1(prices); let price: number | null = null;
              if (pT === null) { plan.err(s, n, label, 'The number of prices does not match the number of plots in the cell'); continue; }
              if (pT) { price = koboOf(pT); if (price === null) { plan.err(s, n, label, `Price sold "${pT}" is not an amount`); continue; } if (prices.length === 1 && plotNos.length > 1) price = Math.round(price / plotNos.length); }
              const lT = pick1(lists); const list = lT ? koboOf(lT) : null;
              if (lT && list === null) { plan.err(s, n, label, `List price "${lT}" is not an amount`); continue; }
              const key = `${eKey}|${no.toLowerCase()}`;
              if (seen.has(key)) { plan.err(s, n, label, 'This plot appears twice in the file'); continue; }
              seen.add(key);
              if (status === 'sold' && !owner) plan.warn(s, n, label, 'Sold plot without an owner; it will not match the payment tracker');
              const notes = [sizes.length === 1 && plotNos.length > 1 ? 'one size in the cell: used for each plot' : '', prices.length === 1 && plotNos.length > 1 && pT ? 'one price in the cell: shared equally' : ''].filter(Boolean).join('; ');
              counts[status]++;
              plan.ok(s, n, label, 'upsert', notes || undefined, async () => {
                let estate = await db.one<any>(`SELECT id FROM estates WHERE lower(name) = lower($1) OR lower(code) = lower($1)`, [estateName]);
                let created = 0;
                if (!estate) {
                  const codes = new Set((await db.rows<any>(`SELECT code FROM estates`)).map((e) => e.code));
                  estate = await db.one(`INSERT INTO estates (company_id, code, name) VALUES ($1,$2,$3) RETURNING id`, [db.companyId, estateCode(estateName, codes), estateName]);
                }
                let plot = await db.one<any>(`SELECT * FROM plots WHERE estate_id = $1 AND lower(plot_number) = lower($2) FOR UPDATE`, [estate.id, no]);
                if (!plot) {
                  plot = await db.one(`INSERT INTO plots (company_id, estate_id, plot_number, size_sqm, price_kobo) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [db.companyId, estate.id, no, size, list ?? price ?? 0]);
                  created = 1;
                } else if (plot.status === 'available') {
                  await db.query(`UPDATE plots SET size_sqm = $2, price_kobo = CASE WHEN $3::bigint IS NULL THEN price_kobo ELSE $3 END WHERE id = $1`, [plot.id, size, list]);
                }
                if (status === 'reserved' && plot.status === 'available') {
                  await db.query(`INSERT INTO reservations (company_id, plot_id, status, deposit_confirmed, expires_at, created_by) VALUES ($1,$2,'active', true, now() + interval '365 days', $3)`, [db.companyId, plot.id, db.userId || null]);
                  await this.suppressMilestones(null, plot.id);
                  await this.inventory.transition(plot.id, 'reserved', 'Migrated from the Land Allocation Database');
                } else if (status === 'sold' && ['available', 'reserved'].includes(plot.status) && !(await db.one(`SELECT 1 FROM sales WHERE plot_id = $1 AND status IN ('active','completed')`, [plot.id]))) {
                  if (plot.status === 'reserved') await db.query(`UPDATE reservations SET status = 'released' WHERE plot_id = $1 AND status = 'active'`, [plot.id]);
                  await this.inventory.transition(plot.id, 'allocated', 'Sold in the Land Allocation Database');
                }
                await db.query(
                  `INSERT INTO migration_plot_claims (company_id, plot_id, sheet_status, owner_name, price_sold_kobo, documentation_status) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (company_id, plot_id) DO UPDATE SET sheet_status = EXCLUDED.sheet_status, owner_name = EXCLUDED.owner_name, price_sold_kobo = EXCLUDED.price_sold_kobo, documentation_status = EXCLUDED.documentation_status`,
                  [db.companyId, plot.id, status, owner || null, price, doc || null]);
                return created ? { created: 1 } : { updated: 1 };
              }, notes ? 'warning' : 'ok');
            }
          }
        }
        plan.summary.estates_to_create = [...newEstates.values()]; plan.summary.by_status = counts;
        void user;
        return plan.done();
      },
    };
  }

  /** Marks the milestones as already told, so clients are not messaged about things that happened before Tri-OP. */
  private async suppressMilestones(saleId: string | null, plotId?: string) {
    if (!saleId) return;
    const s = await this.db.one<any>(`SELECT client_id FROM sales WHERE id = $1`, [saleId]);
    for (const m of ['allocated', 'fully_paid', 'documented']) {
      await this.db.query(`INSERT INTO client_notifications (company_id, client_id, sale_id, milestone) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [this.db.companyId, s.client_id, saleId, m]);
    }
    void plotId;
  }

  // ───────── 2. TR Client Payment Tracker ─────────

  private salesHandler(): ImportHandler {
    const db = this.db;
    return {
      kind: 'migration.sales', label: 'Client Payment Tracker',
      about: 'About 400 purchase records: client, estate and plots, payment type, total, deposit, amount paid, realtor, lead source, documentation status. Each plan gets one opening payment for the amount paid to date; Tri-Pay then makes the remaining schedule.',
      columns: ['client_name', 'phone', 'email', 'estate', 'plots', 'payment_type', 'total', 'deposit', 'amount_paid', 'balance', 'status', 'realtor', 'lead_source', 'documentation_status', 'date'],
      example: ['Adaeze Okafor', 'p:08031112233', 'adaeze@example.com', 'Achievers Estate', '20 & 25', '6 months', '9000000', '2000000', '3500000', '5500000', 'Active', 'Chinedu Eze', 'Instagram', 'Pending', '2026-03-14'],
      plan: async (sheets) => {
        const plan = newPlan(); const seenPlots = new Set<string>(); let withClaim = 0, totalKobo = 0, paidKobo = 0;
        const realtors = await db.rows<any>(`SELECT id, name, referral_code, tripay_realtor_ref FROM realtors`);
        for (const { s, r, n } of eachRow(sheets.filter((x) => !SKIP_SHEET.test(x.name)))) {
          const name = pick(r, 'client_name', 'client', 'name', 'customer', 'full_name'); const estateName = pick(r, 'estate', 'estate_name', 'project');
          const plotCell = pick(r, 'plots', 'plot', 'plot_number', 'plot_no', 'plot_nos', 'number');
          const label = name ? `${name} (${estateName} ${plotCell})` : `row ${n}`;
          if (Object.values(r).some((v) => /^#(N\/A|REF!|VALUE!)/i.test(v))) { plan.warn(s, n, label, 'Row contains a broken lookup (#N/A) and was not migrated'); continue; }
          if (!name) { plan.err(s, n, label, 'Client name is missing'); continue; }
          const rawPhone = pick(r, 'phone', 'phone_number', 'mobile', 'contact', 'telephone'); const phone = normalizePhone(rawPhone);
          if (rawPhone && !phone) { plan.err(s, n, label, `Phone number "${rawPhone}" is not valid`); continue; }
          if (!estateName || !plotCell) { plan.err(s, n, label, 'Estate and plots are required'); continue; }
          const plan0 = planOf(pick(r, 'payment_type', 'plan', 'payment_plan', 'type'));
          if (!plan0) { plan.err(s, n, label, `Payment type "${pick(r, 'payment_type', 'plan', 'payment_plan', 'type')}" must be Outright or 3, 6 or 12 months`); continue; }
          const totalT = pick(r, 'total', 'total_amount', 'contract_value', 'price', 'amount'); const depT = pick(r, 'deposit', 'initial_deposit'); const paidT = pick(r, 'amount_paid', 'paid', 'total_paid', 'paid_to_date'); const balT = pick(r, 'balance', 'outstanding');
          const total = totalT ? koboOf(totalT) : null; const deposit = depT ? koboOf(depT) : 0; const paid = paidT ? koboOf(paidT) : 0; const bal = balT ? koboOf(balT) : null;
          if (totalT && total === null) { plan.err(s, n, label, `Total "${totalT}" is not an amount`); continue; }
          if (deposit === null || paid === null) { plan.err(s, n, label, 'Deposit or amount paid is not an amount'); continue; }
          const date = dateOf(pick(r, 'date', 'sale_date', 'purchase_date', 'date_of_purchase')); if (pick(r, 'date', 'sale_date', 'purchase_date', 'date_of_purchase') && !date) { plan.err(s, n, label, 'The date is not a date'); continue; }
          const plotNos = splitCell(plotCell);
          const estate = await db.one<any>(`SELECT id, name FROM estates WHERE regexp_replace(lower(name), '\\s*estate\\s*', '', 'g') = $1 OR lower(code) = $2 OR lower(name) = $2`, [norm(estateName), estateName.toLowerCase()]);
          if (!estate) { plan.err(s, n, label, `Estate "${estateName}" is not in Property Inventory. Import the Land Allocation Database first.`); continue; }
          const plots: any[] = []; let bad = false;
          for (const no of plotNos) {
            const p = await db.one<any>(`SELECT p.*, (SELECT count(*)::int FROM sales x WHERE x.plot_id = p.id AND x.status IN ('active','completed')) AS live FROM plots p WHERE p.estate_id = $1 AND lower(p.plot_number) = lower($2)`, [estate.id, no]);
            const k = `${estate.id}|${no.toLowerCase()}`;
            if (!p) { plan.err(s, n, label, `Plot ${no} is not in ${estate.name}`); bad = true; break; }
            if (p.live || seenPlots.has(k)) { plan.err(s, n, label, `Plot ${no} already has a sale${seenPlots.has(k) ? ' in this file' : ''}`); bad = true; break; }
            if (!['available', 'reserved', 'allocated'].includes(p.status)) { plan.err(s, n, label, `Plot ${no} is ${p.status} and cannot be sold`); bad = true; break; }
            plots.push(p);
          }
          if (bad) continue;
          const claims = await db.rows<any>(`SELECT * FROM migration_plot_claims WHERE plot_id = ANY($1::uuid[])`, [plots.map((p) => p.id)]);
          const claimTotal = claims.length === plots.length && claims.every((c) => c.price_sold_kobo) ? claims.reduce((t, c) => t + Number(c.price_sold_kobo), 0) : null;
          const contract = total ?? claimTotal ?? null;
          if (!contract || contract <= 0) { plan.err(s, n, label, 'Total is missing (and the allocation database has no price sold for these plots)'); continue; }
          if (deposit > contract || paid > contract) { plan.err(s, n, label, 'The deposit or the amount paid is more than the total'); continue; }
          if (paid < deposit) { plan.warn(s, n, label, 'Amount paid is less than the deposit; the amount paid is used'); }
          const notes: string[] = [];
          if (bal !== null && Math.abs(contract - paid - bal) > 100) notes.push(`balance in the sheet (${bal / 100}) differs from total minus paid (${(contract - paid) / 100})`);
          for (const c of claims) {
            const p = plots.find((x) => x.id === c.plot_id);
            if (c.sheet_status !== 'sold') notes.push(`plot ${p.plot_number} is ${c.sheet_status} in the allocation database`);
            else if (c.owner_name && norm(c.owner_name).split(' ').every((t: string) => !norm(name).split(' ').includes(t))) notes.push(`plot ${p.plot_number} owner in the allocation database is "${c.owner_name}"`);
          }
          if (claims.length) withClaim += claims.length;
          // Share the contract amounts over the plots in proportion to their list price (equally when no prices are set)
          const weights = plots.map((p) => Number(p.price_kobo) || 0); const sumW = weights.reduce((a, b) => a + b, 0) || plots.length;
          const split = (amount: number) => { let left = amount; return plots.map((_p, i) => { const w = sumW === (weights.reduce((a, b) => a + b, 0)) && weights.reduce((a, b) => a + b, 0) ? weights[i] : 1; const part = i === plots.length - 1 ? left : Math.round(amount * w / sumW); left -= part; return part; }); };
          const prices = split(contract), deposits = split(deposit), paids = split(paid);
          const realtorText = pick(r, 'realtor', 'realtor_name', 'agent', 'consultant'); const realtor = realtorText ? realtors.find((x) => norm(x.name) === norm(realtorText) || (x.referral_code && x.referral_code.toLowerCase() === realtorText.toLowerCase())) : null;
          if (realtorText && !realtor) notes.push(`realtor "${realtorText}" is not in the realtor register; the name is kept on the sale`);
          const source = pick(r, 'lead_source', 'source', 'channel'); const docText = pick(r, 'documentation_status', 'documentation', 'doc_status', 'documents');
          const email = pick(r, 'email');
          totalKobo += contract; paidKobo += paid;
          for (const [k, p] of plots.entries()) {
            seenPlots.add(`${estate.id}|${String(p.plot_number).toLowerCase()}`);
            const lab = `${name} · ${estate.name} ${p.plot_number}`;
            const msg = notes.join('; ') || undefined;
            plan.ok(s, n, lab, 'create sale', msg, () => this.createSale({ name, rawPhone, phone, email, plot: p.id, plan: plan0, price: prices[k], deposit: Math.min(deposits[k], paids[k] || deposits[k]), paid: paids[k], date, realtor: realtor ? (realtor.tripay_realtor_ref ?? realtor.id) : realtorText || null, source, documented: !!docText && DOCUMENTED.test(docText) }), notes.length ? 'warning' : 'ok');
          }
        }
        plan.summary.contract_value_kobo = totalKobo; plan.summary.paid_kobo = paidKobo; plan.summary.balance_kobo = totalKobo - paidKobo; plan.summary.matched_to_allocation_database = withClaim;
        return plan.done();
      },
    };
  }

  private async createSale(i: { name: string; rawPhone: string; phone: string | null; email: string; plot: string; plan: { name: string; months: number }; price: number; deposit: number; paid: number; date: string | null; realtor: string | null; source: string; documented: boolean }) {
    const db = this.db;
    let client = i.phone ? await db.one<any>(`SELECT * FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [i.phone]) : await db.one<any>(`SELECT * FROM clients WHERE lower(name) = lower($1) AND phone_norm IS NULL AND deleted_at IS NULL`, [i.name]);
    if (!client) client = await db.one(`INSERT INTO clients (company_id, name, phone, phone_norm, email) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [db.companyId, i.name, i.rawPhone ? i.rawPhone.replace(/^p:/i, '').trim() : null, i.phone, i.email || null]);
    const plot = await db.one<any>(`SELECT p.*, e.tripay_estate_ref, e.name AS estate_name FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1 FOR UPDATE OF p`, [i.plot]);
    // The lead that became this sale, so the lead source and the realtor are on record
    const lead = await db.one<any>(
      `INSERT INTO leads (company_id, name, phone, phone_norm, email, source, stage_key, realtor_ref, client_id, last_activity_at) VALUES ($1,$2,$3,$4,$5,$6,'won',$7,$8, now()) RETURNING id`,
      [db.companyId, i.name, i.rawPhone || null, i.phone, i.email || null, slugSource(i.source || 'migrated'), i.realtor, client.id]);
    const saleNo = await this.numbering.next('sale', 'SAL', { date: i.date ?? undefined });
    const sale = await db.one<any>(
      `INSERT INTO sales (company_id, sale_no, client_id, plot_id, lead_id, plan_name, price_kobo, deposit_kobo, realtor_ref, status, created_at, recognised_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active', coalesce($10::date, current_date), coalesce($10::date, current_date)) RETURNING *`,
      [db.companyId, saleNo, client.id, plot.id, lead.id, i.plan.name, i.price, i.deposit, i.realtor, i.date]);
    await this.suppressMilestones(sale.id);
    await db.query(`UPDATE reservations SET status = 'converted', client_id = $2 WHERE plot_id = $1 AND status = 'active'`, [plot.id, client.id]);
    if (plot.status !== 'allocated') await this.inventory.transition(plot.id, 'allocated', `Migrated: sold under ${saleNo}`);
    await this.ledger.postEvent('sale.created', { date: i.date ?? undefined, amountKobo: i.price, sourceType: 'sale', sourceId: sale.id, memo: `Sale ${saleNo} (migrated): plot ${plot.plot_number}, ${plot.estate_name}` });
    await this.outbox.enqueue('sale.created', {
      sale_ref: saleNo, migrated: true, client: { name: client.name, phone: client.phone_norm, email: client.email },
      plot: { id: plot.id, number: plot.plot_number, estate_ref: plot.tripay_estate_ref, estate: plot.estate_name, size_sqm: plot.size_sqm },
      plan_ref: null, plan_name: i.plan.name, plan_months: i.plan.months, price_kobo: i.price, deposit_kobo: i.deposit, realtor_ref: i.realtor,
      opening_payment: i.paid > 0 ? { amount_kobo: i.paid, paid_on: i.date ?? new Date().toISOString().slice(0, 10) } : null,
    }, `sale.created:${sale.id}`);
    if (i.paid > 0) {
      const pay = await db.one<any>(
        `INSERT INTO client_payments (company_id, sale_id, external_ref, amount_kobo, channel, paid_on) VALUES ($1,$2,$3,$4,'bank_lodgement', coalesce($5::date, current_date)) RETURNING id`,
        [db.companyId, sale.id, `MIG-${saleNo}`, i.paid, i.date]);
      await this.finance.confirmPayment(pay.id, { receipt_ref: `MIG-${saleNo}`, confirmed_at: i.date ? `${i.date}T12:00:00Z` : undefined });
    }
    if (i.documented) {
      const now = await db.one<any>(`SELECT status FROM plots WHERE id = $1`, [plot.id]);
      if (now?.status === 'fully_paid') await this.inventory.transition(plot.id, 'documented', 'Documents already issued (migrated)');
    }
    await db.query(`UPDATE migration_plot_claims SET matched_sale_id = $2 WHERE plot_id = $1`, [plot.id, sale.id]);
    await this.audit.record({ action: 'sale.migrated', entity: 'sale', entityId: sale.id, after: { sale_no: saleNo, client: client.name, plot: plot.plot_number, price_kobo: i.price, opening_payment_kobo: i.paid, plan: i.plan.name } });
    return { created: 1 };
  }

  // ───────── 3. TARP Community General Sheet ─────────

  private realtorsHandler(): ImportHandler {
    const db = this.db;
    const TAB_RANK: Record<string, number> = { entry: 1, onboarding: 2, associate: 3, maverick: 4 };
    const SOURCE_OF_TAB: Record<string, string> = { general: 'organic', referral: 'referral', ads: 'triconna_ads', others: 'walk_in', other: 'walk_in' };
    const tabOf = (name: string, row: Record<string, string>) => {
      const t = `${name} ${pick(row, 'tab', 'sheet')}`.toLowerCase();
      if (/maverick/.test(t)) return { tab: 'maverick', source: '' };
      if (/associate/.test(t)) return { tab: 'associate', source: '' };
      if (/onboarding/.test(t)) return { tab: 'onboarding', source: '' };
      const src = /referral/.test(t) ? 'referral' : /\bads?\b/.test(t) ? 'ads' : /other/.test(t) ? 'others' : /general/.test(t) ? 'general' : '';
      return { tab: 'entry', source: src };
    };
    const ITEMS = ['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'];
    // Older sheets used the earlier column names.
    const ALIASES: Record<string, string[]> = { cbt_1: ['cbt'], cbt_2: ['online_cbt'], documents_verification: ['documents', 'docs'] };
    return {
      kind: 'migration.realtors', label: 'TARP Community General Sheet',
      about: 'Realtor pipeline. Tabs: Entry (General, Referral, Ads, Others) become Entry registered, keeping the source; Onboarding Status becomes the onboarding checklist; Associates and Mavericks are sent to Tri-Pay. Test rows and duplicates between tabs are removed and the "p:" prefix is stripped from phone numbers.',
      columns: ['name', 'phone', 'email', 'tab', 'source', 'referral_code', 'how_heard', 'physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'], example: ['Tunde Bakare', 'p:08034445566', 'tunde@example.com', 'Entry', 'General', '', 'Instagram', '', '', '', '', '', '', '', ''],
      plan: async (sheets) => {
        const plan = newPlan();
        type Rec = { s: string; n: number; name: string; phone: string; raw: string; email: string; tab: string; source: string; ref: string; heard: string; items: string[] };
        const byPhone = new Map<string, Rec>(); let tests = 0, dups = 0;
        for (const { s, r, n } of eachRow(sheets)) {
          const name = pick(r, 'name', 'full_name', 'realtor', 'realtor_name'); const raw = pick(r, 'phone', 'phone_number', 'mobile', 'contact', 'whatsapp');
          const label = name || `row ${n}`;
          const { tab, source: tabSource } = tabOf(s, r);
          if (!name && !raw) continue;
          if (/^(test|testing|demo|dummy|sample)\b/i.test(name) || /^p?:?\s*(0{6,}|1{6,}|123456)/i.test(raw)) { tests++; plan.warn(s, n, label, 'Test row removed'); continue; }
          const phone = normalizePhone(raw);
          if (!name) { plan.err(s, n, label, 'Name is missing'); continue; }
          if (!phone) { plan.err(s, n, label, `Phone number "${raw}" is missing or not valid`); continue; }
          const srcText = (pick(r, 'source', 'entry_type', 'entry') || tabSource).toLowerCase();
          const sourceKey = /referral/.test(srcText) ? 'referral' : /\bads?\b|advert/.test(srcText) ? 'ads' : /other|walk/.test(srcText) ? 'others' : 'general';
          const rec: Rec = { s, n, name, phone, raw, email: pick(r, 'email'), tab: /associate|maverick/i.test(pick(r, 'level', 'status')) ? (/maverick/i.test(pick(r, 'level', 'status')) ? 'maverick' : 'associate') : tab, source: sourceKey,
            ref: pick(r, 'referral_code', 'referred_by', 'ref'), heard: pick(r, 'how_heard', 'heard'), items: ITEMS.filter((k) => truthy(pick(r, k, k.replace(/_/g, ''), `${k}_done`, ...(ALIASES[k] ?? [])))) };
          const prev = byPhone.get(phone);
          if (prev) {
            dups++; plan.warn(s, n, label, `Duplicate of row ${prev.n} (${prev.s}); the more advanced entry is kept`);
            if (TAB_RANK[rec.tab] > TAB_RANK[prev.tab]) { rec.items = [...new Set([...rec.items, ...prev.items])]; if (!rec.email) rec.email = prev.email; byPhone.set(phone, rec); } else { prev.items = [...new Set([...prev.items, ...rec.items])]; if (!prev.email) prev.email = rec.email; }
            continue;
          }
          byPhone.set(phone, rec);
        }
        for (const rec of byPhone.values()) {
          const label = `${rec.name} (${rec.phone})`;
          const existing = await db.one<any>(`SELECT id, stage FROM realtors WHERE phone_norm = $1`, [rec.phone]);
          const referrer = rec.source === 'referral' && rec.ref ? await db.one<any>(`SELECT id FROM realtors WHERE upper(referral_code) = upper($1) OR lower(name) = lower($1)`, [rec.ref]) : null;
          const unresolved = rec.source === 'referral' && !referrer;
          const stage = { entry: 'entry_registered', onboarding: 'onboarding', associate: 'inducted', maverick: 'maverick' }[rec.tab]!;
          plan.ok(rec.s, rec.n, label, existing ? 'update checklist' : 'create', [unresolved ? 'referral source to be confirmed' : '', rec.tab === 'associate' || rec.tab === 'maverick' ? 'sent to Tri-Pay' : ''].filter(Boolean).join('; ') || undefined, async () => {
            let id = existing?.id; let created = 0;
            if (!id) {
              const src = { general: 'organic', referral: 'referral', ads: 'triconna_ads', others: 'walk_in' }[rec.source as 'general'] ?? 'organic';
              const row = await db.one<any>(
                `INSERT INTO realtors (company_id, name, phone, phone_norm, email, stage, how_heard, source, source_realtor_id, upline_id, referral_earner_type, referral_earner_realtor_id, induction_requested_at, inducted_at, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$9, $11, $11, $12) RETURNING id`,
                [db.companyId, rec.name, rec.raw.replace(/^p:/i, '').trim(), rec.phone, rec.email || null, stage, rec.heard || null, src, referrer?.id ?? null, referrer ? 'associate' : 'none', ['inducted', 'maverick'].includes(stage) ? new Date().toISOString() : null, db.userId || null]);
              id = row.id; created = 1;
              await db.query(`INSERT INTO realtor_stage_history (company_id, realtor_id, from_stage, to_stage, reason, actor_id) VALUES ($1,$2,NULL,$3,'Migrated from the TARP Community General Sheet',$4)`, [db.companyId, id, stage, db.userId || null]);
              if (['inducted', 'maverick'].includes(stage)) {
                await this.outbox.enqueue('realtor.inducted', { realtor_ref: id, migrated: true, level: rec.tab, name: rec.name, phone: rec.phone, email: rec.email || null, source: src, upline_ref: referrer?.id ?? null }, `realtor.inducted:${id}`);
              }
            } else if (rec.tab === 'onboarding' && existing.stage === 'entry_registered') {
              await db.query(`UPDATE realtors SET stage = 'onboarding', stage_changed_at = now() WHERE id = $1`, [id]);
              await db.query(`INSERT INTO realtor_stage_history (company_id, realtor_id, from_stage, to_stage, reason, actor_id) VALUES ($1,$2,'entry_registered','onboarding','Migrated from the TARP Community General Sheet',$3)`, [db.companyId, id, db.userId || null]);
            }
            for (const key of rec.items) {
              await db.query(`INSERT INTO onboarding_items (realtor_id, company_id, item_key, done_on, done_by, note) VALUES ($1,$2,$3,current_date,$4,'Migrated') ON CONFLICT (realtor_id, item_key) DO NOTHING`, [id, db.companyId, key, db.userId || null]);
            }
            return created ? { created: 1 } : { updated: 1 };
          }, unresolved ? 'warning' : 'ok');
        }
        plan.summary.test_rows_removed = tests; plan.summary.duplicates_removed = dups; plan.summary.realtors = byPhone.size;
        plan.summary.by_tab = [...byPhone.values()].reduce((o: Record<string, number>, r) => { o[r.tab] = (o[r.tab] ?? 0) + 1; return o; }, {});
        void SOURCE_OF_TAB;
        return plan.done();
      },
    };
  }

  // ───────── Reconciliation (dry run on staging, then sign-off) ─────────

  async reconciliation() {
    const estates = await this.db.rows<any>(
      `SELECT e.id, e.name,
              count(p.id)::int AS plots,
              count(p.id) FILTER (WHERE p.status = 'available')::int AS available,
              count(p.id) FILTER (WHERE p.status IN ('reserved','withheld'))::int AS reserved,
              count(p.id) FILTER (WHERE p.status IN ('allocated','fully_paid','documented'))::int AS sold,
              coalesce((SELECT sum(s.price_kobo) FROM sales s JOIN plots p2 ON p2.id = s.plot_id WHERE p2.estate_id = e.id AND s.status IN ('active','completed')), 0)::bigint AS contract_value_kobo,
              coalesce((SELECT sum(s.paid_kobo) FROM sales s JOIN plots p2 ON p2.id = s.plot_id WHERE p2.estate_id = e.id AND s.status IN ('active','completed')), 0)::bigint AS paid_kobo
         FROM estates e LEFT JOIN plots p ON p.estate_id = e.id GROUP BY e.id ORDER BY e.name`);
    for (const e of estates) e.balance_kobo = Number(e.contract_value_kobo) - Number(e.paid_kobo);
    const label = (r: any) => `${r.estate} ${r.plot_number}`;
    const issues: { key: string; label: string; items: string[] }[] = [];
    const add = (key: string, text: string, rows: any[], f: (r: any) => string = label) => issues.push({ key, label: text, items: rows.map(f) });
    add('sold_no_sale', 'Sold plots in Property Inventory with no client and price in the payment tracker', await this.db.rows(
      `SELECT e.name AS estate, p.plot_number FROM plots p JOIN estates e ON e.id = p.estate_id
        WHERE p.status IN ('allocated','fully_paid','documented') AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.plot_id = p.id AND s.status IN ('active','completed')) ORDER BY 1, 2`));
    add('sale_not_sold', 'Sales whose plot is not marked sold', await this.db.rows(
      `SELECT e.name AS estate, p.plot_number, s.sale_no FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE s.status IN ('active','completed') AND p.status NOT IN ('allocated','fully_paid','documented') ORDER BY 1, 2`), (r) => `${label(r)} (${r.sale_no})`);
    add('claim_not_sold', 'Plots marked Sold in the allocation database that are not in the payment tracker', await this.db.rows(
      `SELECT e.name AS estate, p.plot_number FROM migration_plot_claims c JOIN plots p ON p.id = c.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE c.sheet_status = 'sold' AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.plot_id = p.id AND s.status IN ('active','completed')) ORDER BY 1, 2`));
    add('sale_not_claimed', 'Sales in the payment tracker whose plot is not marked Sold in the allocation database', await this.db.rows(
      `SELECT e.name AS estate, p.plot_number, c.sheet_status FROM migration_plot_claims c JOIN plots p ON p.id = c.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE c.sheet_status <> 'sold' AND EXISTS (SELECT 1 FROM sales s WHERE s.plot_id = p.id AND s.status IN ('active','completed')) ORDER BY 1, 2`), (r) => `${label(r)} (${r.sheet_status})`);
    add('price_differs', 'Price sold differs between the two sheets', await this.db.rows(
      `SELECT e.name AS estate, p.plot_number, c.price_sold_kobo, s.price_kobo FROM migration_plot_claims c JOIN plots p ON p.id = c.plot_id JOIN estates e ON e.id = p.estate_id
         JOIN sales s ON s.plot_id = p.id AND s.status IN ('active','completed') WHERE c.price_sold_kobo IS NOT NULL AND abs(c.price_sold_kobo - s.price_kobo) > 100 ORDER BY 1, 2`),
      (r) => `${label(r)}: allocation database ₦${(Number(r.price_sold_kobo) / 100).toLocaleString('en-NG')}, tracker ₦${(Number(r.price_kobo) / 100).toLocaleString('en-NG')}`);
    const owners = await this.db.rows<any>(
      `SELECT e.name AS estate, p.plot_number, c.owner_name, cl.name AS client FROM migration_plot_claims c JOIN plots p ON p.id = c.plot_id JOIN estates e ON e.id = p.estate_id
         JOIN sales s ON s.plot_id = p.id AND s.status IN ('active','completed') JOIN clients cl ON cl.id = s.client_id WHERE c.owner_name IS NOT NULL ORDER BY 1, 2`);
    add('owner_differs', 'Owner differs between the two sheets', owners.filter((o) => norm(o.owner_name).split(' ').every((t: string) => !norm(o.client).split(' ').includes(t))), (r) => `${label(r)}: "${r.owner_name}" vs "${r.client}"`);
    const totals = estates.reduce((t, e) => ({ plots: t.plots + e.plots, sold_plots: t.sold_plots + e.sold, contract_value_kobo: t.contract_value_kobo + Number(e.contract_value_kobo), paid_kobo: t.paid_kobo + Number(e.paid_kobo) }), { plots: 0, sold_plots: 0, contract_value_kobo: 0, paid_kobo: 0 });
    const runs = await this.db.rows(`SELECT kind, status, mode, created_at, created_count, error_rows FROM data_import_runs WHERE kind LIKE 'migration.%' AND mode = 'commit' AND status = 'imported' ORDER BY created_at DESC LIMIT 10`);
    return { generated_at: new Date().toISOString(), totals: { ...totals, balance_kobo: totals.contract_value_kobo - totals.paid_kobo }, estates, issues, imports: runs };
  }
}
