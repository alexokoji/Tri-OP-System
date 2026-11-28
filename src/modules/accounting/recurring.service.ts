import { BadRequestException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FinanceService } from '../finance/finance.service';
import { BillInput, PayablesService } from './payables.service';

export type Frequency = 'weekly' | 'monthly' | 'quarterly' | 'yearly';
export interface JournalPayload { memo: string; lines: { account_code: string; debit_kobo?: number; credit_kobo?: number; memo?: string; estate_id?: string; department_id?: string }[] }
export type BillPayload = Omit<BillInput, 'bill_date' | 'due_date' | 'vendor_invoice_no'>;

/** The next date after `from` for a frequency. A monthly entry that starts on the 31st falls on the last day of shorter months and comes back to the 31st. */
export function nextDate(from: string, f: Frequency, anchorDay?: number): string {
  const d = new Date(from + 'T00:00:00Z');
  if (f === 'weekly') { d.setUTCDate(d.getUTCDate() + 7); return d.toISOString().slice(0, 10); }
  const step = f === 'monthly' ? 1 : f === 'quarterly' ? 3 : 12;
  const day = anchorDay ?? d.getUTCDate();
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + step;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
}

/**
 * Recurring journals and bills (the QuickBooks "recurring transactions"). Each run creates an ordinary manual journal or vendor bill dated on the due date,
 * which goes through the same approval as one typed by hand; nothing posts to the ledger on its own.
 */
@Injectable()
export class RecurringEntriesService {
  constructor(private db: DbService, private audit: AuditService, private finance: FinanceService, private payables: PayablesService) {}

  async list() {
    return this.db.rows(`SELECT t.*, u.full_name AS created_by_name FROM recurring_templates t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.active DESC, t.next_date, t.name`);
  }

  private async validate(kind: 'journal' | 'bill', payload: any) {
    if (kind === 'journal') {
      const p = payload as JournalPayload;
      if (!p?.memo?.trim() || !Array.isArray(p.lines) || p.lines.length < 2) throw new UnprocessableEntityException('A journal needs a description and at least two lines');
      const dr = p.lines.reduce((s, l) => s + (l.debit_kobo ?? 0), 0), cr = p.lines.reduce((s, l) => s + (l.credit_kobo ?? 0), 0);
      if (dr !== cr || dr <= 0) throw new UnprocessableEntityException(`The journal does not balance: ${dr} debit against ${cr} credit`);
      for (const l of p.lines) if (!(await this.db.one(`SELECT 1 FROM accounts WHERE code = $1 AND active`, [l.account_code]))) throw new UnprocessableEntityException(`Account ${l.account_code} does not exist`);
    } else {
      const p = payload as BillPayload;
      if (!p?.vendor_id || !p.description?.trim() || !Array.isArray(p.lines) || !p.lines.length) throw new UnprocessableEntityException('A bill needs a supplier, a description and at least one line');
      const v = await this.db.one<any>(`SELECT status FROM vendors WHERE id = $1`, [p.vendor_id]);
      if (!v) throw new UnprocessableEntityException('Supplier not found');
    }
  }

  async create(input: { kind: 'journal' | 'bill'; name: string; frequency: Frequency; start_date: string; end_date?: string | null; payload: any }, user: AuthUser) {
    if (!input.name?.trim()) throw new BadRequestException('Give it a name');
    if (input.end_date && input.end_date < input.start_date) throw new UnprocessableEntityException('The end date cannot be before the first date');
    await this.validate(input.kind, input.payload);
    const row = await this.db.one(`INSERT INTO recurring_templates (company_id, kind, name, frequency, next_date, end_date, payload, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, input.kind, input.name.trim(), input.frequency, input.start_date, input.end_date ?? null, JSON.stringify({ ...input.payload, _anchor: Number(input.start_date.slice(8, 10)) }), user.id]);
    await this.audit.record({ action: 'recurring.created', entity: 'recurring_template', entityId: row!.id, after: { kind: input.kind, name: input.name, frequency: input.frequency, start: input.start_date } });
    return row;
  }

  async setActive(id: string, active: boolean) {
    const r = await this.db.one(`UPDATE recurring_templates SET active = $2 WHERE id = $1 RETURNING *`, [id, active]);
    if (!r) throw new NotFoundException('Not found');
    await this.audit.record({ action: active ? 'recurring.resumed' : 'recurring.paused', entity: 'recurring_template', entityId: id });
    return r;
  }

  async remove(id: string) {
    const r = await this.db.one<any>(`DELETE FROM recurring_templates WHERE id = $1 RETURNING name`, [id]);
    if (!r) throw new NotFoundException('Not found');
    await this.audit.record({ action: 'recurring.deleted', entity: 'recurring_template', entityId: id, before: { name: r.name } });
    return { id, deleted: true };
  }

  private async actorFor(userId: string | null, fallback?: AuthUser): Promise<AuthUser> {
    if (fallback) return fallback;
    const u = await this.db.one<any>(`SELECT id, email, full_name, department_id FROM users WHERE id = $1`, [userId]);
    if (!u) throw new UnprocessableEntityException('The person who set this up no longer exists, so it cannot create documents. Pause it or set it up again.');
    return { id: u.id, companyId: this.db.companyId, homeCompanyId: this.db.companyId, email: u.email, fullName: u.full_name, departmentId: u.department_id, roles: [], perms: {}, teamIds: [], groupWide: false } as AuthUser;
  }

  /** Makes the document for one template for its due date, then moves the template on. */
  private async runOne(t: any, actor?: AuthUser) {
    const who = await this.actorFor(t.created_by, actor);
    const date = String(t.next_date).slice(0, 10);
    let made: any;
    if (t.kind === 'journal') {
      const p = t.payload as JournalPayload;
      made = await this.finance.createManualJournal({ entry_date: date, memo: `${p.memo} (recurring: ${t.name})`, lines: p.lines }, who);
    } else {
      made = await this.payables.createBill({ ...(t.payload as BillPayload), bill_date: date, description: (t.payload as BillPayload).description }, who);
    }
    await this.db.query(`UPDATE recurring_templates SET next_date = $2, last_run_on = $3, runs = runs + 1, last_error = NULL, active = CASE WHEN end_date IS NOT NULL AND $2 > end_date THEN false ELSE active END WHERE id = $1`,
      [t.id, nextDate(date, t.frequency, Number(t.payload?._anchor) || undefined), date]);
    await this.audit.record({ action: 'recurring.ran', entity: 'recurring_template', entityId: t.id, meta: { kind: t.kind, date, document_id: made?.id ?? null } });
    return made;
  }

  /** Creates everything that has come due (each template catches up one date at a time, up to a limit). Safe to call repeatedly. */
  async runDue(asOf = today(), actor?: AuthUser) {
    const out = { created: 0, failed: 0 };
    const due = await this.db.rows<any>(`SELECT * FROM recurring_templates WHERE active AND next_date <= $1 AND (end_date IS NULL OR next_date <= end_date) ORDER BY next_date, created_at`, [asOf]);
    for (const t of due) {
      let cur = t; let guard = 0;
      while (cur && guard++ < 12) {
        const r = await this.db.attempt(() => this.runOne(cur, actor));
        if (!r.ok) { out.failed++; await this.db.query(`UPDATE recurring_templates SET last_error = $2 WHERE id = $1`, [t.id, String((r.error as any)?.message ?? r.error).slice(0, 300)]); break; }
        out.created++;
        cur = await this.db.one<any>(`SELECT * FROM recurring_templates WHERE id = $1 AND active AND next_date <= $2 AND (end_date IS NULL OR next_date <= end_date)`, [t.id, asOf]);
      }
    }
    return out;
  }

  /** The background job: no signed-in person, so documents are made in the name of whoever set the template up. */
  async runJobs() { return { ...(await this.runDue()), reversals: await this.finance.runReversals() }; }

  /** The "run what is due" button: recurring documents and reversing journals together. */
  async runDueNow(actor: AuthUser) { return { ...(await this.runDue(undefined, actor)), reversals: await this.finance.runReversals() }; }

  /** Run now for one template, regardless of its date (the next date still moves on). */
  async runNow(id: string, user: AuthUser) {
    const t = await this.db.one<any>(`SELECT * FROM recurring_templates WHERE id = $1 FOR UPDATE`, [id]);
    if (!t) throw new NotFoundException('Not found');
    const made = await this.runOne(t, user);
    return { template_id: id, created: made?.id ?? null };
  }
}
