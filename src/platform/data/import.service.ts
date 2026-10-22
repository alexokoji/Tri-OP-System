import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizeEmail, normalizePhone } from '../../common/util';
import { DbService } from '../../db/db.service';
import { CrmService } from '../../modules/crm/crm.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PolicyService } from '../rbac/policy.service';
import { MigrationService } from './migration.service';
import { eachRow, ImportHandler, newPlan } from './import.types';
import { koboOf, pick, readTable, toCsv, toXlsx } from './tables';

const num = (t: string) => { const n = Number(String(t ?? '').replace(/[,\s]|sqm|m2|m²/gi, '')); return Number.isFinite(n) ? n : NaN; };

/** Importers for the day-to-day data: clients, leads, estates and plots. The migration importers are in MigrationService. */
@Injectable()
export class ImportService {
  private handlers: Record<string, ImportHandler>;
  constructor(private db: DbService, private audit: AuditService, private policy: PolicyService, private crm: CrmService, private migration: MigrationService) {
    this.handlers = { ...this.generic(), ...this.migration.handlers() };
  }

  kinds() {
    return Object.values(this.handlers).map((h) => ({ kind: h.kind, label: h.label, about: h.about, migration: h.kind.startsWith('migration.'), columns: h.columns }));
  }

  private handler(kind: string) {
    const h = this.handlers[kind];
    if (!h) throw new NotFoundException('There is no importer called ' + kind);
    return h;
  }

  async template(kind: string, format: 'csv' | 'xlsx') {
    const h = this.handler(kind);
    const row = Object.fromEntries(h.columns.map((c, i) => [c, h.example[i] ?? '']));
    return format === 'xlsx' ? { data: await toXlsx(h.label, h.columns, [row]), name: `${kind}-template.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
      : { data: Buffer.from(toCsv(h.columns, [row])), name: `${kind}-template.csv`, type: 'text/csv; charset=utf-8' };
  }

  /** Checks a file (dry run) or imports it. With errors in the file, nothing is imported unless `skipErrors` says to take the valid rows only. */
  async run(user: AuthUser, kind: string, file: { originalname: string; buffer: Buffer } | undefined, opts: { commit: boolean; skipErrors: boolean }) {
    const h = this.handler(kind);
    const need: [string, string] = kind.startsWith('migration.') ? ['data', 'migrate'] : ['data', 'import'];
    if (!this.policy.can(user, need[0], need[1])) throw new ForbiddenException(`Missing permission ${need[0]}.${need[1]}`);
    const sheets = await readTable(file);
    if (!sheets.some((s) => s.rows.length)) throw new BadRequestException('The file has no rows to import');
    const plan = await h.plan(sheets, { user });
    const errors = plan.results.filter((r) => r.status === 'error').length;
    const rep = {
      kind, mode: opts.commit ? 'commit' : 'dry_run', filename: file!.originalname, total_rows: plan.results.length,
      error_rows: errors, ok_rows: plan.results.length - errors, warning_rows: plan.results.filter((r) => r.status === 'warning').length,
      created: 0, updated: 0, skipped: 0, status: 'checked' as 'checked' | 'imported' | 'refused' | 'failed', rows: plan.results, summary: plan.summary,
    };
    if (opts.commit) {
      if (errors && !opts.skipErrors) rep.status = 'refused';
      else {
        for (const item of plan.items) {
          const r = await this.db.attempt(() => item.apply());
          const res = item.result;
          if (r.ok) { rep.created += r.value.created ?? 0; rep.updated += r.value.updated ?? 0; rep.skipped += r.value.skipped ?? 0; if (r.value.note) res.message = [res.message, r.value.note].filter(Boolean).join(' '); }
          else { res.status = 'error'; res.message = String((r.error as any)?.response?.message ?? (r.error as any)?.message ?? 'Could not import this row'); rep.error_rows++; rep.ok_rows--; }
        }
        rep.skipped += errors;
        rep.status = 'imported';
      }
    }
    const run = await this.db.one(
      `INSERT INTO data_import_runs (company_id, kind, mode, filename, status, total_rows, ok_rows, error_rows, created_count, updated_count, skipped_count, report, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, created_at`,
      [this.db.companyId, kind, rep.mode, rep.filename, rep.status, rep.total_rows, rep.ok_rows, rep.error_rows, rep.created, rep.updated, rep.skipped,
        JSON.stringify({ rows: rep.rows.slice(0, 1000), summary: rep.summary, truncated: rep.rows.length > 1000 }), user.id]);
    await this.audit.record({ action: opts.commit ? (rep.status === 'imported' ? 'data.imported' : 'data.import_refused') : 'data.import_checked', entity: 'data_import', entityId: run!.id, meta: { kind, file: rep.filename, rows: rep.total_rows, errors: rep.error_rows, created: rep.created, updated: rep.updated } });
    return { id: run!.id, ...rep, rows: rep.rows.slice(0, 500), rows_total: rep.rows.length };
  }

  async runs() {
    return this.db.rows(
      `SELECT r.id, r.kind, r.mode, r.filename, r.status, r.total_rows, r.ok_rows, r.error_rows, r.created_count, r.updated_count, r.skipped_count, r.created_at, u.full_name AS by_name
         FROM data_import_runs r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.created_at DESC LIMIT 50`);
  }

  async runDetail(id: string) {
    const r = await this.db.one(`SELECT * FROM data_import_runs WHERE id = $1`, [id]);
    if (!r) throw new NotFoundException('Import not found');
    return r;
  }

  // ───────── The ordinary importers ─────────

  private generic(): Record<string, ImportHandler> {
    const db = this.db;
    const mk = (h: Omit<ImportHandler, 'kind'> & { kind: string }): ImportHandler => h;
    const clients = mk({
      kind: 'clients', label: 'Clients', about: 'Names and contacts. A phone number that is already a client is updated, not duplicated.',
      columns: ['name', 'phone', 'email', 'address', 'officer_email'], example: ['Adaeze Okafor', '08031112233', 'adaeze@example.com', '12 Admiralty Way, Lagos', 'sales1@triconna.demo'],
      plan: async (sheets) => {
        const plan = newPlan(); const seen = new Set<string>();
        for (const { s, r, n } of eachRow(sheets)) {
          const name = pick(r, 'name', 'full_name', 'client', 'client_name'); const rawPhone = pick(r, 'phone', 'phone_number', 'mobile'); const email = normalizeEmail(pick(r, 'email'));
          const label = name || `row ${n}`;
          if (!name) { plan.err(s, n, label, 'Name is required'); continue; }
          const phone = normalizePhone(rawPhone);
          if (rawPhone && !phone) { plan.err(s, n, label, `Phone number "${rawPhone}" is not valid`); continue; }
          if (!phone && !email) { plan.err(s, n, label, 'A phone number or an email address is required'); continue; }
          const dupKey = phone ?? email!;
          if (seen.has(dupKey)) { plan.err(s, n, label, 'Appears twice in this file'); continue; }
          seen.add(dupKey);
          const officerEmail = pick(r, 'officer_email', 'officer');
          const officer = officerEmail ? await db.one<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [officerEmail]) : null;
          if (officerEmail && !officer) { plan.err(s, n, label, `No staff member with email ${officerEmail}`); continue; }
          const existing = phone ? await db.one<any>(`SELECT id, email, kyc FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [phone]) : email ? await db.one<any>(`SELECT id, email, kyc FROM clients WHERE lower(email) = $1 AND phone_norm IS NULL AND deleted_at IS NULL`, [email]) : null;
          const address = pick(r, 'address');
          plan.ok(s, n, label, existing ? 'update' : 'create', undefined, async () => {
            if (existing) {
              await db.query(`UPDATE clients SET email = coalesce(email, $2), assigned_officer_id = coalesce(assigned_officer_id, $3), kyc = CASE WHEN $4::text = '' THEN kyc ELSE kyc || jsonb_build_object('address', $4::text) END WHERE id = $1`, [existing.id, email, officer?.id ?? null, address]);
              return { updated: 1 };
            }
            await db.query(`INSERT INTO clients (company_id, name, phone, phone_norm, email, assigned_officer_id, kyc) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
              [db.companyId, name, rawPhone || null, phone, email, officer?.id ?? null, JSON.stringify(address ? { address } : {})]);
            return { created: 1 };
          });
        }
        return plan.done();
      },
    });
    const leads = mk({
      kind: 'leads', label: 'Leads', about: 'New leads go through the usual capture: duplicates are flagged and sales officers are assigned by the company rule.',
      columns: ['name', 'phone', 'email', 'source', 'budget_naira', 'property_interest', 'campaign'], example: ['Bola Adeyemi', '08051112233', 'bola@example.com', 'instagram', '5000000', 'Lisbon II', 'October promo'],
      plan: async (sheets, { user }) => {
        const plan = newPlan(); const seen = new Set<string>();
        for (const { s, r, n } of eachRow(sheets)) {
          const name = pick(r, 'name', 'full_name', 'lead'); const rawPhone = pick(r, 'phone', 'phone_number', 'mobile'); const email = pick(r, 'email'); const label = name || `row ${n}`;
          if (!name) { plan.err(s, n, label, 'Name is required'); continue; }
          const phone = normalizePhone(rawPhone);
          if (rawPhone && !phone) { plan.err(s, n, label, `Phone number "${rawPhone}" is not valid`); continue; }
          if (!phone && !normalizeEmail(email)) { plan.err(s, n, label, 'A phone number or an email address is required'); continue; }
          const key = phone ?? normalizeEmail(email)!;
          if (seen.has(key)) { plan.err(s, n, label, 'Appears twice in this file'); continue; }
          seen.add(key);
          const budget = pick(r, 'budget_naira', 'budget'); const kobo = budget ? koboOf(budget) : undefined;
          if (budget && kobo === null) { plan.err(s, n, label, `Budget "${budget}" is not an amount`); continue; }
          const dup = await db.one(`SELECT 1 FROM leads WHERE deleted_at IS NULL AND ($1::text IS NOT NULL AND phone_norm = $1) OR ($2::text IS NOT NULL AND email_norm = $2)`, [phone, normalizeEmail(email)]);
          plan.ok(s, n, label, 'create', dup ? 'Already known as a lead; it is added and flagged as a duplicate' : undefined, async () => {
            await this.crm.capture({ name, phone: rawPhone || undefined, email: email || undefined, source: pick(r, 'source') || 'csv_import', campaign: pick(r, 'campaign') || undefined, budget_kobo: kobo ?? undefined, property_interest: pick(r, 'property_interest', 'interest') || undefined }, user.id);
            return { created: 1 };
          }, dup ? 'warning' : 'ok');
        }
        return plan.done();
      },
    });
    const estates = mk({
      kind: 'estates', label: 'Estates', about: 'An estate whose code already exists is updated.',
      columns: ['code', 'name', 'location'], example: ['ACH', 'Achievers Estate', 'Lagos–Ibadan corridor'],
      plan: async (sheets) => {
        const plan = newPlan(); const seen = new Set<string>();
        for (const { s, r, n } of eachRow(sheets)) {
          const code = pick(r, 'code', 'estate_code').toUpperCase(); const name = pick(r, 'name', 'estate', 'estate_name'); const label = name || code || `row ${n}`;
          if (!code || !/^[A-Z0-9-]{2,12}$/.test(code)) { plan.err(s, n, label, 'Code must be 2 to 12 letters or digits'); continue; }
          if (!name) { plan.err(s, n, label, 'Name is required'); continue; }
          if (seen.has(code)) { plan.err(s, n, label, `Code ${code} appears twice in this file`); continue; }
          seen.add(code);
          const existing = await db.one<any>(`SELECT id FROM estates WHERE code = $1`, [code]);
          plan.ok(s, n, label, existing ? 'update' : 'create', undefined, async () => {
            if (existing) { await db.query(`UPDATE estates SET name = $2, location = coalesce(nullif($3, ''), location) WHERE id = $1`, [existing.id, name, pick(r, 'location')]); return { updated: 1 }; }
            await db.query(`INSERT INTO estates (company_id, code, name, location) VALUES ($1,$2,$3,$4)`, [db.companyId, code, name, pick(r, 'location') || null]); return { created: 1 };
          });
        }
        return plan.done();
      },
    });
    const plots = mk({
      kind: 'plots', label: 'Plots', about: 'Plots are added as available. The size and price of a plot that is still available can be updated.',
      columns: ['estate', 'plot_number', 'size_sqm', 'price_naira', 'title_type', 'property_type'], example: ['ACH', 'A12', '500', '4500000', 'C of O', 'land'],
      plan: async (sheets) => {
        const plan = newPlan(); const seen = new Set<string>();
        for (const { s, r, n } of eachRow(sheets)) {
          const est = pick(r, 'estate', 'estate_code', 'estate_name'); const no = pick(r, 'plot_number', 'plot_no', 'plot', 'number'); const label = `${est} ${no}`.trim() || `row ${n}`;
          if (!est || !no) { plan.err(s, n, label, 'Estate and plot number are required'); continue; }
          const estate = await db.one<any>(`SELECT id FROM estates WHERE lower(code) = lower($1) OR lower(name) = lower($1)`, [est]);
          if (!estate) { plan.err(s, n, label, `Estate "${est}" does not exist. Import or create the estate first.`); continue; }
          const size = num(pick(r, 'size_sqm', 'size', 'sqm')); if (!(size > 0)) { plan.err(s, n, label, 'Size must be a number above zero'); continue; }
          const priceText = pick(r, 'price_naira', 'price'); const price = priceText ? koboOf(priceText) : 0;
          if (price === null) { plan.err(s, n, label, `Price "${priceText}" is not an amount`); continue; }
          const key = `${estate.id}|${no.toLowerCase()}`; if (seen.has(key)) { plan.err(s, n, label, 'Appears twice in this file'); continue; } seen.add(key);
          const existing = await db.one<any>(`SELECT id, status FROM plots WHERE estate_id = $1 AND lower(plot_number) = lower($2)`, [estate.id, no]);
          const locked = existing && existing.status !== 'available';
          plan.ok(s, n, label, locked ? 'skip' : existing ? 'update' : 'create', locked ? `Plot is ${existing.status}; left as it is` : undefined, async () => {
            if (locked) return { skipped: 1 };
            if (existing) { await db.query(`UPDATE plots SET size_sqm = $2, price_kobo = $3, title_type = coalesce(nullif($4,''), title_type) WHERE id = $1`, [existing.id, size, price, pick(r, 'title_type')]); return { updated: 1 }; }
            await db.query(`INSERT INTO plots (company_id, estate_id, plot_number, size_sqm, price_kobo, title_type, property_type) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
              [db.companyId, estate.id, no, size, price, pick(r, 'title_type') || null, pick(r, 'property_type') || 'land']); return { created: 1 };
          }, locked ? 'warning' : 'ok');
        }
        return plan.done();
      },
    });
    return { clients, leads, estates, plots };
  }
}
