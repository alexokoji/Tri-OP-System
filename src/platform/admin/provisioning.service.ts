import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { DEFAULT_REPORT_TEMPLATES } from '../../modules/reporting/defaults';
import { DEFAULT_KPI_ASSIGNMENTS, DEFAULT_KPIS } from '../../modules/performance/providers';
import { DEFAULT_ACCOUNTS, DEFAULT_CHAINS, DEFAULT_CHECKLISTS, DEFAULT_LEAVE_TYPES, CONFIRMED_ONLY_LEAVE, DEFAULT_SLA, DEFAULT_TICKET_CATEGORIES, DEFAULT_PIPELINE, DEFAULT_POSTING_RULES, DEFAULT_ROLES, MODULES } from '../rbac/catalog';

/**
 * Sets up everything a new company needs (roles, pipeline, chart of accounts, posting rules, approval chains,
 * settings), so other Triconna Group companies can be added without a rebuild (PLT-08). Run inside the company's tenant context.
 */
@Injectable()
export class ProvisioningService {
  constructor(private db: DbService) {}

  /**
   * Gives roles the grants of modules that were added after the company was set up (for example Documents and Forms), so an existing
   * database shows them without a manual step. Only modules that have no grants at all in this company are filled in, so permissions an
   * administrator has since changed are never put back.
   */
  async grantNewModules() {
    const cid = this.db.companyId;
    // A default role added after the company was set up (for example Marketing Manager) is created here, with all of its grants, so the company can assign it.
    for (const r of DEFAULT_ROLES) {
      if (await this.db.one(`SELECT 1 FROM roles WHERE key = $1`, [r.key])) continue;
      const role = await this.db.one<{ id: string }>(`INSERT INTO roles (company_id, key, name, description, requires_mfa, group_wide, is_system) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id`,
        [cid, r.key, r.name, r.description, r.requiresMfa ?? false, r.groupWide ?? false]);
      for (const [module, actions] of Object.entries(r.grants)) {
        for (const action of actions === '*' ? MODULES[module] : actions) {
          await this.db.query(`INSERT INTO role_permissions (role_id, company_id, module, action, scope) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [role!.id, cid, module, action, r.scopeOverrides?.[module] ?? r.scope]);
        }
      }
    }
    const granted = new Set((await this.db.rows<{ module: string }>(`SELECT DISTINCT module FROM role_permissions`)).map((r) => r.module));
    const added: string[] = [];
    for (const module of Object.keys(MODULES)) {
      if (granted.has(module)) continue;
      let any = false;
      for (const r of DEFAULT_ROLES) {
        const actions = r.grants[module];
        if (!actions) continue;
        const role = await this.db.one<{ id: string }>(`SELECT id FROM roles WHERE key = $1`, [r.key]);
        if (!role) continue;
        for (const action of actions === '*' ? MODULES[module] : actions) {
          await this.db.query(`INSERT INTO role_permissions (role_id, company_id, module, action, scope) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [role.id, cid, module, action, r.scopeOverrides?.[module] ?? r.scope]);
          any = true;
        }
      }
      if (any) added.push(module);
    }
    return added;
  }

  async provisionCurrentCompany() {
    const cid = this.db.companyId;
    for (const r of DEFAULT_ROLES) {
      const role = await this.db.one(
        `INSERT INTO roles (company_id, key, name, description, requires_mfa, group_wide, is_system) VALUES ($1,$2,$3,$4,$5,$6,true)
         ON CONFLICT (company_id, key) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [cid, r.key, r.name, r.description, r.requiresMfa ?? false, r.groupWide ?? false]);
      for (const [module, actions] of Object.entries(r.grants)) {
        const list = actions === '*' ? MODULES[module] : actions;
        for (const action of list) {
          await this.db.query(
            `INSERT INTO role_permissions (role_id, company_id, module, action, scope) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [role.id, cid, module, action, r.scopeOverrides?.[module] ?? r.scope]);
        }
      }
    }
    for (const [i, s] of DEFAULT_PIPELINE.entries()) {
      await this.db.query(`INSERT INTO pipeline_stages (company_id, key, name, position, is_won, is_lost) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [cid, s.key, s.name, i + 1, s.is_won, s.is_lost]);
    }
    for (const [code, name, type, sub, control, group] of DEFAULT_ACCOUNTS) {
      await this.db.query(`INSERT INTO accounts (company_id, code, name, type, sub_type, is_control, bank_group) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [cid, code, name, type, sub, !!control, group ?? null]);
    }
    for (const [event, dr, cr, desc] of DEFAULT_POSTING_RULES) {
      await this.db.query(`INSERT INTO posting_rules (company_id, event_type, debit_account_code, credit_account_code, description) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [cid, event, dr, cr, desc]);
    }
    // Add default chains for any document type that has none yet (never overwrites a company's own chains)
    for (const c of DEFAULT_CHAINS) {
      const has = await this.db.one(`SELECT 1 FROM approval_chains WHERE doc_type = $1`, [c.doc_type]);
      if (has) continue;
      for (const sameType of DEFAULT_CHAINS.filter((x) => x.doc_type === c.doc_type)) {
        await this.db.query(`INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps) VALUES ($1,$2,$3,$4,$5)`,
          [cid, sameType.doc_type, sameType.min, sameType.max, JSON.stringify(sameType.steps)]);
      }
    }
    for (const [key, name, days, paid] of DEFAULT_LEAVE_TYPES) {
      await this.db.query(`INSERT INTO leave_types (company_id, key, name, days_per_year, paid, eligible_statuses) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [cid, key, name, days, paid, CONFIRMED_ONLY_LEAVE.includes(key) ? ['confirmed'] : ['probationary', 'confirmed', 'intern']]);
    }
    for (const [key, name, priority, role] of DEFAULT_TICKET_CATEGORIES) {
      await this.db.query(`INSERT INTO ticket_categories (company_id, key, name, default_priority, owner_role) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [cid, key, name, priority, role]);
    }
    for (const [priority, first, resolution, business] of DEFAULT_SLA) {
      await this.db.query(`INSERT INTO sla_policies (company_id, priority, first_response_minutes, resolution_minutes, business_hours) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [cid, priority, first, resolution, business]);
    }
    for (const k of DEFAULT_KPIS) {
      await this.db.query(
        `INSERT INTO kpi_definitions (company_id, key, name, description, unit, direction, kind, provider, green_pct, amber_pct) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
        [cid, k.key, k.name, k.description, k.unit, k.direction, k.kind, k.provider, k.green_pct ?? 100, k.amber_pct ?? 80]);
    }
    for (const [key, role, weight, target] of DEFAULT_KPI_ASSIGNMENTS) {
      await this.db.query(`INSERT INTO kpi_assignments (kpi_id, role_key, company_id, weight, default_target) SELECT id, $2, $3, $4, $5 FROM kpi_definitions WHERE key = $1 ON CONFLICT DO NOTHING`, [key, role, cid, weight, target]);
    }
    for (const t of DEFAULT_REPORT_TEMPLATES) {
      await this.db.query(
        `INSERT INTO report_templates (company_id, key, name, description, cadence, sections, reviewer, due_days_after) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
        [cid, t.key, t.name, t.description, t.cadence, JSON.stringify(t.sections), t.reviewer, t.due_days_after]);
    }
    for (const [kind, items] of Object.entries(DEFAULT_CHECKLISTS)) {
      await this.db.query(`INSERT INTO hr_checklist_templates (company_id, kind, items) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [cid, kind, JSON.stringify(items)]);
    }
    await this.db.query(
      `UPDATE companies SET settings = $2::jsonb || settings WHERE id = $1`,
      [cid, JSON.stringify({ reservation_days: 7, assignment_mode: 'round_robin', stale_lead_hours: 24, realtor_protection_days: 30, work_start: '08:30', late_grace_minutes: 0, utc_offset_minutes: 60, doc_expiry_alert_days: 30, ops_escalate_manager_hours: 24, ops_escalate_hod_hours: 72, cx_hours: { start: '08:30', end: '17:30' }, cx_auto_close_days: 3, public_base_url: (process.env.PUBLIC_BASE_URL || 'https://app.triconna.example').replace(/\/$/, ''), office_networks: [], web_form_key: randomBytes(16).toString('hex') })]);
  }
}
