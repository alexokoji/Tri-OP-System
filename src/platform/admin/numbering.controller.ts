import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { fiscalYear, today } from '../../common/util';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { Can } from '../auth/decorators';

/** The sequences the system issues numbers from, with the default prefix each is created with. */
export const NUMBERING_KEYS: Record<string, { label: string; prefix: string; pad: number }> = {
  sale: { label: 'Sales', prefix: 'SAL', pad: 5 },
  journal: { label: 'Journal entries', prefix: 'JNL', pad: 5 },
  offline_payment: { label: 'Offline payments', prefix: 'OFF', pad: 5 },
  requisition: { label: 'Expense requisitions', prefix: 'REQ', pad: 5 },
  employee: { label: 'Employees', prefix: 'EMP', pad: 4 },
  project: { label: 'Projects', prefix: 'PRJ', pad: 4 },
  report: { label: 'Department reports', prefix: 'RPT', pad: 5 },
  ticket: { label: 'Support tickets', prefix: 'TKT', pad: 5 },
  certificate: { label: 'Learning certificates', prefix: 'CERT', pad: 5 },
  document: { label: 'Issued documents (register)', prefix: 'DOC', pad: 5 },
};

class NumberingPatchDto extends createZodDto(z.object({
  prefix: z.string().regex(/^[A-Z0-9]{1,8}$/, 'Use 1 to 8 capital letters or digits'),
  pad: z.number().int().min(1).max(10),
  reset_policy: z.enum(['yearly', 'never']),
  next_value: z.number().int().min(1).max(999_999_999_999),
  fy: z.number().int().min(2000).max(2100),
}).partial()) {}

@Injectable()
export class NumberingAdmin {
  constructor(private db: DbService, private audit: AuditService) {}

  async list() {
    const conf = await this.db.rows<any>(`SELECT key, prefix, pad, reset_policy FROM numbering_config`);
    const seqs = await this.db.rows<any>(`SELECT key, fy, prefix, pad, next_value FROM numbering_sequences ORDER BY key, fy DESC`);
    const co = await this.db.one<{ fy_start_month: number }>(`SELECT fy_start_month FROM companies WHERE id = $1`, [this.db.companyId]);
    const curFy = fiscalYear(today(), co?.fy_start_month ?? 7);
    const keys = [...new Set([...Object.keys(NUMBERING_KEYS), ...seqs.map((s) => s.key)])];
    return keys.map((key) => {
      const def = NUMBERING_KEYS[key]; const c = conf.find((x) => x.key === key);
      const mine = seqs.filter((s) => s.key === key);
      const policy = c?.reset_policy ?? 'yearly';
      const cur = mine.find((s) => s.fy === (policy === 'never' ? 0 : curFy));
      const prefix = c?.prefix ?? cur?.prefix ?? mine[0]?.prefix ?? def?.prefix ?? key.toUpperCase().slice(0, 4);
      const pad = c?.pad ?? cur?.pad ?? mine[0]?.pad ?? def?.pad ?? 5;
      const next = Number(cur?.next_value ?? 1);
      const fy = policy === 'never' ? 0 : curFy;
      return {
        key, label: def?.label ?? key.replace(/_/g, ' ').replace(/^\w/, (x) => x.toUpperCase()), prefix, pad, reset_policy: policy, fy,
        next_value: next, last_used: next - 1, next_number: policy === 'never' ? `${prefix}-${String(next).padStart(pad, '0')}` : `${prefix}-${fy}-${String(next).padStart(pad, '0')}`,
        earlier_years: mine.filter((s) => s.fy !== fy).map((s) => ({ fy: s.fy, last_used: Number(s.next_value) - 1 })),
      };
    });
  }

  async update(key: string, dto: z.infer<typeof NumberingPatchDto.schema>) {
    const known = (await this.list()).find((x) => x.key === key);
    if (!known) throw new NotFoundException('No such numbering sequence');
    const before = { prefix: known.prefix, pad: known.pad, reset_policy: known.reset_policy, next_value: known.next_value };
    const policy = dto.reset_policy ?? known.reset_policy;
    const prefix = dto.prefix ?? known.prefix, pad = dto.pad ?? known.pad;
    await this.db.query(
      `INSERT INTO numbering_config (company_id, key, prefix, pad, reset_policy, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (company_id, key) DO UPDATE SET prefix = EXCLUDED.prefix, pad = EXCLUDED.pad, reset_policy = EXCLUDED.reset_policy, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [this.db.companyId, key, prefix, pad, policy, this.db.userId || null]);
    await this.db.query(`UPDATE numbering_sequences SET prefix = $2, pad = $3 WHERE key = $1`, [key, prefix, pad]);
    const co = await this.db.one<{ fy_start_month: number }>(`SELECT fy_start_month FROM companies WHERE id = $1`, [this.db.companyId]);
    const fy = policy === 'never' ? 0 : dto.fy ?? fiscalYear(today(), co?.fy_start_month ?? 7);
    if (dto.next_value !== undefined) {
      const row = await this.db.one<{ next_value: number }>(`SELECT next_value FROM numbering_sequences WHERE key = $1 AND fy = $2 FOR UPDATE`, [key, fy]);
      const cur = Number(row?.next_value ?? 1);
      if (dto.next_value < cur) throw new ConflictException(`Numbers up to ${cur - 1} have already been issued; the next number cannot go back to ${dto.next_value}`);
      await this.db.query(
        `INSERT INTO numbering_sequences (company_id, key, fy, prefix, pad, next_value) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (company_id, key, fy) DO UPDATE SET next_value = EXCLUDED.next_value`, [this.db.companyId, key, fy, prefix, pad, dto.next_value]);
    }
    const after = (await this.list()).find((x) => x.key === key)!;
    await this.audit.record({ action: 'numbering.changed', entity: 'numbering', entityId: key, before, after: { prefix: after.prefix, pad: after.pad, reset_policy: after.reset_policy, next_value: after.next_value } });
    return after;
  }
}

@ApiTags('Admin') @ApiBearerAuth() @Controller('admin/numbering')
export class NumberingController {
  constructor(private svc: NumberingAdmin) {}

  @Get() @Can('admin', 'manage_settings')
  async list() { return { data: await this.svc.list() }; }

  /** Changes the format of a sequence (prefix, digits, whether it restarts each financial year) and/or raises the next number. */
  @Patch(':key') @Can('admin', 'manage_settings')
  update(@Param('key') key: string, @Body() dto: NumberingPatchDto) {
    if (!/^[a-z_]{2,40}$/.test(key)) throw new BadRequestException('Bad sequence key');
    return this.svc.update(key, dto);
  }
}
