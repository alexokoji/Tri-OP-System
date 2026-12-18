import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { fiscalYear, today } from '../common/util';

/** The accounting documents are numbered by calendar year (JV-2026-00001, REQ-2026-0001), as the accountant's specification shows. Everything else is numbered by financial year. */
const CALENDAR_YEAR_KEYS = new Set(['journal', 'requisition', 'expense_claim', 'bill', 'payment_voucher', 'invoice', 'receipt', 'asset']);

/**
 * Gapless sequential numbers per company, key and financial year (e.g. INV-2027-00001).
 * An administrator can change a key's prefix, digits and reset policy (table numbering_config, PLT-05); the format that
 * is stored wins over the defaults the calling code passes. With the "never" policy the count runs on across years
 * and the number has no year in it (e.g. INV-00001).
 */
@Injectable()
export class NumberingService {
  constructor(private db: DbService) {}

  async next(key: string, prefix: string, opts: { date?: string; pad?: number } = {}): Promise<string> {
    const co = await this.db.one<{ fy_start_month: number }>(`SELECT fy_start_month FROM companies WHERE id = $1`, [this.db.companyId]);
    const conf = await this.db.one<{ prefix: string; pad: number; reset_policy: string }>(`SELECT prefix, pad, reset_policy FROM numbering_config WHERE key = $1`, [key]);
    const pre = conf?.prefix ?? prefix;
    const pad = conf?.pad ?? opts.pad ?? 5;
    const never = conf?.reset_policy === 'never';
    const on = opts.date ?? today();
    const fy = never ? 0 : CALENDAR_YEAR_KEYS.has(key) ? Number(on.slice(0, 4)) : fiscalYear(on, co?.fy_start_month ?? 7);
    const r = await this.db.one<{ n: number }>(
      `INSERT INTO numbering_sequences (company_id, key, fy, prefix, pad, next_value) VALUES ($1,$2,$3,$4,$5,2)
       ON CONFLICT (company_id, key, fy) DO UPDATE SET next_value = numbering_sequences.next_value + 1
       RETURNING next_value - 1 AS n`, [this.db.companyId, key, fy, pre, pad]);
    const digits = String(r!.n).padStart(pad, '0');
    return never ? `${pre}-${digits}` : `${pre}-${fy}-${digits}`;
  }

  /** A plain running number that never resets, for things like the staff number inside a staff ID. */
  async nextCount(key: string): Promise<number> {
    const r = await this.db.one<{ n: number }>(
      `INSERT INTO numbering_sequences (company_id, key, fy, prefix, pad, next_value) VALUES ($1,$2,0,$2,3,2)
       ON CONFLICT (company_id, key, fy) DO UPDATE SET next_value = numbering_sequences.next_value + 1
       RETURNING next_value - 1 AS n`, [this.db.companyId, key]);
    return Number(r!.n);
  }
}
