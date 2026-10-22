import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { PlatformSeedService } from '../../seed/platform.seed';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';

/** Soft-deletable records. A table is used only if it really has the deleted_at / deleted_by columns. */
const BIN: Record<string, { table: string; label: string; name: string }> = {
  client: { table: 'clients', label: 'Client', name: `coalesce(t.name, t.id::text)` },
  lead: { table: 'leads', label: 'Lead', name: `coalesce(t.name, t.id::text)` },
  task: { table: 'tasks', label: 'Task', name: `coalesce(t.title, t.id::text)` },
  invoice: { table: 'invoices', label: 'Invoice', name: `coalesce(t.invoice_no || ' · ' || t.customer_name, t.id::text)` },
};

const last10 = `right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10)`;

@Injectable()
export class MaintenanceService {
  constructor(private db: DbService, private audit: AuditService, private seed: PlatformSeedService) {}

  private async softTables(): Promise<string[]> {
    const rows = await this.db.rows<{ table_name: string }>(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'deleted_at'
         AND table_name IN (SELECT table_name FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'deleted_by')`);
    return rows.map((r) => r.table_name);
  }

  // ───────── Integrity checks ─────────

  async integrity() {
    await this.seed.ensure();
    const soft = await this.softTables();
    const live = (t: string, a: string) => (soft.includes(t) ? `AND ${a}.deleted_at IS NULL` : '');
    const checks: { key: string; label: string; items: { id?: string; label: string }[] }[] = [];
    const add = async (key: string, label: string, sql: string, f: (r: any) => string) => { const rows = await this.db.rows<any>(sql); checks.push({ key, label, items: rows.map((r) => ({ id: r.id, label: f(r) })) }); };

    await add('double_allocation', 'Double allocation: a plot in more than one active sale',
      `SELECT p.id, e.name AS estate, p.plot_number FROM plots p JOIN estates e ON e.id = p.estate_id WHERE (SELECT count(*) FROM sales s WHERE s.plot_id = p.id AND s.status IN ('active','completed')) > 1`, (r) => `${r.estate} ${r.plot_number}`);
    await add('sold_without_sale', 'Sold plots without a client or sale',
      `SELECT p.id, e.name AS estate, p.plot_number FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.status IN ('allocated','fully_paid','documented') AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.plot_id = p.id AND s.status IN ('active','completed')) ORDER BY 2, 3`, (r) => `${r.estate} ${r.plot_number}`);
    await add('overpaid', 'Sales paid above their total', `SELECT id, sale_no FROM sales WHERE paid_kobo > price_kobo`, (r) => r.sale_no);
    await add('paid_differs', 'Sales whose paid amount differs from confirmed payments',
      `SELECT s.id, s.sale_no FROM sales s WHERE s.status <> 'cancelled' AND s.paid_kobo <> coalesce((SELECT sum(amount_kobo) FROM client_payments cp WHERE cp.sale_id = s.id AND cp.status = 'confirmed'), 0)`, (r) => r.sale_no);
    await add('schedule_differs', 'Payment schedules that do not add up to the sale price',
      `SELECT s.id, s.sale_no FROM sales s JOIN (SELECT sale_id, sum(amount_kobo) AS t FROM sale_installments GROUP BY sale_id) i ON i.sale_id = s.id WHERE i.t <> s.price_kobo AND s.status IN ('active','completed')`, (r) => r.sale_no);
    await add('unbalanced_journals', 'Unbalanced journals',
      `SELECT j.id, j.journal_no FROM journals j JOIN journal_lines l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit_kobo) <> sum(l.credit_kobo)`, (r) => r.journal_no);
    const tb = (await this.db.one<any>(`SELECT coalesce(sum(debit_kobo),0)::bigint AS d, coalesce(sum(credit_kobo),0)::bigint AS c FROM journal_lines`))!;
    checks.push({ key: 'trial_balance', label: 'Trial balance debits and credits differ', items: Number(tb.d) !== Number(tb.c) ? [{ label: `Debits ${tb.d} kobo vs credits ${tb.c} kobo` }] : [] });
    await add('payment_without_journal', 'Confirmed payments without a ledger entry',
      `SELECT cp.id, cp.external_ref FROM client_payments cp WHERE cp.status = 'confirmed' AND NOT EXISTS (SELECT 1 FROM journals j WHERE j.source_type = 'client_payment' AND j.source_id = cp.id::text)`, (r) => r.external_ref);
    await add('sale_without_journal', 'Sales without a ledger entry for the receivable',
      `SELECT s.id, s.sale_no FROM sales s WHERE s.status <> 'cancelled' AND NOT EXISTS (SELECT 1 FROM journals j WHERE j.source_type = 'sale' AND j.source_id = s.id::text)`, (r) => r.sale_no);
    await add('stale_reservation', 'Plots reserved without a live reservation',
      `SELECT p.id, e.name AS estate, p.plot_number FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.status = 'reserved' AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.plot_id = p.id AND r.status = 'active' AND r.expires_at > now())`, (r) => `${r.estate} ${r.plot_number}`);
    await add('duplicate_clients', 'Duplicate clients (same phone number)', `SELECT min(id::text) AS id, string_agg(name, ' / ' ORDER BY name) AS names FROM clients WHERE ${last10} ~ '^\\d{10}$' ${soft.includes('clients') ? 'AND deleted_at IS NULL' : ''} GROUP BY ${last10} HAVING count(*) > 1`, (r) => r.names);
    await add('orphan_sale_client', 'Active sales whose client is in the recycle bin',
      soft.includes('clients') ? `SELECT s.id, s.sale_no FROM sales s JOIN clients c ON c.id = s.client_id WHERE c.deleted_at IS NOT NULL AND s.status IN ('active','completed')` : `SELECT NULL::uuid AS id, NULL::text AS sale_no WHERE FALSE`, (r) => r.sale_no);
    void live;
    const failing = checks.filter((c) => c.items.length).length;
    return { generated_at: new Date().toISOString(), failing, checks: checks.map((c) => ({ ...c, count: c.items.length, items: c.items.slice(0, 25) })) };
  }

  // ───────── Recycle bin ─────────

  async bin() {
    await this.seed.ensure();
    const soft = new Set(await this.softTables());
    const out: any[] = [];
    for (const [entity, d] of Object.entries(BIN)) {
      if (!soft.has(d.table)) continue;
      const rows = await this.db.rows<any>(`SELECT t.id, ${d.name} AS name, t.deleted_at, t.deleted_by, u.full_name AS deleted_by_name FROM ${d.table} t LEFT JOIN users u ON u.id = t.deleted_by WHERE t.deleted_at IS NOT NULL`);
      out.push(...rows.map((r) => ({ id: r.id, entity, type: d.label, name: r.name, deleted_at: r.deleted_at, deleted_by: r.deleted_by, deleted_by_name: r.deleted_by_name })));
    }
    return out.sort((a, b) => +new Date(b.deleted_at) - +new Date(a.deleted_at));
  }

  private async binRow(entity: string, id: string) {
    const d = BIN[entity];
    if (!d || !(await this.softTables()).includes(d.table)) throw new NotFoundException('That kind of record is not in the recycle bin');
    const row = await this.db.one<any>(`SELECT t.id, ${d.name} AS name, t.deleted_at FROM ${d.table} t WHERE t.id = $1`, [id]);
    if (!row || !row.deleted_at) throw new NotFoundException('That record is not in the recycle bin');
    return { d, row };
  }

  async restore(entity: string, id: string) {
    const { d, row } = await this.binRow(entity, id);
    const r = await this.db.attempt(() => this.db.query(`UPDATE ${d.table} SET deleted_at = NULL, deleted_by = NULL WHERE id = $1`, [id]));
    if (!r.ok) throw new ConflictException(/unique|duplicate/i.test(String((r.error as any)?.message)) ? `${d.label} could not be restored: another ${d.label.toLowerCase()} already uses the same phone number. Merge the two records, or change the phone number on the other one first.` : `${d.label} could not be restored: ${String((r.error as any)?.message ?? '').slice(0, 160)}`);
    await this.audit.record({ action: 'bin.restored', entity, entityId: id, meta: { name: row.name } });
    return { id, entity, restored: true };
  }

  async purge(entity: string, id: string) {
    const { d, row } = await this.binRow(entity, id);
    const r = await this.db.attempt(() => this.db.query(`DELETE FROM ${d.table} WHERE id = $1`, [id]));
    if (!r.ok) throw new ConflictException(`${d.label} cannot be deleted for good because other records still refer to it. Restore it, or merge it into another record.`);
    await this.audit.record({ action: 'bin.purged', entity, entityId: id, before: { name: row.name } });
    return { id, entity, purged: true };
  }

  // ───────── Duplicate clients ─────────

  async duplicates() {
    await this.seed.ensure();
    const soft = (await this.softTables()).includes('clients');
    const groups = await this.db.rows<any>(
      `WITH k AS (SELECT id, name, phone, phone_norm, email, created_at, 'phone' AS by, ${last10} AS key FROM clients WHERE ${last10} ~ '^\\d{10}$' ${soft ? 'AND deleted_at IS NULL' : ''}),
            g AS (SELECT key FROM k GROUP BY key HAVING count(*) > 1)
       SELECT k.*, (SELECT count(*)::int FROM sales s WHERE s.client_id = k.id) AS sales, (SELECT count(*)::int FROM interactions i WHERE i.client_id = k.id) AS interactions,
              (SELECT count(*)::int FROM tickets t WHERE t.client_id = k.id) AS tickets
         FROM k JOIN g USING (key) ORDER BY k.key, k.created_at`);
    const out = new Map<string, any[]>();
    for (const r of groups) (out.get(r.key) ?? out.set(r.key, []).get(r.key)!).push(r);
    return [...out.entries()].map(([phone, clients]) => ({ phone, clients }));
  }

  /** Moves everything that points at the duplicates to the client being kept, then puts the duplicates in the recycle bin. */
  async mergeClients(user: AuthUser, keepId: string, mergeIds: string[], reason?: string) {
    const ids = [...new Set(mergeIds)].filter((x) => x !== keepId);
    if (!ids.length) throw new BadRequestException('Choose at least one other client to merge');
    const soft = (await this.softTables()).includes('clients');
    const keep = await this.db.one<any>(`SELECT * FROM clients WHERE id = $1 ${soft ? 'AND deleted_at IS NULL' : ''} FOR UPDATE`, [keepId]);
    if (!keep) throw new NotFoundException('The client to keep was not found');
    const refs = await this.db.rows<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema() AND c.column_name = 'client_id' AND c.table_name NOT IN ('clients') AND has_table_privilege(quote_ident(c.table_name), 'UPDATE')`);   // append-only tables keep pointing at the old record, which stays in the recycle bin
    const results: any[] = [];
    for (const id of ids) {
      const dup = await this.db.one<any>(`SELECT * FROM clients WHERE id = $1 ${soft ? 'AND deleted_at IS NULL' : ''} FOR UPDATE`, [id]);
      if (!dup) throw new NotFoundException('One of the clients to merge was not found');
      const moved: Record<string, number> = {};
      for (const t of refs) {
        const r = await this.db.attempt(() => this.db.query(`UPDATE "${t.table_name}" SET client_id = $1 WHERE client_id = $2`, [keepId, id]));
        if (r.ok) { if (r.value.rowCount) moved[t.table_name] = r.value.rowCount; }
        else throw new ConflictException(`Could not move the records in ${t.table_name}: ${String((r.error as any)?.message).slice(0, 160)}`);
      }
      await this.db.query(`UPDATE clients SET phone_norm = NULL ${soft ? ', deleted_at = now(), deleted_by = $2' : ''} WHERE id = $1`, soft ? [id, user.id] : [id]);
      await this.db.query(
        `UPDATE clients SET email = coalesce(email, $2), phone = coalesce(phone, $3), phone_norm = coalesce(phone_norm, $4), assigned_officer_id = coalesce(assigned_officer_id, $5), kyc = $6::jsonb || kyc WHERE id = $1`,
        [keepId, dup.email, dup.phone, dup.phone_norm, dup.assigned_officer_id, JSON.stringify(dup.kyc ?? {})]);
      await this.db.query(`INSERT INTO client_merges (company_id, kept_client_id, merged_client_id, merged_snapshot, moved, reason, merged_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [this.db.companyId, keepId, id, JSON.stringify(dup), JSON.stringify(moved), reason ?? null, user.id]);
      await this.audit.record({ action: 'client.merged', entity: 'client', entityId: keepId, meta: { merged: id, merged_name: dup.name, moved, reason } });
      results.push({ merged: id, name: dup.name, moved });
    }
    return { kept: keepId, merged: results };
  }

  async merges() {
    return this.db.rows(`SELECT m.id, m.kept_client_id, m.merged_client_id, m.merged_snapshot->>'name' AS merged_name, k.name AS kept_name, m.moved, m.reason, m.merged_at, u.full_name AS by_name
      FROM client_merges m LEFT JOIN clients k ON k.id = m.kept_client_id LEFT JOIN users u ON u.id = m.merged_by ORDER BY m.merged_at DESC LIMIT 50`);
  }
}
