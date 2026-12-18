import { Injectable } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { DEFAULT_ACCOUNTS } from '../../platform/rbac/catalog';

/** Chart codes used by the postings in this area (the starter chart in the permission catalog holds the accounts themselves). */
export const ACC = { AP: '2010', VAT_PAYABLE: '2100', VAT_INPUT: '1320', WHT_PAYABLE: '2110', PAYROLL_DEDUCTIONS: '2120', SALARIES: '6010', ASSET_COST: '1520', ACCUM_DEPN: '1590', DEPN_EXPENSE: '6700', DISPOSAL: '4090', EQUITY: '3010', INCOME_OTHER: '4030', BANK_CHARGES: '6800', INTEREST_INCOME: '4040' };

const NGN = 100;
export const ACC_CHAINS: { doc_type: string; min: number; max: number | null; steps: { name: string; role?: string; perm?: string; line_manager?: boolean }[] }[] = [
  { doc_type: 'vendor', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer', perm: 'suppliers.approve' }] },
  { doc_type: 'vendor_bill', min: 0, max: 1_000_000 * NGN, steps: [{ name: 'Finance review', role: 'finance_officer' }] },
  { doc_type: 'vendor_bill', min: 1_000_000 * NGN, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'payroll_journal', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'expense_claim', min: 0, max: null, steps: [{ name: 'Head of department', line_manager: true, role: 'finance_officer' }, { name: 'Accountant', role: 'finance_officer' }] },
  { doc_type: 'bank_payment', min: 0, max: 1_000_000 * NGN, steps: [{ name: 'Accountant', role: 'finance_officer' }] },
  { doc_type: 'bank_payment', min: 1_000_000 * NGN, max: null, steps: [{ name: 'Accountant', role: 'finance_officer' }, { name: 'Managing Director', role: 'company_executive' }] },
  { doc_type: 'bank_payment_md', min: 0, max: null, steps: [{ name: 'Accountant', role: 'finance_officer' }, { name: 'Managing Director', role: 'company_executive' }] },
  { doc_type: 'loan_repayment', min: 0, max: 1_000_000 * NGN, steps: [{ name: 'Accountant', role: 'finance_officer' }] },
  { doc_type: 'loan_repayment', min: 1_000_000 * NGN, max: null, steps: [{ name: 'Accountant', role: 'finance_officer' }, { name: 'Managing Director', role: 'company_executive' }] },
  { doc_type: 'bank_transfer', min: 0, max: null, steps: [{ name: 'Accountant', role: 'finance_officer' }] },
  { doc_type: 'petty_cash_topup', min: 0, max: null, steps: [{ name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'period_reopen', min: 0, max: null, steps: [{ name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'reconciliation_undo', min: 0, max: null, steps: [{ name: 'Executive approval', role: 'company_executive' }] },
];

export interface TaxRates { vat_rate: number; wht_rate: number }
/** Converts a stored rate to a percentage: 7.5 and 0.075 both mean 7.5%. */
export function asPercent(v: unknown, fallback: number): number {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n > 0 && n < 1 ? Math.round(n * 10000) / 100 : n;
}
/** Percentage of an amount in whole kobo, rounded to the nearest kobo. */
export const pctOf = (kobo: number, percent: number) => Math.round((kobo * Math.round(percent * 100)) / 10000);
/** The portion of a VAT-inclusive total that is VAT. */
export const vatInside = (totalKobo: number, percent: number) => { const p = Math.round(percent * 100); return Math.round((totalKobo * p) / (10000 + p)); };

@Injectable()
export class AccountingSetupService {
  constructor(private db: DbService) {}

  /** Makes sure the current company has the accounts and approval chains this area needs. Idempotent; never overwrites a company's own chains. */
  async ensure() {
    const cid = this.db.companyId;
    for (const [code, name, type, sub, control, group] of DEFAULT_ACCOUNTS) {
      await this.db.query(`INSERT INTO accounts (company_id, code, name, type, sub_type, is_control, bank_group) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [cid, code, name, type, sub, !!control, group ?? null]);
    }
    if (!(await this.db.one(`SELECT 1 FROM tax_codes LIMIT 1`))) {
      for (const [name, kind, rate, acct] of [['VAT Standard', 'vat', 7.5, '2100'], ['VAT Exempt', 'vat', 0, '2100'], ['VAT Zero-rated', 'vat', 0, '2100'], ['WHT Standard', 'wht', 5, '2110']] as const) {
        await this.db.query(`INSERT INTO tax_codes (company_id, name, kind, rate_pct, account_code, start_date) VALUES ($1,$2,$3,$4,$5,DATE '2020-01-01')`, [cid, name, kind, rate, acct]);
      }
    }
    for (const c of ACC_CHAINS) {
      const has = await this.db.one(`SELECT 1 FROM approval_chains WHERE doc_type = $1`, [c.doc_type]);
      if (has) continue;
      for (const same of ACC_CHAINS.filter((x) => x.doc_type === c.doc_type)) {
        await this.db.query(`INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps) VALUES ($1,$2,$3,$4,$5)`,
          [cid, same.doc_type, same.min, same.max, JSON.stringify(same.steps)]);
      }
    }
  }

  async settings(): Promise<Record<string, any>> {
    return (await this.db.one<{ settings: any }>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {};
  }

  /** VAT and WHT rates in percent, from the company's settings (vat_rate, wht_rate). Nigeria's statutory 7.5% and 5% apply until set. */
  async rates(date?: string): Promise<TaxRates> {
    const s = await this.settings();
    const on = date ?? new Date().toISOString().slice(0, 10);
    const code = async (name: string) => (await this.db.one<{ rate_pct: string }>(`SELECT rate_pct FROM tax_codes WHERE name = $1 AND start_date <= $2 AND (end_date IS NULL OR end_date >= $2) ORDER BY start_date DESC LIMIT 1`, [name, on]))?.rate_pct;
    const vat = await code('VAT Standard'), wht = await code('WHT Standard');          // the tax codes table first; the company settings only when there is no code
    return { vat_rate: vat != null ? Number(vat) : asPercent(s.vat_rate, 7.5), wht_rate: wht != null ? Number(wht) : asPercent(s.wht_rate, 5) };
  }
}
