import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { periodBounds, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { NumberingService } from '../../platform/numbering.service';

export interface JournalLineInput { account_code: string; debit_kobo?: number; credit_kobo?: number; memo?: string; estate_id?: string | null; department_id?: string | null }

/** Double-entry general ledger. Append-only; corrections are reversing journals; closed periods reject postings. */
@Injectable()
export class LedgerService {
  constructor(private db: DbService, private audit: AuditService, private numbering: NumberingService) {}

  async ensurePeriod(date: string) {
    const co = await this.db.one<{ fy_start_month: number }>(`SELECT fy_start_month FROM companies WHERE id = $1`, [this.db.companyId]);
    const b = periodBounds(date, co!.fy_start_month);
    return this.db.one<{ id: string; status: string }>(
      `INSERT INTO accounting_periods (company_id, fy, month_index, start_date, end_date) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, start_date) DO UPDATE SET fy = EXCLUDED.fy RETURNING id, status`,
      [this.db.companyId, b.fy, b.monthIndex, b.start, b.end]);
  }

  private async accountIds(codes: string[]) {
    const rows = await this.db.rows<{ id: string; code: string }>(`SELECT id, code FROM accounts WHERE code = ANY($1::text[]) AND active`, [codes]);
    const map = new Map(rows.map((r) => [r.code, r.id]));
    for (const c of codes) if (!map.has(c)) throw new UnprocessableEntityException(`Account ${c} does not exist in this company's chart of accounts`);
    return map;
  }

  /** Posts a balanced journal. Idempotent on (source_type, source_id): re-posting returns the original. */
  async post(input: { date?: string; memo: string; sourceType: string; sourceId: string; lines: JournalLineInput[]; reversesId?: string; journalNo?: string }) {
    const existing = await this.db.one(`SELECT * FROM journals WHERE source_type = $1 AND source_id = $2`, [input.sourceType, input.sourceId]);
    if (existing) return { journal: existing, created: false };
    const date = input.date ?? today();
    if (input.lines.length < 2) throw new UnprocessableEntityException('A journal needs at least two lines');
    const debit = input.lines.reduce((s, l) => s + (l.debit_kobo ?? 0), 0);
    const credit = input.lines.reduce((s, l) => s + (l.credit_kobo ?? 0), 0);
    if (debit !== credit) throw new UnprocessableEntityException(`Journal does not balance: ${debit} debit vs ${credit} credit`);
    const period = await this.ensurePeriod(date);
    if (period!.status === 'closed') throw new ConflictException(`The accounting period containing ${date} is closed`);
    const ids = await this.accountIds([...new Set(input.lines.map((l) => l.account_code))]);
    const journalNo = input.journalNo ?? await this.numbering.next('journal', 'JV', { date });
    const j = await this.db.one(
      `INSERT INTO journals (company_id, journal_no, entry_date, period_id, memo, source_type, source_id, reverses_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, journalNo, date, period!.id, input.memo, input.sourceType, input.sourceId, input.reversesId ?? null, this.db.userId || null]);
    for (const l of input.lines) {
      await this.db.query(
        `INSERT INTO journal_lines (company_id, journal_id, account_id, debit_kobo, credit_kobo, memo, estate_id, department_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [this.db.companyId, j.id, ids.get(l.account_code), l.debit_kobo ?? 0, l.credit_kobo ?? 0, l.memo ?? null, l.estate_id ?? null, l.department_id ?? null]);
    }
    await this.audit.record({ action: 'journal.posted', entity: 'journal', entityId: j.id, after: { journal_no: journalNo, source: `${input.sourceType}:${input.sourceId}`, amount_kobo: debit } });
    return { journal: j, created: true };
  }

  /** Posts using the company's data-driven posting rule for an event type. */
  async postEvent(eventType: string, input: { date?: string; amountKobo: number; sourceType: string; sourceId: string; memo?: string; debitAccount?: string; creditAccount?: string }) {
    const rule = await this.db.one(`SELECT * FROM posting_rules WHERE event_type = $1`, [eventType]);
    if (!rule) throw new UnprocessableEntityException(`No posting rule for ${eventType}`);
    return this.post({
      date: input.date, sourceType: input.sourceType, sourceId: input.sourceId, memo: input.memo ?? rule.description ?? eventType,
      lines: [
        { account_code: input.debitAccount ?? rule.debit_account_code, debit_kobo: input.amountKobo },
        { account_code: input.creditAccount ?? rule.credit_account_code, credit_kobo: input.amountKobo },
      ],
    });
  }

  async reverse(journalId: string, reason: string, date?: string) {
    const j = await this.db.one(`SELECT * FROM journals WHERE id = $1`, [journalId]);
    if (!j) throw new NotFoundException('Journal not found');
    const lines = await this.db.rows(`SELECT l.*, a.code FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE journal_id = $1`, [journalId]);
    const res = await this.post({
      ...(date ? { date } : {}), memo: `Reversal of ${j.journal_no}: ${reason}`, sourceType: 'reversal', sourceId: journalId, reversesId: journalId,
      journalNo: `${j.journal_no}-R`,          // JV-2026-00118 is undone by JV-2026-00118-R, so the pair reads as one
      lines: lines.map((l: any) => ({ account_code: l.code, debit_kobo: l.credit_kobo, credit_kobo: l.debit_kobo, estate_id: l.estate_id, department_id: l.department_id })),
    });
    return res.journal;
  }

  async trialBalance(asOf = today()) {
    const rows = await this.db.rows(
      `SELECT a.code, a.name, a.type, coalesce(sum(x.debit_kobo),0)::bigint AS debit_kobo, coalesce(sum(x.credit_kobo),0)::bigint AS credit_kobo
         FROM accounts a LEFT JOIN (
           SELECT l.account_id, l.debit_kobo, l.credit_kobo FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE j.entry_date <= $1
         ) x ON x.account_id = a.id GROUP BY a.id ORDER BY a.code`, [asOf]);
    const totals = rows.reduce((t: any, r: any) => ({ debit_kobo: t.debit_kobo + r.debit_kobo, credit_kobo: t.credit_kobo + r.credit_kobo }), { debit_kobo: 0, credit_kobo: 0 });
    return { as_of: asOf, accounts: rows, totals, balanced: totals.debit_kobo === totals.credit_kobo };
  }

  async profitAndLoss(from: string, to: string) {
    const rows = await this.db.rows(
      `SELECT a.code, a.name, a.type, coalesce(sum(l.credit_kobo - l.debit_kobo),0)::bigint AS net_kobo
         FROM accounts a JOIN journal_lines l ON l.account_id = a.id JOIN journals j ON j.id = l.journal_id
        WHERE a.type IN ('income','expense') AND j.entry_date BETWEEN $1 AND $2 GROUP BY a.id ORDER BY a.code`, [from, to]);
    const income = rows.filter((r: any) => r.type === 'income').map((r: any) => ({ code: r.code, name: r.name, amount_kobo: r.net_kobo }));
    const expenses = rows.filter((r: any) => r.type === 'expense').map((r: any) => ({ code: r.code, name: r.name, amount_kobo: -r.net_kobo }));
    const totalIncome = income.reduce((s: number, r: any) => s + r.amount_kobo, 0);
    const totalExpenses = expenses.reduce((s: number, r: any) => s + r.amount_kobo, 0);
    return { from, to, income, expenses, total_income_kobo: totalIncome, total_expenses_kobo: totalExpenses, net_profit_kobo: totalIncome - totalExpenses };
  }

  async balanceSheet(asOf = today()) {
    const tb = await this.trialBalance(asOf);
    const bal = (types: string[], creditNormal: boolean) => tb.accounts.filter((a: any) => types.includes(a.type))
      .map((a: any) => ({ code: a.code, name: a.name, amount_kobo: creditNormal ? a.credit_kobo - a.debit_kobo : a.debit_kobo - a.credit_kobo }));
    const assets = bal(['asset'], false), liabilities = bal(['liability'], true), equity = bal(['equity'], true);
    const retained = tb.accounts.filter((a: any) => a.type === 'income').reduce((s: number, a: any) => s + a.credit_kobo - a.debit_kobo, 0)
      - tb.accounts.filter((a: any) => a.type === 'expense').reduce((s: number, a: any) => s + a.debit_kobo - a.credit_kobo, 0);
    const sum = (x: any[]) => x.reduce((s, r) => s + r.amount_kobo, 0);
    return { as_of: asOf, assets, liabilities, equity, current_year_earnings_kobo: retained,
      total_assets_kobo: sum(assets), total_liabilities_kobo: sum(liabilities), total_equity_kobo: sum(equity) + retained };
  }

  async closePeriod(periodId: string, actorId: string) {
    const p = await this.db.one(`SELECT * FROM accounting_periods WHERE id = $1 FOR UPDATE`, [periodId]);
    if (!p) throw new NotFoundException('Period not found');
    if (p.status === 'closed') throw new ConflictException('Period is already closed');
    const checklist = [
      { item: 'No pending manual journals', open: (await this.db.one(`SELECT count(*)::int AS n FROM manual_journals WHERE status = 'pending' AND entry_date BETWEEN $1 AND $2`, [p.start_date, p.end_date]))!.n },
      { item: 'No unconfirmed client payments received in the period', open: (await this.db.one(`SELECT count(*)::int AS n FROM client_payments WHERE status = 'pending' AND created_at::date BETWEEN $1 AND $2`, [p.start_date, p.end_date]))!.n },
      { item: 'Trial balance is balanced', open: (await this.trialBalance(p.end_date)).balanced ? 0 : 1 },
    ];
    const blockers = checklist.filter((c) => c.open > 0);
    if (blockers.length) throw new ConflictException({ statusCode: 409, message: 'Period close checklist has open items', checklist });
    await this.db.query(`UPDATE accounting_periods SET status = 'closed', closed_by = $2, closed_at = now() WHERE id = $1`, [periodId, actorId]);
    await this.audit.record({ action: 'period.closed', entity: 'accounting_period', entityId: periodId, meta: { start: p.start_date, end: p.end_date, checklist } });
    return { id: periodId, status: 'closed', checklist };
  }

  async reopenPeriod(periodId: string, reason: string) {
    const p = await this.db.one(`SELECT * FROM accounting_periods WHERE id = $1 FOR UPDATE`, [periodId]);
    if (!p) throw new NotFoundException('Period not found');
    if (p.status !== 'closed') throw new ConflictException('Period is not closed');
    await this.db.query(`UPDATE accounting_periods SET status = 'open', closed_by = NULL, closed_at = NULL WHERE id = $1`, [periodId]);
    await this.audit.record({ action: 'period.reopened', entity: 'accounting_period', entityId: periodId, meta: { reason, start: p.start_date, end: p.end_date } });
    return { id: periodId, status: 'open' };
  }
}
