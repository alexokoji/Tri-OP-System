import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { LedgerService } from '../finance/ledger.service';
import { ACC, AccountingSetupService } from './setup.service';

export const ASSET_CATEGORIES = ['Vehicle', 'Equipment', 'IT equipment', 'Furniture', 'Property', 'Other'];

const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** Straight-line depreciation: the whole months of life elapsed up to and including `month`, never past the end of life. */
export function accumulatedDue(a: { cost_kobo: number; residual_kobo: number; life_months: number; acquired_on: string }, month: string): number {
  const depreciable = a.cost_kobo - a.residual_kobo;
  const elapsed = monthIndex(month) - monthIndex(a.acquired_on.slice(0, 7)) + 1;
  if (elapsed <= 0 || depreciable <= 0) return 0;
  const k = Math.min(elapsed, a.life_months);
  return k >= a.life_months ? depreciable : Math.round((depreciable * k) / a.life_months);
}

/** Fixed asset register, straight-line depreciation with a monthly run, disposal, and assignment to staff with history (ACC-08, OPS-14). */
@Injectable()
export class AssetsService {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService, private numbering: NumberingService, private setup: AccountingSetupService, private notifications: NotificationsService) {}

  private decorate(a: any) {
    const depreciable = a.cost_kobo - a.residual_kobo;
    const monthly = Math.round(depreciable / a.life_months);
    return {
      ...a, monthly_depreciation_kobo: monthly, nbv_kobo: a.cost_kobo - a.accumulated_kobo,
      fully_depreciated: a.accumulated_kobo >= depreciable, months_remaining: monthly > 0 ? Math.max(0, Math.ceil((depreciable - a.accumulated_kobo) / monthly)) : 0,
    };
  }

  private static readonly SELECT = `SELECT a.*, e.full_name AS holder_name, e.employee_no AS holder_no, d.name AS holder_department
    FROM fixed_assets a LEFT JOIN employees e ON e.id = a.assigned_to LEFT JOIN departments d ON d.id = e.department_id`;

  async list(q: { status?: string; category?: string; assigned_to?: string } = {}) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.status) { p.push(q.status); w.push(`a.status = $${p.length}`); }
    if (q.category) { p.push(q.category); w.push(`a.category = $${p.length}`); }
    if (q.assigned_to) { p.push(q.assigned_to); w.push(`a.assigned_to = $${p.length}`); }
    return (await this.db.rows(`${AssetsService.SELECT} WHERE ${w.join(' AND ')} ORDER BY a.asset_tag`, p)).map((a) => this.decorate(a));
  }

  async get(id: string) {
    const a = await this.db.one(`${AssetsService.SELECT} WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('Asset not found');
    const history = await this.db.rows(
      `SELECT s.*, e.full_name AS employee_name, e.employee_no, ab.full_name AS assigned_by_name FROM asset_assignments s JOIN employees e ON e.id = s.employee_id LEFT JOIN users ab ON ab.id = s.assigned_by
        WHERE s.asset_id = $1 ORDER BY s.assigned_on DESC, s.created_at DESC`, [id]);
    const schedule = await this.db.rows(`SELECT d.period_month, d.amount_kobo, j.journal_no FROM asset_depreciation d LEFT JOIN journals j ON j.id = d.journal_id WHERE d.asset_id = $1 ORDER BY d.period_month`, [id]);
    return { ...this.decorate(a), assignments: history, depreciation: schedule };
  }

  /** The people an asset can be given to: active employees, without any protected data. */
  async assignees() {
    return this.db.rows(`SELECT e.id, e.employee_no, e.full_name, e.job_title, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.status <> 'exited' ORDER BY e.full_name`);
  }

  async create(input: {
    name: string; category: string; description?: string | null; serial_no?: string | null; supplier?: string | null; location?: string | null;
    acquired_on: string; cost_kobo: number; residual_kobo?: number; life_months: number;
    funding: 'bank' | 'payable' | 'opening' | 'none'; bank_account_id?: string; paid_from_code?: string; opening_accumulated_kobo?: number; assigned_to?: string;
  }, user: AuthUser) {
    await this.setup.ensure();
    const residual = input.residual_kobo ?? 0;
    if (residual > input.cost_kobo) throw new UnprocessableEntityException('The residual value cannot be more than the cost');
    const opening = input.opening_accumulated_kobo ?? 0;
    if (opening > input.cost_kobo - residual) throw new UnprocessableEntityException('Depreciation already taken cannot be more than cost less residual value');
    if (opening && input.funding !== 'opening') throw new UnprocessableEntityException('Depreciation already taken can only be entered for an asset brought in with opening balances');
    const bank = input.funding === 'bank' ? await this.bankLedger(input, 'Choose the bank account the asset was paid from') : null;
    const emp = input.assigned_to ? await this.db.one(`SELECT id FROM employees WHERE id = $1 AND status <> 'exited'`, [input.assigned_to]) : null;
    if (input.assigned_to && !emp) throw new NotFoundException('Employee not found');
    const tag = await this.numbering.next('asset', 'FA', { date: input.acquired_on, pad: 4 });
    let a = await this.db.one(
      `INSERT INTO fixed_assets (company_id, asset_tag, name, category, description, serial_no, supplier, location, acquired_on, cost_kobo, residual_kobo, life_months, accumulated_kobo, funding, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, tag, input.name, input.category, input.description ?? null, input.serial_no ?? null, input.supplier ?? null, input.location ?? null, input.acquired_on, input.cost_kobo, residual, input.life_months, opening, input.funding, user.id]);
    if (input.funding !== 'none') {
      const credit = input.funding === 'bank' ? bank!.ledger_account_code : input.funding === 'payable' ? ACC.AP : ACC.EQUITY;
      const lines: any[] = [{ account_code: ACC.ASSET_COST, debit_kobo: input.cost_kobo, memo: tag }, { account_code: credit, credit_kobo: input.cost_kobo }];
      if (opening) { lines.push({ account_code: ACC.EQUITY, debit_kobo: opening, memo: 'Depreciation already taken' }, { account_code: ACC.ACCUM_DEPN, credit_kobo: opening }); }
      const { journal } = await this.ledger.post({ date: input.acquired_on, memo: `Asset ${tag}: ${input.name}`, sourceType: 'asset_purchase', sourceId: a!.id, lines });
      await this.db.query(`UPDATE fixed_assets SET purchase_journal_id = $2 WHERE id = $1`, [a!.id, journal.id]);
    }
    await this.audit.record({ action: 'asset.created', entity: 'fixed_asset', entityId: a!.id, after: { asset_tag: tag, name: input.name, cost_kobo: input.cost_kobo, funding: input.funding } });
    if (emp) await this.assign(a!.id, { employee_id: emp.id, assigned_on: input.acquired_on > today() ? today() : input.acquired_on }, user);
    a = await this.db.one(`SELECT * FROM fixed_assets WHERE id = $1`, [a!.id]);
    return this.get(a!.id);
  }

  async update(id: string, patch: { name?: string; category?: string; description?: string | null; serial_no?: string | null; supplier?: string | null; location?: string | null; residual_kobo?: number; life_months?: number }) {
    const before = await this.db.one(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Asset not found');
    if (before.status === 'disposed') throw new ConflictException('A disposed asset cannot be edited');
    if ((patch.residual_kobo !== undefined || patch.life_months !== undefined) && before.accumulated_kobo > 0) throw new ConflictException('Depreciation has already been posted for this asset, so its life and residual value are fixed');
    if (patch.residual_kobo !== undefined && patch.residual_kobo > before.cost_kobo) throw new UnprocessableEntityException('The residual value cannot be more than the cost');
    const cols = ['name', 'category', 'description', 'serial_no', 'supplier', 'location', 'residual_kobo', 'life_months'];
    const sets: string[] = []; const p: any[] = [id];
    for (const c of cols) if ((patch as any)[c] !== undefined) { p.push((patch as any)[c]); sets.push(`${c} = $${p.length}`); }
    if (sets.length) await this.db.query(`UPDATE fixed_assets SET ${sets.join(', ')} WHERE id = $1`, p);
    await this.audit.record({ action: 'asset.updated', entity: 'fixed_asset', entityId: id, before, after: patch });
    return this.get(id);
  }

  // ───────── Depreciation ─────────

  /** What a run for the month would post: each active asset's share, catching up any earlier months not yet depreciated. */
  async preview(month: string) {
    const rows = await this.db.rows(`SELECT * FROM fixed_assets WHERE status = 'active' AND acquired_on <= $1 ORDER BY asset_tag`, [monthEnd(month)]);
    const items = rows.map((a: any) => ({ asset_id: a.id, asset_tag: a.asset_tag, name: a.name, amount_kobo: Math.max(0, accumulatedDue(a, month) - a.accumulated_kobo) })).filter((x) => x.amount_kobo > 0);
    return { month, count: items.length, total_kobo: items.reduce((s, i) => s + i.amount_kobo, 0), items, posted: await this.postedFor(month) };
  }

  private async postedFor(month: string) {
    return this.db.rows(`SELECT j.journal_no, sum(d.amount_kobo)::bigint AS amount_kobo, count(*)::int AS assets FROM asset_depreciation d JOIN journals j ON j.id = d.journal_id WHERE d.period_month = $1 GROUP BY j.journal_no ORDER BY j.journal_no`, [month]);
  }

  /** Number of assets whose depreciation up to and including the month has not been posted yet (period close check). */
  async unposted(month: string): Promise<number> {
    return (await this.preview(month)).count;
  }

  async run(month: string, user: AuthUser) {
    if (month > today().slice(0, 7)) throw new UnprocessableEntityException('Depreciation cannot be posted for a month that has not started');
    const pv = await this.preview(month);
    if (!pv.count) throw new ConflictException(pv.posted.length ? `Depreciation for ${month} has already been posted` : 'No asset has depreciation to post for this month');
    const n = (await this.db.one(`SELECT count(DISTINCT journal_id)::int AS n FROM asset_depreciation WHERE period_month = $1`, [month]))!.n;
    const end = monthEnd(month);
    const { journal } = await this.ledger.post({
      date: end > today() ? today() : end, memo: `Depreciation ${month}${n ? ` (run ${n + 1})` : ''}`, sourceType: 'depreciation', sourceId: `${month}:${n + 1}`,
      lines: [{ account_code: ACC.DEPN_EXPENSE, debit_kobo: pv.total_kobo, memo: `${pv.count} assets` }, { account_code: ACC.ACCUM_DEPN, credit_kobo: pv.total_kobo }],
    });
    for (const i of pv.items) {
      await this.db.query(`INSERT INTO asset_depreciation (company_id, asset_id, period_month, amount_kobo, journal_id, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [this.db.companyId, i.asset_id, month, i.amount_kobo, journal.id, user.id]);
      await this.db.query(`UPDATE fixed_assets SET accumulated_kobo = accumulated_kobo + $2 WHERE id = $1`, [i.asset_id, i.amount_kobo]);
    }
    await this.audit.record({ action: 'depreciation.posted', entity: 'accounting_period', entityId: month, meta: { journal_no: journal.journal_no, assets: pv.count, total_kobo: pv.total_kobo } });
    return { month, journal_id: journal.id, journal_no: journal.journal_no, assets: pv.count, total_kobo: pv.total_kobo };
  }

  // ───────── Disposal ─────────

  /** The ledger bank account for a purchase or sale: a registered bank account, or straight from the chart (bank accounts the ledger already has, even when no bank record has been added). */
  private async bankLedger(input: { bank_account_id?: string; paid_from_code?: string }, missing: string): Promise<{ ledger_account_code: string }> {
    if (input.bank_account_id) {
      const bank = await this.db.one<any>(`SELECT * FROM bank_accounts WHERE id = $1 AND active`, [input.bank_account_id]);
      if (!bank) throw new NotFoundException('Bank account not found');
      return bank;
    }
    if (!input.paid_from_code) throw new UnprocessableEntityException(missing);
    const a = await this.db.one<any>(`SELECT code, sub_type FROM accounts WHERE code = $1 AND active`, [input.paid_from_code]);
    if (!a || !['bank', 'cash'].includes(a.sub_type)) throw new UnprocessableEntityException(`${input.paid_from_code} is not a bank or cash account in the chart`);
    return { ledger_account_code: a.code };
  }

  async dispose(id: string, input: { disposed_on: string; proceeds_kobo: number; bank_account_id?: string; paid_from_code?: string; reason: string }, user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    if (!a) throw new NotFoundException('Asset not found');
    if (a.status === 'disposed') throw new ConflictException('This asset has already been disposed of');
    if (input.disposed_on < a.acquired_on) throw new UnprocessableEntityException('The disposal date cannot be before the date of purchase');
    const bank = input.proceeds_kobo > 0 ? await this.bankLedger(input, 'Choose the bank account the proceeds were paid into') : null;
    const gain = input.proceeds_kobo + a.accumulated_kobo - a.cost_kobo;       // positive = gain, negative = loss
    const lines: any[] = [];
    if (input.proceeds_kobo > 0) lines.push({ account_code: bank!.ledger_account_code, debit_kobo: input.proceeds_kobo, memo: 'Disposal proceeds' });
    if (a.accumulated_kobo > 0) lines.push({ account_code: ACC.ACCUM_DEPN, debit_kobo: a.accumulated_kobo });
    if (gain < 0) lines.push({ account_code: ACC.DISPOSAL, debit_kobo: -gain, memo: 'Loss on disposal' });
    lines.push({ account_code: ACC.ASSET_COST, credit_kobo: a.cost_kobo, memo: a.asset_tag });
    if (gain > 0) lines.push({ account_code: ACC.DISPOSAL, credit_kobo: gain, memo: 'Gain on disposal' });
    const { journal } = await this.ledger.post({ date: input.disposed_on, memo: `Disposal of ${a.asset_tag}: ${a.name}`, sourceType: 'asset_disposal', sourceId: id, lines });
    await this.db.query(
      `UPDATE fixed_assets SET status = 'disposed', disposed_on = $2, disposal_proceeds_kobo = $3, disposal_reason = $4, disposal_journal_id = $5, disposed_by = $6, assigned_to = NULL WHERE id = $1`,
      [id, input.disposed_on, input.proceeds_kobo, input.reason, journal.id, user.id]);
    await this.db.query(`UPDATE asset_assignments SET returned_on = $2, returned_by = $3 WHERE asset_id = $1 AND returned_on IS NULL`, [id, input.disposed_on, user.id]);
    await this.audit.record({ action: 'asset.disposed', entity: 'fixed_asset', entityId: id, meta: { proceeds_kobo: input.proceeds_kobo, gain_kobo: gain, reason: input.reason, journal_no: journal.journal_no } });
    return { ...(await this.get(id)), gain_kobo: gain, journal_no: journal.journal_no };
  }

  // ───────── Assignment ─────────

  async assign(id: string, input: { employee_id: string; assigned_on?: string; condition?: string; note?: string }, user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    if (!a) throw new NotFoundException('Asset not found');
    if (a.status !== 'active') throw new ConflictException('A disposed asset cannot be assigned');
    const e = await this.db.one(`SELECT id, full_name, user_id FROM employees WHERE id = $1 AND status <> 'exited'`, [input.employee_id]);
    if (!e) throw new NotFoundException('Employee not found');
    if (a.assigned_to === e.id) throw new ConflictException(`${a.asset_tag} is already assigned to ${e.full_name}`);
    const on = input.assigned_on ?? today();
    const prev = await this.db.one(`SELECT * FROM asset_assignments WHERE asset_id = $1 AND returned_on IS NULL`, [id]);
    if (prev) {
      if (on < prev.assigned_on) throw new UnprocessableEntityException('The new assignment cannot start before the previous one');
      await this.db.query(`UPDATE asset_assignments SET returned_on = $2, returned_by = $3, note = coalesce(note || ' · ', '') || 'Reassigned' WHERE id = $1`, [prev.id, on, user.id]);
    }
    await this.db.query(
      `INSERT INTO asset_assignments (company_id, asset_id, employee_id, assigned_on, condition_out, note, assigned_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [this.db.companyId, id, e.id, on, input.condition ?? null, input.note ?? null, user.id]);
    await this.db.query(`UPDATE fixed_assets SET assigned_to = $2 WHERE id = $1`, [id, e.id]);
    await this.audit.record({ action: 'asset.assigned', entity: 'fixed_asset', entityId: id, meta: { employee_id: e.id, employee: e.full_name, previous: prev?.employee_id ?? null } });
    if (e.user_id) await this.notifications.notify([e.user_id], { type: 'asset.assigned', title: `${a.name} (${a.asset_tag}) has been assigned to you`, body: input.condition ? `Condition: ${input.condition}` : undefined, link: { asset_id: id } });
    return this.get(id);
  }

  async returnAsset(id: string, input: { returned_on?: string; condition?: string; note?: string }, user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    if (!a) throw new NotFoundException('Asset not found');
    const cur = await this.db.one(`SELECT * FROM asset_assignments WHERE asset_id = $1 AND returned_on IS NULL`, [id]);
    if (!cur) throw new ConflictException('This asset is not assigned to anyone');
    const on = input.returned_on ?? today();
    if (on < cur.assigned_on) throw new UnprocessableEntityException('The return date cannot be before the assignment date');
    await this.db.query(`UPDATE asset_assignments SET returned_on = $2, condition_in = $3, note = coalesce($4, note), returned_by = $5 WHERE id = $1`, [cur.id, on, input.condition ?? null, input.note ?? null, user.id]);
    await this.db.query(`UPDATE fixed_assets SET assigned_to = NULL WHERE id = $1`, [id]);
    await this.audit.record({ action: 'asset.returned', entity: 'fixed_asset', entityId: id, meta: { employee_id: cur.employee_id, condition: input.condition } });
    return this.get(id);
  }

  /** Assets held by one employee, for the staff profile and exit clearance. */
  async heldBy(employeeId: string) {
    return (await this.db.rows(`${AssetsService.SELECT} WHERE a.assigned_to = $1 AND a.status = 'active' ORDER BY a.asset_tag`, [employeeId])).map((a) => this.decorate(a));
  }

  async summary() {
    const r = await this.db.one(
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS active, coalesce(sum(cost_kobo) FILTER (WHERE status = 'active'),0)::bigint AS cost_kobo,
              coalesce(sum(accumulated_kobo) FILTER (WHERE status = 'active'),0)::bigint AS accumulated_kobo, count(*) FILTER (WHERE status = 'active' AND assigned_to IS NOT NULL)::int AS assigned
         FROM fixed_assets`);
    const pv = await this.preview(today().slice(0, 7));
    return { ...r, nbv_kobo: r!.cost_kobo - r!.accumulated_kobo, month: pv.month, pending_depreciation_kobo: pv.total_kobo, pending_assets: pv.count, posted_this_month: pv.posted };
  }
}
