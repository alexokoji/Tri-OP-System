import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { fiscalYear, today } from '../common/util';

/** Gapless sequential numbers per company, key and financial year (e.g. INV-2027-00001). */
@Injectable()
export class NumberingService {
  constructor(private db: DbService) {}

  async next(key: string, prefix: string, opts: { date?: string; pad?: number } = {}): Promise<string> {
    const co = await this.db.one<{ fy_start_month: number }>(`SELECT fy_start_month FROM companies WHERE id = $1`, [this.db.companyId]);
    const fy = fiscalYear(opts.date ?? today(), co?.fy_start_month ?? 7);
    const pad = opts.pad ?? 5;
    const r = await this.db.one<{ n: number }>(
      `INSERT INTO numbering_sequences (company_id, key, fy, prefix, pad, next_value) VALUES ($1,$2,$3,$4,$5,2)
       ON CONFLICT (company_id, key, fy) DO UPDATE SET next_value = numbering_sequences.next_value + 1
       RETURNING next_value - 1 AS n`, [this.db.companyId, key, fy, prefix, pad]);
    return `${prefix}-${fy}-${String(r!.n).padStart(pad, '0')}`;
  }
}
