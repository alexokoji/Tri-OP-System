import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AssetsService } from './assets.service';
import { BankService } from './bank.service';
import { AccountingFoundationService } from './foundation.service';
import { InventoryCostService } from './inventory-cost.service';
import { PayablesService } from './payables.service';
import { ExpensesService } from './expenses.service';
import { ReceivablesService } from './receivables.service';
import { ReportDoc, RRow, fileName } from './report-doc';
import { TaxService } from './tax.service';
import { TreasuryService } from './treasury.service';

export interface ReportParams { from?: string; to?: string; as_at?: string; compare?: 'none' | 'previous' | 'last_year'; estate_id?: string; department_id?: string; bank_code?: string; account?: string; client_id?: string; sale_id?: string; vendor_id?: string; month?: string; hide_zero?: boolean }
type S = typeof AccountingFoundationService;
const shown = AccountingFoundationService.shown;

export const REPORT_CATALOG: { group: string; key: string; label: string; kind: 'period' | 'asat' | 'month' | 'bank' | 'client' }[] = [
  { group: 'Financial statements', key: 'trial_balance', label: 'Trial Balance', kind: 'asat' }, { group: 'Financial statements', key: 'income_statement', label: 'Income Statement', kind: 'period' },
  { group: 'Financial statements', key: 'balance_sheet', label: 'Balance Sheet', kind: 'asat' }, { group: 'Financial statements', key: 'cash_flow', label: 'Cash Flow Statement', kind: 'period' },
  { group: 'Financial statements', key: 'equity', label: 'Changes in Equity', kind: 'period' },
  { group: 'Ledgers', key: 'general_ledger', label: 'General Ledger', kind: 'period' }, { group: 'Ledgers', key: 'journal_listing', label: 'Journal listing', kind: 'period' }, { group: 'Ledgers', key: 'exceptions_to_close', label: 'Edited after close', kind: 'period' },
  { group: 'Clients', key: 'statement_of_account', label: 'Statement of Account', kind: 'client' }, { group: 'Clients', key: 'receivables_aging', label: 'Receivables Aging', kind: 'asat' }, { group: 'Clients', key: 'instalments_due', label: 'Instalments due', kind: 'period' },
  { group: 'Suppliers', key: 'payables_aging', label: 'Payables Aging', kind: 'asat' }, { group: 'Suppliers', key: 'supplier_statement', label: 'Supplier statement', kind: 'vendor' as any },
  { group: 'Bank & cash', key: 'bank_balances', label: 'Cash & Bank Balances', kind: 'period' }, { group: 'Bank & cash', key: 'bank_reconciliation', label: 'Bank Reconciliation', kind: 'bank' },
  { group: 'Bank & cash', key: 'cash_book', label: 'Cash book (per bank)', kind: 'bank' }, { group: 'Bank & cash', key: 'missing_proof', label: 'Missing proof', kind: 'period' },
  { group: 'Assets & inventory', key: 'fixed_assets', label: 'Fixed Asset Register', kind: 'asat' }, { group: 'Assets & inventory', key: 'depreciation_schedule', label: 'Depreciation schedule', kind: 'period' }, { group: 'Assets & inventory', key: 'inventory', label: 'Plots & Inventory Valuation', kind: 'asat' },
  { group: 'Expenses', key: 'expense_report', label: 'Expense report', kind: 'period' }, { group: 'Expenses', key: 'missing_receipts', label: 'Missing receipts', kind: 'period' }, { group: 'Expenses', key: 'requisitions_advances', label: 'Requisitions & advances', kind: 'period' },
  { group: 'Tax', key: 'wht_schedule', label: 'WHT schedule', kind: 'month' }, { group: 'Tax', key: 'payroll_remittance', label: 'PAYE and pension schedule', kind: 'month' }, { group: 'Tax', key: 'vat_schedule', label: 'VAT schedule', kind: 'month' },
  { group: 'Pack', key: 'key_figures', label: 'Key figures', kind: 'period' },
];

const longDate = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayBefore = (iso: string) => new Date(Date.parse(iso + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
const addYears = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() + n); return d.toISOString().slice(0, 10); };
const monthStart = (m: string) => m + '-01';
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** Builds every report of specification section 20 as a neutral document (see report-doc.ts). */
@Injectable()
export class ReportsService {
  constructor(
    private db: DbService, private foundation: AccountingFoundationService, private recv: ReceivablesService, private treasury: TreasuryService, private inv: InventoryCostService,
    private assets: AssetsService, private bank: BankService, private payables: PayablesService, private tax: TaxService, private expenses: ExpensesService,
  ) {}

  /** The comparison period for a period report: the period before, or the same dates a year earlier. */
  comparePeriod(from: string, to: string, how: ReportParams['compare']) {
    if (!how || how === 'none') return null;
    if (how === 'last_year') return { from: addYears(from, -1), to: addYears(to, -1) };
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
    const cTo = dayBefore(from); return { from: new Date(Date.parse(cTo) - (days - 1) * 864e5).toISOString().slice(0, 10), to: cTo };
  }

  async build(key: string, p: ReportParams): Promise<ReportDoc> {
    const fy = await this.foundation.fyOf(p.to ?? p.as_at ?? today());
    const to = p.to ?? p.as_at ?? (fy.to < today() ? fy.to : today()); const from = p.from ?? fy.from; const asAt = p.as_at ?? p.to ?? to;
    const q = { ...p, from, to, as_at: asAt };
    switch (key) {
      case 'trial_balance': return this.trialBalance(q);
      case 'income_statement': return this.incomeStatement(q);
      case 'balance_sheet': return this.balanceSheet(q);
      case 'cash_flow': return this.cashFlow(q);
      case 'equity': return this.equity(q);
      case 'general_ledger': return this.generalLedger(q);
      case 'journal_listing': return this.journalListing(q);
      case 'instalments_due': return this.instalmentsDue(q);
      case 'supplier_statement': return this.supplierStatement(q);
      case 'depreciation_schedule': return this.depreciationSchedule(q);
      case 'requisitions_advances': return this.requisitionsAdvances(q);
      case 'exceptions_to_close': return this.exceptionsToClose(q);
      case 'statement_of_account': return this.statement(q);
      case 'receivables_aging': return this.receivablesAging(q);
      case 'payables_aging': return this.payablesAging(q);
      case 'bank_balances': return this.bankBalances(q);
      case 'bank_reconciliation': return this.bankReconciliation(q);
      case 'cash_book': return this.cashBook(q);
      case 'missing_proof': return this.missingProof(q);
      case 'fixed_assets': return this.fixedAssets(q);
      case 'inventory': return this.inventory(q);
      case 'expense_report': return this.expenseReport(q);
      case 'missing_receipts': return this.missingReceipts(q);
      case 'wht_schedule': return this.whtSchedule(q);
      case 'payroll_remittance': return this.payrollRemittance(q);
      case 'vat_schedule': return this.vatSchedule(q);
      case 'key_figures': return this.keyFigures(q);
      default: throw new NotFoundException(`There is no report called ${key}`);
    }
  }

  private head(key: string, title: string, period: string, o: Partial<ReportDoc> & { tail: string }): Pick<ReportDoc, 'key' | 'title' | 'period' | 'filename' | 'sheet'> {
    const names: Record<string, string> = { key_figures: 'KeyFigures', income_statement: 'IncomeStatement', balance_sheet: 'BalanceSheet', cash_flow: 'CashFlow', equity: 'Equity', trial_balance: 'TrialBalance', fixed_assets: 'FixedAssets', inventory: 'Inventory', receivables_aging: 'ARAging', payables_aging: 'APAging', bank_balances: 'BankBalances', bank_reconciliation: 'BankRec', cash_book: 'CashBook', expense_report: 'ExpenseReport', wht_schedule: 'WHT', payroll_remittance: 'PayrollRemittance', vat_schedule: 'VAT', general_ledger: 'GeneralLedger', journal_listing: 'Journals', statement_of_account: 'Statement', missing_proof: 'MissingProof', missing_receipts: 'MissingReceipts', instalments_due: 'InstalmentsDue', supplier_statement: 'SupplierStatement', depreciation_schedule: 'Depreciation', requisitions_advances: 'Requisitions', exceptions_to_close: 'AfterClose' };
    const sheet = (names[key] ?? key) + (['bank_reconciliation', 'cash_book'].includes(key) ? '_' + o.tail.split('_')[0] : '');
    return { key, title, period, filename: fileName(title, o.tail, '{ext}'), sheet };
  }
  private per = (from: string, to: string) => `For the period ${longDate(from)} to ${longDate(to)}`;
  private line = (label: string, cells: Record<string, any> = {}, kind: RRow['kind'] = 'normal', extra: Partial<RRow> = {}): RRow => ({ cells: { label, ...cells }, kind, ...extra });
  private tagNote(p: ReportParams) { return p.estate_id || p.department_id ? ['Filtered by estate or department.'] : []; }

  /** The four control checks of the month-end close (specification 18, item 9): each control account against the list behind it. */
  async controlChecks(asAt: string) {
    const ar = await this.recv.aging(asAt); const ap = await this.payablesAging({ as_at: asAt } as ReportParams);
    const apOk = ap.checks![0]; const pl = await this.inv.plots({});
    const fa = await this.fixedAssets({ as_at: asAt } as ReportParams); const faOk = fa.checks![0];
    const m = (k: number) => Math.round(k / 100).toLocaleString('en-NG');
    return [
      { key: 'ar', label: 'Client balances equal account 1100', ok: ar.matches_ledger, detail: ar.matches_ledger ? 'OK' : `Difference ${m(Math.abs(ar.difference_kobo))}` },
      { key: 'ap', label: 'Supplier balances equal account 2010', ok: apOk.ok, detail: apOk.ok ? 'OK' : apOk.detail },
      { key: 'inv', label: 'Plot register equals account 1200', ok: pl.control.ok, detail: pl.control.ok ? 'OK' : `Difference ${m(Math.abs(pl.control.difference_kobo))}` },
      { key: 'fa', label: 'Asset register NBV equals fixed assets less accumulated depreciation', ok: faOk.ok, detail: faOk.ok ? 'OK' : faOk.detail },
    ];
  }

  // ───────── the statements ─────────

  async trialBalance(p: ReportParams): Promise<ReportDoc> {
    const d = await this.foundation.trialBalance(p.as_at!, { hide_zero: p.hide_zero ?? true, estate_id: p.estate_id, department_id: p.department_id });
    const rows: RRow[] = d.accounts.map((a) => this.line(a.name, { code: a.code, debit: a.debit_kobo || null, credit: a.credit_kobo || null }, 'normal', { link: { account: a.code } }));
    rows.push(this.line('Totals', { debit: d.totals.debit_kobo, credit: d.totals.credit_kobo }, 'total', { sumAbove: true }));
    return { ...this.head('trial_balance', 'Trial Balance', `As at ${longDate(p.as_at!)}`, { tail: p.as_at! }), columns: [{ key: 'code', label: 'Code', width: 50 }, { key: 'label', label: 'Account' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }],
      rows, checks: [{ label: 'Debits equal credits', ok: d.balanced, detail: d.balanced ? 'The trial balance balances.' : 'Trial balance does not balance.' }], notes: ['Income and expense accounts show the current financial year only.', ...this.tagNote(p)], signoff: true };
  }

  async incomeStatement(p: ReportParams): Promise<ReportDoc> {
    const cmp = this.comparePeriod(p.from!, p.to!, p.compare);
    const d = await this.foundation.incomeStatement(p.from!, p.to!, { compare_from: cmp?.from, compare_to: cmp?.to, estate_id: p.estate_id, department_id: p.department_id });
    const c = !!cmp; const rows: RRow[] = []; const neg = (v: number | null) => (v == null ? null : -v);
    const lines = (g: any, negate: boolean) => { for (const l of g.lines) rows.push(this.line(l.label, { a: negate ? -l.amount_kobo : l.amount_kobo, b: c ? (negate ? neg(l.compare_kobo) : l.compare_kobo) : null }, 'normal', { indent: 1, link: { account: l.code } })); };
    const total = (label: string, a: number, b: number | null | undefined, kind: RRow['kind'] = 'sub') => rows.push(this.line(label, { a, b: c ? b ?? 0 : null }, kind));
    rows.push(this.line('Revenue', {}, 'section')); lines(d.revenue, false);
    if (d.cost_of_sales.lines.length || d.cost_of_sales.compare_total_kobo) lines(d.cost_of_sales, true);
    total('Gross profit', d.totals!.gross_profit_kobo, d.compare_totals?.gross_profit_kobo);
    if (d.other_income.lines.length || d.other_income.compare_total_kobo) { rows.push(this.line('Other income', {}, 'section')); lines(d.other_income, false); }
    rows.push(this.line('Operating expenses', {}, 'section')); lines(d.operating_expenses, true);
    total('Total operating expenses', -d.operating_expenses.total_kobo, c ? -(d.operating_expenses.compare_total_kobo ?? 0) : null);
    total('Operating profit', d.totals!.operating_profit_kobo, d.compare_totals?.operating_profit_kobo);
    if (d.finance_costs.lines.length || d.finance_costs.compare_total_kobo) lines(d.finance_costs, true);
    total('Profit before tax', d.totals!.profit_before_tax_kobo, d.compare_totals?.profit_before_tax_kobo);
    if (d.income_tax.lines.length || d.income_tax.compare_total_kobo) lines(d.income_tax, true);
    total('Profit for the period', d.totals!.profit_kobo, d.compare_totals?.profit_kobo, 'total');
    const cols: ReportDoc['columns'] = [{ key: 'label', label: '' }, { key: 'a', label: `${p.from!.slice(5, 7) === '01' ? '' : ''}${longDate(p.from!)} to ${longDate(p.to!)}`.replace(/ 20(\d\d)/g, ' 20$1'), type: 'money' }];
    if (c) cols.push({ key: 'b', label: `${longDate(cmp!.from)} to ${longDate(cmp!.to)}`, type: 'money' });
    return { ...this.head('income_statement', 'Income Statement', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), columns: cols, rows, notes: this.tagNote(p), signoff: true };
  }

  async balanceSheet(p: ReportParams): Promise<ReportDoc> {
    const cmpDate = p.compare === 'last_year' ? addYears(p.as_at!, -1) : p.compare === 'previous' ? dayBefore((await this.foundation.fyOf(p.as_at!)).from) : undefined;
    const bs = await this.foundation.balanceSheet(p.as_at!, { compare_as_at: cmpDate }); const B = bs.current, P = bs.compare; const c = !!P;
    const rows: RRow[] = []; const row = (label: string, f: (x: any) => number, kind: RRow['kind'] = 'normal', indent = 1) => rows.push(this.line(label, { a: f(B), b: c ? f(P) : null }, kind, { indent: kind === 'normal' ? indent : 0 }));
    rows.push(this.line('ASSETS', {}, 'section')); rows.push(this.line('Non-current assets', {}, 'sub'));
    row(`Property, plant & equipment (cost ${Math.round(B.ppe_cost / 100).toLocaleString('en-NG')} less depreciation ${Math.round(B.accumulated_depreciation / 100).toLocaleString('en-NG')})`, (x) => x.ppe_net);
    rows.push(this.line('Current assets', {}, 'sub')); row('Inventory – plots held for sale', (x) => x.current.inventory); row('Estate development in progress', (x) => x.current.development); row('Trade receivables', (x) => x.current.receivables); row('Prepayments and input tax', (x) => x.current.prepayments);
    if (B.other_current || (c && P.other_current)) row('Other current assets', (x) => x.other_current);
    row('Cash and bank', (x) => x.current.cash); row('Total current assets', (x) => x.total_current_assets, 'sub'); row('TOTAL ASSETS', (x) => x.total_assets, 'total');
    rows.push(this.line('EQUITY AND LIABILITIES', {}, 'section')); rows.push(this.line('Equity', {}, 'sub')); row('Share capital', (x) => x.capital); row('Retained earnings', (x) => x.retained); row('Profit for the period', (x) => x.profit); row('Total equity', (x) => x.total_equity, 'sub');
    rows.push(this.line('Non-current liabilities', {}, 'sub')); row('Bank loan and other long-term', (x) => x.non_current_liabilities);
    rows.push(this.line('Current liabilities', {}, 'sub')); row('Loan instalments due within 12 months', (x) => x.current_liabilities.loan_current);
    row('Trade payables', (x) => x.current_liabilities.payables); row('Customer deposits & instalments', (x) => x.current_liabilities.deposits); row('Accrued expenses', (x) => x.current_liabilities.accruals); row('Realtor commission payable', (x) => x.current_liabilities.commission);
    row('VAT & WHT payable', (x) => x.current_liabilities.vat_wht); row('Income tax payable', (x) => x.current_liabilities.income_tax); row('Other current liabilities', (x) => x.current_liabilities.other);
    row('Total current liabilities', (x) => x.total_current_liabilities, 'sub'); row('Total liabilities', (x) => x.total_liabilities, 'sub'); row('TOTAL EQUITY AND LIABILITIES', (x) => x.total_equity_and_liabilities, 'total');
    const cols: ReportDoc['columns'] = [{ key: 'label', label: '' }, { key: 'a', label: longDate(B.as_at), type: 'money' }]; if (c) cols.push({ key: 'b', label: longDate(P.as_at), type: 'money' });
    return { ...this.head('balance_sheet', 'Balance Sheet', `As at ${longDate(p.as_at!)}`, { tail: p.as_at! }), columns: cols, rows, checks: [{ label: 'Total assets equal total equity and liabilities', ok: B.balanced && (!c || P.balanced), detail: B.balanced ? 'The balance sheet balances.' : 'The balance sheet does not balance.' }], signoff: true };
  }

  /** Indirect cash flow (20.4): profit before tax, adjusted for what did not move cash, then what the business spent and borrowed. */
  async cashFlow(p: ReportParams): Promise<ReportDoc> {
    const openDate = dayBefore(p.from!); const [o, cl] = [await this.foundation.balances(openDate), await this.foundation.balances(p.to!)];
    const sum = (rows: any[], f: (r: any) => boolean) => rows.filter(f).reduce((s, r) => s + shown(r), 0);
    const delta = (f: (r: any) => boolean) => sum(cl, f) - sum(o, f);
    const is = await this.foundation.incomeStatement(p.from!, p.to!, { estate_id: p.estate_id, department_id: p.department_id });
    const pbt = is.totals!.profit_before_tax_kobo;
    const dep = is.operating_expenses.lines.filter((l: any) => l.code === '6700').reduce((s: number, l: any) => s + l.amount_kobo, 0);
    const fin = is.finance_costs.total_kobo; const taxExp = is.income_tax.total_kobo;
    const dRec = delta((r) => r.type === 'asset' && r.sub_type === 'receivable'), dInv = delta((r) => r.type === 'asset' && r.sub_type === 'inventory');
    const dPre = delta((r) => r.type === 'asset' && ['prepayment', 'tax', 'other_current_asset'].includes(r.sub_type ?? ''));
    const dLia = delta((r) => r.type === 'liability' && r.code < '2500' && r.code !== '2140'), dTaxPay = delta((r) => r.code === '2140');
    const ops = pbt + dep + fin - dRec - dInv - dPre + dLia; const taxPaid = taxExp - dTaxPay;
    const netOps = ops - fin - taxPaid;
    const dPpe = delta((r) => r.type === 'asset' && r.sub_type === 'fixed_asset');
    const dLoan = delta((r) => r.type === 'liability' && r.code >= '2500'), dCap = delta((r) => r.type === 'equity' && r.sub_type === 'capital');
    const netInv = -dPpe; const netFin = dLoan + dCap; const net = netOps + netInv + netFin;
    const cashO = sum(o, (r) => ['bank', 'cash'].includes(r.sub_type ?? '')), cashC = sum(cl, (r) => ['bank', 'cash'].includes(r.sub_type ?? ''));
    const rows: RRow[] = [
      this.line('Cash flows from operating activities', {}, 'section'), this.line('Profit before tax', { a: pbt }, 'normal', { indent: 1 }), this.line('Add back: depreciation (not a cash payment)', { a: dep }, 'normal', { indent: 1 }),
      this.line('Add back: finance costs (shown below as interest paid)', { a: fin }, 'normal', { indent: 1 }), this.line('Increase in trade receivables', { a: -dRec }, 'normal', { indent: 1 }), this.line('Increase in inventory and development', { a: -dInv }, 'normal', { indent: 1 }),
      this.line('Increase in prepayments', { a: -dPre }, 'normal', { indent: 1 }), this.line('Increase in payables, deposits, accruals and taxes owed', { a: dLia }, 'normal', { indent: 1 }),
      this.line('Cash generated from operations', { a: ops }, 'sub'), this.line('Interest paid', { a: -fin }, 'normal', { indent: 1 }), this.line('Income tax paid', { a: -taxPaid }, 'normal', { indent: 1 }), this.line('Net cash from operating activities', { a: netOps }, 'sub'),
      this.line('Cash flows from investing activities', {}, 'section'), this.line('Purchase of property, plant & equipment', { a: -dPpe }, 'normal', { indent: 1 }), this.line('Net cash used in investing activities', { a: netInv }, 'sub'),
      this.line('Cash flows from financing activities', {}, 'section'), this.line(dLoan < 0 ? 'Loan repayments' : 'Loan received', { a: dLoan }, 'normal', { indent: 1 }),
      ...(dCap ? [this.line('Share capital issued', { a: dCap }, 'normal', { indent: 1 })] : []), this.line('Net cash from financing activities', { a: netFin }, 'sub'),
      this.line(net >= 0 ? 'Net increase in cash' : 'Net decrease in cash', { a: net }, 'sub'), this.line(`Cash and bank at ${longDate(openDate)}`, { a: cashO }, 'normal', { indent: 1 }), this.line(`Cash and bank at ${longDate(p.to!)}`, { a: cashC }, 'total'),
    ];
    const diff = cashO + net - cashC;
    return { ...this.head('cash_flow', 'Cash Flow Statement', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), columns: [{ key: 'label', label: '' }, { key: 'a', label: 'Naira', type: 'money' }], rows,
      checks: [{ label: 'Opening cash plus the net movement equals closing cash', ok: diff === 0, detail: diff === 0 ? 'The statement reconciles to the bank and cash accounts.' : `Difference of ${Math.round(diff / 100).toLocaleString('en-NG')}: an entry outside these headings (for example an asset sold or an equity adjustment).` }], signoff: true };
  }

  async equity(p: ReportParams): Promise<ReportDoc> {
    const openDate = dayBefore(p.from!); const [o, c] = [await this.foundation.position(openDate), await this.foundation.position(p.to!)];
    const cap = (pos: any) => pos.rows.filter((r: any) => r.sub_type === 'capital').reduce((s: number, r: any) => s + shown(r), 0);
    const is = await this.foundation.incomeStatement(p.from!, p.to!, {});
    const oCap = cap(o), cCap = cap(c), oRet = o.equity - oCap, cRet = c.equity - cCap; const profit = is.totals!.profit_kobo; const other = cRet - oRet - profit;
    const rows: RRow[] = [
      this.line(`Balance at ${longDate(p.from!)}`, { cap: oCap, ret: oRet, total: o.equity }, 'sub'), this.line('Profit for the period', { cap: 0, ret: profit, total: profit }), this.line('Dividends paid and other movements', { cap: 0, ret: other, total: other }), this.line('New shares issued', { cap: cCap - oCap, ret: 0, total: cCap - oCap }),
      this.line(`Balance at ${longDate(p.to!)}`, { cap: cCap, ret: cRet, total: c.equity }, 'total'),
    ];
    return { ...this.head('equity', 'Statement of Changes in Equity', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), columns: [{ key: 'label', label: '' }, { key: 'cap', label: 'Share capital', type: 'money' }, { key: 'ret', label: 'Retained earnings', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }], rows, signoff: true };
  }

  // ───────── ledgers ─────────

  async generalLedger(p: ReportParams): Promise<ReportDoc> {
    const codes = p.account ? [p.account] : (await this.foundation.balances(p.to!)).filter((r) => Number(r.debit_kobo) + Number(r.credit_kobo) !== 0).map((r) => r.code);
    const rows: RRow[] = []; let first: any;
    for (const code of codes) {
      const l = await this.foundation.accountLedger(code, p.from, p.to);
      const lines = l.lines.filter((x: any) => (!p.estate_id || x.estate_id === p.estate_id) && (!p.department_id || x.department_id === p.department_id));
      if (!codes.length || (!lines.length && !l.opening_kobo && codes.length > 1)) continue;
      first = first ?? l;
      if (codes.length > 1) rows.push(this.line(`${code} ${l.account.name}`, {}, 'section'));
      rows.push(this.line('Opening balance', { bal: l.opening_kobo }, 'sub'));
      for (const x of lines) rows.push(this.line(x.description ?? '', { date: x.date, no: x.journal_no, estate: x.estate ?? '', debit: x.debit_kobo || null, credit: x.credit_kobo || null, bal: x.balance_kobo }));
      rows.push(this.line('Closing balance', { debit: lines.reduce((s: number, x: any) => s + x.debit_kobo, 0), credit: lines.reduce((s: number, x: any) => s + x.credit_kobo, 0), bal: l.closing_kobo }, 'total'));
    }
    if (!first) throw new BadRequestException('There is nothing in the ledger for that period');
    return { ...this.head('general_ledger', p.account ? `General Ledger – ${p.account} ${first.account.name}` : 'General Ledger', this.per(p.from!, p.to!), { tail: `${p.account ?? 'All'}_${p.from}_${p.to}` }), landscape: true,
      columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'no', label: 'Number', width: 90 }, { key: 'label', label: 'Description' }, { key: 'estate', label: 'Estate', width: 90 }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }, { key: 'bal', label: 'Balance', type: 'money' }], rows };
  }

  async journalListing(p: ReportParams): Promise<ReportDoc> {
    const js = await this.db.rows<any>(`SELECT j.id, j.journal_no, j.entry_date::text AS d, j.memo, j.source_type, l.debit_kobo, l.credit_kobo, a.code, a.name FROM journals j JOIN journal_lines l ON l.journal_id = j.id JOIN accounts a ON a.id = l.account_id WHERE j.entry_date BETWEEN $1 AND $2 ORDER BY j.entry_date, j.journal_no, l.id`, [p.from, p.to]);
    const rows: RRow[] = []; let cur = '';
    const tot = new Map<string, { d: number; c: number }>(); for (const r of js) { const t = tot.get(r.id) ?? { d: 0, c: 0 }; t.d += Number(r.debit_kobo) || 0; t.c += Number(r.credit_kobo) || 0; tot.set(r.id, t); }
    for (const r of js) { if (r.id !== cur) { cur = r.id; const t = tot.get(r.id)!; rows.push(this.line(r.memo, { date: r.d, no: r.journal_no, debit: t.d || null, credit: t.c || null }, 'sub')); } rows.push(this.line(`${r.code} ${r.name}`, { debit: Number(r.debit_kobo) || null, credit: Number(r.credit_kobo) || null }, 'normal', { indent: 1 })); }
    return { ...this.head('journal_listing', 'Journal Listing', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: true, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'no', label: 'Number', width: 100 }, { key: 'label', label: 'Account / description' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }], rows };
  }

  /** Entries posted into a month after it was closed (possible only after an approved reopen): QuickBooks' "Exceptions to closing date". */
  async exceptionsToClose(p: ReportParams): Promise<ReportDoc> {
    const js = await this.db.rows<any>(
      `SELECT j.journal_no, j.entry_date::text AS d, j.memo, j.source_type, to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS posted_at, u.full_name AS who,
              (SELECT coalesce(sum(l.debit_kobo),0)::bigint FROM journal_lines l WHERE l.journal_id = j.id) AS amount,
              (SELECT a.meta->>'reason' FROM audit_log a WHERE a.entity = 'accounting_period' AND a.entity_id = j.period_id::text AND a.action = 'period.reopened' AND a.at <= j.created_at ORDER BY a.at DESC LIMIT 1) AS reopen_reason
         FROM journals j LEFT JOIN users u ON u.id = j.created_by
        WHERE j.entry_date BETWEEN $1 AND $2
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'accounting_period' AND a.entity_id = j.period_id::text AND a.action = 'period.closed' AND a.at < j.created_at)
        ORDER BY j.created_at, j.journal_no`, [p.from, p.to]);
    const rows: RRow[] = js.map((r) => this.line(r.memo || r.source_type, { date: r.d, no: r.journal_no, by: r.who ?? '', at: r.posted_at, amount: Number(r.amount) || null, reason: r.reopen_reason ?? '' }));
    return { ...this.head('exceptions_to_close', 'Entries Posted After Close', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: true,
      columns: [{ key: 'date', label: 'Entry date', type: 'date' }, { key: 'no', label: 'Number', width: 90 }, { key: 'label', label: 'Description' }, { key: 'by', label: 'Posted by', width: 110 }, { key: 'at', label: 'Posted on', width: 100 }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'reason', label: 'Reopened because' }],
      rows, notes: rows.length ? undefined : ['No entry was posted into a month after it had been closed.'] };
  }

  // ───────── clients and suppliers ─────────

  async statement(p: ReportParams): Promise<ReportDoc> {
    const s = await this.recv.statement({ client_id: p.client_id, sale_id: p.sale_id, from: p.from, to: p.to });
    const rows: RRow[] = [this.line('Balance brought forward', { bal: s.brought_forward_kobo }, 'sub'), ...s.lines.map((l: any) => this.line(l.description, { date: l.date, ref: l.ref, charge: l.charge || null, payment: l.payment || null, bal: l.balance_kobo })), this.line('Balance due', { charge: s.totals.charges_kobo, payment: s.totals.payments_kobo, bal: s.totals.balance_kobo }, 'total')];
    const notes = [`Overdue amount: ${Math.round(s.overdue_kobo / 100).toLocaleString('en-NG')}`, s.next_payments.length ? 'Next payments due: ' + s.next_payments.map((n: any) => `${n.due_date} ${Math.round(n.amount_kobo / 100).toLocaleString('en-NG')}`).join('; ') : 'No payment is scheduled.'];
    if (s.pay_to) notes.push(`Pay to: ${s.pay_to.account_name}, ${s.pay_to.bank}, ${s.pay_to.account_no}`);
    return { ...this.head('statement_of_account', 'Statement of Account', `${longDate(s.from)} to ${longDate(s.to)}`, { tail: `${s.contracts[0]?.sale_no ?? s.client.name}_${s.to}` }), subtitle: `Client: ${s.client.name}${s.contracts.length ? ' · ' + s.contracts.map((c: any) => `${c.sale_no} · ${c.plot}`).join(' · ') : ''}`,
      columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Reference', width: 90 }, { key: 'label', label: 'Description' }, { key: 'charge', label: 'Charges', type: 'money' }, { key: 'payment', label: 'Payments', type: 'money' }, { key: 'bal', label: 'Balance', type: 'money' }], rows, notes };
  }

  async receivablesAging(p: ReportParams): Promise<ReportDoc> {
    const a = await this.recv.aging(p.as_at!);
    const rows: RRow[] = a.rows.map((r: any) => this.line(`${r.client} (${r.refs.slice(0, 2).join(', ')})`, { cur: r.current || null, d30: r.d30 || null, d60: r.d60 || null, d90: r.d90 || null, o90: r.over90 || null, total: r.total_kobo }));
    rows.push(this.line('Total', { cur: a.totals.current, d30: a.totals.d30, d60: a.totals.d60, d90: a.totals.d90, o90: a.totals.over90, total: a.totals.total_kobo }, 'total', { sumAbove: true }));
    return { ...this.head('receivables_aging', 'Receivables Aging', `As at ${longDate(p.as_at!)}`, { tail: p.as_at! }), columns: [{ key: 'label', label: 'Client' }, { key: 'cur', label: 'Not yet due', type: 'money' }, { key: 'd30', label: '1–30 days', type: 'money' }, { key: 'd60', label: '31–60', type: 'money' }, { key: 'd90', label: '61–90', type: 'money' }, { key: 'o90', label: 'Over 90', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }], rows,
      checks: [{ label: `Total equals account ${a.ledger_account}`, ok: a.matches_ledger, detail: a.matches_ledger ? `Agrees with the ledger (${Math.round(a.ledger_balance_kobo / 100).toLocaleString('en-NG')}).` : `Differs from the ledger by ${Math.round(Math.abs(a.difference_kobo) / 100).toLocaleString('en-NG')}.` }] };
  }

  async payablesAging(p: ReportParams): Promise<ReportDoc> {
    const items = await this.db.rows<any>(
      `SELECT v.name AS vendor_name, b.due_date::text AS due, (b.net_kobo - coalesce((SELECT sum(x.amount_kobo) FROM bill_payments x WHERE x.bill_id = b.id AND x.status = 'paid' AND x.paid_on <= $1), 0))::bigint AS out
         FROM bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.status IN ('approved','paid') AND b.bill_date <= $1`, [p.as_at]);
    const by = new Map<string, any>();
    for (const i of items) {
      const out = Number(i.out); if (out <= 0) continue; const days = Math.round((Date.parse(p.as_at!) - Date.parse(i.due)) / 864e5);
      const v = by.get(i.vendor_name) ?? { cur: 0, d30: 0, d60: 0, o60: 0, total: 0 }; const k = days <= 0 ? 'cur' : days <= 30 ? 'd30' : days <= 60 ? 'd60' : 'o60'; v[k] += out; v.total += out; by.set(i.vendor_name, v);
    }
    const rows: RRow[] = [...by.entries()].sort((x, y) => y[1].total - x[1].total).map(([n, v]) => this.line(n, { cur: v.cur || null, d30: v.d30 || null, d60: v.d60 || null, o60: v.o60 || null, total: v.total }));
    const tot = rows.reduce((t, r) => ({ cur: t.cur + (r.cells.cur ?? 0), d30: t.d30 + (r.cells.d30 ?? 0), d60: t.d60 + (r.cells.d60 ?? 0), o60: t.o60 + (r.cells.o60 ?? 0), total: t.total + r.cells.total }), { cur: 0, d30: 0, d60: 0, o60: 0, total: 0 });
    rows.push(this.line('Total', tot, 'total', { sumAbove: true }));
    const led = (await this.foundation.balances(p.as_at!)).find((r) => r.code === '2010'); const lb = led ? shown(led) : 0;
    return { ...this.head('payables_aging', 'Payables Aging', `As at ${longDate(p.as_at!)}`, { tail: p.as_at! }), columns: [{ key: 'label', label: 'Supplier' }, { key: 'cur', label: 'Not yet due', type: 'money' }, { key: 'd30', label: '1–30 days', type: 'money' }, { key: 'd60', label: '31–60', type: 'money' }, { key: 'o60', label: 'Over 60', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }], rows,
      checks: [{ label: 'Total equals account 2010', ok: lb === tot.total, detail: lb === tot.total ? 'Agrees with the ledger.' : `The ledger holds ${Math.round(lb / 100).toLocaleString('en-NG')}.` }] };
  }

  // ───────── bank and cash ─────────

  async bankBalances(p: ReportParams): Promise<ReportDoc> {
    const openDate = dayBefore(p.from!); const [o, c] = [await this.foundation.balances(openDate), await this.foundation.balances(p.to!)];
    const mv = await this.db.rows<any>(`SELECT a.code, coalesce(sum(l.debit_kobo),0)::bigint AS din, coalesce(sum(l.credit_kobo),0)::bigint AS cout FROM accounts a JOIN journal_lines l ON l.account_id = a.id JOIN journals j ON j.id = l.journal_id WHERE a.sub_type IN ('bank','cash') AND j.entry_date BETWEEN $1 AND $2 GROUP BY a.code`, [p.from, p.to]);
    const miss = (await this.treasury.missingProof(p.from, p.to)).data;
    const accts = c.filter((r) => ['bank', 'cash'].includes(r.sub_type ?? ''));
    const row = (a: any) => { const m = mv.find((x) => x.code === a.code); const op = shown(o.find((x) => x.code === a.code)!); const i = Number(m?.din ?? 0), out = Number(m?.cout ?? 0); return { code: a.code, name: a.name, group: a.sub_type === 'cash' ? 'cash' : a.bank_group ?? 'operations', open: op, in: i, out, close: shown(a), miss: miss.filter((x: any) => x.bank_code === a.code).length }; };
    const data = accts.map(row); const rows: RRow[] = []; const tot = { open: 0, in: 0, out: 0, close: 0, miss: 0 };
    for (const [g, title] of [['operations', 'Operations'], ['sub_operations', 'Sub-operations'], ['savings', 'Savings'], ['investments', 'Investments'], ['development', 'Development'], ['cash', 'Petty cash']] as const) {
      const list = data.filter((d) => d.group === g); if (!list.length) continue;
      for (const d of list) rows.push(this.line(d.name, { open: d.open, in: d.in, out: d.out, close: d.close, miss: d.miss }, 'normal', { link: { account: d.code } }));
      if (g !== 'cash') { const s = list.reduce((t, d) => ({ open: t.open + d.open, in: t.in + d.in, out: t.out + d.out, close: t.close + d.close, miss: t.miss + d.miss }), { open: 0, in: 0, out: 0, close: 0, miss: 0 }); rows.push(this.line(`${title} total`, s, 'sub')); }
      for (const d of list) { tot.open += d.open; tot.in += d.in; tot.out += d.out; tot.close += d.close; tot.miss += d.miss; }
    }
    rows.push(this.line('Total cash and bank', tot, 'total'));
    return { ...this.head('bank_balances', 'Cash & Bank Balances', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), columns: [{ key: 'label', label: 'Account' }, { key: 'open', label: `Opening ${p.from!.slice(8)} ${new Date(p.from! + 'T00:00:00Z').toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`, type: 'money' }, { key: 'in', label: 'Money in', type: 'money' }, { key: 'out', label: 'Money out', type: 'money' }, { key: 'close', label: 'Closing', type: 'money' }, { key: 'miss', label: 'Proof missing', type: 'int' }], rows, signoff: true };
  }

  async bankReconciliation(p: ReportParams): Promise<ReportDoc> {
    const code = p.bank_code; if (!code) throw new BadRequestException('Choose the bank');
    const acct = await this.db.one<any>(`SELECT b.id, b.name FROM bank_accounts b WHERE b.ledger_account_code = $1 AND b.active LIMIT 1`, [code]);
    const name = (await this.db.one<any>(`SELECT name FROM accounts WHERE code = $1`, [code]))?.name ?? code;
    const base = { ...this.head('bank_reconciliation', `Bank Reconciliation – ${code} ${name}`, `As at ${longDate(p.as_at!)}`, { tail: `${code}_${p.as_at}` }), columns: [{ key: 'label', label: '' }, { key: 'a', label: 'Naira', type: 'money' as const }], signoff: true };
    if (!acct) return { ...base, rows: [this.line('No bank statement has been set up for this account, so there is nothing to reconcile.', {}, 'note')] };
    const r: any = await this.bank.reconciliation(acct.id, p.as_at!);
    if (r.status === 'no_statement') return { ...base, rows: [this.line('No statement has been uploaded for this account.', {}, 'note')] };
    const ledgerNet = (r.unmatched_ledger as any[]).reduce((s, j) => s + Number(j.net_kobo), 0);
    const rec = (r.unmatched_ledger as any[]).filter((j) => Number(j.net_kobo) > 0).reduce((s, j) => s + Number(j.net_kobo), 0); const pay = (r.unmatched_ledger as any[]).filter((j) => Number(j.net_kobo) < 0).reduce((s, j) => s + Number(j.net_kobo), 0);
    const stmtChg = (r.unmatched_lines as any[]).filter((l) => Number(l.amount_kobo) < 0).reduce((s, l) => s + Number(l.amount_kobo), 0); const stmtIn = (r.unmatched_lines as any[]).filter((l) => Number(l.amount_kobo) > 0).reduce((s, l) => s + Number(l.amount_kobo), 0);
    const adjBank = r.statement_balance_kobo + ledgerNet, adjLedger = r.ledger_balance_kobo + stmtChg + stmtIn;
    const rows: RRow[] = [
      this.line('Balance per bank statement', { a: r.statement_balance_kobo }), this.line('Add: money received, not yet on the statement', { a: rec }, 'normal', { indent: 1 }), this.line('Less: payments made, not yet on the statement', { a: pay }, 'normal', { indent: 1 }), this.line('Adjusted bank balance', { a: adjBank }, 'sub'),
      this.line('Balance per TriOp ledger before adjustments', { a: r.ledger_balance_kobo }), this.line('Less: bank charges and payments on the statement, not yet booked', { a: stmtChg }, 'normal', { indent: 1 }), this.line('Add: money on the statement, not yet booked', { a: stmtIn }, 'normal', { indent: 1 }), this.line('Adjusted ledger balance', { a: adjLedger }, 'sub'),
      this.line('Difference', { a: adjBank - adjLedger }, 'total'),
      ...(r.unmatched_lines.length ? [this.line('Statement lines not matched', {}, 'section'), ...(r.unmatched_lines as any[]).map((l) => this.line(`${String(l.txn_date).slice(0, 10)}  ${l.description}`, { a: Number(l.amount_kobo) }, 'normal', { indent: 1 }))] : []),
      ...(r.unmatched_ledger.length ? [this.line('Ledger entries not on the statement', {}, 'section'), ...(r.unmatched_ledger as any[]).map((j) => this.line(`${String(j.entry_date).slice(0, 10)}  ${j.journal_no}  ${j.memo}`, { a: Number(j.net_kobo) }, 'normal', { indent: 1 }))] : []),
    ];
    return { ...base, rows, checks: [{ label: 'Adjusted bank balance equals adjusted ledger balance', ok: adjBank === adjLedger, detail: adjBank === adjLedger ? 'Reconciled.' : 'There is a difference to resolve.' }] };
  }

  async cashBook(p: ReportParams): Promise<ReportDoc> {
    const code = p.bank_code; if (!code) throw new BadRequestException('Choose the bank');
    const l = await this.foundation.accountLedger(code, p.from, p.to);
    const proof = await this.db.rows<any>(`SELECT j.id AS jid, (SELECT label FROM acc_attachments a WHERE a.doc_type = 'bank_payment' AND a.doc_id = j.source_id AND j.source_type = 'bank_payment' LIMIT 1) AS lab, j.source_type, j.source_id FROM journals j WHERE j.id = ANY($1::uuid[])`, [l.lines.map((x: any) => x.journal_id)]);
    const rows: RRow[] = [this.line('Opening balance', { bal: l.opening_kobo }, 'sub'), ...l.lines.map((x: any) => { const pr = proof.find((q) => q.jid === x.journal_id); return this.line(x.description ?? '', { date: x.date, no: x.journal_no, proof: pr?.lab ? pr.lab.replace(/_/g, ' ') + ' ✓' : (pr && pr.source_type === 'bank_payment' ? 'Missing' : ''), in: x.debit_kobo || null, out: x.credit_kobo || null, bal: x.balance_kobo }); }),
      this.line('Closing balance', { in: l.lines.reduce((s: number, x: any) => s + x.debit_kobo, 0), out: l.lines.reduce((s: number, x: any) => s + x.credit_kobo, 0), bal: l.closing_kobo }, 'total')];
    return { ...this.head('cash_book', `Cash Book – ${code} ${l.account.name}`, this.per(p.from!, p.to!), { tail: `${code}_${p.from}_${p.to}` }), landscape: true, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'no', label: 'Number', width: 90 }, { key: 'label', label: 'Payee / payer' }, { key: 'proof', label: 'Proof', width: 100 }, { key: 'in', label: 'In', type: 'money' }, { key: 'out', label: 'Out', type: 'money' }, { key: 'bal', label: 'Balance', type: 'money' }], rows };
  }

  async missingProof(p: ReportParams): Promise<ReportDoc> {
    const m = await this.treasury.missingProof(p.from, p.to);
    const rows: RRow[] = m.data.map((r: any) => this.line(r.what, { date: r.on_date, ref: r.ref, bank: r.bank, staff: r.staff, amount: r.amount_kobo, needs: r.needs }));
    rows.push(this.line('Total', { amount: m.data.reduce((s: number, r: any) => s + r.amount_kobo, 0) }, 'total', { sumAbove: true }));
    return { ...this.head('missing_proof', 'Missing Proof', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: true, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Document', width: 90 }, { key: 'label', label: 'What' }, { key: 'bank', label: 'Bank', width: 120 }, { key: 'staff', label: 'Staff', width: 110 }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'needs', label: 'Needs' }], rows };
  }

  // ───────── assets, inventory, expenses ─────────

  async fixedAssets(p: ReportParams): Promise<ReportDoc> {
    const month = p.as_at!.slice(0, 7); const all = (await this.assets.list({})) as any[]; const list: any[] = [];
    for (const a of all) {
      if (String(a.acquired_on).slice(0, 10) > p.as_at! || (a.status === 'disposed' && a.disposed_on && String(a.disposed_on).slice(0, 10) <= p.as_at!)) continue;
      const d = await this.db.one<any>(`SELECT coalesce(sum(amount_kobo),0)::bigint AS total, coalesce(sum(amount_kobo) FILTER (WHERE period_month <= $2),0)::bigint AS upto FROM asset_depreciation WHERE asset_id = $1`, [a.id, month]);
      const acc = Number(a.accumulated_kobo) - Number(d.total) + Number(d.upto);       // what was brought in, plus what was posted up to the date
      list.push({ ...a, accumulated_kobo: acc, nbv_kobo: Number(a.cost_kobo) - acc });
    }
    const rows: RRow[] = list.map((a) => this.line(a.name, { no: a.asset_tag, date: a.acquired_on, cost: Number(a.cost_kobo), life: yearsLife(a.life_months), dep: Number(a.monthly_depreciation_kobo), acc: Number(a.accumulated_kobo), nbv: Number(a.nbv_kobo) }));
    const t = list.reduce((s, a) => ({ cost: s.cost + Number(a.cost_kobo), acc: s.acc + Number(a.accumulated_kobo), nbv: s.nbv + Number(a.nbv_kobo) }), { cost: 0, acc: 0, nbv: 0 });
    rows.push(this.line('Total', { cost: t.cost, acc: t.acc, nbv: t.nbv }, 'total', { sumAbove: true }));
    const bal = (await this.foundation.balances(p.as_at!)).filter((r) => r.type === 'asset' && ['fixed_asset', 'accumulated_depreciation'].includes(r.sub_type ?? '')).reduce((s, r) => s + shown(r), 0);
    return { ...this.head('fixed_assets', 'Fixed Asset Register', `As at ${longDate(p.as_at!)}`, { tail: p.as_at! }), landscape: true, columns: [{ key: 'no', label: 'No.', width: 70 }, { key: 'label', label: 'Description' }, { key: 'date', label: 'Bought', type: 'date' }, { key: 'cost', label: 'Cost', type: 'money' }, { key: 'life', label: 'Life', width: 50 }, { key: 'dep', label: 'Monthly dep.', type: 'money' }, { key: 'acc', label: 'Acc. dep.', type: 'money' }, { key: 'nbv', label: 'Net book value', type: 'money' }], rows,
      checks: [{ label: 'Total net book value equals fixed assets less accumulated depreciation in the ledger', ok: bal === t.nbv, detail: bal === t.nbv ? 'Agrees with the ledger.' : `The ledger holds ${Math.round(bal / 100).toLocaleString('en-NG')}.` }], signoff: true };
  }

  async inventory(p: ReportParams): Promise<ReportDoc> {
    const pl = await this.inv.plots({}); const dev = await this.inv.development();
    const rows: RRow[] = []; let count = 0, cost = 0, price = 0;
    const byEstate = new Map<string, any>();
    for (const r of pl.data) { if (r.sold || r.cost_kobo == null) continue; const e = byEstate.get(r.estate) ?? { n: 0, cost: 0, price: 0 }; e.n++; e.cost += r.cost_kobo; e.price += r.price_kobo; byEstate.set(r.estate, e); }
    for (const [name, e] of [...byEstate.entries()].sort()) { rows.push(this.line(name, { n: e.n, per: Math.round(e.cost / e.n), cost: e.cost, price: e.price })); count += e.n; cost += e.cost; price += e.price; }
    rows.push(this.line('Plots held for sale (1200)', { n: count, cost, price }, 'sub'));
    const devTotal = dev.data.reduce((s: number, d: any) => s + d.balance_kobo, 0);
    for (const d of dev.data) if (d.balance_kobo) rows.push(this.line(`${d.estate} – development in progress (1210)`, { cost: d.balance_kobo }));
    if (dev.untagged_kobo) rows.push(this.line('Development in progress with no estate (1210)', { cost: dev.untagged_kobo }));
    rows.push(this.line('Total inventory', { cost: cost + dev.ledger_1210_kobo }, 'total'));
    return { ...this.head('inventory', 'Plots & Inventory Valuation', `As at ${longDate(p.as_at!)}`, { tail: p.as_at! }), columns: [{ key: 'label', label: 'Estate' }, { key: 'n', label: 'Plots available', type: 'int' }, { key: 'per', label: 'Cost per plot', type: 'money' }, { key: 'cost', label: 'Total cost', type: 'money' }, { key: 'price', label: 'Total list price', type: 'money' }], rows,
      checks: [{ label: 'The plot register agrees with account 1200', ok: pl.control.ok, detail: pl.control.ok ? 'Agrees.' : `Differs by ${Math.round(Math.abs(pl.control.difference_kobo) / 100).toLocaleString('en-NG')}.` }], notes: devTotal ? [] : [], signoff: true };
  }

  async expenseReport(p: ReportParams): Promise<ReportDoc> {
    const params: any[] = [p.from, p.to]; let tag = '';
    if (p.estate_id) { params.push(p.estate_id); tag += ` AND l.estate_id = $${params.length}`; }
    if (p.department_id) { params.push(p.department_id); tag += ` AND l.department_id = $${params.length}`; }
    const data = await this.db.rows<any>(`SELECT a.code, a.name, e.name AS estate, coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id LEFT JOIN estates e ON e.id = l.estate_id
      WHERE a.type = 'expense' AND j.source_type <> 'year_end_close' AND j.entry_date BETWEEN $1 AND $2 ${tag} GROUP BY a.code, a.name, e.name HAVING sum(l.debit_kobo - l.credit_kobo) <> 0 ORDER BY a.code`, params);
    const estates = [...new Set(data.map((d) => d.estate ?? 'Head Office'))].sort((x, y) => (x === 'Head Office' ? -1 : y === 'Head Office' ? 1 : x.localeCompare(y)));
    const missing = await this.db.rows<any>(`SELECT code, count(*)::int AS n FROM (SELECT l.account_code AS code FROM expense_claim_lines l WHERE NOT l.has_receipt AND l.amount_kobo > 500000 AND l.spent_on BETWEEN $1 AND $2 UNION ALL SELECT v.account_code FROM petty_cash_vouchers v WHERE NOT v.has_receipt AND v.amount_kobo > 500000 AND v.spent_on BETWEEN $1 AND $2) x GROUP BY code`, [p.from, p.to]);
    const byCode = new Map<string, any>();
    for (const d of data) { const c = byCode.get(d.code) ?? { name: d.name, by: {} as Record<string, number>, total: 0 }; const k = d.estate ?? 'Head Office'; c.by[k] = (c.by[k] ?? 0) + Number(d.n); c.total += Number(d.n); byCode.set(d.code, c); }
    const rows: RRow[] = []; const tot: Record<string, number> = { total: 0, miss: 0 };
    for (const [code, c] of byCode) { const cells: Record<string, any> = { total: c.total, miss: missing.find((m) => m.code === code)?.n ?? 0 }; estates.forEach((e, i) => { cells['e' + i] = c.by[e] ?? null; tot['e' + i] = (tot['e' + i] ?? 0) + (c.by[e] ?? 0); }); tot.total += c.total; tot.miss += cells.miss; rows.push(this.line(`${code} ${c.name}`, cells, 'normal', { link: { account: code } })); }
    rows.push(this.line('Total', tot, 'total', { sumAbove: true }));
    return { ...this.head('expense_report', 'Expense Report by Category', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: estates.length > 3, subtitle: `Estate: ${p.estate_id ? 'Selected' : 'All'} · Department: ${p.department_id ? 'Selected' : 'All'}`,
      columns: [{ key: 'label', label: 'Category (account)' }, ...estates.map((e, i) => ({ key: 'e' + i, label: e, type: 'money' as const })), { key: 'total', label: 'Total', type: 'money' as const }, { key: 'miss', label: 'Receipts missing', type: 'int' as const }], rows };
  }

  async missingReceipts(p: ReportParams): Promise<ReportDoc> {
    const m = await this.expenses.missingReceipts(p.from, p.to);
    const kind: Record<string, string> = { claim: 'Expense claim', voucher: 'Petty cash voucher', requisition: 'Requisition' };
    const rows: RRow[] = m.data.map((r: any) => this.line(r.what, { date: r.on_date, ref: r.ref, kind: kind[r.doc_type] ?? r.doc_type, staff: r.staff, amount: r.amount_kobo }));
    rows.push(this.line('Total', { amount: m.data.reduce((s: number, r: any) => s + r.amount_kobo, 0) }, 'total', { sumAbove: true }));
    return { ...this.head('missing_receipts', 'Missing Receipts', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Document', width: 90 }, { key: 'label', label: 'What' }, { key: 'kind', label: 'Kind', width: 110 }, { key: 'staff', label: 'Staff', width: 120 }, { key: 'amount', label: 'Amount', type: 'money' }], rows,
      notes: [`Expenses above ${Math.round(m.receipt_required_above_kobo / 100).toLocaleString('en-NG')} naira with no receipt, by staff and month. Open Expenses → Missing receipts to upload them.`] };
  }

  /** Instalments falling due in a period, with what is paid and what is still owed (specification 19: Clients → Instalments due). */
  async instalmentsDue(p: ReportParams): Promise<ReportDoc> {
    const t = today();
    const r = await this.db.rows<any>(
      `SELECT i.due_date::text AS d, i.seq, i.amount_kobo, i.paid_kobo, s.sale_no, c.name AS client, c.phone, p.plot_number, e.name AS estate
         FROM sale_installments i JOIN sales s ON s.id = i.sale_id JOIN clients c ON c.id = s.client_id JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE s.status IN ('active', 'completed') AND i.due_date BETWEEN $1 AND $2 ORDER BY i.due_date, c.name`, [p.from, p.to]);
    const rows: RRow[] = r.map((x) => { const bal = Number(x.amount_kobo) - Number(x.paid_kobo); const status = bal === 0 ? 'Paid' : Number(x.paid_kobo) > 0 ? (x.d < t ? 'Part-paid, overdue' : 'Part-paid') : x.d < t ? 'Overdue' : x.d === t ? 'Due today' : 'Upcoming';
      return this.line(`${x.client}`, { date: x.d, sale: x.sale_no, plot: `Plot ${x.plot_number}, ${x.estate}`, phone: x.phone ?? '', due: Number(x.amount_kobo), paid: Number(x.paid_kobo), bal, status }); });
    rows.push(this.line('Total', { due: r.reduce((s, x) => s + Number(x.amount_kobo), 0), paid: r.reduce((s, x) => s + Number(x.paid_kobo), 0), bal: r.reduce((s, x) => s + Number(x.amount_kobo) - Number(x.paid_kobo), 0) }, 'total', { sumAbove: true }));
    return { ...this.head('instalments_due', 'Instalments Due', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: true, columns: [{ key: 'date', label: 'Due date', type: 'date' }, { key: 'label', label: 'Client' }, { key: 'sale', label: 'Sale', width: 90 }, { key: 'plot', label: 'Plot' }, { key: 'due', label: 'Due', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'bal', label: 'Balance', type: 'money' }, { key: 'status', label: 'Status', width: 110 }], rows };
  }

  /** What one supplier was billed, what was paid and what is still owed (specification 19: Suppliers → Supplier statement). */
  async supplierStatement(p: ReportParams): Promise<ReportDoc> {
    if (!p.vendor_id) throw new BadRequestException('Choose a supplier');
    const s = await this.payables.vendorStatement(p.vendor_id, p.from, p.to);
    const rows: RRow[] = [this.line('Balance brought forward', { bal: s.opening_balance_kobo }, 'sub'), ...s.lines.map((l: any) => this.line(l.description, { date: String(l.date).slice(0, 10), ref: l.ref, paid: l.debit_kobo || null, billed: l.credit_kobo || null, bal: l.balance_kobo }))];
    rows.push(this.line('Closing balance owed', { paid: s.total_paid_kobo, billed: s.total_billed_kobo, bal: s.closing_balance_kobo }, 'total'));
    return { ...this.head('supplier_statement', `Supplier Statement – ${s.vendor.name}`, p.from && p.to ? this.per(p.from, p.to) : 'To date', { tail: `${s.vendor.vendor_no ?? s.vendor.name}_${p.to ?? today()}` }), subtitle: `${s.vendor.name}${s.vendor.tin ? ' · TIN ' + s.vendor.tin : ''}`, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Reference', width: 100 }, { key: 'label', label: 'Description' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'billed', label: 'Billed', type: 'money' }, { key: 'bal', label: 'Balance owed', type: 'money' }], rows, signoff: true };
  }

  /** Each asset's depreciation: what was charged in each month of the period, and where it stands (specification 19: Assets & inventory → Depreciation schedule). */
  async depreciationSchedule(p: ReportParams): Promise<ReportDoc> {
    const from = String(p.from).slice(0, 7), to = String(p.to).slice(0, 7);
    const all = (await this.assets.list({})) as any[]; const months: string[] = [];
    for (let m = from; m <= to && months.length < 36; m = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1)).toISOString().slice(0, 7)) months.push(m);
    const dep = await this.db.rows<any>(`SELECT asset_id, period_month, amount_kobo FROM asset_depreciation WHERE period_month BETWEEN $1 AND $2`, [from, to]);
    const cols = months.map((m) => ({ key: 'm' + m.replace('-', ''), label: new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }), type: 'money' as const }));
    const rows: RRow[] = []; const total: Record<string, number> = {}; let charged = 0;
    for (const a of all) {
      const mine = dep.filter((d: any) => d.asset_id === a.id); if (!mine.length) continue;
      const cells: Record<string, any> = { no: a.asset_tag, cost: Number(a.cost_kobo) }; let sum = 0;
      for (const m of months) { const v = mine.filter((d: any) => d.period_month === m).reduce((t: number, d: any) => t + Number(d.amount_kobo), 0); cells['m' + m.replace('-', '')] = v || null; total['m' + m.replace('-', '')] = (total['m' + m.replace('-', '')] ?? 0) + v; sum += v; }
      cells.total = sum; charged += sum; rows.push(this.line(a.name, cells));
    }
    rows.push(this.line('Total charged', { ...total, total: charged }, 'total', { sumAbove: true }));
    return { ...this.head('depreciation_schedule', 'Depreciation Schedule', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: true, columns: [{ key: 'no', label: 'No.', width: 70 }, { key: 'label', label: 'Asset' }, { key: 'cost', label: 'Cost', type: 'money' }, ...cols, { key: 'total', label: 'Charged', type: 'money' }], rows, signoff: true,
      notes: ['Depreciation starts the month after purchase. Only assets that were charged in the period are listed.'] };
  }

  /** Requisitions raised in the period and the advances still to be retired (specification 19: Expenses → Requisitions & advances). */
  async requisitionsAdvances(p: ReportParams): Promise<ReportDoc> {
    const r = await this.db.rows<any>(
      `SELECT q.req_no, q.title, q.kind, q.status, q.amount_kobo, q.created_at::date::text AS d, q.paid_at, u.full_name AS staff, e.name AS estate
         FROM expense_requisitions q JOIN users u ON u.id = q.requested_by LEFT JOIN estates e ON e.id = q.estate_id
        WHERE q.created_at::date BETWEEN $1 AND $2 ORDER BY q.created_at, q.req_no`, [p.from, p.to]);
    const kinds: Record<string, string> = { cash_advance: 'Cash advance', supplier_payment: 'Supplier payment', purchase: 'Purchase' };
    const rows: RRow[] = r.map((x) => this.line(x.title, { date: x.d, ref: x.req_no, kind: kinds[x.kind] ?? x.kind, staff: x.staff, estate: x.estate ?? '', status: x.status === 'paid' && x.kind === 'cash_advance' ? 'Paid: not yet retired' : x.status, amount: Number(x.amount_kobo) }));
    rows.push(this.line('Total', { amount: r.reduce((s, x) => s + Number(x.amount_kobo), 0) }, 'total', { sumAbove: true }));
    const open = r.filter((x) => x.kind === 'cash_advance' && x.status === 'paid').length;
    return { ...this.head('requisitions_advances', 'Requisitions and Advances', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), landscape: true, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Number', width: 90 }, { key: 'label', label: 'Purpose' }, { key: 'kind', label: 'Type', width: 110 }, { key: 'staff', label: 'Staff', width: 120 }, { key: 'estate', label: 'Estate', width: 100 }, { key: 'status', label: 'Status', width: 130 }, { key: 'amount', label: 'Amount', type: 'money' }], rows,
      notes: [open ? `${open} cash advance${open === 1 ? ' is' : 's are'} paid and not yet retired.` : 'Every cash advance in the period has been retired.'] };
  }

  // ───────── tax ─────────

  async whtSchedule(p: ReportParams): Promise<ReportDoc> {
    const month = p.month ?? p.to!.slice(0, 7);
    const bills = await this.db.rows<any>(`SELECT b.bill_date::text AS d, v.name, v.tin, b.amount_kobo, b.wht_kobo FROM bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.status IN ('approved','paid') AND b.wht_kobo > 0 AND b.bill_date BETWEEN $1 AND $2 ORDER BY b.bill_date`, [monthStart(month), monthEnd(month)]);
    const rows: RRow[] = bills.map((b) => this.line(b.name, { date: b.d, tin: b.tin ?? '', base: Number(b.amount_kobo), rate: Math.round(Number(b.wht_kobo) / Number(b.amount_kobo) * 1000) / 10, wht: Number(b.wht_kobo) }));
    rows.push(this.line('Total to remit', { base: bills.reduce((s, b) => s + Number(b.amount_kobo), 0), wht: bills.reduce((s, b) => s + Number(b.wht_kobo), 0) }, 'total', { sumAbove: true }));
    return { ...this.head('wht_schedule', 'WHT Schedule', new Date(monthStart(month) + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }), { tail: month }), columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'label', label: 'Supplier' }, { key: 'tin', label: 'TIN', width: 110 }, { key: 'base', label: 'Invoice amount', type: 'money' }, { key: 'rate', label: 'Rate', type: 'pct' }, { key: 'wht', label: 'WHT deducted', type: 'money' }], rows };
  }

  /**
   * PAYE and pension to hand over after a payroll is posted (specification 16): what is owed, to whom and by when. The usual deadlines are used (PAYE by the
   * 10th of the next month; pension within 7 days of paying salaries); the accountant confirms them with the tax office and the pension fund.
   */
  async payrollRemittance(p: ReportParams): Promise<ReportDoc> {
    const month = p.month ?? p.to!.slice(0, 7);
    const j = await this.db.one<any>(`SELECT payroll_no, status, gross_kobo, paye_kobo, pension_kobo, employer_pension_kobo, other_deductions_kobo, net_kobo, paid_at::date::text AS paid_on, entry_date::text AS entry FROM payroll_journals WHERE month = $1 AND status = 'posted'`, [month]);
    const [y, m] = month.split('-').map(Number); const nextMonth = new Date(Date.UTC(y, m, 10)).toISOString().slice(0, 10);
    const base = j?.paid_on ?? j?.entry ?? `${month}-28`; const pensionDue = new Date(new Date(base + 'T00:00:00Z').getTime() + 7 * 864e5).toISOString().slice(0, 10);
    const rows: RRow[] = [];
    if (j) {
      const pension = Number(j.pension_kobo) + Number(j.employer_pension_kobo);
      rows.push(this.line('PAYE: to the state tax authority', { payee: 'Tax authority', amount: Number(j.paye_kobo), due: nextMonth, note: 'Account 2120 PAYE Payable' }));
      rows.push(this.line('Pension: employees\' share', { payee: 'Pension fund administrators', amount: Number(j.pension_kobo), due: pensionDue, note: 'Account 2130 Pension Payable' }));
      rows.push(this.line('Pension: employer\'s share', { payee: 'Pension fund administrators', amount: Number(j.employer_pension_kobo), due: pensionDue, note: 'Account 2130 Pension Payable' }));
      rows.push(this.line('Total pension to remit', { amount: pension, due: pensionDue }, 'sub'));
      if (Number(j.other_deductions_kobo)) rows.push(this.line('Other deductions held for third parties', { payee: 'As agreed', amount: Number(j.other_deductions_kobo), note: 'Loans, cooperative, union dues' }));
      rows.push(this.line('Total to remit', { amount: Number(j.paye_kobo) + pension + Number(j.other_deductions_kobo) }, 'total'));
      rows.push(this.line('Net salaries ' + (j.paid_on ? 'paid' : 'still to pay'), { payee: 'Staff', amount: Number(j.net_kobo), due: j.paid_on ?? '', note: j.paid_on ? 'Paid on ' + j.paid_on : 'Account 2060 Net Salaries Payable' }));
    }
    return { ...this.head('payroll_remittance', 'PAYE and Pension Schedule', new Date(monthStart(month) + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }), { tail: month }),
      columns: [{ key: 'label', label: 'Item' }, { key: 'payee', label: 'Pay to', width: 150 }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'due', label: 'Due by', type: 'date' }, { key: 'note', label: 'Note', width: 160 }], rows,
      notes: [j ? `Payroll ${j.payroll_no} (gross ${(Number(j.gross_kobo) / 100).toLocaleString('en-NG')}). Deadlines are the usual ones: confirm them with the tax office and the pension fund.` : 'No payroll has been posted for this month yet.'] };
  }

  async vatSchedule(p: ReportParams): Promise<ReportDoc> {
    const month = p.month ?? p.to!.slice(0, 7); const f = await this.tax.figures(month);
    const rows: RRow[] = [this.line('Output VAT on sales and invoices', { base: f.invoice_base_kobo, vat: f.output_vat_kobo }), this.line('Input VAT on purchases', { base: f.bills_base_kobo, vat: f.input_vat_kobo }), this.line('Net VAT payable', { vat: f.net_vat_kobo }, 'total')];
    return { ...this.head('vat_schedule', 'VAT Schedule', new Date(monthStart(month) + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }), { tail: month }), columns: [{ key: 'label', label: '' }, { key: 'base', label: 'Amount before VAT', type: 'money' }, { key: 'vat', label: `VAT at ${f.vat_rate}%`, type: 'money' }], rows, notes: [`Due by ${f.due_date}.`] };
  }

  // ───────── key figures (pack page 3) ─────────

  async keyFigures(p: ReportParams): Promise<ReportDoc> {
    const cmp = this.comparePeriod(p.from!, p.to!, p.compare ?? 'last_year');
    const fig = async (from: string, to: string) => {
      const is = await this.foundation.incomeStatement(from, to, { estate_id: p.estate_id }); const pos = await this.foundation.position(to);
      const by = (f: (r: any) => boolean) => pos.rows.filter(f).reduce((s, r) => s + shown(r), 0);
      return { revenue: is.revenue.total_kobo, gross: is.totals!.gross_profit_kobo, net: is.totals!.profit_kobo, cash: by((r) => ['bank', 'cash'].includes(r.sub_type ?? '')), rec: by((r) => r.sub_type === 'receivable'), dep: by((r) => r.sub_type === 'customer_deposit'), pay: by((r) => r.code === '2010') };
    };
    const a = await fig(p.from!, p.to!); const b = cmp ? await fig(cmp.from, cmp.to) : null;
    const labels: [string, keyof typeof a][] = [['Revenue', 'revenue'], ['Gross profit', 'gross'], ['Net profit', 'net'], ['Cash and bank', 'cash'], ['Trade receivables', 'rec'], ['Customer deposits', 'dep'], ['Trade payables', 'pay']];
    const rows: RRow[] = labels.map(([l, k]) => this.line(l, { a: a[k], b: b ? b[k] : null, chg: b && b[k] ? Math.round(((a[k] - b[k]) / Math.abs(b[k])) * 1000) / 10 : null }));
    return { ...this.head('key_figures', 'Key Figures', this.per(p.from!, p.to!), { tail: `${p.from}_${p.to}` }), columns: [{ key: 'label', label: '' }, { key: 'a', label: 'This period', type: 'money' }, { key: 'b', label: cmp ? 'Comparison' : '', type: 'money' }, { key: 'chg', label: 'Change', type: 'pct' }], rows };
  }
}

function yearsLife(months: number) { return months % 12 === 0 ? `${months / 12} yrs` : `${months} mo`; }
void ({} as S);
