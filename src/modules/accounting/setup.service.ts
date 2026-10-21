import { Injectable } from '@nestjs/common';
import { DbService } from '../../db/db.service';

/** Accounts the accounting area posts to, on top of the company's default chart. */
export const ACC_ACCOUNTS: [string, string, string][] = [
  ['1030', 'Bank – Operations', 'asset'],
  ['1300', 'VAT input (recoverable)', 'asset'],
  ['1500', 'Fixed assets – cost', 'asset'],
  ['1510', 'Accumulated depreciation', 'asset'],
  ['2310', 'Withholding tax payable', 'liability'],
  ['2400', 'Payroll deductions payable', 'liability'],
  ['4200', 'Gain / (loss) on asset disposal', 'income'],
  ['4300', 'Interest income', 'income'],
  ['5250', 'Bank charges', 'expense'],
  ['5500', 'Depreciation expense', 'expense'],
];
/** Chart codes used by the postings in this area. */
export const ACC = { AP: '2100', VAT_PAYABLE: '2300', VAT_INPUT: '1300', WHT_PAYABLE: '2310', PAYROLL_DEDUCTIONS: '2400', SALARIES: '5400', ASSET_COST: '1500', ACCUM_DEPN: '1510', DEPN_EXPENSE: '5500', DISPOSAL: '4200', EQUITY: '3000', INCOME_OTHER: '4100' };

const NGN = 100;
export const ACC_CHAINS: { doc_type: string; min: number; max: number | null; steps: { name: string; role: string }[] }[] = [
  { doc_type: 'vendor', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }] },
  { doc_type: 'vendor_bill', min: 0, max: 1_000_000 * NGN, steps: [{ name: 'Finance review', role: 'finance_officer' }] },
  { doc_type: 'vendor_bill', min: 1_000_000 * NGN, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'payroll_journal', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'period_reopen', min: 0, max: null, steps: [{ name: 'Executive approval', role: 'company_executive' }] },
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
    for (const [code, name, type] of ACC_ACCOUNTS) {
      await this.db.query(`INSERT INTO accounts (company_id, code, name, type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [cid, code, name, type]);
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
  async rates(): Promise<TaxRates> {
    const s = await this.settings();
    return { vat_rate: asPercent(s.vat_rate, 7.5), wht_rate: asPercent(s.wht_rate, 5) };
  }
}
