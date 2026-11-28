import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { fiscalYear, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { companyConfig, ensureChain, fyRange } from './finance.support';

/** The expense category a requisition belongs to when none was recorded (older rows), taken from its ledger account. */
export const CATEGORY_SQL = `coalesce(nullif(r.category, ''), CASE r.expense_account_code WHEN '6100' THEN 'Marketing' WHEN '6010' THEN 'Salaries' ELSE 'Other' END)`;
const NEAR_PCT = 85;

export const fyLabel = (fy: number, startMonth = 7) => (startMonth === 1 ? `FY${fy}` : `FY${fy - 1}/${String(fy).slice(2)}`);

export interface SpendRow { department_id: string | null; category: string; actual_kobo: number; committed_kobo: number }

/**
 * FIN-09 departmental budgets by financial year (1 July - 30 June) and expense category, set against actual spend.
 * Actual spend is what the ledger holds for paid requisitions, by the requesting department and category; approved
 * requisitions not yet paid count as committed. A change to a budget is a request that goes through the approvals engine;
 * an executive may also set a line directly (recorded and audited).
 */
@Injectable()
export class BudgetsService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private approvals: ApprovalsService, private notifications: NotificationsService, private policy: PolicyService) {}

  onModuleInit() {
    this.approvals.register('budget_change', {
      onApproved: async (req) => {
        const ch = await this.db.one(`SELECT * FROM budget_changes WHERE id = $1 FOR UPDATE`, [req.doc_id]);
        if (!ch || ch.status !== 'pending') return;
        await this.upsertLine(ch.fy, ch.department_id, ch.category, ch.requested_kobo, ch.requested_by);
        await this.db.query(`UPDATE budget_changes SET status = 'approved', decided_at = now() WHERE id = $1`, [ch.id]);
        await this.audit.record({ action: 'budget.changed', entity: 'budget', entityId: ch.id, before: { amount_kobo: ch.current_kobo }, after: { amount_kobo: ch.requested_kobo }, meta: { fy: ch.fy, category: ch.category, via: 'request' } });
      },
      onRejected: async (req, c) => { await this.db.query(`UPDATE budget_changes SET status = 'rejected', decided_at = now(), decision_note = $2 WHERE id = $1`, [req.doc_id, c ?? null]); },
      onReturned: async (req, c) => { await this.db.query(`UPDATE budget_changes SET status = 'returned', decided_at = now(), decision_note = $2 WHERE id = $1`, [req.doc_id, c ?? null]); },
    });
  }

  async currentFy(date = today()) {
    const cfg = await companyConfig(this.db);
    return { fy: fiscalYear(date, cfg.fy_start_month), startMonth: cfg.fy_start_month };
  }

  /** Paid spend (from the ledger) and committed spend (approved, unpaid) for a financial year, by department and category. */
  async spend(fy: number): Promise<SpendRow[]> {
    const cfg = await companyConfig(this.db);
    const range = fyRange(fy, cfg.fy_start_month);
    const paid = await this.db.rows(
      `SELECT coalesce(r.department_id, u.department_id) AS department_id, ${CATEGORY_SQL} AS category, coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint AS kobo
         FROM expense_requisitions r JOIN users u ON u.id = r.requested_by
         JOIN journals j ON j.source_type = 'requisition' AND j.source_id = r.id::text
         JOIN journal_lines l ON l.journal_id = j.id JOIN accounts a ON a.id = l.account_id AND a.type = 'expense'
        WHERE j.entry_date BETWEEN $1 AND $2 GROUP BY 1, 2`, [range.start, range.end]);
    const committed = await this.db.rows(
      `SELECT coalesce(r.department_id, u.department_id) AS department_id, ${CATEGORY_SQL} AS category, coalesce(sum(r.amount_kobo), 0)::bigint AS kobo
         FROM expense_requisitions r JOIN users u ON u.id = r.requested_by
        WHERE r.status IN ('pending', 'approved') AND r.created_at::date BETWEEN $1 AND $2 GROUP BY 1, 2`, [range.start, range.end]);
    const map = new Map<string, SpendRow>();
    const key = (d: string | null, c: string) => `${d ?? ''}|${c}`;
    for (const r of paid) map.set(key(r.department_id, r.category), { department_id: r.department_id, category: r.category, actual_kobo: r.kobo, committed_kobo: 0 });
    for (const r of committed) {
      const k = key(r.department_id, r.category);
      const cur = map.get(k) ?? { department_id: r.department_id, category: r.category, actual_kobo: 0, committed_kobo: 0 };
      cur.committed_kobo = r.kobo; map.set(k, cur);
    }
    return [...map.values()];
  }

  private flag(amount: number, actual: number) {
    if (actual > amount) return 'over';
    if (amount > 0 && actual * 100 >= amount * NEAR_PCT) return 'near';
    return 'ok';
  }

  /** Budget lines against actual for one financial year. People with a department-scoped grant see their own department only. */
  async list(user: AuthUser, fyParam?: number) {
    const { fy: cur, startMonth } = await this.currentFy();
    const fy = fyParam ?? cur;
    const scope = this.policy.scope(user, 'budgets', 'view');
    if (!scope) throw new ForbiddenException('Missing permission budgets.view');
    const deptOnly = scope !== 'company';
    const range = fyRange(fy, startMonth);
    const lines = await this.db.rows(
      `SELECT b.*, d.name AS department_name FROM budgets b JOIN departments d ON d.id = b.department_id WHERE b.fy = $1 ${deptOnly ? 'AND b.department_id = $2' : ''} ORDER BY d.name, b.category`,
      deptOnly ? [fy, user.departmentId] : [fy]);
    const spend = (await this.spend(fy)).filter((s) => !deptOnly || s.department_id === user.departmentId);
    const spendOf = new Map(spend.map((s) => [`${s.department_id ?? ''}|${s.category}`, s]));
    const data = lines.map((b: any) => {
      const s = spendOf.get(`${b.department_id}|${b.category}`);
      const actual = s?.actual_kobo ?? 0, committed = s?.committed_kobo ?? 0;
      return {
        id: b.id, fy, department_id: b.department_id, department_name: b.department_name, category: b.category, amount_kobo: b.amount_kobo,
        actual_kobo: actual, committed_kobo: committed, remaining_kobo: b.amount_kobo - actual, used_pct: b.amount_kobo > 0 ? Math.round(actual * 100 / b.amount_kobo) : (actual > 0 ? 100 : 0),
        flag: this.flag(b.amount_kobo, actual), will_exceed: actual + committed > b.amount_kobo && actual <= b.amount_kobo,
      };
    });
    const known = new Set(lines.map((b: any) => `${b.department_id}|${b.category}`));
    const deptNames = new Map((await this.db.rows(`SELECT id, name FROM departments`)).map((d: any) => [d.id, d.name]));
    const unbudgeted = spend.filter((s) => s.department_id && !known.has(`${s.department_id}|${s.category}`)).map((s) => ({ ...s, department_name: deptNames.get(s.department_id!) ?? '' }));
    const ledger = !deptOnly ? await this.db.one(
      `SELECT coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint AS total_kobo FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id
        WHERE a.type = 'expense' AND j.entry_date BETWEEN $1 AND $2`, [range.start, range.end]) : null;
    const requisitionTotal = spend.reduce((s, x) => s + x.actual_kobo, 0);
    return {
      fy, fy_label: fyLabel(fy, startMonth), current_fy: cur, start: range.start, end: range.end, data, unbudgeted,
      totals: {
        budget_kobo: data.reduce((s: number, x: any) => s + x.amount_kobo, 0), actual_kobo: data.reduce((s: number, x: any) => s + x.actual_kobo, 0),
        committed_kobo: data.reduce((s: number, x: any) => s + x.committed_kobo, 0), over_count: data.filter((x: any) => x.flag === 'over').length, near_count: data.filter((x: any) => x.flag === 'near').length,
      },
      ledger: ledger ? { expense_total_kobo: ledger.total_kobo, requisitions_kobo: requisitionTotal, other_kobo: ledger.total_kobo - requisitionTotal } : null,
    };
  }

  private async upsertLine(fy: number, departmentId: string, category: string, amountKobo: number, by: string | null) {
    return this.db.one(
      `INSERT INTO budgets (company_id, fy, department_id, category, amount_kobo, created_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (company_id, fy, department_id, category) DO UPDATE SET amount_kobo = EXCLUDED.amount_kobo, updated_at = now() RETURNING *`,
      [this.db.companyId, fy, departmentId, category, amountKobo, by]);
  }

  private async cleanLine(input: { fy?: number; department_id: string; category: string }) {
    const { fy: cur } = await this.currentFy();
    const fy = input.fy ?? cur;
    if (fy < cur - 1 || fy > cur + 2) throw new BadRequestException('Budgets can be set from last year to two years ahead');
    const dept = await this.db.one(`SELECT id, name FROM departments WHERE id = $1`, [input.department_id]);
    if (!dept) throw new NotFoundException('Department not found');
    const category = input.category.trim();
    if (!category) throw new BadRequestException('Choose a category');
    const existing = await this.db.one(`SELECT * FROM budgets WHERE fy = $1 AND department_id = $2 AND category = $3`, [fy, dept.id, category]);
    return { fy, dept, category, existing };
  }

  private async submitChange(ch: any, dept: { name: string }, category: string, existingKobo: number, requester: { id: string }, restart: boolean) {
    await ensureChain(this.db, 'budget_change', [{ name: 'Accountant approval', role: 'finance_officer' }]);
    const cfg = await companyConfig(this.db);
    const input = { docType: 'budget_change', docId: ch.id, amountKobo: ch.requested_kobo, payload: { fy: ch.fy, department: dept.name, category, current_kobo: existingKobo }, title: `Budget ${fyLabel(ch.fy, cfg.fy_start_month)}: ${dept.name} / ${category}` };
    return restart ? this.approvals.restart(input, requester, 'Edited by the requester and sent again') : this.approvals.submit(input, requester as any);
  }

  /** Writes a line at once, with no approval. Only for the opening figures of a demonstration company (the seed). */
  async applyDirect(input: { fy?: number; department_id: string; category: string; amount_kobo: number; reason?: string }, user: { id: string }) {
    const { fy, dept, category, existing } = await this.cleanLine(input);
    const line = await this.upsertLine(fy, dept.id, category, input.amount_kobo, user.id);
    await this.db.query(
      `INSERT INTO budget_changes (company_id, fy, department_id, category, current_kobo, requested_kobo, reason, status, direct, requested_by, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'approved',true,$8,now())`,
      [this.db.companyId, fy, dept.id, category, existing?.amount_kobo ?? 0, input.amount_kobo, input.reason?.trim() || 'Opening budget', user.id]);
    return line;
  }

  /** An executive sets a line. It takes effect when the accountant approves it (and until then it can still be edited). */
  async set(input: { fy?: number; department_id: string; category: string; amount_kobo: number; reason?: string }, user: AuthUser) {
    const { fy, dept, category, existing } = await this.cleanLine(input);
    const open = await this.db.one(`SELECT id FROM budget_changes WHERE fy = $1 AND department_id = $2 AND category = $3 AND status IN ('pending', 'returned')`, [fy, dept.id, category]);
    if (open) throw new ConflictException('A change to this budget line is already waiting. Edit that one instead.');
    const ch = await this.db.one<any>(
      `INSERT INTO budget_changes (company_id, fy, department_id, category, current_kobo, requested_kobo, reason, direct, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8) RETURNING *`,
      [this.db.companyId, fy, dept.id, category, existing?.amount_kobo ?? 0, input.amount_kobo, input.reason?.trim() || 'Set by an executive', user.id]);
    const req = await this.submitChange(ch, dept, category, existing?.amount_kobo ?? 0, user, false);
    await this.audit.record({ action: 'budget.change_requested', entity: 'budget', entityId: ch.id, after: { requested_kobo: input.amount_kobo, current_kobo: existing?.amount_kobo ?? 0 }, meta: { fy, department: dept.name, category, via: 'set' } });
    return { ...ch, approval_request_id: req.id };
  }

  /** Anyone with the right asks for a change; the accountant approves it through the approvals engine. */
  async requestChange(input: { fy?: number; department_id: string; category: string; requested_kobo: number; reason: string }, user: AuthUser) {
    const scope = this.policy.scope(user, 'budgets', 'request');
    if (!scope) throw new ForbiddenException('Missing permission budgets.request');
    if (scope !== 'company' && input.department_id !== user.departmentId) throw new ForbiddenException('You can ask for changes to your own department\'s budget only');
    const { fy, dept, category, existing } = await this.cleanLine(input);
    if (existing && existing.amount_kobo === input.requested_kobo) throw new BadRequestException('That is the amount already budgeted');
    const open = await this.db.one(`SELECT id FROM budget_changes WHERE fy = $1 AND department_id = $2 AND category = $3 AND status IN ('pending', 'returned')`, [fy, dept.id, category]);
    if (open) throw new ConflictException('A change to this budget line is already waiting. Edit that one instead.');
    const ch = await this.db.one<any>(
      `INSERT INTO budget_changes (company_id, fy, department_id, category, current_kobo, requested_kobo, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, fy, dept.id, category, existing?.amount_kobo ?? 0, input.requested_kobo, input.reason.trim(), user.id]);
    const req = await this.submitChange(ch, dept, category, existing?.amount_kobo ?? 0, user, false);
    await this.audit.record({ action: 'budget.change_requested', entity: 'budget', entityId: ch.id, after: { requested_kobo: input.requested_kobo, current_kobo: existing?.amount_kobo ?? 0 }, meta: { fy, department: dept.name, category } });
    return { ...ch, approval_request_id: req.id };
  }

  /** A change that is waiting, or was returned, can be edited by whoever raised it (or an executive or Finance); the accountant then sees the new figure. */
  async editChange(id: string, input: { requested_kobo?: number; reason?: string }, user: AuthUser) {
    const ch = await this.db.one<any>(`SELECT c.*, d.name AS department_name FROM budget_changes c JOIN departments d ON d.id = c.department_id WHERE c.id = $1 FOR UPDATE`, [id]);
    if (!ch) throw new NotFoundException('Budget change not found');
    if (ch.requested_by !== user.id && !this.policy.can(user, 'budgets', 'set') && !this.policy.can(user, 'requisitions', 'pay')) throw new ForbiddenException('Only the person who raised this change, an executive or Finance can edit it');
    if (!['pending', 'returned'].includes(ch.status)) throw new ConflictException(`A change that is ${ch.status} cannot be edited. Raise a new change instead.`);
    const requested = input.requested_kobo ?? Number(ch.requested_kobo);
    const reason = input.reason?.trim() || ch.reason;
    await this.db.query(`UPDATE budget_changes SET requested_kobo = $2, reason = $3, status = 'pending', decision_note = NULL, decided_at = NULL WHERE id = $1`, [id, requested, reason]);
    const req = await this.submitChange({ ...ch, requested_kobo: requested }, { name: ch.department_name }, ch.category, Number(ch.current_kobo), { id: ch.requested_by }, true);
    await this.audit.record({ action: 'budget.change_edited', entity: 'budget', entityId: id, before: { requested_kobo: Number(ch.requested_kobo) }, after: { requested_kobo: requested }, meta: { by: user.id } });
    return { ...(await this.db.one(`SELECT * FROM budget_changes WHERE id = $1`, [id])), approval_request_id: req.id };
  }

  async changes(user: AuthUser, fyParam?: number) {
    const scope = this.policy.scope(user, 'budgets', 'view');
    if (!scope) throw new ForbiddenException('Missing permission budgets.view');
    const { fy: cur } = await this.currentFy();
    const p: any[] = [fyParam ?? cur]; let dept = '';
    if (scope !== 'company') { p.push(user.departmentId); dept = 'AND c.department_id = $2'; }
    const rows = await this.db.rows(
      `SELECT c.*, d.name AS department_name, u.full_name AS requested_by_name,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'budget_change' AND a.doc_id = c.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM budget_changes c JOIN departments d ON d.id = c.department_id JOIN users u ON u.id = c.requested_by
        WHERE c.fy = $1 ${dept} ORDER BY c.created_at DESC LIMIT 200`, p);
    return { data: rows };
  }

  /** How a new requisition sits against its department's budget line (a warning, never a block). */
  async checkRequisition(departmentId: string | null, category: string | null, amountKobo: number, date = today()) {
    if (!departmentId || !category) return null;
    const cfg = await companyConfig(this.db);
    const fy = fiscalYear(date, cfg.fy_start_month);
    const line = await this.db.one(`SELECT * FROM budgets WHERE fy = $1 AND department_id = $2 AND category = $3`, [fy, departmentId, category]);
    if (!line) return { has_budget: false, fy, category };
    const s = (await this.spend(fy)).find((x) => x.department_id === departmentId && x.category === category);
    const used = (s?.actual_kobo ?? 0) + (s?.committed_kobo ?? 0);
    return { has_budget: true, fy, category, budget_kobo: line.amount_kobo, used_kobo: used, remaining_kobo: line.amount_kobo - used, over_budget: used + amountKobo > line.amount_kobo };
  }

  /** After spend is posted: tell Finance, the executives and the department head when a line has just gone over. */
  async afterSpend(departmentId: string | null, category: string, amountKobo: number, date = today()) {
    if (!departmentId) return;
    const cfg = await companyConfig(this.db);
    const fy = fiscalYear(date, cfg.fy_start_month);
    const line = await this.db.one(`SELECT b.*, d.name AS department_name, d.head_user_id FROM budgets b JOIN departments d ON d.id = b.department_id WHERE b.fy = $1 AND b.department_id = $2 AND b.category = $3`, [fy, departmentId, category]);
    if (!line) return;
    const s = (await this.spend(fy)).find((x) => x.department_id === departmentId && x.category === category);
    const actual = s?.actual_kobo ?? 0;
    if (actual > line.amount_kobo && actual - amountKobo <= line.amount_kobo) {
      const n = { type: 'budget.over', title: `Over budget: ${line.department_name} / ${category}`, body: `Spent ${(actual / 100).toLocaleString('en-NG')} of ${(line.amount_kobo / 100).toLocaleString('en-NG')} for ${fyLabel(fy, cfg.fy_start_month)}.`, critical: true, link: { tab: 'budgets' } };
      await this.notifications.notifyRole('finance_officer', n);
      await this.notifications.notifyRole('company_executive', n);
      await this.notifications.notify([line.head_user_id], n);
    }
  }
}
