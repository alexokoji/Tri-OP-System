import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { LedgerService } from '../finance/ledger.service';

export type RecognitionMode = 'contract' | 'allocation' | 'full_payment';
export const RECOGNITION_MODES: Record<RecognitionMode, string> = {
  contract: 'When the contract is made',
  allocation: 'When the plot is allocated',
  full_payment: 'When the plot is fully paid',
};
const DEPOSITS = '2030', COST_OF_PLOTS = '5010', INVENTORY = '1200', COMMISSION_EXP = '6030', COMMISSION_PAY = '2040';
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 864e5);

/**
 * Receivables (specification section 10). Money a client pays before the sale is recognised is held as a customer deposit (2030). When the sale is
 * recognised, the deposits become sales income, the unpaid balance becomes a receivable (1100), the plot's cost moves to cost of sales and the
 * realtor's commission is accrued. When it is recognised is a company setting: at the contract, at allocation, or when fully paid.
 */
@Injectable()
export class ReceivablesService {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService) {}

  // ───────── the setting ─────────

  async mode(): Promise<RecognitionMode> {
    const s = (await this.db.one<{ settings: any }>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {};
    return (['contract', 'allocation', 'full_payment'].includes(s.sale_recognition) ? s.sale_recognition : 'contract') as RecognitionMode;
  }

  async setMode(mode: RecognitionMode, userId: string) {
    const before = await this.mode();
    await this.db.query(`UPDATE companies SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{sale_recognition}', to_jsonb($2::text)) WHERE id = $1`, [this.db.companyId, mode]);
    await this.audit.record({ action: 'receivables.recognition_changed', entity: 'company', entityId: this.db.companyId, before: { sale_recognition: before }, after: { sale_recognition: mode }, meta: { by: userId } });
    return this.settings();
  }

  async settings() {
    const mode = await this.mode();
    const held = await this.db.one<{ n: number; kobo: string }>(`SELECT count(*)::int AS n, coalesce(sum(deposits_held_kobo),0)::bigint AS kobo FROM sales WHERE recognised_at IS NULL AND status IN ('active','completed')`);
    return { sale_recognition: mode, label: RECOGNITION_MODES[mode], options: Object.entries(RECOGNITION_MODES).map(([value, label]) => ({ value, label })), unrecognised_sales: held!.n, deposits_held_kobo: Number(held!.kobo) };
  }

  /** The accounts the company's posting rule for a sale uses (receivable and income). */
  private async saleAccounts() {
    const r = await this.db.one<{ debit_account_code: string; credit_account_code: string }>(`SELECT debit_account_code, credit_account_code FROM posting_rules WHERE event_type = 'sale.created'`);
    if (!r) throw new UnprocessableEntityException('No posting rule for sale.created');
    return { receivable: r.debit_account_code, income: r.credit_account_code };
  }

  // ───────── recognising a sale ─────────

  /** Called when a sale is booked. At the contract it is recognised straight away; otherwise it waits for allocation or full payment. */
  async onBooked(saleId: string, date?: string) {
    if ((await this.mode()) === 'contract') await this.recognise(saleId, { date });
  }

  /**
   * Turns a sale into income. Deposits held for it move out of 2030, the rest of the price is a receivable, the plot's cost and the commission are posted
   * when they are known. Idempotent: the sale's journal is keyed on the sale itself.
   */
  async recognise(saleId: string, o: { date?: string; by?: string } = {}) {
    const s = await this.db.one<any>(
      `SELECT s.*, p.cost_kobo, p.estate_id, p.plot_number, e.name AS estate_name FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.id = $1 FOR UPDATE OF s`, [saleId]);
    if (!s) throw new NotFoundException('Sale not found');
    if (s.recognised_at) return { already: true, sale_id: saleId };
    if (['cancelled', 'revoked'].includes(s.status)) throw new ConflictException(`A ${s.status} sale cannot be recognised`);
    const date = o.date ?? today(); const price = Number(s.price_kobo); const held = Math.min(Number(s.deposits_held_kobo), price);
    const acc = await this.saleAccounts();
    const lines: any[] = [];
    if (held > 0) lines.push({ account_code: DEPOSITS, debit_kobo: held, memo: `${s.sale_no}: deposits applied` });
    if (price - held > 0) lines.push({ account_code: acc.receivable, debit_kobo: price - held, memo: `${s.sale_no}: balance owed by the client` });
    lines.push({ account_code: acc.income, credit_kobo: price, memo: `Sale ${s.sale_no}: plot ${s.plot_number}, ${s.estate_name}`, estate_id: s.estate_id });
    await this.ledger.post({ date, memo: `Sale ${s.sale_no}: plot ${s.plot_number}, ${s.estate_name}`, sourceType: 'sale', sourceId: s.id, lines });

    const cost = Number(s.cost_kobo ?? 0);
    if (cost > 0) {
      await this.ledger.post({ date, memo: `Cost of plot ${s.plot_number} sold (${s.sale_no})`, sourceType: 'sale_cost', sourceId: s.id,
        lines: [{ account_code: COST_OF_PLOTS, debit_kobo: cost, memo: `${s.sale_no}`, estate_id: s.estate_id }, { account_code: INVENTORY, credit_kobo: cost, memo: `Plot ${s.plot_number}`, estate_id: s.estate_id }] });
    }
    const pct = s.commission_pct == null ? 0 : Number(s.commission_pct); const commission = Math.round(price * pct / 100);
    if (commission > 0) await this.accrueCommission(s.id, s.sale_no, commission, date);
    await this.db.query(`UPDATE sales SET recognised_at = now(), deposits_held_kobo = 0, cost_posted_kobo = $2 WHERE id = $1`, [s.id, cost]);
    await this.audit.record({ action: 'sale.recognised', entity: 'sale', entityId: s.id, after: { sale_no: s.sale_no, price_kobo: price, deposits_applied_kobo: held, receivable_kobo: price - held, cost_kobo: cost, commission_kobo: commission, by: o.by ?? null } });
    return { already: false, sale_id: saleId, price_kobo: price, deposits_applied_kobo: held, receivable_kobo: price - held, cost_kobo: cost, commission_kobo: commission };
  }

  /** A plot's cost can be known after it was sold (the estate's cost is spread later): the cost of sale is posted then. */
  async postSaleCostIfDue(saleId: string) {
    const s = await this.db.one<any>(`SELECT s.id, s.sale_no, s.recognised_at, s.cost_posted_kobo, s.status, p.cost_kobo, p.estate_id, p.plot_number FROM sales s JOIN plots p ON p.id = s.plot_id WHERE s.id = $1 FOR UPDATE OF s`, [saleId]);
    if (!s || !s.recognised_at || Number(s.cost_posted_kobo) > 0 || !Number(s.cost_kobo) || !['active', 'completed'].includes(s.status)) return false;
    const cost = Number(s.cost_kobo);
    await this.ledger.post({ memo: `Cost of plot ${s.plot_number} sold (${s.sale_no})`, sourceType: 'sale_cost', sourceId: s.id,
      lines: [{ account_code: COST_OF_PLOTS, debit_kobo: cost, memo: s.sale_no, estate_id: s.estate_id }, { account_code: INVENTORY, credit_kobo: cost, memo: `Plot ${s.plot_number}`, estate_id: s.estate_id }] });
    await this.db.query(`UPDATE sales SET cost_posted_kobo = $2 WHERE id = $1`, [s.id, cost]);
    return true;
  }

  private async accrueCommission(saleId: string, saleNo: string, amount: number, date: string) {
    await this.ledger.post({ date, memo: `Realtor commission on ${saleNo}`, sourceType: 'sale_commission', sourceId: saleId,
      lines: [{ account_code: COMMISSION_EXP, debit_kobo: amount, memo: saleNo }, { account_code: COMMISSION_PAY, credit_kobo: amount, memo: saleNo }] });
    await this.db.query(`UPDATE sales SET commission_accrued_kobo = $2 WHERE id = $1`, [saleId, amount]);
  }

  /** Allocation by the accountant, for companies that recognise a sale when the plot is allocated. */
  async allocate(saleId: string, o: { date?: string }, userId: string) {
    const s = await this.db.one<any>(`SELECT status, recognised_at FROM sales WHERE id = $1`, [saleId]);
    if (!s) throw new NotFoundException('Sale not found');
    if (s.recognised_at) throw new ConflictException('This sale is already recognised as income');
    if (!['active', 'completed'].includes(s.status)) throw new ConflictException(`A ${s.status} sale cannot be allocated`);
    return this.recognise(saleId, { date: o.date, by: userId });
  }

  /** Commission % on the contract. If the sale is already recognised and nothing was accrued, it is accrued now. */
  async setTerms(saleId: string, input: { commission_pct: number | null }, userId: string) {
    const s = await this.db.one<any>(`SELECT * FROM sales WHERE id = $1 FOR UPDATE`, [saleId]);
    if (!s) throw new NotFoundException('Sale not found');
    if (Number(s.commission_accrued_kobo) > 0 && input.commission_pct !== Number(s.commission_pct)) throw new ConflictException('The commission has already been accrued, so the rate can no longer change');
    await this.db.query(`UPDATE sales SET commission_pct = $2 WHERE id = $1`, [saleId, input.commission_pct]);
    let accrued = Number(s.commission_accrued_kobo);
    if (s.recognised_at && !accrued && input.commission_pct) {
      accrued = Math.round(Number(s.price_kobo) * input.commission_pct / 100);
      if (accrued > 0) await this.accrueCommission(saleId, s.sale_no, accrued, today());
    }
    await this.audit.record({ action: 'sale.terms_set', entity: 'sale', entityId: saleId, meta: { commission_pct: input.commission_pct, accrued_kobo: accrued, by: userId } });
    return { sale_id: saleId, commission_pct: input.commission_pct, commission_accrued_kobo: accrued };
  }

  // ───────── payments: where the money is credited ─────────

  /** A payment on a recognised sale reduces the receivable; before that it is a customer deposit. */
  async paymentTarget(saleId: string) {
    const s = await this.db.one<any>(`SELECT recognised_at FROM sales WHERE id = $1`, [saleId]);
    if (s?.recognised_at) return { deposit: false, account: undefined as string | undefined };
    return { deposit: true, account: DEPOSITS };
  }

  /** After a deposit was held, remember it for the sale; when the sale is paid in full and the company recognises at full payment, recognise it. */
  async afterDeposit(saleId: string, amount: number, date: string) {
    await this.db.query(`UPDATE sales SET deposits_held_kobo = deposits_held_kobo + $2 WHERE id = $1`, [saleId, amount]);
    const s = await this.db.one<any>(`SELECT price_kobo, paid_kobo FROM sales WHERE id = $1`, [saleId]);
    if ((await this.mode()) === 'full_payment' && Number(s.paid_kobo) >= Number(s.price_kobo)) await this.recognise(saleId, { date });
  }

  /** How much of an approved commission is already covered by what was accrued when the sale was recognised. Returns what still has to be expensed. */
  async commissionStillToExpense(saleId: string | null, amount: number) {
    if (!saleId) return amount;
    const s = await this.db.one<any>(`SELECT commission_accrued_kobo AS a, commission_released_kobo AS r FROM sales WHERE id = $1 FOR UPDATE`, [saleId]);
    const room = Math.max(0, Number(s?.a ?? 0) - Number(s?.r ?? 0)); const covered = Math.min(room, amount);
    if (covered > 0) await this.db.query(`UPDATE sales SET commission_released_kobo = commission_released_kobo + $2 WHERE id = $1`, [saleId, covered]);
    return amount - covered;
  }

  /** A revoked sale that was never recognised: the refund leaves the deposit account, and any deposit kept becomes income. */
  async revokeUnrecognised(sale: any, refund: number, requestId: string, o: { charges?: number; bank?: string } = {}) {
    const held = Number(sale.deposits_held_kobo); const charges = o.charges ?? 0;
    const acc = await this.saleAccounts();
    if (refund > 0) await this.ledger.post({ date: today(), memo: `Refund ${sale.sale_no}`, sourceType: 'sale_refund', sourceId: requestId, lines: [{ account_code: DEPOSITS, debit_kobo: refund }, { account_code: o.bank ?? '1010', credit_kobo: refund }] });
    if (charges > 0) await this.ledger.post({ date: today(), memo: `Cancellation charges ${sale.sale_no}`, sourceType: 'sale_charges', sourceId: requestId, lines: [{ account_code: DEPOSITS, debit_kobo: charges }, { account_code: '4030', credit_kobo: charges }] });
    const kept = held - refund - charges;
    if (kept > 0) await this.ledger.post({ date: today(), memo: `Deposit kept on revoked ${sale.sale_no}`, sourceType: 'sale_deposit_forfeited', sourceId: requestId, lines: [{ account_code: DEPOSITS, debit_kobo: kept }, { account_code: acc.income, credit_kobo: kept }] });
    await this.db.query(`UPDATE sales SET deposits_held_kobo = 0 WHERE id = $1`, [sale.id]);
  }

  // ───────── contracts ─────────

  /** The instalment schedule of one contract (specification 10.1): due date, description, due, paid, and a status. */
  async schedule(id: string) {
    const s = await this.db.one<any>(`SELECT s.id, s.sale_no, s.price_kobo, s.deposit_kobo, c.name AS client_name FROM sales s JOIN clients c ON c.id = s.client_id WHERE s.id = $1`, [id]);
    if (!s) throw new NotFoundException('Contract not found');
    const inst = await this.db.rows<any>(`SELECT seq, due_date::text AS due_date, amount_kobo, paid_kobo FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [id]);
    const t = today(); const soon = new Date(Date.parse(t + 'T00:00:00Z') + 7 * 864e5).toISOString().slice(0, 10);
    const dep = Number(s.deposit_kobo) > 0 && inst[0] && Number(inst[0].amount_kobo) === Number(s.deposit_kobo); const n = dep ? inst.length - 1 : inst.length;
    const pct = Number(s.price_kobo) ? Math.round((Number(s.deposit_kobo) / Number(s.price_kobo)) * 100) : 0;
    const rows = inst.map((r, i) => {
      const due = Number(r.amount_kobo), paid = Number(r.paid_kobo); const k = dep ? i : i + 1;
      const status = paid >= due ? 'Paid' : r.due_date < t ? 'Overdue' : paid > 0 ? 'Part-paid' : r.due_date <= soon ? 'Due' : 'Upcoming';
      return { no: dep ? i : i + 1, due_date: r.due_date, description: inst.length === 1 ? 'Outright payment' : dep && i === 0 ? `Deposit (${pct}%)` : `Instalment ${k} of ${n}`, due_kobo: due, paid_kobo: paid, status };
    });
    const due = rows.reduce((a, r) => a + r.due_kobo, 0), paid = rows.reduce((a, r) => a + r.paid_kobo, 0);
    return { sale_no: s.sale_no, client_name: s.client_name, rows, totals: { due_kobo: due, paid_kobo: paid, balance_kobo: due - paid } };
  }

  async contracts(o: { status?: string; recognised?: string } = {}) {
    const p: any[] = []; const w = ['TRUE'];
    if (o.status) { p.push(o.status); w.push(`s.status = $${p.length}`); }
    if (o.recognised === 'yes') w.push('s.recognised_at IS NOT NULL'); else if (o.recognised === 'no') w.push('s.recognised_at IS NULL');
    const rows = await this.db.rows<any>(
      `SELECT s.id, s.sale_no, s.status, s.price_kobo, s.paid_kobo, s.deposit_kobo, s.deposits_held_kobo, s.commission_pct, s.commission_accrued_kobo, s.recognised_at, s.created_at, s.realtor_ref, s.plan_name,
              c.id AS client_id, c.name AS client_name, p.plot_number, p.cost_kobo, e.name AS estate_name
         FROM sales s JOIN clients c ON c.id = s.client_id JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE ${w.join(' AND ')} ORDER BY s.created_at DESC LIMIT 500`, p);
    return rows.map((r) => ({ ...r, price_kobo: Number(r.price_kobo), paid_kobo: Number(r.paid_kobo), deposits_held_kobo: Number(r.deposits_held_kobo), commission_accrued_kobo: Number(r.commission_accrued_kobo), cost_kobo: r.cost_kobo == null ? null : Number(r.cost_kobo),
      receivable_kobo: r.recognised_at && !['revoked', 'cancelled'].includes(r.status) ? Number(r.price_kobo) - Number(r.paid_kobo) : 0 }));
  }

  async receipts(o: { from?: string; to?: string } = {}) {
    const rows = await this.db.rows<any>(
      `SELECT cp.id, cp.external_ref, cp.receipt_ref, cp.amount_kobo, cp.channel, cp.status, cp.paid_on, cp.confirmed_at, cp.bank_code, cp.bank_reference, cp.held_as_deposit, cp.proof_url,
              s.id AS sale_id, s.sale_no, c.name AS client_name, a.name AS bank_name
         FROM client_payments cp JOIN sales s ON s.id = cp.sale_id JOIN clients c ON c.id = s.client_id LEFT JOIN accounts a ON a.code = cp.bank_code
        WHERE ($1::date IS NULL OR coalesce(cp.paid_on, cp.created_at::date) >= $1) AND ($2::date IS NULL OR coalesce(cp.paid_on, cp.created_at::date) <= $2) ORDER BY coalesce(cp.paid_on, cp.created_at::date) DESC, cp.created_at DESC LIMIT 500`, [o.from ?? null, o.to ?? null]);
    return rows.map((r) => ({ ...r, amount_kobo: Number(r.amount_kobo) }));
  }

  // ───────── statement of account (20.7) ─────────

  async statement(o: { client_id?: string; sale_id?: string; from?: string; to?: string }) {
    if (!o.client_id && !o.sale_id) throw new BadRequestException('Choose a client or a contract');
    let clientId = o.client_id;
    if (!clientId) clientId = (await this.db.one<any>(`SELECT client_id FROM sales WHERE id = $1`, [o.sale_id]))?.client_id;
    const client = await this.db.one<any>(`SELECT id, name, email, phone FROM clients WHERE id = $1`, [clientId]);
    if (!client) throw new NotFoundException('Client not found');
    const to = o.to ?? today(); const from = o.from ?? `${to.slice(0, 7)}-01`;
    const sales = await this.db.rows<any>(
      `SELECT s.id, s.sale_no, s.price_kobo, s.created_at::date AS on_date, s.status, p.plot_number, e.name AS estate FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE s.client_id = $1 AND ($2::uuid IS NULL OR s.id = $2) AND s.status <> 'cancelled' ORDER BY s.created_at`, [client.id, o.sale_id ?? null]);
    type E = { date: string; ref: string; description: string; charge: number; payment: number; order: number };
    const all: E[] = [];
    for (const s of sales) all.push({ date: String(s.on_date).slice(0, 10), ref: s.sale_no, description: `Plot ${s.plot_number}, ${s.estate} – contract price`, charge: Number(s.price_kobo), payment: 0, order: 0 });
    const pays = await this.db.rows<any>(
      `SELECT cp.receipt_ref, cp.external_ref, cp.amount_kobo, coalesce(cp.paid_on, cp.confirmed_at::date) AS on_date, cp.held_as_deposit, s.sale_no FROM client_payments cp JOIN sales s ON s.id = cp.sale_id
        WHERE cp.status = 'confirmed' AND s.client_id = $1 AND ($2::uuid IS NULL OR s.id = $2) ORDER BY coalesce(cp.paid_on, cp.confirmed_at::date), cp.created_at`, [client.id, o.sale_id ?? null]);
    for (const p of pays) all.push({ date: String(p.on_date).slice(0, 10), ref: p.receipt_ref ?? p.external_ref, description: `Payment received for ${p.sale_no}`, charge: 0, payment: Number(p.amount_kobo), order: 1 });
    if (!o.sale_id) {
      const invs = await this.db.rows<any>(`SELECT id, invoice_no, description, total_kobo, issue_date FROM invoices WHERE status IN ('issued','part_paid','paid') AND (customer_ref = $1 OR lower(customer_name) = lower($2)) ORDER BY issue_date`, [client.id, client.name]);
      for (const i of invs) {
        all.push({ date: String(i.issue_date).slice(0, 10), ref: i.invoice_no, description: i.description || 'Invoice', charge: Number(i.total_kobo), payment: 0, order: 0 });
        const ip = await this.db.rows<any>(`SELECT receipt_no, amount_kobo, paid_on FROM invoice_payments WHERE invoice_id = $1 AND status = 'confirmed' ORDER BY paid_on`, [i.id]);
        for (const x of ip) all.push({ date: String(x.paid_on).slice(0, 10), ref: x.receipt_no ?? i.invoice_no, description: `Payment for ${i.invoice_no}`, charge: 0, payment: Number(x.amount_kobo), order: 1 });
      }
    }
    all.sort((a, b) => (a.date === b.date ? a.order - b.order : a.date < b.date ? -1 : 1));
    let bal = 0, bf = 0; const lines: any[] = []; let charges = 0, payments = 0;
    for (const e of all) {
      if (e.date > to) continue;
      bal += e.charge - e.payment;
      if (e.date < from) { bf = bal; continue; }
      charges += e.charge; payments += e.payment; lines.push({ ...e, balance_kobo: bal });
    }
    const next = await this.db.rows<any>(
      `SELECT i.due_date, i.amount_kobo - i.paid_kobo AS due_kobo, s.sale_no FROM sale_installments i JOIN sales s ON s.id = i.sale_id
        WHERE s.client_id = $1 AND ($2::uuid IS NULL OR s.id = $2) AND s.status IN ('active','completed') AND i.paid_kobo < i.amount_kobo ORDER BY i.due_date, i.seq`, [client.id, o.sale_id ?? null]);
    const overdue = next.filter((n) => String(n.due_date).slice(0, 10) < today()).reduce((s, n) => s + Number(n.due_kobo), 0);
    const bank = await this.db.one<any>(`SELECT name, bank_name, account_no, account_name FROM bank_accounts WHERE active AND account_no IS NOT NULL ORDER BY (ledger_account_code = '1010') DESC, created_at LIMIT 1`);
    return {
      client, from, to, contracts: sales.map((s) => ({ id: s.id, sale_no: s.sale_no, plot: `Plot ${s.plot_number}, ${s.estate}` })), brought_forward_kobo: bf, lines,
      totals: { charges_kobo: charges, payments_kobo: payments, balance_kobo: bal }, overdue_kobo: overdue,
      next_payments: next.filter((n) => String(n.due_date).slice(0, 10) >= today()).slice(0, 6).map((n) => ({ due_date: String(n.due_date).slice(0, 10), amount_kobo: Number(n.due_kobo), sale_no: n.sale_no })),
      pay_to: bank ? { bank: bank.bank_name, account_no: bank.account_no, account_name: bank.account_name ?? bank.name } : null,
    };
  }

  // ───────── receivables aging (20.8) ─────────

  /**
   * Everything a client still owes on a date, by how long it has been unpaid. Payments are applied to a sale's instalments oldest first. The total is
   * compared with the ledger's 1100 balance, which it must equal.
   */
  async aging(asAt = today()) {
    const bucket = (days: number) => (days <= 0 ? 'current' : days <= 30 ? 'd30' : days <= 60 ? 'd60' : days <= 90 ? 'd90' : 'over90');
    const clients = new Map<string, any>();
    const add = (key: string, name: string, ref: string, due: string, amount: number) => {
      if (amount <= 0) return;
      const c = clients.get(key) ?? { client_id: key, client: name, refs: new Set<string>(), current: 0, d30: 0, d60: 0, d90: 0, over90: 0, total_kobo: 0 };
      c.refs.add(ref); c[bucket(daysBetween(due, asAt))] += amount; c.total_kobo += amount; clients.set(key, c);
    };
    const sales = await this.db.rows<any>(
      `SELECT s.id, s.sale_no, s.price_kobo, s.created_at::date AS on_date, c.id AS client_id, c.name FROM sales s JOIN clients c ON c.id = s.client_id
        WHERE s.recognised_at IS NOT NULL AND s.recognised_at::date <= $1 AND s.status IN ('active','completed') AND s.created_at::date <= $1`, [asAt]);
    for (const s of sales) {
      const paid = Number((await this.db.one<any>(`SELECT coalesce(sum(amount_kobo),0)::bigint AS n FROM client_payments WHERE sale_id = $1 AND status = 'confirmed' AND coalesce(paid_on, confirmed_at::date) <= $2`, [s.id, asAt]))!.n);
      const inst = await this.db.rows<any>(`SELECT due_date, amount_kobo FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [s.id]);
      const items = inst.map((i) => ({ due: String(i.due_date).slice(0, 10), amount: Number(i.amount_kobo) }));
      const covered = items.reduce((t, i) => t + i.amount, 0);
      if (covered < Number(s.price_kobo)) items.push({ due: String(s.on_date).slice(0, 10), amount: Number(s.price_kobo) - covered });      // no schedule for part of the price: owed since the contract
      let left = paid;
      for (const it of items) { const take = Math.min(left, it.amount); left -= take; add(s.client_id, s.name, s.sale_no, it.due, it.amount - take); }
    }
    const invs = await this.db.rows<any>(`SELECT i.id, i.invoice_no, i.customer_name, i.customer_ref, i.total_kobo, i.due_date, cl.id AS client_id FROM invoices i LEFT JOIN clients cl ON (cl.id::text = i.customer_ref) WHERE i.status IN ('issued','part_paid','paid') AND i.issue_date <= $1`, [asAt]);
    for (const i of invs) {
      const paid = Number((await this.db.one<any>(`SELECT coalesce(sum(amount_kobo),0)::bigint AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'confirmed' AND paid_on <= $2`, [i.id, asAt]))!.n);
      add(i.client_id ?? 'name:' + i.customer_name, i.customer_name, i.invoice_no, String(i.due_date).slice(0, 10), Number(i.total_kobo) - paid);
    }
    const rows = [...clients.values()].map((c) => ({ ...c, refs: [...c.refs] })).sort((a, b) => b.total_kobo - a.total_kobo);
    const totals = rows.reduce((t, r) => ({ current: t.current + r.current, d30: t.d30 + r.d30, d60: t.d60 + r.d60, d90: t.d90 + r.d90, over90: t.over90 + r.over90, total_kobo: t.total_kobo + r.total_kobo }), { current: 0, d30: 0, d60: 0, d90: 0, over90: 0, total_kobo: 0 });
    const acc = (await this.saleAccounts()).receivable;
    const led = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.code = $1 AND j.entry_date <= $2`, [acc, asAt]);
    return { as_at: asAt, rows, totals, ledger_account: acc, ledger_balance_kobo: Number(led!.n), difference_kobo: totals.total_kobo - Number(led!.n), matches_ledger: totals.total_kobo === Number(led!.n) };
  }
}
