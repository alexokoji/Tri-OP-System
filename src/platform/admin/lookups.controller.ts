import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { Can } from '../auth/decorators';

/** Lookup lists the screens read through lk(key, defaults). Stages are the CRM pipeline itself; the others are stored per company. */
export const LOOKUP_DEFS: Record<string, { label: string; hint?: string; defaults: string[] }> = {
  leadStages: { label: 'Lead pipeline stages (keep Won and Lost last)', hint: 'Won and Lost must remain, last. A stage that still has leads cannot be removed.', defaults: ['New', 'Contacted', 'Inspection', 'Negotiation', 'Reserved', 'Won', 'Lost'] },
  leadSources: { label: 'Lead sources', defaults: ['Website form', 'Instagram', 'Facebook', 'Walk-in', 'Referral', 'Radio', 'Realtor (Tri-Pay)', 'CSV import', 'Other'] },
  expenseCategories: { label: 'Expense categories', defaults: ['Marketing', 'Rent & utilities', 'Office & admin', 'Travel & logistics', 'Professional fees', 'Training', 'Site works', 'Salaries', 'Other'] },
  incomeTypes: { label: 'Invoice income types', defaults: ['Facility management', 'Consultancy', 'Rent', 'Other'] },
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'stage';

class LookupDto extends createZodDto(z.object({ values: z.array(z.string().trim().min(1).max(80)).min(1).max(100) })) {}

@Injectable()
export class LookupsService {
  constructor(private db: DbService, private audit: AuditService) {}

  async list() {
    const stored = await this.db.rows<{ list_key: string; value: string }>(`SELECT list_key, value FROM lookup_values WHERE active ORDER BY list_key, position, value`);
    const stages = await this.db.rows<{ name: string }>(`SELECT name FROM pipeline_stages ORDER BY position`);
    return Object.entries(LOOKUP_DEFS).map(([key, d]) => {
      const mine = stored.filter((s) => s.list_key === key).map((s) => s.value);
      const values = key === 'leadStages' ? (stages.length ? stages.map((s) => s.name) : d.defaults) : mine.length ? mine : d.defaults;
      return { key, label: d.label, hint: d.hint ?? '', values, customised: key === 'leadStages' ? true : mine.length > 0 };
    });
  }

  async set(key: string, values: string[]) {
    const def = LOOKUP_DEFS[key];
    if (!def) throw new NotFoundException('No such list');
    const clean = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
    if (clean.length !== values.length) throw new BadRequestException('Each value must be different and not blank');
    const before = (await this.list()).find((l) => l.key === key)!.values;
    if (key === 'leadStages') await this.setStages(clean); else {
      await this.db.query(`DELETE FROM lookup_values WHERE list_key = $1`, [key]);
      for (const [i, v] of clean.entries()) await this.db.query(`INSERT INTO lookup_values (company_id, list_key, value, position) VALUES ($1,$2,$3,$4)`, [this.db.companyId, key, v, i]);
    }
    await this.audit.record({ action: 'lookup.changed', entity: 'lookup', entityId: key, before, after: clean });
    return (await this.list()).find((l) => l.key === key);
  }

  /** The pipeline: Won and Lost stay last; a stage with leads in it cannot be dropped; new names get a stage before Won. */
  private async setStages(names: string[]) {
    const cur = await this.db.rows<any>(`SELECT * FROM pipeline_stages ORDER BY position`);
    const won = cur.find((s) => s.is_won), lost = cur.find((s) => s.is_lost);
    if (names.length < 3 || names[names.length - 2] !== won?.name || names[names.length - 1] !== lost?.name) throw new BadRequestException(`${won?.name ?? 'Won'} and ${lost?.name ?? 'Lost'} must remain, last`);
    const keep = new Set(names);
    for (const s of cur) {
      if (keep.has(s.name)) continue;
      const n = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM leads WHERE stage_key = $1`, [s.key]))!.n;
      if (n) throw new ConflictException(`${n} lead${n === 1 ? ' is' : 's are'} still in "${s.name}". Move them to another stage first.`);
    }
    await this.db.query(`UPDATE pipeline_stages SET position = position + 1000`);
    for (const [i, name] of names.entries()) {
      const ex = cur.find((s) => s.name === name);
      if (ex) { await this.db.query(`UPDATE pipeline_stages SET position = $2 WHERE id = $1`, [ex.id, i + 1]); continue; }
      let key = slug(name); let n = 1;
      while (cur.some((s) => s.key === key) || (await this.db.one(`SELECT 1 FROM pipeline_stages WHERE key = $1`, [key]))) key = `${slug(name)}_${++n}`;
      await this.db.query(`INSERT INTO pipeline_stages (company_id, key, name, position) VALUES ($1,$2,$3,$4)`, [this.db.companyId, key, name, i + 1]);
    }
    for (const s of cur) if (!keep.has(s.name)) await this.db.query(`DELETE FROM pipeline_stages WHERE id = $1`, [s.id]);
  }
}

@ApiTags('Admin') @ApiBearerAuth() @Controller('lookups')
export class LookupsController {
  constructor(private svc: LookupsService) {}

  /** Read by every screen that offers one of these lists, so any signed-in person may read them. */
  @Get()
  async list() { return { data: await this.svc.list() }; }

  @Put(':key') @Can('admin', 'manage_settings')
  set(@Param('key') key: string, @Body() dto: LookupDto) { return this.svc.set(key, dto.values); }
}

/** The few company settings every screen needs to show the right figures (VAT, WHT, approval limit...), readable by any signed-in person. Changing them is an administrator's job (PATCH /admin/company/settings). */
@ApiTags('Admin') @ApiBearerAuth() @Controller('settings')
export class SharedSettingsController {
  constructor(private db: DbService) {}

  @Get('shared')
  async shared() {
    const c = await this.db.one<any>(`SELECT name, settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = c?.settings ?? {};
    return {
      company_name: c?.name, company_address: s.company_address ?? '', second_approval_amount_kobo: s.second_approval_amount_kobo ?? 500_000_000, followup_hours: s.followup_hours ?? 48,
      vat_rate: s.vat_rate ?? 7.5, wht_rate: s.wht_rate ?? 5, commission_rates: s.commission_rates?.level_1 != null ? { referral: 3, ...s.commission_rates } : { level_1: 10, level_2: 12, level_3: 15, referral: 3 },
      collections_manager_days: s.collections_manager_days ?? null, collections_hod_days: s.collections_hod_days ?? null, collections_default_days: s.collections_default_days ?? null,
      work_start: s.work_start ?? '08:30', reservation_days: s.reservation_days ?? 7,
    };
  }
}
