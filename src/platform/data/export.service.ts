import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PolicyService } from '../rbac/policy.service';
import { toCsv, toXlsx } from './tables';

interface EntityDef { label: string; sql: string; needs?: [string, string]; deletedCol?: string }

/** What can be exported, as plain columns. Money is in kobo, columns end in _kobo. Sensitive HR data (salary, ID, bank) is never included. */
const ENTITIES: Record<string, EntityDef> = {
  clients: { label: 'Clients', deletedCol: 'c.deleted_at', sql: `SELECT c.name, c.phone, c.email, u.full_name AS officer, c.created_at FROM clients c LEFT JOIN users u ON u.id = c.assigned_officer_id WHERE {live} ORDER BY c.name` },
  leads: { label: 'Leads', deletedCol: 'l.deleted_at', sql: `SELECT l.name, l.phone, l.email, l.source, l.stage_key AS stage, u.full_name AS assigned_to, l.budget_kobo, l.property_interest, l.created_at FROM leads l LEFT JOIN users u ON u.id = l.assigned_to WHERE {live} ORDER BY l.created_at DESC` },
  estates: { label: 'Estates', sql: `SELECT code, name, location, status FROM estates ORDER BY name` },
  plots: { label: 'Plots', sql: `SELECT e.name AS estate, p.plot_number, p.size_sqm, p.price_kobo, p.status, p.title_type, p.property_type FROM plots p JOIN estates e ON e.id = p.estate_id ORDER BY e.name, p.plot_number` },
  sales: { label: 'Sales', needs: ['finance', 'view'], sql: `SELECT s.sale_no, c.name AS client, e.name AS estate, p.plot_number, s.price_kobo, s.deposit_kobo, s.paid_kobo, (s.price_kobo - s.paid_kobo) AS balance_kobo, s.status, s.plan_name, s.realtor_ref, u.full_name AS officer, s.created_at
      FROM sales s JOIN clients c ON c.id = s.client_id JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id LEFT JOIN users u ON u.id = s.officer_id ORDER BY s.created_at DESC` },
  payments: { label: 'Client payments', needs: ['finance', 'view'], sql: `SELECT s.sale_no, cp.external_ref, cp.amount_kobo, cp.channel, cp.status, cp.paid_on, cp.confirmed_at, cp.receipt_ref FROM client_payments cp JOIN sales s ON s.id = cp.sale_id ORDER BY cp.created_at DESC` },
  journals: { label: 'Journal lines', needs: ['accounting', 'view'], sql: `SELECT j.journal_no, j.entry_date, j.memo, j.source_type, a.code AS account_code, a.name AS account, l.debit_kobo, l.credit_kobo FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id ORDER BY j.entry_date, j.journal_no, l.id` },
  employees: { label: 'Employees (no pay or ID details)', needs: ['hr', 'view'], sql: `SELECT e.employee_no, e.full_name, d.name AS department, e.job_title, e.employment_type, e.status, e.start_date, e.end_date FROM employees e LEFT JOIN departments d ON d.id = e.department_id ORDER BY e.employee_no` },
  tasks: { label: 'Tasks', deletedCol: 't.deleted_at', needs: ['tasks', 'view'], sql: `SELECT t.title, t.status, t.priority, u.full_name AS assignee, t.due_at, t.created_at, t.completed_at FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id WHERE {live} ORDER BY t.created_at DESC` },
  tickets: { label: 'Support tickets', needs: ['cx', 'view'], sql: `SELECT t.ticket_no, t.subject, t.status, t.priority, t.channel, c.name AS client, t.created_at, t.resolved_at FROM tickets t LEFT JOIN clients c ON c.id = t.client_id ORDER BY t.created_at DESC` },
  realtors: { label: 'Realtors', needs: ['realtors', 'view'], sql: `SELECT name, phone, email, stage, source, how_heard, created_at FROM realtors ORDER BY created_at DESC` },
  audit: { label: 'Audit log', needs: ['audit', 'export'], sql: `SELECT a.id, a.at, u.full_name AS actor, a.action, a.entity, a.entity_id FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 100000` },
};

const NEVER = new Set(['password_hash', 'totp_secret', 'refresh_hash', 'token_hash', 'ciphertext']);

@Injectable()
export class ExportService {
  constructor(private db: DbService, private audit: AuditService, private policy: PolicyService) {}

  entities(user: AuthUser) { return Object.entries(ENTITIES).filter(([, d]) => !d.needs || this.policy.can(user, d.needs[0], d.needs[1])).map(([key, d]) => ({ key, label: d.label })); }

  private async hasColumn(table: string, col: string) {
    return !!(await this.db.one(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [table, col]));
  }

  async table(user: AuthUser, entity: string, format: 'csv' | 'xlsx' | 'json') {
    const def = ENTITIES[entity];
    if (!def) throw new NotFoundException('That data set cannot be exported');
    if (def.needs && !this.policy.can(user, def.needs[0], def.needs[1])) throw new ForbiddenException(`Missing permission ${def.needs[0]}.${def.needs[1]}`);
    let sql = def.sql;
    if (sql.includes('{live}')) {
      const col = def.deletedCol!; const [alias, c] = col.split('.');
      const table = ({ c: 'clients', l: 'leads', t: 'tasks' } as Record<string, string>)[alias];
      sql = sql.replace('{live}', (await this.hasColumn(table, c)) ? `${col} IS NULL` : 'TRUE');
    }
    const rows = await this.db.rows<any>(sql);
    const cols = rows.length ? Object.keys(rows[0]) : selectNames(sql);
    await this.db.query(`INSERT INTO data_exports (company_id, kind, entity, row_counts, created_by) VALUES ($1,'table',$2,$3,$4)`, [this.db.companyId, entity, JSON.stringify({ [entity]: rows.length }), user.id]);
    await this.audit.record({ action: 'data.exported', entity: 'data_export', entityId: entity, meta: { entity, format, rows: rows.length } });
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') return { data: Buffer.from(JSON.stringify(rows, null, 2)), name: `${entity}-${stamp}.json`, type: 'application/json' };
    if (format === 'xlsx') return { data: await toXlsx(def.label, cols, rows), name: `${entity}-${stamp}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    return { data: Buffer.from(toCsv(cols, rows)), name: `${entity}-${stamp}.csv`, type: 'text/csv; charset=utf-8' };
  }

  /**
   * A backup copy of the whole company: every table that carries the company's records, as JSON, with a checksum. Password hashes,
   * two-factor secrets, API token hashes and encrypted HR details are left out. Restoring is an infrastructure operation (docs/data-backup-restore.md).
   */
  async snapshot(user: AuthUser) {
    const tables = (await this.db.rows<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema() AND c.column_name = 'company_id' ORDER BY c.table_name`)).map((r) => r.table_name);
    const out: Record<string, unknown[]> = {}; const counts: Record<string, number> = {};
    for (const t of tables) {
      if (t === 'sessions' || t === 'login_events') continue;
      const rows = await this.db.rows<any>(`SELECT * FROM "${t}"`);
      for (const r of rows) for (const k of Object.keys(r)) if (NEVER.has(k)) delete r[k];
      out[t] = rows; counts[t] = rows.length;
    }
    const co = await this.db.one<any>(`SELECT id, code, name, base_currency, fy_start_month, settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const body = JSON.stringify({ meta: { format: 'tri-op-snapshot', version: 1, created_at: new Date().toISOString(), created_by: user.email, company: { id: co.id, code: co.code, name: co.name }, tables: counts }, company: co, tables: out });
    const data = Buffer.from(body);
    const sha = createHash('sha256').update(data).digest('hex');
    await this.db.query(`INSERT INTO data_exports (company_id, kind, row_counts, bytes, sha256, created_by) VALUES ($1,'snapshot',$2,$3,$4,$5)`, [this.db.companyId, JSON.stringify(counts), data.length, sha, user.id]);
    await this.audit.record({ action: 'data.snapshot_exported', entity: 'data_export', meta: { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0), bytes: data.length, sha256: sha } });
    return { data, sha, name: `tri-op-${co.code}-snapshot-${new Date().toISOString().slice(0, 10)}.json`, type: 'application/json' };
  }

  async history() {
    return this.db.rows(`SELECT e.id, e.kind, e.entity, e.row_counts, e.bytes, e.sha256, e.created_at, u.full_name AS by_name FROM data_exports e LEFT JOIN users u ON u.id = e.created_by ORDER BY e.created_at DESC LIMIT 30`);
  }
}

export function assertFormat(f?: string): 'csv' | 'xlsx' | 'json' {
  if (!f) return 'csv';
  if (f === 'csv' || f === 'xlsx' || f === 'json') return f;
  throw new BadRequestException('Format must be csv, xlsx or json');
}

/** Column names of a simple SELECT list, for exports with no rows. */
function selectNames(sql: string): string[] {
  const m = sql.match(/^\s*SELECT\s+([\s\S]*?)\s+FROM\s/i); if (!m) return [];
  const parts: string[] = []; let depth = 0, cur = '';
  for (const ch of m[1]) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else cur += ch; }
  parts.push(cur);
  return parts.map((p) => { const a = p.match(/\bAS\s+(\w+)\s*$/i); return (a ? a[1] : p.trim().split('.').pop()!).trim(); });
}
