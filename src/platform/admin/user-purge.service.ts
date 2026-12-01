import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { StorageService } from '../storage/storage.service';

/**
 * Deleting users for good, with everything they created.
 *
 * It reads which table points at which from the database itself, so it reaches every module without a list that goes out of date:
 *  - a record the person made or owns (created_by, author, uploaded_by, their own timesheets, notifications ...) is deleted, together with
 *    everything that hangs off it (a client's sales and payments, a project's tasks ...);
 *  - a record that only mentions them (assigned to, approved by, line manager ...) is kept and un-assigned;
 *  - where the database insists on a person ("sold by", "requested by" that cannot be empty) the record goes too.
 * The ledger and the audit trail are append-only by design and are never deleted; the preview says how many ledger entries are kept.
 * Everything runs in one transaction: a preview is a real run that is rolled back, so what it shows is what the deletion does.
 */

/** Never deleted: the database refuses to change them. */
const PROTECTED = new Set(['audit_log', 'journals', 'journal_lines']);
/** Columns that say "this person made it / it is theirs": the whole record goes. Anything else that mentions a person is un-assigned (or goes when it cannot be empty). */
const OWNED = /^(created_by|uploaded_by|author_id|requested_by|reported_by|recorded_by|imported_by|published_by|entered_by|generated_by|started_by|user_id|staff_id|submitter_id|issued_by|logged_by|received_by|custodian_id|facilitator_id|edited_by|merged_by|shared_by|delegator_id|delegate_id)$/;
/** Columns without a database link that hold a person's id. */
const PERSON_COLUMN = /(_by|user_id|author_id|staff_id|assignee_id|officer_id|host_id|reviewer_id|submitter_id|manager_id|custodian_id|facilitator_id)$/;

/** Plain-language area for a table, for the preview. The first match wins. */
const AREAS: [string, RegExp][] = [
  ['The account itself', /^users$/],
  ['Sign-in, notifications and preferences', /^(sessions|user_roles|notification_preferences|notifications|login_events|saved_views|delegations|announcement_reads|outbound_messages|api_tokens)$/],
  ['Tri-Connect (chat)', /^chat_/],
  ['Learning', /^lnd_/],
  ['Performance', /^(appraisal|kpi_|performance_|report_)/],
  ['Approvals', /^approval/],
  ['Tasks and projects', /^(tasks?$|task_|projects?$|project_|issues$|recurring_rules$|time_entries|timesheets)/],
  ['Documents and files', /^(files$|library_|linked_documents|issued_documents|document_|receipts$)/],
  ['Forms', /^form/],
  ['TARP network (realtors)', /^(realtor|consultant_|onboarding_)/],
  ['HR', /^(employees?$|employee_|leave|attendance|payroll_runs|payroll_adjustments|disciplinary|exit_|facility_)/],
  ['Accounting and finance', /^(bank_|bills?$|bill_|budget|invoice|expense_|petty_cash|fixed_assets|asset_|loans?$|manual_journals|payroll_journals|pay_runs|period_|recurring_templates|reconciliation_|tax_|vendor|client_payments|estate_cost_allocations|acc_|collection_)/],
  ['Customer Experience', /^(tickets?$|ticket_|appointments|csat|nps_)/],
  ['Sales and CRM', /^(leads?$|lead_|clients?$|client_|sales?$|sale_|reservations?$|site_inspections|documentation_|property_|plots?$|estates?$)/],
  ['Announcements', /^announcements$/],
];
const areaOf = (t: string) => AREAS.find(([, re]) => re.test(t))?.[0] ?? 'Other records';
const label = (t: string) => (t === 'users' ? 'user account' : t.replace(/_/g, ' '));

interface Edge { child: string; col: string; parent: string; pcol: string; type: string; notnull: boolean }
interface Graph { children: Map<string, Edge[]>; columns: Map<string, Map<string, { type: string; notnull: boolean }>> }
const cast = (type: string) => (type === 'uuid' ? '::uuid[]' : type === 'int8' ? '::bigint[]' : type === 'int4' ? '::int[]' : '::text[]');

class PurgeError extends Error {}
class DryRunDone extends Error { constructor(public result: any) { super('dry run'); } }

@Injectable()
export class UserPurgeService {
  constructor(private db: DbService, private audit: AuditService, private storage: StorageService) {}

  private async graph(): Promise<Graph> {
    const cols = await this.db.rows<any>(`SELECT table_name AS t, column_name AS c, udt_name AS type, is_nullable = 'NO' AS notnull FROM information_schema.columns WHERE table_schema = 'public'`);
    const columns = new Map<string, Map<string, { type: string; notnull: boolean }>>();
    for (const c of cols) { if (!columns.has(c.t)) columns.set(c.t, new Map()); columns.get(c.t)!.set(c.c, { type: c.type, notnull: c.notnull }); }
    const fks = await this.db.rows<any>(
      `SELECT cl.relname AS child, a.attname AS col, pl.relname AS parent, pa.attname AS pcol
         FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
         JOIN pg_class pl ON pl.oid = k.confrelid
         JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1] JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = k.confkey[1]
        WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1`);
    const children = new Map<string, Edge[]>();
    for (const f of fks) {
      const c = columns.get(f.child)?.get(f.col); if (!c) continue;
      const e: Edge = { child: f.child, col: f.col, parent: f.parent, pcol: f.pcol, type: c.type, notnull: c.notnull };
      children.set(f.parent, [...(children.get(f.parent) ?? []), e]);
    }
    return { children, columns };
  }

  /** Runs the deletion on the current transaction as the table owner (the app's normal role cannot delete history tables). */
  private async run(g: Graph, userIds: string[]) {
    // Business-rule triggers ("a finalised appraisal cannot change", "a saved realtor source is locked") are stepped over for this one transaction.
    // The ledger and audit log keep every protection they have: those records are never deleted.
    const rules = await this.db.rows<any>(`SELECT c.relname AS t, tg.tgname AS name FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT tg.tgisinternal AND n.nspname = 'public' AND c.relname <> ALL($1::text[])`, [[...PROTECTED]]);
    for (const r of rules) await this.db.query(`ALTER TABLE "${r.t}" DISABLE TRIGGER "${r.name}"`);
    const deleted = new Map<string, number>(), unlinked = new Map<string, number>();
    const done = new Map<string, Set<string>>();
    const bump = (m: Map<string, number>, t: string, n: number) => { if (n) m.set(t, (m.get(t) ?? 0) + n); };
    const hasId = (t: string) => g.columns.get(t)?.has('id') ?? false;
    const idType = (t: string) => g.columns.get(t)?.get('id')?.type ?? 'uuid';

    /** Deletes these rows of `table` and everything that cannot exist without them. */
    const purgeRows = async (table: string, ids: string[]): Promise<void> => {
      const seen = done.get(table) ?? done.set(table, new Set()).get(table)!;
      const fresh = ids.filter((i) => !seen.has(String(i))); if (!fresh.length) return;
      fresh.forEach((i) => seen.add(String(i)));                                  // marked first, so a cycle of links cannot loop
      for (const e of g.children.get(table) ?? []) {
        if (e.pcol !== 'id') continue;
        const ec = cast(idType(table));
        if (PROTECTED.has(e.child)) {
          const n = (await this.db.one(`SELECT count(*)::int AS n FROM ${e.child} WHERE ${e.col} = ANY($1${ec})`, [fresh]))!.n;
          if (n) throw new PurgeError(`Records in ${label(e.child)} (which cannot be deleted) depend on ${label(table)}`);
          continue;
        }
        if (e.notnull) {
          if (hasId(e.child)) await purgeRows(e.child, (await this.db.rows(`SELECT id FROM ${e.child} WHERE ${e.col} = ANY($1${ec})`, [fresh])).map((r: any) => r.id));
          else bump(deleted, e.child, (await this.db.query(`DELETE FROM ${e.child} WHERE ${e.col} = ANY($1${ec})`, [fresh])).rowCount ?? 0);
        } else await unlink(e.child, e.col, e.type, `${e.col} = ANY($1${ec})`, [fresh]);
      }
      if (table === 'files') for (const r of await this.db.rows(`SELECT storage_key FROM files WHERE id = ANY($1${cast(idType(table))})`, [fresh])) blobs.push(r.storage_key);
      bump(deleted, table, (await this.db.query(`DELETE FROM ${table} WHERE id = ANY($1${cast(idType(table))})`, [fresh])).rowCount ?? 0);
    };
    const blobs: string[] = [];
    let sp = 0;
    /** Clears a column that mentions the deleted records or people. If a rule on that table refuses a blank there (a record must belong to something), the record goes instead. */
    const unlink = async (table: string, col: string, type: string, where: string, params: any[]) => {
      const name = `purge_${++sp}`;
      await this.db.query(`SAVEPOINT ${name}`);
      try {
        const n = (await this.db.query(`UPDATE ${table} SET ${col} = NULL WHERE ${where}`, params)).rowCount ?? 0;
        await this.db.query(`RELEASE SAVEPOINT ${name}`); bump(unlinked, table, n); return;
      } catch (e: any) {
        await this.db.query(`ROLLBACK TO SAVEPOINT ${name}`); await this.db.query(`RELEASE SAVEPOINT ${name}`);
        if (e?.code !== '23514' && e?.code !== '23502') throw e;
      }
      if (PROTECTED.has(table)) return;
      if (hasId(table)) await purgeRows(table, (await this.db.rows(`SELECT id FROM ${table} WHERE ${where}`, params)).map((r: any) => r.id));
      else bump(deleted, table, (await this.db.query(`DELETE FROM ${table} WHERE ${where}`, params)).rowCount ?? 0);
    };

    /** One column that holds a person's id: their records go, or the column is cleared, or (cannot be empty) the record goes too. */
    const handle = async (table: string, col: string, type: string, notnull: boolean) => {
      if (table === 'users') { await unlink('users', col, type, `${col} = ANY($1::uuid[])`, [userIds]); return; }
      if (PROTECTED.has(table)) return;
      const rows = (await this.db.rows(`SELECT ${hasId(table) ? 'id' : 'ctid::text AS id'} FROM ${table} WHERE ${col}::text = ANY($1::text[])`, [userIds])).map((r: any) => r.id);
      if (!rows.length) return;
      if (OWNED.test(col) || notnull) {
        if (hasId(table)) await purgeRows(table, rows);
        else bump(deleted, table, (await this.db.query(`DELETE FROM ${table} WHERE ${col}::text = ANY($1::text[])`, [userIds])).rowCount ?? 0);
      } else await unlink(table, col, type, `${col}::text = ANY($1::text[])`, [userIds]);
    };

    // 1. everything linked to these people in the database
    for (const e of g.children.get('users') ?? []) await handle(e.child, e.col, e.type, e.notnull);
    // 2. person columns that have no database link (created_by on a record, a department head ...)
    const linked = new Set((g.children.get('users') ?? []).map((e) => `${e.child}.${e.col}`));
    for (const [table, cols] of g.columns) for (const [col, c] of cols) {
      if (c.type !== 'uuid' || !PERSON_COLUMN.test(col) && col !== 'head_user_id' || linked.has(`${table}.${col}`) || table === 'users') continue;
      await handle(table, col, c.type, false);
    }
    // 3. things that point at a deleted record without a database link: approval requests and their history, attachments, uploaded files
    const all = [...done.entries()].flatMap(([, s]) => [...s]);
    if (all.length) {
      const reqs = await this.db.rows(`SELECT id FROM approval_requests WHERE doc_id = ANY($1::text[])`, [all]); if (reqs.length) await purgeRows('approval_requests', reqs.map((r: any) => r.id));
      if (g.columns.has('acc_attachments')) bump(deleted, 'acc_attachments', (await this.db.query(`DELETE FROM acc_attachments WHERE doc_id::text = ANY($1::text[])`, [all])).rowCount ?? 0);
      const fl = await this.db.rows(`SELECT id FROM files WHERE owner_id::text = ANY($1::text[])`, [all]); if (fl.length) await purgeRows('files', fl.map((r: any) => r.id));
    }
    // 4. the people themselves
    bump(deleted, 'users', (await this.db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds])).rowCount ?? 0);
    for (const r of rules) await this.db.query(`ALTER TABLE "${r.t}" ENABLE TRIGGER "${r.name}"`);
    return { deleted, unlinked, blobs };
  }

  private summarise(deleted: Map<string, number>, unlinked: Map<string, number>) {
    const byArea = new Map<string, { area: string; total: number; tables: { table: string; label: string; count: number }[] }>();
    let total = 0;
    for (const [t, n] of deleted) {
      const a = areaOf(t); const x = byArea.get(a) ?? byArea.set(a, { area: a, total: 0, tables: [] }).get(a)!;
      x.total += n; total += n; x.tables.push({ table: t, label: label(t), count: n });
    }
    const areas = [...byArea.values()].map((a) => ({ ...a, tables: a.tables.sort((p, q) => q.count - p.count) })).sort((p, q) => q.total - p.total);
    return { total, areas, unlinked: [...unlinked.values()].reduce((s, n) => s + n, 0) };
  }

  /** Who can be deleted, and who cannot, with the reason. */
  private async eligible(actor: AuthUser, ids: string[]) {
    const me = await this.db.one(`SELECT is_root_admin FROM users WHERE id = $1`, [actor.id]);
    if (!me?.is_root_admin) throw new ForbiddenException('Only the main administrator can permanently delete users');
    const unique = [...new Set(ids)];
    const rows = await this.db.rows(`SELECT id, email, full_name, is_service, is_root_admin FROM users WHERE id = ANY($1::uuid[])`, [unique]);
    if (rows.length !== unique.length) throw new NotFoundException('One or more of those users do not exist');
    for (const u of rows) {
      if (u.is_service) throw new BadRequestException('Integration accounts are removed under API tokens, not here');
      if (u.id === actor.id) throw new ConflictException('You cannot delete your own account');
      if (u.is_root_admin) throw new ConflictException(`${u.full_name} is the main administrator and can never be deleted`);
    }
    // A person whose records include reviews kept in an append-only log cannot be removed without breaking that log.
    const g = await this.graph(); const skipped: { id: string; name: string; reason: string }[] = []; const ok: any[] = [];
    for (const u of rows) {
      let why = '';
      for (const e of g.children.get('users') ?? []) if (PROTECTED.has(e.child) && e.notnull) {
        const n = (await this.db.one(`SELECT count(*)::int AS n FROM ${e.child} WHERE ${e.col} = $1`, [u.id]))!.n; if (n) why = `${label(e.child)} they wrote are kept for the audit trail, so the account is kept`;
      }
      why ? skipped.push({ id: u.id, name: u.full_name, reason: why }) : ok.push(u);
    }
    return { users: ok, skipped, g };
  }

  private async withOwnerRole<T>(fn: () => Promise<T>): Promise<T> {
    await this.db.query('RESET ROLE');
    try { return await fn(); } finally { await this.db.query('SET LOCAL ROLE triop_app').catch(() => undefined); }      // after a failure the transaction is rolled back, which restores the role anyway
  }

  /** What would be deleted, without deleting anything. */
  async preview(actor: AuthUser, ids: string[]) {
    return this.db.runInTenant(actor.companyId, actor.id, async () => {
      const { users, skipped, g } = await this.eligible(actor, ids);
      if (!users.length) return { users: [], skipped, deleted: { total: 0, areas: [] }, unlinked: 0, kept: { ledger_entries: 0, audit_entries: 0 } };
      const userIds = users.map((u: any) => u.id);
      const kept = await this.kept(userIds);
      const r = await this.db.attempt(() => this.withOwnerRole(async () => { const out = await this.run(g, userIds); throw new DryRunDone(out); }));
      if (r.ok) throw new Error('unreachable');
      if (!(r.error instanceof DryRunDone)) throw this.explain(r.error);
      const s = this.summarise(r.error.result.deleted, r.error.result.unlinked);
      return { users: users.map((u: any) => ({ id: u.id, name: u.full_name, email: u.email })), skipped, deleted: { total: s.total, areas: s.areas }, unlinked: s.unlinked, kept };
    });
  }

  private async kept(userIds: string[]) {
    return {
      ledger_entries: (await this.db.one(`SELECT count(*)::int AS n FROM journals WHERE created_by = ANY($1::uuid[])`, [userIds]))!.n,
      audit_entries: (await this.db.one(`SELECT count(*)::int AS n FROM audit_log WHERE actor_id = ANY($1::uuid[])`, [userIds]))!.n,
    };
  }

  private explain(e: any) {
    if (e instanceof PurgeError) return new ConflictException(e.message);
    if (e?.code === '23503') return new ConflictException(`Something still depends on these records and cannot be removed (${String(e.detail ?? e.message).slice(0, 200)}). Nothing was deleted.`);
    new Logger('UserPurge').error(`${e?.message ?? e}${e?.detail ? ' | ' + e.detail : ''}${e?.table ? ' | table ' + e.table : ''}`);
    return e;
  }

  /** Deletes the users and everything they created. `confirm` must be the phrase the screen shows. */
  async purge(actor: AuthUser, ids: string[], confirm: string) {
    const blobs: string[] = [];
    const result = await this.db.runInTenant(actor.companyId, actor.id, async () => {
      const { users, skipped, g } = await this.eligible(actor, ids);
      if (!users.length) throw new ConflictException(skipped[0]?.reason ?? 'No users to delete');
      const phrase = `DELETE ${users.length} ${users.length === 1 ? 'USER' : 'USERS'}`;
      if (confirm.trim() !== phrase) throw new BadRequestException(`Type ${phrase} to confirm`);
      const userIds = users.map((u: any) => u.id);
      const kept = await this.kept(userIds);
      let out: any;
      try { out = await this.withOwnerRole(() => this.run(g, userIds)); } catch (e) { throw this.explain(e); }
      blobs.push(...out.blobs);
      const s = this.summarise(out.deleted, out.unlinked);
      await this.audit.record({ action: 'users.purged', entity: 'user', entityId: null, before: users.map((u: any) => ({ id: u.id, name: u.full_name, email: u.email })),
        meta: { records_deleted: s.total, records_unassigned: s.unlinked, by_area: s.areas.map((a) => ({ area: a.area, count: a.total })), skipped: skipped.length, ledger_entries_kept: kept.ledger_entries } });
      return { deleted_users: users.map((u: any) => ({ id: u.id, name: u.full_name, email: u.email })), skipped, records_deleted: s.total, records_unassigned: s.unlinked, by_area: s.areas.map((a) => ({ area: a.area, count: a.total })), kept };
    });
    for (const key of blobs) await this.storage.provider.delete(key).catch(() => undefined);      // after the commit: stored files of deleted records
    return result;
  }
}
