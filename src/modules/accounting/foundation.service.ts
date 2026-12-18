import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { LedgerService } from '../finance/ledger.service';
import { registerChartBanks } from './bank-register';

const NORMAL_DEBIT = new Set(['asset', 'expense']);
type Row = { id: string; code: string; name: string; type: string; sub_type: string | null; is_control: boolean; bank_group: string | null; category?: string | null; parent_id: string | null; active: boolean; description: string | null; default_tax_code_id: string | null; debit_kobo: number; credit_kobo: number };

/**
 * The accounting foundation (specification sections 3, 6, 15, 20.1 to 20.3): balances that follow the financial year, the five summary cards,
 * an account's ledger with a running balance, opening balances, and the trial balance, income statement and balance sheet in the specified layout.
 * Income and expense accounts start at zero each financial year; asset, liability and equity accounts carry forward.
 */
@Injectable()
export class AccountingFoundationService {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService) {}

  // ───────── accounts ─────────

  /** The code range each account type lives in (specification 6.2), so a code tells you what kind of account it is. */
  static RANGES: Record<string, [number, number][]> = { asset: [[1000, 1999]], liability: [[2000, 2999]], equity: [[3000, 3999]], income: [[4000, 4999]], expense: [[5000, 8999]] };
  static SUB_TYPES = ['bank', 'investment', 'cash', 'receivable', 'inventory', 'prepayment', 'tax', 'fixed_asset', 'accumulated_depreciation', 'other_current_asset', 'payable', 'accrual', 'customer_deposit', 'loan', 'other_liability', 'capital', 'retained_earnings', 'opening_balance', 'sales', 'other_income', 'cost_of_sales', 'operating_expense', 'finance_cost', 'income_tax'];
  private static typeOf(sub: string): string | null { return ({ bank: 'asset', investment: 'asset', cash: 'asset', receivable: 'asset', inventory: 'asset', prepayment: 'asset', tax: null, fixed_asset: 'asset', accumulated_depreciation: 'asset', other_current_asset: 'asset', payable: 'liability', accrual: 'liability', customer_deposit: 'liability', loan: 'liability', other_liability: 'liability', capital: 'equity', retained_earnings: 'equity', opening_balance: 'equity', sales: 'income', other_income: 'income', cost_of_sales: 'expense', operating_expense: 'expense', finance_cost: 'expense', income_tax: 'expense' } as any)[sub] ?? null; }

  private checkAccount(a: { code: string; type: string; sub_type?: string | null; bank_group?: string | null }) {
    const n = Number(a.code); const ok = (AccountingFoundationService.RANGES[a.type] ?? []).some(([lo, hi]) => n >= lo && n <= hi);
    if (!ok) throw new BadRequestException(`Code ${a.code} is outside the range for ${a.type} accounts (${(AccountingFoundationService.RANGES[a.type] ?? []).map(([lo, hi]) => `${lo} to ${hi}`).join(', ')})`);
    if (a.sub_type) {
      if (!AccountingFoundationService.SUB_TYPES.includes(a.sub_type)) throw new BadRequestException(`Unknown sub-type ${a.sub_type}`);
      const t = AccountingFoundationService.typeOf(a.sub_type); if (t && t !== a.type) throw new BadRequestException(`Sub-type ${a.sub_type} belongs to ${t} accounts`);
    }
    if (a.bank_group && a.sub_type !== 'bank') throw new BadRequestException('Only a bank account can be put in the Operations, Sub-operations, Savings, Investments or Development group');
  }

  private defaultSub(type: string, code: string): string {
    const n = Number(code);
    if (type === 'asset') return n < 1500 ? 'other_current_asset' : 'fixed_asset';
    if (type === 'liability') return n < 2500 ? 'payable' : 'loan';
    if (type === 'equity') return 'capital'; if (type === 'income') return 'other_income';
    return n < 6000 ? 'cost_of_sales' : n >= 8000 ? 'finance_cost' : 'operating_expense';
  }

  /** What the form calls an account: the kinds an accountant adds. Operations, Development and Savings are bank accounts; Investment is an asset. */
  static KINDS: Record<string, { type: string; sub: string; group?: string; range: [number, number] }> = {
    operations: { type: 'asset', sub: 'bank', group: 'operations', range: [1010, 1049] }, sub_operations: { type: 'asset', sub: 'bank', group: 'sub_operations', range: [1010, 1049] }, development: { type: 'asset', sub: 'bank', group: 'development', range: [1010, 1049] },
    investments: { type: 'asset', sub: 'bank', group: 'investments', range: [1010, 1049] },
    savings: { type: 'asset', sub: 'bank', group: 'savings', range: [1060, 1099] }, investment: { type: 'asset', sub: 'investment', range: [1400, 1499] },
    income: { type: 'income', sub: 'other_income', range: [4100, 4899] }, expense: { type: 'expense', sub: 'operating_expense', range: [6000, 6999] },
  };

  /** The next free code for a kind of account: ten after the highest in its range, or the first gap when the range is full. */
  async nextCode(kind: string): Promise<string> {
    const k = AccountingFoundationService.KINDS[kind]; if (!k) throw new BadRequestException('Choose what kind of account this is');
    const [lo, hi] = k.range;
    const used = new Set((await this.db.rows<{ code: string }>(`SELECT code FROM accounts WHERE code ~ '^[0-9]{4}$' AND code::int BETWEEN $1 AND $2`, [lo, hi])).map((r) => Number(r.code)));
    const top = Math.max(lo - 10, ...used);
    for (let n = Math.ceil((top + 1) / 10) * 10; n <= hi; n += 10) if (!used.has(n)) return String(n);
    for (let n = lo; n <= hi; n++) if (!used.has(n)) return String(n);
    throw new ConflictException('There is no room for another account of this kind. Ask for the range to be widened.');
  }

  /** The names added as sub-types so far, for each kind, so the form can offer them again. */
  async subTypes() {
    const rows = await this.db.rows<any>(`SELECT category, type, sub_type, bank_group FROM accounts WHERE category IS NOT NULL AND category <> '' GROUP BY category, type, sub_type, bank_group ORDER BY category`);
    const out: Record<string, string[]> = {};
    for (const r of rows) { const kind = AccountingFoundationService.kindOf(r); (out[kind] ??= []); if (!out[kind].includes(r.category)) out[kind].push(r.category); }
    return out;
  }

  static kindOf(a: { type: string; sub_type: string | null; bank_group?: string | null }): string {
    if (a.sub_type === 'bank') return a.bank_group ?? 'operations';
    if (a.sub_type === 'investment') return 'investment';
    return a.type;
  }

  async createAccount(dto: { code?: string; name: string; type?: string; kind?: string; category?: string | null; sub_type?: string; parent_code?: string; is_control?: boolean; bank_group?: string | null; description?: string; default_tax_code_id?: string | null }) {
    let type = dto.type, sub = dto.sub_type, group = dto.bank_group ?? null, code = dto.code;
    if (dto.kind) {
      const k = AccountingFoundationService.KINDS[dto.kind]; if (!k) throw new BadRequestException('Choose what kind of account this is');
      type = k.type; sub = k.sub; group = k.group ?? null; code = code || (await this.nextCode(dto.kind));
    }
    if (!type) throw new BadRequestException('Choose what kind of account this is');
    if (!code) throw new BadRequestException('An account code is four digits');
    sub = sub ?? this.defaultSub(type, code);
    this.checkAccount({ code, type, sub_type: sub, bank_group: group });
    if (await this.db.one(`SELECT 1 FROM accounts WHERE code = $1`, [code])) throw new ConflictException(`Account ${code} already exists`);
    if (await this.db.one(`SELECT 1 FROM accounts WHERE lower(name) = lower($1)`, [dto.name.trim()])) throw new ConflictException(`There is already an account called ${dto.name.trim()}`);
    let parent: string | null = null;
    if (dto.parent_code) { const p = await this.db.one<{ id: string; type: string }>(`SELECT id, type FROM accounts WHERE code = $1`, [dto.parent_code]); if (!p) throw new BadRequestException(`Parent account ${dto.parent_code} does not exist`); if (p.type !== type) throw new BadRequestException('A parent account must be of the same type'); parent = p.id; }
    if (dto.default_tax_code_id && !(await this.db.one(`SELECT 1 FROM tax_codes WHERE id = $1`, [dto.default_tax_code_id]))) throw new BadRequestException('That tax code does not exist');
    const row = await this.db.one(`INSERT INTO accounts (company_id, code, name, type, sub_type, parent_id, is_control, bank_group, description, default_tax_code_id, category) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, code, dto.name.trim(), type, sub, parent, dto.is_control ?? false, group, dto.description ?? null, dto.default_tax_code_id ?? null, dto.category?.trim() || null]);
    await this.audit.record({ action: 'account.created', entity: 'account', entityId: row.id, after: row });
    if (sub === 'bank') await registerChartBanks(this.db, row.code);
    return row;
  }

  /** Name, description, sub-type, parent, control flag, bank group and active flag can change. The code and type cannot once the account has postings. */
  async updateAccount(code: string, dto: { name?: string; category?: string | null; sub_type?: string; parent_code?: string | null; is_control?: boolean; bank_group?: string | null; description?: string | null; active?: boolean; default_tax_code_id?: string | null }) {
    const a = await this.db.one<any>(`SELECT * FROM accounts WHERE code = $1`, [code]);
    if (!a) throw new NotFoundException('Account not found');
    const next = { code, type: a.type, sub_type: dto.sub_type ?? a.sub_type, bank_group: dto.bank_group === undefined ? a.bank_group : dto.bank_group };
    if (dto.sub_type !== undefined && dto.sub_type !== a.sub_type && (await this.db.one(`SELECT 1 FROM journal_lines WHERE account_id = $1 LIMIT 1`, [a.id]))) throw new ConflictException('This account has postings, so its sub-type can no longer change');
    this.checkAccount(next);
    let parent = a.parent_id;
    if (dto.parent_code !== undefined) {
      if (dto.parent_code === null) parent = null; else { const p = await this.db.one<any>(`SELECT id, type FROM accounts WHERE code = $1`, [dto.parent_code]); if (!p) throw new BadRequestException(`Parent account ${dto.parent_code} does not exist`); if (p.type !== a.type || p.id === a.id) throw new BadRequestException('A parent account must be another account of the same type'); parent = p.id; }
    }
    const tax = dto.default_tax_code_id === undefined ? a.default_tax_code_id : dto.default_tax_code_id;
    if (tax && !(await this.db.one(`SELECT 1 FROM tax_codes WHERE id = $1`, [tax]))) throw new BadRequestException('That tax code does not exist');
    const row = await this.db.one(`UPDATE accounts SET name = $2, sub_type = $3, parent_id = $4, is_control = $5, bank_group = $6, description = $7, active = $8, default_tax_code_id = $9, category = $10 WHERE id = $1 RETURNING *`,
      [a.id, dto.name ?? a.name, next.sub_type, parent, dto.is_control ?? a.is_control, next.bank_group, dto.description === undefined ? a.description : dto.description, dto.active ?? a.active, tax, dto.category === undefined ? a.category : (dto.category?.trim() || null)]);
    await this.audit.record({ action: 'account.updated', entity: 'account', entityId: a.id, before: a, after: row });
    if (row.sub_type === 'bank') {      // the bank record follows the chart account: same name, and one exists
      await registerChartBanks(this.db, code);
      if (row.name !== a.name) await this.db.query(`UPDATE bank_accounts SET name = $2 WHERE ledger_account_code = $1`, [code, row.name]);
    }
    return row;
  }

  // ───────── the financial year ─────────

  async fyStartMonth(): Promise<number> { return (await this.db.one<{ m: number }>(`SELECT fy_start_month AS m FROM companies WHERE id = $1`, [this.db.companyId]))!.m; }

  /** The financial year holding a date: named by the year it ends in (FY2027 = 1 Jul 2026 to 30 Jun 2027), with its first and last day. */
  async fyOf(date: string) {
    const start = await this.fyStartMonth(); const d = new Date(date + 'T00:00:00Z');
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const startYear = start === 1 ? y : m >= start ? y : y - 1;
    const from = new Date(Date.UTC(startYear, start - 1, 1)), to = new Date(Date.UTC(startYear + 1, start - 1, 0));
    const iso = (x: Date) => x.toISOString().slice(0, 10);
    const endYear = to.getUTCFullYear();
    return { fy: endYear, label: start === 1 ? `FY${endYear}` : `FY${startYear}/${String(endYear).slice(2)}`, from: iso(from), to: iso(to) };
  }

  /** The financial years that have postings, plus the current one, newest first. */
  async years() {
    const rows = await this.db.rows<{ d: string }>(`SELECT DISTINCT entry_date::text AS d FROM journals`);
    const seen = new Map<number, any>();
    for (const r of [{ d: today() }, ...rows]) { const f = await this.fyOf(r.d); seen.set(f.fy, f); }
    return [...seen.values()].sort((a, b) => b.fy - a.fy);
  }

  // ───────── balances ─────────

  /**
   * Every account's debit and credit totals up to a date. Balance-sheet accounts run from the beginning; income and expense accounts only from the start
   * of the financial year holding the date, so a new year starts them at zero. `estate_id` and `department_id` narrow income and expense lines.
   */
  async balances(asOf: string, o: { estate_id?: string; department_id?: string; from?: string } = {}): Promise<Row[]> {
    const fy = await this.fyOf(asOf); const from = o.from ?? fy.from;
    const p: any[] = [asOf, from]; const tag: string[] = [];
    if (o.estate_id) { p.push(o.estate_id); tag.push(`l.estate_id = $${p.length}`); }
    if (o.department_id) { p.push(o.department_id); tag.push(`l.department_id = $${p.length}`); }
    return this.db.rows<Row>(
      `SELECT a.id, a.code, a.name, a.type, a.sub_type, a.is_control, a.bank_group, a.category, a.parent_id, a.active, a.description, a.default_tax_code_id, coalesce(sum(x.debit_kobo),0)::bigint AS debit_kobo, coalesce(sum(x.credit_kobo),0)::bigint AS credit_kobo
         FROM accounts a LEFT JOIN (
           SELECT l.account_id, l.debit_kobo, l.credit_kobo FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts b ON b.id = l.account_id
            WHERE j.entry_date <= $1 AND (b.type IN ('asset','liability','equity') OR (j.entry_date >= $2 ${tag.length ? 'AND ' + tag.join(' AND ') : ''}))
         ) x ON x.account_id = a.id GROUP BY a.id ORDER BY a.code`, p);
  }

  /** What an account shows: the balance on its normal side. A negative figure is a balance on the wrong side. */
  static shown(r: Pick<Row, 'type' | 'debit_kobo' | 'credit_kobo'>) { const raw = Number(r.debit_kobo) - Number(r.credit_kobo); return NORMAL_DEBIT.has(r.type) ? raw : -raw; }

  /** Accounts with a balance on the wrong side (a bank in credit, a payable in debit) so the page can show them in red. */
  private shownSum(rows: Row[], type: string) { return rows.filter((r) => r.type === type).reduce((s, r) => s + AccountingFoundationService.shown(r), 0); }
  wrongSide(rows: Row[]) { return rows.filter((r) => AccountingFoundationService.shown(r) < 0 && !['accumulated_depreciation', 'opening_balance'].includes(r.sub_type ?? '')).map((r) => ({ code: r.code, name: r.name, type: r.type, balance_kobo: AccountingFoundationService.shown(r) })); }

  // ───────── the five cards ─────────

  async summary(fyYear?: number) {
    const years = await this.years();
    const fy = years.find((y) => y.fy === fyYear) ?? (await this.fyOf(today()));
    const asOf = fy.to < today() ? fy.to : today();
    const pos = await this.position(asOf);
    const cash = pos.rows.filter((r) => ['bank', 'cash'].includes(r.sub_type ?? ''));
    const sumBy = (f: (r: Row) => boolean) => cash.filter(f).reduce((s, r) => s + AccountingFoundationService.shown(r), 0);
    const pending = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM manual_journals WHERE status = 'pending'`))!.n;
    return {
      fy: fy.fy, label: fy.label, from: fy.from, to: fy.to, as_of: asOf, years, journals_awaiting_approval: pending,
      assets_kobo: pos.assets, liabilities_kobo: pos.liabilities, equity_kobo: pos.equity, profit_kobo: pos.profit,
      cash_kobo: sumBy(() => true), cash_operations_kobo: sumBy((r) => r.bank_group === 'operations'), cash_development_kobo: sumBy((r) => r.bank_group === 'development'), cash_savings_kobo: sumBy((r) => r.bank_group === 'savings'), cash_sub_operations_kobo: sumBy((r) => r.bank_group === 'sub_operations'), cash_investments_kobo: sumBy((r) => r.bank_group === 'investments'), cash_petty_kobo: sumBy((r) => r.sub_type === 'cash'),
      income_kobo: this.shownSum(pos.rows, 'income'), expenses_kobo: this.shownSum(pos.rows, 'expense'),
      accounts_by_type: { asset: pos.rows.filter((r) => r.type === 'asset' && Number(r.debit_kobo) + Number(r.credit_kobo)).length, liability: pos.rows.filter((r) => r.type === 'liability' && Number(r.debit_kobo) + Number(r.credit_kobo)).length },
      wrong_side: this.wrongSide(pos.rows),
    };
  }

  /** The financial position on a date: totals, with this year's profit and any earlier profit not yet closed into retained earnings added to equity. */
  async position(asOf: string, o: { estate_id?: string; department_id?: string } = {}) {
    const rows = await this.balances(asOf, o);
    const fy = await this.fyOf(asOf);
    const sum = (types: string[]) => rows.filter((r) => types.includes(r.type)).reduce((s, r) => s + AccountingFoundationService.shown(r), 0);
    const profit = sum(['income']) - sum(['expense']);
    // profit from earlier years that has not been closed into retained earnings stays in equity
    const prior = await this.db.one<{ n: string }>(
      `SELECT coalesce(sum(l.credit_kobo - l.debit_kobo), 0)::bigint AS n
         FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.type IN ('income','expense') AND j.entry_date < $1`, [fy.from]);
    const priorEarnings = Number(prior!.n);
    const equityAccounts = sum(['equity']);
    return { rows, fy, assets: sum(['asset']), liabilities: sum(['liability']), equity: equityAccounts + priorEarnings + profit, profit, prior_earnings: priorEarnings, equity_accounts: equityAccounts };
  }

  // ───────── an account's ledger ─────────

  async accountLedger(code: string, from?: string, to?: string) {
    const a = await this.db.one<any>(`SELECT id, code, name, type, sub_type, is_control, active, description, parent_id, bank_group, category, default_tax_code_id FROM accounts WHERE code = $1`, [code]);
    if (!a) throw new NotFoundException('Account not found');
    const end = to ?? today(); const fy = await this.fyOf(end); const start = from ?? fy.from;
    const sign = NORMAL_DEBIT.has(a.type) ? 1 : -1;
    // income and expense accounts open at zero on the first day of their financial year
    const baseFrom = ['income', 'expense'].includes(a.type) ? (await this.fyOf(start)).from : '0001-01-01';
    const open = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.account_id = $1 AND j.entry_date < $2 AND j.entry_date >= $3`, [a.id, start, baseFrom]);
    const lines = await this.db.rows<any>(
      `SELECT j.id AS journal_id, j.journal_no, j.entry_date::text AS date, coalesce(l.memo, j.memo) AS description, j.source_type, l.estate_id, l.department_id, e.name AS estate, d.name AS department, l.debit_kobo, l.credit_kobo
         FROM journal_lines l JOIN journals j ON j.id = l.journal_id LEFT JOIN estates e ON e.id = l.estate_id LEFT JOIN departments d ON d.id = l.department_id
        WHERE l.account_id = $1 AND j.entry_date BETWEEN $2 AND $3 ORDER BY j.entry_date, j.journal_no, l.id`, [a.id, start, end]);
    let run = sign * Number(open!.n); const opening = run;
    const out = lines.map((l) => { run += sign * (Number(l.debit_kobo) - Number(l.credit_kobo)); return { ...l, debit_kobo: Number(l.debit_kobo), credit_kobo: Number(l.credit_kobo), balance_kobo: run }; });
    return { account: a, from: start, to: end, opening_kobo: opening, closing_kobo: run, wrong_side: run < 0, lines: out };
  }

  // ───────── opening balances ─────────

  /** The opening-balance journals already posted, and what is still sitting in 3900 Opening Balance Equity (it must be zero when finished). */
  async openingStatus() {
    const journals = await this.db.rows<any>(`SELECT id, journal_no, entry_date::text AS date, memo FROM journals WHERE source_type = 'opening_balance' ORDER BY entry_date`);
    const r = await this.db.one<{ n: string }>(`SELECT coalesce(sum(l.credit_kobo - l.debit_kobo),0)::bigint AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '3900'`);
    return { journals, opening_balance_equity_kobo: Number(r!.n), finished: Number(r!.n) === 0 };
  }

  /**
   * Posts the opening balances as one journal dated the start date. One line per account, debit or credit; any difference between the two sides goes
   * to 3900 Opening Balance Equity, which is cleared when client, supplier, asset and plot balances are entered. Only balance-sheet accounts are accepted:
   * income and expense start at zero.
   */
  async postOpening(input: { as_at: string; lines: { account_code: string; debit_kobo?: number; credit_kobo?: number }[] }, actor: { id: string }) {
    if (!input.lines.length) throw new BadRequestException('Add at least one account');
    const codes = [...new Set(input.lines.map((l) => l.account_code))];
    if (codes.length !== input.lines.length) throw new BadRequestException('Each account can appear once');
    const accts = await this.db.rows<any>(`SELECT code, type FROM accounts WHERE code = ANY($1::text[])`, [codes]);
    for (const c of codes) { const a = accts.find((x) => x.code === c); if (!a) throw new BadRequestException(`Account ${c} does not exist`); if (!['asset', 'liability', 'equity'].includes(a.type)) throw new BadRequestException(`${c} is an income or expense account. These start at zero each year, so they have no opening balance.`); if (c === '3900') throw new BadRequestException('3900 Opening Balance Equity is filled in by the system'); }
    const lines = input.lines.filter((l) => (l.debit_kobo ?? 0) + (l.credit_kobo ?? 0) > 0);
    for (const l of lines) if ((l.debit_kobo ?? 0) > 0 && (l.credit_kobo ?? 0) > 0) throw new BadRequestException(`${l.account_code}: enter a debit or a credit, not both`);
    const dr = lines.reduce((s, l) => s + (l.debit_kobo ?? 0), 0), cr = lines.reduce((s, l) => s + (l.credit_kobo ?? 0), 0);
    const diff = dr - cr; const posted: any[] = lines.map((l) => ({ account_code: l.account_code, debit_kobo: l.debit_kobo ?? 0, credit_kobo: l.credit_kobo ?? 0, memo: 'Opening balance' }));
    if (diff !== 0) posted.push({ account_code: '3900', debit_kobo: diff < 0 ? -diff : 0, credit_kobo: diff > 0 ? diff : 0, memo: 'Difference to Opening Balance Equity' });
    if (posted.length < 2) throw new BadRequestException('Add at least two accounts');
    const r = await this.ledger.post({ date: input.as_at, memo: `Opening balances as at ${input.as_at}`, sourceType: 'opening_balance', sourceId: input.as_at, lines: posted });
    if (!r.created) throw new ConflictException(`Opening balances for ${input.as_at} are already posted. Reverse that journal first to enter them again.`);
    await this.audit.record({ action: 'accounting.opening_balances_posted', entity: 'journal', entityId: r.journal.id, meta: { as_at: input.as_at, accounts: lines.length, difference_kobo: diff, by: actor.id } });
    return { journal: r.journal, difference_to_3900_kobo: diff, ...(await this.openingStatus()) };
  }

  /** Principal of loan instalments still unpaid on a date and due within the next twelve months (or already overdue). */
  async loanCurrentPortion(asAt: string) {
    const r = await this.db.one<{ n: string }>(`SELECT coalesce(sum(principal_kobo), 0)::bigint AS n FROM loan_installments WHERE (paid_on IS NULL OR paid_on > $1::date) AND due_date <= ($1::date + interval '12 months')`, [asAt]);
    return Number(r!.n);
  }

  /** Every asset account with its balance on a date, grouped the way the balance sheet groups them (specification 12.1). */
  async assetsOverview(asAt: string) {
    const rows = (await this.balances(asAt)).filter((r) => r.type === 'asset');
    const val = (r: Row) => AccountingFoundationService.shown(r);
    const g = (key: string, label: string, accounts: Row[], note: string) => { const list = accounts.map((r) => ({ code: r.code, name: r.name, balance_kobo: val(r) })).filter((r) => r.balance_kobo !== 0); return { key, label, note, accounts: list, total_kobo: list.reduce((s, r) => s + r.balance_kobo, 0) }; };
    const fixed = rows.filter((r) => ['fixed_asset'].includes(r.sub_type ?? '')), accum = rows.filter((r) => r.sub_type === 'accumulated_depreciation');
    const groups = [
      (() => { const list = [...fixed.map((r) => ({ code: r.code, name: r.name, balance_kobo: val(r) })), ...accum.map((r) => ({ code: r.code, name: r.name, balance_kobo: val(r) }))].filter((r) => r.balance_kobo !== 0); return { key: 'non_current', label: 'Non-current assets', note: 'Vehicles, office equipment, less accumulated depreciation', accounts: list, total_kobo: list.reduce((s, r) => s + r.balance_kobo, 0) }; })(),
      g('inventory', 'Inventory', rows.filter((r) => r.sub_type === 'inventory'), 'Plots held for sale, estate development in progress'),
      g('receivables', 'Trade receivables', rows.filter((r) => r.sub_type === 'receivable'), 'Client balances'),
      g('prepayments', 'Prepayments', rows.filter((r) => ['prepayment', 'tax', 'other_current_asset'].includes(r.sub_type ?? '')), 'Rent and insurance paid in advance, input VAT'),
      g('cash', 'Cash and bank', rows.filter((r) => ['bank', 'cash'].includes(r.sub_type ?? '')), 'Operations banks, development banks, petty cash'),
    ];
    return { as_at: asAt, groups, total_kobo: groups.reduce((s, x) => s + x.total_kobo, 0) };
  }

  // ───────── year-end close (15.3) ─────────

  /** Which financial years have been closed into retained earnings. */
  async closedYears() {
    return (await this.db.rows<any>(`SELECT source_id, journal_no, entry_date::text AS entry_date FROM journals WHERE source_type = 'year_end_close' ORDER BY entry_date`)).map((r) => ({ fy: Number(String(r.source_id).replace('FY', '')), journal_no: r.journal_no, date: r.entry_date }));
  }

  /**
   * Moves a finished year's profit into 3020 Retained Earnings: every income and expense account is brought to zero by one journal dated the last day of the year, and
   * the difference goes to retained earnings. The year's income statement leaves this journal out. Next year's income and expense accounts start at zero.
   */
  async closeYear(fyYear: number, userId: string) {
    const fy = (await this.years()).find((y) => y.fy === fyYear);
    if (!fy) throw new NotFoundException('That financial year has no postings');
    if (fy.to >= today()) throw new ConflictException(`${fy.label} has not ended yet. The year can be closed after ${fy.to}.`);
    if ((await this.closedYears()).some((y) => y.fy === fy.fy)) throw new ConflictException(`${fy.label} is already closed`);
    const pending = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM manual_journals WHERE status = 'pending' AND entry_date BETWEEN $1 AND $2`, [fy.from, fy.to]))!.n;
    if (pending) throw new ConflictException(`${pending} manual journal${pending === 1 ? ' is' : 's are'} still waiting for approval in ${fy.label}`);
    const rows = await this.db.rows<any>(
      `SELECT a.code, a.type, coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint AS net FROM accounts a JOIN journal_lines l ON l.account_id = a.id JOIN journals j ON j.id = l.journal_id
        WHERE a.type IN ('income','expense') AND j.entry_date BETWEEN $1 AND $2 GROUP BY a.id HAVING coalesce(sum(l.debit_kobo - l.credit_kobo), 0) <> 0 ORDER BY a.code`, [fy.from, fy.to]);
    if (!rows.length) throw new ConflictException(`There is no income or expense in ${fy.label} to close`);
    const lines: any[] = []; let profit = 0;
    for (const r of rows) {
      const net = Number(r.net);                      // debit - credit: an expense is positive, income is negative
      lines.push(net > 0 ? { account_code: r.code, credit_kobo: net, memo: `Close ${fy.label}` } : { account_code: r.code, debit_kobo: -net, memo: `Close ${fy.label}` });
      profit -= net;
    }
    lines.push(profit >= 0 ? { account_code: '3020', credit_kobo: profit, memo: `Profit of ${fy.label}` } : { account_code: '3020', debit_kobo: -profit, memo: `Loss of ${fy.label}` });
    const r = await this.ledger.post({ date: fy.to, memo: `Year-end close ${fy.label}: profit moved to retained earnings`, sourceType: 'year_end_close', sourceId: `FY${fy.fy}`, lines });
    await this.audit.record({ action: 'year.closed', entity: 'journal', entityId: r.journal.id, meta: { fy: fy.label, profit_kobo: profit, accounts: rows.length, by: userId } });
    return { fy: fy.fy, label: fy.label, profit_kobo: profit, journal: r.journal, accounts_closed: rows.length };
  }

  // ───────── the three statements in the specified layout ─────────

  async trialBalance(asOf: string, o: { hide_zero?: boolean; estate_id?: string; department_id?: string } = {}) {
    const rows = await this.balances(asOf, o);
    // earlier years' profit that has not been closed yet sits in retained earnings (3020) so the trial balance still balances
    if (!o.estate_id && !o.department_id) {
      const prior = (await this.position(asOf)).prior_earnings; const re = rows.find((r) => r.code === '3020');
      if (prior && re) { if (prior > 0) re.credit_kobo = Number(re.credit_kobo) + prior; else re.debit_kobo = Number(re.debit_kobo) - prior; }
    }
    const accounts = rows.map((r) => { const net = Number(r.debit_kobo) - Number(r.credit_kobo); return { code: r.code, name: r.name, type: r.type, debit_kobo: net > 0 ? net : 0, credit_kobo: net < 0 ? -net : 0, wrong_side: AccountingFoundationService.shown(r) < 0 && !['accumulated_depreciation', 'opening_balance'].includes(r.sub_type ?? '') }; })
      .filter((a) => !(o.hide_zero ?? true) || a.debit_kobo || a.credit_kobo);
    const debit = accounts.reduce((s, a) => s + a.debit_kobo, 0), credit = accounts.reduce((s, a) => s + a.credit_kobo, 0);
    return { as_at: asOf, fy: (await this.fyOf(asOf)).label, accounts, totals: { debit_kobo: debit, credit_kobo: credit }, balanced: debit === credit };
  }

  /** Income minus expenses for a period, grouped as revenue, cost of sales, gross profit, other income, operating expenses, finance costs and tax; with an optional comparison period. */
  async incomeStatement(from: string, to: string, o: { compare_from?: string; compare_to?: string; estate_id?: string; department_id?: string } = {}) {
    const load = async (f: string, t: string) => {
      const p: any[] = [f, t]; const tag: string[] = [];
      if (o.estate_id) { p.push(o.estate_id); tag.push(`l.estate_id = $${p.length}`); }
      if (o.department_id) { p.push(o.department_id); tag.push(`l.department_id = $${p.length}`); }
      return this.db.rows<any>(
        `SELECT a.code, a.name, a.type, a.sub_type, coalesce(sum(l.credit_kobo - l.debit_kobo),0)::bigint AS net_kobo FROM accounts a JOIN journal_lines l ON l.account_id = a.id JOIN journals j ON j.id = l.journal_id
          WHERE a.type IN ('income','expense') AND j.source_type <> 'year_end_close' AND j.entry_date BETWEEN $1 AND $2 ${tag.length ? 'AND ' + tag.join(' AND ') : ''} GROUP BY a.id ORDER BY a.code`, p);
    };
    const cur = await load(from, to); const cmp = o.compare_from && o.compare_to ? await load(o.compare_from, o.compare_to) : null;
    const amount = (r: any) => (r.type === 'income' ? Number(r.net_kobo) : -Number(r.net_kobo));
    const codes = [...new Set([...cur.map((r: any) => r.code), ...(cmp ?? []).map((r: any) => r.code)])].sort();
    const meta = new Map<string, any>([...cur, ...(cmp ?? [])].map((r: any) => [r.code, r]));
    const group = (pred: (m: any) => boolean) => {
      const lines = codes.filter((c) => pred(meta.get(c))).map((c) => ({ code: c, label: meta.get(c).name, amount_kobo: cur.filter((r: any) => r.code === c).reduce((s: number, r: any) => s + amount(r), 0), compare_kobo: cmp ? cmp.filter((r: any) => r.code === c).reduce((s: number, r: any) => s + amount(r), 0) : null })).filter((l) => l.amount_kobo || l.compare_kobo);
      return { lines, total_kobo: lines.reduce((s, l) => s + l.amount_kobo, 0), compare_total_kobo: cmp ? lines.reduce((s, l) => s + (l.compare_kobo ?? 0), 0) : null };
    };
    const rev = group((m) => m.type === 'income' && m.sub_type === 'sales'), cos = group((m) => m.sub_type === 'cost_of_sales');
    const other = group((m) => m.type === 'income' && m.sub_type !== 'sales'), opex = group((m) => m.type === 'expense' && !['cost_of_sales', 'finance_cost', 'income_tax'].includes(m.sub_type));
    const fin = group((m) => m.sub_type === 'finance_cost'), tax = group((m) => m.sub_type === 'income_tax');
    const calc = (k: 'total_kobo' | 'compare_total_kobo') => {
      if (k === 'compare_total_kobo' && !cmp) return null;
      const gross = rev[k]! - cos[k]!; const op = gross + other[k]! - opex[k]!; const pbt = op - fin[k]!; return { gross_profit_kobo: gross, operating_profit_kobo: op, profit_before_tax_kobo: pbt, profit_kobo: pbt - tax[k]! };
    };
    return { from, to, compare_from: o.compare_from ?? null, compare_to: o.compare_to ?? null, revenue: rev, cost_of_sales: cos, other_income: other, operating_expenses: opex, finance_costs: fin, income_tax: tax, totals: calc('total_kobo'), compare_totals: calc('compare_total_kobo') };
  }

  /** The statement of financial position on a date (and a comparison date): assets, equity and liabilities, with profit for the year added to equity. */
  async balanceSheet(asOf: string, o: { compare_as_at?: string } = {}) {
    const build = async (d: string) => {
      const pos = await this.position(d); const rows = pos.rows; const bal = (pred: (r: Row) => boolean) => rows.filter(pred).reduce((s, r) => s + AccountingFoundationService.shown(r), 0);
      const code = (c: string) => bal((r) => r.code === c);
      const fixedCost = bal((r) => r.sub_type === 'fixed_asset'), accum = -bal((r) => r.sub_type === 'accumulated_depreciation');
      const cash = bal((r) => ['bank', 'cash'].includes(r.sub_type ?? ''));
      const cur: Record<string, number> = { inventory: code('1200'), development: code('1210'), receivables: bal((r) => r.sub_type === 'receivable'), prepayments: bal((r) => ['prepayment', 'tax'].includes(r.sub_type ?? '') && r.type === 'asset'), cash };
      const other = bal((r) => r.type === 'asset' && !['fixed_asset', 'accumulated_depreciation', 'bank', 'cash', 'receivable', 'prepayment', 'tax'].includes(r.sub_type ?? '') && !['1200', '1210'].includes(r.code));
      const currentAssets = Object.values(cur).reduce((s, v) => s + v, 0) + other;
      const lia = (pred: (r: Row) => boolean) => bal((r) => r.type === 'liability' && pred(r));
      const loanBal = lia((r) => r.code >= '2500'); const loanCur = Math.min(loanBal, await this.loanCurrentPortion(d));       // the instalments due within twelve months of the date are current
      const nonCurrentLia = loanBal - loanCur, curLia = {
        loan_current: loanCur,
        payables: lia((r) => r.code === '2010'), deposits: lia((r) => r.code === '2030'), accruals: lia((r) => r.code === '2020'), commission: lia((r) => r.code === '2040'),
        vat_wht: lia((r) => ['2100', '2110'].includes(r.code)), income_tax: lia((r) => r.code === '2140'), other: lia((r) => r.code < '2500' && !['2010', '2030', '2020', '2040', '2100', '2110', '2140'].includes(r.code)) };
      const currentLia = Object.values(curLia).reduce((s, v) => s + v, 0);
      const capital = bal((r) => r.code === '3010'), retained = bal((r) => r.type === 'equity' && r.code !== '3010') + pos.prior_earnings;
      const totalAssets = fixedCost - accum + currentAssets;
      return { as_at: d, ppe_cost: fixedCost, accumulated_depreciation: accum, ppe_net: fixedCost - accum, current: cur, other_current: other, total_current_assets: currentAssets, total_assets: totalAssets,
        capital, retained, profit: pos.profit, total_equity: capital + retained + pos.profit, non_current_liabilities: nonCurrentLia, current_liabilities: curLia, total_current_liabilities: currentLia,
        total_liabilities: nonCurrentLia + currentLia, total_equity_and_liabilities: capital + retained + pos.profit + nonCurrentLia + currentLia, balanced: totalAssets === capital + retained + pos.profit + nonCurrentLia + currentLia };
    };
    return { as_at: asOf, current: await build(asOf), compare: o.compare_as_at ? await build(o.compare_as_at) : null };
  }
}
