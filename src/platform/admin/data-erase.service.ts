import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { verifyPassword } from '../auth/password';
import { StorageService } from '../storage/storage.service';

/**
 * Erasing the company's data, leaving the main administrator.
 *
 * Everything that people entered or that the system produced is removed: leads, clients, sales, estates and plots, money and ledger, HR, realtors,
 * documents and files, chat, tasks, marketing, notifications, the audit trail and every other user. What the company set up stays, so the system
 * can be used again straight away: the company and its settings (integration keys, email and SMS setup), roles and permissions, the sales pipeline,
 * chart of accounts, posting and approval rules, departments, leave types, ticket categories, SLA rules, templates, numbering setup and API keys.
 *
 * It reads which tables exist and how they point at each other from the database itself, so a module added later is erased too without a list to
 * update. The whole erase is one transaction: it either completes or changes nothing. Stored files are removed after it commits.
 */
export const ERASE_PHRASE = 'ERASE ALL DATA';

/** Set-up data that survives an erase. */
const KEEP = new Set([
  'schema_migrations', 'companies', 'users', 'roles', 'role_permissions', 'api_keys', 'webhook_endpoints', 'numbering_config', 'accounts', 'pipeline_stages', 'posting_rules', 'approval_chains',
  'sla_policies', 'ticket_categories', 'leave_types', 'holidays', 'lookup_values', 'tax_codes', 'document_templates', 'mail_templates', 'whatsapp_templates', 'report_templates', 'hr_checklist_templates',
  'project_templates', 'departments', 'kpi_definitions',
]);
/** Tables where the main administrator's own rows stay (so the sign-in carries on and the role is kept). */
const ROOT_OWN: Record<string, string> = { sessions: 'user_id', user_roles: 'user_id' };
const label = (t: string) => t.replace(/^lnd_/, 'learning_').replace(/^mkt_/, 'marketing_').replace(/^cx_/, 'customer care ').replace(/_/g, ' ');

interface Fk { child: string; col: string; parent: string; nullable: boolean }

@Injectable()
export class DataEraseService {
  private readonly log = new Logger('DataErase');
  constructor(private db: DbService, private audit: AuditService, private storage: StorageService) {}

  private async root(actor: AuthUser) {
    const me: any = await this.db.one(`SELECT id, is_root_admin, password_hash FROM users WHERE id = $1`, [actor.id]);
    if (!me?.is_root_admin) throw new ForbiddenException('Only the main administrator can erase the data');
    return me;
  }

  private async schema() {
    const tables = (await this.db.rows<any>(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`)).map((r) => r.t as string);
    const withCompany = new Set((await this.db.rows<any>(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'company_id'`)).map((r) => r.t as string));
    const fks = (await this.db.rows<any>(
      `SELECT cl.relname AS child, a.attname AS col, pl.relname AS parent, NOT a.attnotnull AS nullable
         FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_class pl ON pl.oid = k.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
         JOIN LATERAL unnest(k.conkey) AS u(attnum) ON true JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.attnum
        WHERE k.contype = 'f' AND n.nspname = 'public'`)) as Fk[];
    return { tables, withCompany, fks };
  }

  /** What an erase would remove, without changing anything. */
  async preview(actor: AuthUser) {
    await this.root(actor);
    const { tables, withCompany } = await this.schema();
    const rows: { label: string; count: number }[] = [];
    let total = 0;
    for (const t of tables.filter((x) => !KEEP.has(x) && withCompany.has(x))) {
      const n = Number((await this.db.one(`SELECT count(*) AS n FROM "${t}" WHERE company_id = $1`, [actor.companyId]))?.n ?? 0);
      if (!n) continue;
      total += n; rows.push({ label: label(t), count: n });
    }
    const users = Number((await this.db.one(`SELECT count(*) AS n FROM users WHERE company_id = $1 AND id <> $2`, [actor.companyId, actor.id]))?.n ?? 0);
    const files = Number((await this.db.one(`SELECT count(*) AS n FROM files WHERE company_id = $1`, [actor.companyId]))?.n ?? 0);
    return {
      phrase: ERASE_PHRASE, users, files, records: total + users, top: rows.sort((a, b) => b.count - a.count).slice(0, 12),
      stays: ['Your sign-in as the main administrator', 'Company settings, integration keys and email and SMS setup', 'Roles and permissions', 'Sales pipeline stages, chart of accounts, posting and approval rules', 'Departments, leave types, ticket categories, SLA rules and templates'],
    };
  }

  async erase(actor: AuthUser, input: { password: string; confirm: string }) {
    const blobs: string[] = [];
    const result = await this.db.runInTenant(actor.companyId, actor.id, async () => {
      const me = await this.root(actor);
      if (input.confirm.trim() !== ERASE_PHRASE) throw new BadRequestException(`Type ${ERASE_PHRASE} to confirm`);
      if (!(await verifyPassword(input.password, me.password_hash))) throw new UnauthorizedException('That password is not correct');
      const cid = actor.companyId, rid = actor.id;
      const { tables, withCompany, fks } = await this.schema();
      const multi = Number((await this.db.one(`SELECT count(*) AS n FROM companies`))?.n ?? 1) > 1;
      const erased = tables.filter((t) => !KEEP.has(t) && (withCompany.has(t) || !multi));
      const erasedSet = new Set(erased);
      for (const r of await this.db.rows(`SELECT storage_key FROM files WHERE company_id = $1`, [cid])) if (r.storage_key) blobs.push(r.storage_key);

      /** WHERE clause for one table: this company only, plus an optional extra condition with a parameter. */
      const scoped = (hasCompany: boolean, extra?: { sql: string; param: any }) => {
        const w: string[] = []; const p: any[] = [];
        if (hasCompany) { p.push(cid); w.push(`company_id = $${p.length}`); }
        if (extra) { p.push(extra.param); w.push(extra.sql.replace('?', `$${p.length}`)); }
        return { where: w.length ? w.join(' AND ') : 'true', p };
      };

      await this.db.query('RESET ROLE');                  // the owner: may switch the append-only triggers off, for this one transaction only
      try {
        for (const t of erased) await this.db.query(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);

        // Set-up tables that point at something being erased (or at another person): clear the link, or drop the row when it cannot be empty.
        const keptRefs = fks.filter((f) => KEEP.has(f.child) && f.child !== 'companies' && f.col !== 'company_id' && (erasedSet.has(f.parent) || f.parent === 'users'));
        for (const f of keptRefs) {
          const q = scoped(withCompany.has(f.child), f.parent === 'users' ? { sql: `"${f.col}" <> ?`, param: rid } : undefined);
          const cond = `"${f.col}" IS NOT NULL AND ${q.where}`;
          if (f.nullable) await this.db.query(`UPDATE "${f.child}" SET "${f.col}" = NULL WHERE ${cond}`, q.p);
          else await this.db.query(`DELETE FROM "${f.child}" WHERE ${cond}`, q.p);
        }

        // Remove the children before the tables they point at.
        const pending = new Set(erased);
        const hasChildren = (t: string) => fks.some((f) => f.parent === t && f.child !== t && pending.has(f.child));
        const order: string[] = [];
        while (pending.size) {
          const ready = [...pending].filter((t) => !hasChildren(t));
          const next = ready.length ? ready : [[...pending][0]];           // a loop between two tables: take one and let the database say if it objects
          for (const t of next) { order.push(t); pending.delete(t); }
        }
        for (const t of order) {
          const own = ROOT_OWN[t];
          const q = scoped(withCompany.has(t), own ? { sql: `"${own}" <> ?`, param: rid } : undefined);
          await this.db.query(`DELETE FROM "${t}" WHERE ${q.where}`, q.p);
        }
        await this.db.query(`DELETE FROM users WHERE company_id = $1 AND id <> $2`, [cid, rid]);

        // What the Tri-Pay reader remembered about the erased records (its configured paths stay).
        await this.db.query(
          `UPDATE companies SET settings = CASE WHEN settings ? 'tripay_pull' THEN jsonb_set(settings, '{tripay_pull}', CASE WHEN settings->'tripay_pull' ? 'paths' THEN jsonb_build_object('paths', settings->'tripay_pull'->'paths') ELSE '{}'::jsonb END) ELSE settings END WHERE id = $1`, [cid]);
      } catch (e: any) {
        if (e?.code === '23503') throw new ConflictException(`Something still depends on the data and could not be removed (${String(e.detail ?? e.message).slice(0, 200)}). Nothing was erased.`);
        this.log.error(`${e?.message ?? e}${e?.detail ? ' | ' + e.detail : ''}`);
        throw e;
      } finally {
        for (const t of erased) await this.db.query(`ALTER TABLE "${t}" ENABLE TRIGGER USER`).catch(() => undefined);
        await this.db.query('SET LOCAL ROLE triop_app').catch(() => undefined);
      }
      await this.audit.record({ action: 'system.data_erased', entity: 'company', entityId: cid, meta: { by: me.id, files: blobs.length } });
      return { erased: true, files_removed: blobs.length };
    });
    for (const key of blobs) await this.storage.provider.delete(key).catch(() => undefined);      // after the commit
    return result;
  }
}
