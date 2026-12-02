import { ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { LedgerService } from '../finance/ledger.service';
import { AssetsService } from './assets.service';
import { BankService } from './bank.service';
import { PayrollJournalService } from './payroll-journal.service';
import { AccountingSetupService } from './setup.service';
import { ExpensesService } from './expenses.service';
import { ReportsService } from './reports.service';
import { TreasuryService } from './treasury.service';

export const MANUAL_ITEMS: { key: string; label: string }[] = [
  { key: 'accruals', label: 'Accruals and prepayments reviewed' },
  { key: 'receivables', label: 'Receivables and collections reviewed' },
  { key: 'tax', label: 'VAT and WHT for the month computed and on the remittance list' },
  { key: 'pack', label: 'Management pack downloaded and approved' },
];

export interface ChecklistItem { key: string; label: string; kind: 'auto' | 'manual'; ok: boolean; open: number; detail: string; signed_by?: string | null; signed_by_name?: string | null; signed_at?: string | null; note?: string | null }

/** Month-end close (ACC-05): a checklist backed by real checks and recorded sign-offs, the lock, and the reopen requests that go to the executives. */
@Injectable()
export class CloseService implements OnModuleInit {
  constructor(
    private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService, private notifications: NotificationsService,
    private bank: BankService, private assets: AssetsService, private payroll: PayrollJournalService, private setup: AccountingSetupService,
    private treasury: TreasuryService, private expenses: ExpensesService, private reports: ReportsService,
  ) {}

  onModuleInit() {
    this.approvals.register('period_reopen', {
      onApproved: async (req) => {
        const r = await this.db.one(`SELECT * FROM period_reopen_requests WHERE id = $1 FOR UPDATE`, [req.doc_id]);
        if (!r || r.status !== 'pending') return;
        const p = await this.db.one(`SELECT status FROM accounting_periods WHERE id = $1`, [r.period_id]);
        if (p?.status === 'closed') await this.ledger.reopenPeriod(r.period_id, `Reopen request approved: ${r.reason}`);
        await this.db.query(`UPDATE period_reopen_requests SET status = 'approved', decided_at = now() WHERE id = $1`, [r.id]);
        await this.audit.record({ action: 'period.reopen_approved', entity: 'accounting_period', entityId: r.period_id, meta: { request_id: r.id, reason: r.reason, requested_by: r.requested_by } });
      },
      onRejected: async (req, comment) => { await this.db.query(`UPDATE period_reopen_requests SET status = 'rejected', decision_note = $2, decided_at = now() WHERE id = $1`, [req.doc_id, comment ?? null]); },
      onReturned: async (req, comment) => { await this.db.query(`UPDATE period_reopen_requests SET status = 'returned', decision_note = $2, decided_at = now() WHERE id = $1`, [req.doc_id, comment ?? null]); },
    });
  }

  private async period(id: string) {
    const p = await this.db.one(`SELECT * FROM accounting_periods WHERE id = $1`, [id]);
    if (!p) throw new NotFoundException('Period not found');
    return p;
  }

  /** Every period with its state, who closed it, how often it was reopened and any reopen request waiting. */
  async list() {
    const periods = await this.db.rows(
      `SELECT p.*, u.full_name AS closed_by_name FROM accounting_periods p LEFT JOIN users u ON u.id = p.closed_by ORDER BY p.start_date DESC`);
    const reopened = await this.db.rows(`SELECT entity_id, count(*)::int AS n FROM audit_log WHERE entity = 'accounting_period' AND action = 'period.reopened' GROUP BY entity_id`);
    const reqs = await this.db.rows(
      `SELECT r.*, u.full_name AS requested_by_name FROM period_reopen_requests r JOIN users u ON u.id = r.requested_by WHERE r.status = 'pending' ORDER BY r.created_at`);
    const signoffs = await this.db.rows(`SELECT period_id, count(*)::int AS n FROM period_signoffs GROUP BY period_id`);
    return periods.map((p: any) => ({
      ...p, month: p.start_date.slice(0, 7), reopen_count: reopened.find((r: any) => r.entity_id === p.id)?.n ?? 0,
      pending_request: p.status === 'closed' ? reqs.find((r: any) => r.period_id === p.id) ?? null : null, signoffs: signoffs.find((s: any) => s.period_id === p.id)?.n ?? 0, manual_items: MANUAL_ITEMS.length,
    }));
  }

  /** The checklist for a period: automatic checks computed from the books now, plus the manual items and who signed them. */
  async checklist(periodId: string): Promise<{ period: any; items: ChecklistItem[]; ready: boolean }> {
    const p = await this.period(periodId);
    const month = p.start_date.slice(0, 7);
    const one = async (sql: string, params: any[]) => (await this.db.one<{ n: number }>(sql, params))!.n;
    const pendingPayments = await one(`SELECT count(*)::int AS n FROM client_payments WHERE status = 'pending' AND created_at::date BETWEEN $1 AND $2`, [p.start_date, p.end_date]);
    const pendingJournals = await one(`SELECT count(*)::int AS n FROM manual_journals WHERE status = 'pending' AND entry_date BETWEEN $1 AND $2`, [p.start_date, p.end_date]);
    const pendingBills = await one(`SELECT count(*)::int AS n FROM bills WHERE status = 'pending' AND bill_date BETWEEN $1 AND $2`, [p.start_date, p.end_date]);
    const unmatched = await this.bank.unresolvedInPeriod(p.start_date, p.end_date);
    const deprDue = await this.assets.unposted(month);
    const payrollPending = await this.payroll.pendingFor(month);
    const tb = await this.ledger.trialBalance(p.end_date);
    const missing = (await this.treasury.missingProof(p.start_date, p.end_date)).data.length;
    const overdueAdvances = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM expense_requisitions r WHERE r.kind = 'cash_advance' AND r.status = 'paid' AND r.paid_at::date <= $1 AND (current_date - r.paid_at::date) > $2`, [p.end_date, (await this.expenses.rules()).advance_retire_days]))!.n;
    const uncosted = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM sales s JOIN plots pl ON pl.id = s.plot_id WHERE s.recognised_at::date BETWEEN $1 AND $2 AND s.status IN ('active','completed') AND pl.cost_kobo IS NULL`, [p.start_date, p.end_date]))!.n;
    const failedControls = (await this.reports.controlChecks(p.end_date)).filter((c) => !c.ok);
    const auto = (key: string, label: string, open: number, okText: string, openText: string): ChecklistItem => ({ key, label, kind: 'auto', ok: open === 0, open, detail: open === 0 ? okText : openText });
    const items: ChecklistItem[] = [
      auto('payments', 'All client payments for the month are confirmed or rejected', pendingPayments, 'None waiting', `${pendingPayments} waiting for confirmation`),
      auto('journals', 'No manual journals awaiting approval', pendingJournals, 'None waiting', `${pendingJournals} waiting for approval`),
      auto('bills', 'Supplier bills for the month are approved or rejected', pendingBills, 'None waiting', `${pendingBills} waiting for approval`),
      auto('bank', 'Bank statement lines for the month are reconciled', unmatched, 'All lines resolved', `${unmatched} statement line${unmatched === 1 ? '' : 's'} unmatched`),
      auto('depreciation', 'Depreciation posted', deprDue, 'Posted (or no assets)', `${deprDue} asset${deprDue === 1 ? '' : 's'} not yet depreciated`),
      auto('payroll', 'No payroll journal awaiting approval', payrollPending, 'None waiting', 'A payroll journal is waiting for approval'),
      auto('trial_balance', 'The trial balance is balanced', tb.balanced ? 0 : 1, 'Balanced', 'Debits and credits differ'),
      auto('missing_proof', 'The missing proof report is empty: every payment has its receipt, invoice or teller', missing, 'Nothing missing', `${missing} item${missing === 1 ? '' : 's'} still need proof`),
      auto('advances', 'Requisition advances are retired', overdueAdvances, 'None overdue', `${overdueAdvances} advance${overdueAdvances === 1 ? '' : 's'} not retired within the allowed days`),
      auto('plots_costed', 'Plot sales are costed (cost of plots sold posted)', uncosted, 'All sold plots are costed', `${uncosted} sold plot${uncosted === 1 ? '' : 's'} with no cost posted`),
      auto('controls', 'Control accounts agree with their lists (1100, 2010, 1200, fixed assets)', failedControls.length, 'All four agree', failedControls.map((c) => c.label).join('; ')),
    ];
    const signed = await this.db.rows(`SELECT s.*, u.full_name AS signed_by_name FROM period_signoffs s JOIN users u ON u.id = s.signed_by WHERE s.period_id = $1`, [periodId]);
    for (const m of MANUAL_ITEMS) {
      const s = signed.find((x: any) => x.item_key === m.key);
      items.push({ key: m.key, label: m.label, kind: 'manual', ok: !!s, open: s ? 0 : 1, detail: s ? `Signed off by ${s.signed_by_name}` : 'Not signed off', signed_by: s?.signed_by ?? null, signed_by_name: s?.signed_by_name ?? null, signed_at: s?.signed_at ?? null, note: s?.note ?? null });
    }
    const requests = await this.db.rows(`SELECT r.*, u.full_name AS requested_by_name FROM period_reopen_requests r JOIN users u ON u.id = r.requested_by WHERE r.period_id = $1 ORDER BY r.created_at DESC`, [periodId]);
    const reopenLog = await this.db.rows(`SELECT a.at, a.meta, u.full_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.entity = 'accounting_period' AND a.entity_id = $1 AND a.action = 'period.reopened' ORDER BY a.at DESC`, [periodId]);
    return { period: { ...p, month, closed_by_name: p.closed_by ? (await this.db.one(`SELECT full_name FROM users WHERE id = $1`, [p.closed_by]))?.full_name : null, reopen_requests: requests, reopen_log: reopenLog }, items, ready: items.every((i) => i.ok) };
  }

  async sign(periodId: string, key: string, signed: boolean, note: string | undefined, user: AuthUser) {
    const p = await this.period(periodId);
    if (p.status === 'closed') throw new ConflictException('This period is closed. Reopen it before changing sign-offs.');
    if (!MANUAL_ITEMS.some((m) => m.key === key)) throw new NotFoundException('That checklist item is signed off automatically');
    if (signed) {
      await this.db.query(
        `INSERT INTO period_signoffs (company_id, period_id, item_key, signed_by, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (period_id, item_key) DO UPDATE SET signed_by = EXCLUDED.signed_by, signed_at = now(), note = EXCLUDED.note`,
        [this.db.companyId, periodId, key, user.id, note ?? null]);
    } else {
      await this.db.query(`DELETE FROM period_signoffs WHERE period_id = $1 AND item_key = $2`, [periodId, key]);
    }
    await this.audit.record({ action: signed ? 'period.checklist_signed' : 'period.checklist_unsigned', entity: 'accounting_period', entityId: periodId, meta: { item: key, note } });
    return this.checklist(periodId);
  }

  /** Closes the period when every check passes and every manual item is signed. */
  async close(periodId: string, user: AuthUser) {
    const p = await this.period(periodId);
    if (p.status === 'closed') throw new ConflictException('Period is already closed');
    const c = await this.checklist(periodId);
    if (!c.ready) {
      throw new ConflictException({ statusCode: 409, message: `The month-end checklist has ${c.items.filter((i) => !i.ok).length} open item(s)`, checklist: c.items.map((i) => ({ item: i.label, key: i.key, kind: i.kind, open: i.open, detail: i.detail })) });
    }
    const res = await this.ledger.closePeriod(periodId, user.id);
    await this.audit.record({ action: 'period.checklist_completed', entity: 'accounting_period', entityId: periodId, meta: { items: c.items.map((i) => ({ key: i.key, ok: i.ok, signed_by: i.signed_by ?? null })) } });
    return res;
  }

  // ───────── Reopen requests ─────────

  async requestReopen(periodId: string, reason: string, user: AuthUser) {
    await this.setup.ensure();
    const p = await this.period(periodId);
    if (p.status !== 'closed') throw new ConflictException('Only a closed period needs a reopen request');
    const open = await this.db.one(`SELECT id FROM period_reopen_requests WHERE period_id = $1 AND status = 'pending'`, [periodId]);
    if (open) throw new ConflictException('A reopen request for this period is already waiting for a decision');
    const month = p.start_date.slice(0, 7);
    const r = await this.db.one(`INSERT INTO period_reopen_requests (company_id, period_id, reason, requested_by) VALUES ($1,$2,$3,$4) RETURNING *`, [this.db.companyId, periodId, reason, user.id]);
    const req = await this.approvals.submit({ docType: 'period_reopen', docId: r!.id, title: `Reopen ${month}`, amountKobo: 0, payload: { reason, period_id: periodId, month, requested_by_name: user.fullName } }, user);
    await this.db.query(`UPDATE period_reopen_requests SET approval_request_id = $2 WHERE id = $1`, [r!.id, req.id]);
    await this.notifications.notifyRole('group_executive', { type: 'period.reopen_requested', title: `Request to reopen ${month}`, body: reason, critical: true, link: { approval_id: req.id } });
    await this.audit.record({ action: 'period.reopen_requested', entity: 'accounting_period', entityId: periodId, meta: { request_id: r!.id, reason, month } });
    return { ...r, approval_request_id: req.id };
  }

  async listRequests(status?: string) {
    return this.db.rows(
      `SELECT r.*, p.start_date, to_char(p.start_date, 'YYYY-MM') AS month, u.full_name AS requested_by_name FROM period_reopen_requests r JOIN accounting_periods p ON p.id = r.period_id JOIN users u ON u.id = r.requested_by
        ${status ? 'WHERE r.status = $1' : ''} ORDER BY r.created_at DESC LIMIT 100`, status ? [status] : []);
  }
}
