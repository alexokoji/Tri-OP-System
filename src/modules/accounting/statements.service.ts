import { ForbiddenException, Injectable } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { LedgerService } from '../finance/ledger.service';

type Section = 'operating' | 'investing' | 'financing';
interface FlowLine { label: string; inflow_kobo: number; outflow_kobo: number; net_kobo: number }

const OPERATING_LABEL: Record<string, string> = {
  client_payment: 'Receipts from clients', invoice_payment: 'Receipts from invoices', bill_payment: 'Payments to vendors', requisition: 'Expenses paid', commission_paid: 'Commissions paid to realtors',
  payroll_journal: 'Salaries and payroll', tax_remittance: 'Tax remittances (VAT and WHT)', bank_entry: 'Bank charges and interest', manual_journal: 'Other operating (manual journals)', reversal: 'Reversals',
};
const INVESTING_LABEL: Record<string, string> = { asset_purchase: 'Purchase of fixed assets', asset_disposal: 'Proceeds from disposal of fixed assets' };
const isFixedAsset = (code: string) => /^15/.test(code);      // 1500 to 1599: land, vehicles, equipment and their accumulated depreciation

const addInto = (m: Map<string, FlowLine>, label: string, net: number) => {
  const l = m.get(label) ?? { label, inflow_kobo: 0, outflow_kobo: 0, net_kobo: 0 };
  if (net > 0) l.inflow_kobo += net; else l.outflow_kobo += -net;
  l.net_kobo += net; m.set(label, l);
};

/** Cash flow statement (ACC-04) computed from ledger movements on the cash and bank accounts, and the group consolidation (P3). */
@Injectable()
export class StatementsService {
  constructor(private db: DbService, private ledger: LedgerService) {}

  private async cashCodes(): Promise<string[]> {
    const banks = await this.db.rows<{ ledger_account_code: string }>(`SELECT DISTINCT ledger_account_code FROM bank_accounts`);
    const cash = await this.db.rows<{ code: string }>(`SELECT code FROM accounts WHERE sub_type IN ('bank', 'cash')`);
    return [...new Set([...cash.map((c) => c.code), ...banks.map((b) => b.ledger_account_code)])];
  }

  private async cashBalance(codes: string[], asOf: string, before = false) {
    const r = await this.db.one(
      `SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS n FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id
        WHERE a.code = ANY($1::text[]) AND j.entry_date ${before ? '<' : '<='} $2`, [codes, asOf]);
    return r!.n as number;
  }

  /**
   * Direct-method cash flow. Every journal that moves a cash or bank account is placed by what is on its other side:
   * fixed assets (or an asset purchase or disposal) are investing, equity is financing, everything else is operating.
   * Movements between two cash accounts net to nothing and drop out.
   */
  async cashFlow(from: string, to: string) {
    const codes = await this.cashCodes();
    const rows = await this.db.rows(
      `SELECT j.id, j.source_type, a.code, a.type, l.debit_kobo, l.credit_kobo
         FROM journals j JOIN journal_lines l ON l.journal_id = j.id JOIN accounts a ON a.id = l.account_id
        WHERE j.entry_date BETWEEN $1 AND $2
          AND j.id IN (SELECT l2.journal_id FROM journal_lines l2 JOIN accounts a2 ON a2.id = l2.account_id JOIN journals j2 ON j2.id = l2.journal_id WHERE a2.code = ANY($3::text[]) AND j2.entry_date BETWEEN $1 AND $2)`,
      [from, to, codes]);
    const byJournal = new Map<string, { source: string; cash: number; others: { code: string; type: string }[] }>();
    for (const r of rows) {
      const j = byJournal.get(r.id) ?? { source: r.source_type as string, cash: 0, others: [] as { code: string; type: string }[] };
      if (codes.includes(r.code)) j.cash += r.debit_kobo - r.credit_kobo; else j.others.push({ code: r.code, type: r.type });
      byJournal.set(r.id, j);
    }
    const sections: Record<Section, Map<string, FlowLine>> = { operating: new Map(), investing: new Map(), financing: new Map() };
    for (const j of byJournal.values()) {
      if (j.cash === 0) continue;
      if (j.source in INVESTING_LABEL || j.others.some((o) => isFixedAsset(o.code))) addInto(sections.investing, INVESTING_LABEL[j.source] ?? (j.cash < 0 ? 'Purchase of fixed assets' : 'Proceeds from disposal of fixed assets'), j.cash);
      else if (j.others.some((o) => o.type === 'equity')) addInto(sections.financing, j.cash > 0 ? 'Capital introduced' : 'Capital withdrawn', j.cash);
      else addInto(sections.operating, OPERATING_LABEL[j.source] ?? (j.cash > 0 ? 'Other receipts' : 'Other payments'), j.cash);
    }
    const build = (m: Map<string, FlowLine>) => { const lines = [...m.values()].sort((a, b) => b.inflow_kobo + b.outflow_kobo - (a.inflow_kobo + a.outflow_kobo)); return { lines, inflow_kobo: lines.reduce((s, l) => s + l.inflow_kobo, 0), outflow_kobo: lines.reduce((s, l) => s + l.outflow_kobo, 0), net_kobo: lines.reduce((s, l) => s + l.net_kobo, 0) }; };
    const operating = build(sections.operating), investing = build(sections.investing), financing = build(sections.financing);
    const opening = await this.cashBalance(codes, from, true), closing = await this.cashBalance(codes, to);
    const net = operating.net_kobo + investing.net_kobo + financing.net_kobo;
    return { from, to, cash_accounts: codes, opening_kobo: opening, operating, investing, financing, net_change_kobo: net, closing_kobo: closing, reconciles: opening + net === closing };
  }

  /** Statements for every company in the group side by side, and added together. Group-wide roles only. */
  async consolidation(user: AuthUser, q: { from?: string; to?: string; as_of?: string }) {
    if (!user.groupWide) throw new ForbiddenException('Group consolidation is for group-wide roles');
    const to = q.to ?? today(), asOf = q.as_of ?? to, from = q.from ?? `${to.slice(0, 4)}-01-01`;
    const companies = (await this.db.system(`SELECT id, code, name FROM companies ORDER BY name`)).rows as { id: string; code: string; name: string }[];
    const per: { tb: any; pl: any; bs: any; cf: any }[] = [];
    for (const c of companies) {
      per.push(await this.db.runInTenant(c.id, user.id, async () => ({
        tb: await this.ledger.trialBalance(asOf), pl: await this.ledger.profitAndLoss(from, to), bs: await this.ledger.balanceSheet(asOf), cf: await this.cashFlow(from, to),
      })));
    }
    const n = companies.length;
    // Rows by account code: one amount per company, in company order, and the group total
    const merge = (pick: (p: (typeof per)[number]) => any[], amount: (r: any) => number) => {
      const m = new Map<string, { code: string; name: string; type?: string; by_company: number[]; total_kobo: number }>();
      per.forEach((p, i) => {
        for (const r of pick(p)) {
          const row = m.get(r.code) ?? { code: r.code, name: r.name, type: r.type, by_company: Array(n).fill(0), total_kobo: 0 };
          const v = amount(r); row.by_company[i] += v; row.total_kobo += v; m.set(r.code, row);
        }
      });
      return [...m.values()].sort((a, b) => a.code.localeCompare(b.code));
    };
    const sum = (rows: { total_kobo: number }[]) => rows.reduce((s, r) => s + r.total_kobo, 0);
    const sumBy = (rows: { by_company: number[] }[]) => Array.from({ length: n }, (_, i) => rows.reduce((s, r) => s + r.by_company[i], 0));

    const debit = merge((p) => p.tb.accounts, (r) => r.debit_kobo), credit = merge((p) => p.tb.accounts, (r) => r.credit_kobo);
    const trial = debit.map((d) => { const c = credit.find((x) => x.code === d.code)!; return { code: d.code, name: d.name, type: d.type, debit_by_company: d.by_company, credit_by_company: c.by_company, debit_kobo: d.total_kobo, credit_kobo: c.total_kobo }; }).filter((r) => r.debit_kobo || r.credit_kobo);
    const income = merge((p) => p.pl.income, (r) => r.amount_kobo), expenses = merge((p) => p.pl.expenses, (r) => r.amount_kobo);
    const assets = merge((p) => p.bs.assets, (r) => r.amount_kobo), liabilities = merge((p) => p.bs.liabilities, (r) => r.amount_kobo), equity = merge((p) => p.bs.equity, (r) => r.amount_kobo);
    const earningsBy = per.map((p) => p.bs.current_year_earnings_kobo as number);
    const flow = (sec: Section) => {
      const m = new Map<string, FlowLine>();
      per.forEach((p) => p.cf[sec].lines.forEach((l: FlowLine) => { const x = m.get(l.label) ?? { label: l.label, inflow_kobo: 0, outflow_kobo: 0, net_kobo: 0 }; x.inflow_kobo += l.inflow_kobo; x.outflow_kobo += l.outflow_kobo; x.net_kobo += l.net_kobo; m.set(l.label, x); }));
      const lines = [...m.values()];
      return { lines, net_kobo: lines.reduce((s, l) => s + l.net_kobo, 0), by_company: per.map((p) => p.cf[sec].net_kobo as number) };
    };
    const totalAssets = sum(assets), totalLiab = sum(liabilities), totalEq = sum(equity) + earningsBy.reduce((s, v) => s + v, 0);
    return {
      companies, from, to, as_of: asOf,
      trial_balance: { accounts: trial, totals: { debit_kobo: trial.reduce((s, r) => s + r.debit_kobo, 0), credit_kobo: trial.reduce((s, r) => s + r.credit_kobo, 0) }, balanced: trial.reduce((s, r) => s + r.debit_kobo - r.credit_kobo, 0) === 0, by_company: per.map((p) => p.tb.totals) },
      profit_and_loss: { income, expenses, total_income_kobo: sum(income), total_expenses_kobo: sum(expenses), net_profit_kobo: sum(income) - sum(expenses), income_by_company: sumBy(income), expenses_by_company: sumBy(expenses), net_by_company: sumBy(income).map((v, i) => v - sumBy(expenses)[i]) },
      balance_sheet: { assets, liabilities, equity, current_year_earnings_kobo: earningsBy.reduce((s, v) => s + v, 0), earnings_by_company: earningsBy, total_assets_kobo: totalAssets, total_liabilities_kobo: totalLiab, total_equity_kobo: totalEq, balanced: totalAssets === totalLiab + totalEq },
      cash_flow: { operating: flow('operating'), investing: flow('investing'), financing: flow('financing'), opening_kobo: per.reduce((s, p) => s + p.cf.opening_kobo, 0), closing_kobo: per.reduce((s, p) => s + p.cf.closing_kobo, 0), net_change_kobo: per.reduce((s, p) => s + p.cf.net_change_kobo, 0) },
      note: 'Companies are added together account by account. Balances between group companies are not eliminated.',
    };
  }
}
