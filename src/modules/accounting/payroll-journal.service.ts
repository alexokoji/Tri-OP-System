import { ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NumberingService } from '../../platform/numbering.service';
import { LedgerService } from '../finance/ledger.service';
import { PayrollService } from '../hr/payroll.service';
import { ACC, AccountingSetupService } from './setup.service';

const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * The payroll journal (ACC-07). Tri-OP does not process payroll: HR exports the inputs (HR-07), the payroll provider returns the totals,
 * and the totals are posted here as one journal once the approval chain has signed. Salaries are the expense; deductions the provider
 * withheld (PAYE, pension, other) are owed onwards; the net is paid from the bank.
 */
@Injectable()
export class PayrollJournalService implements OnModuleInit {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService, private numbering: NumberingService, private payroll: PayrollService, private setup: AccountingSetupService) {}

  onModuleInit() {
    this.approvals.register('payroll_journal', {
      onApproved: async (req) => { await this.post(req.doc_id); },
      onRejected: async (req) => { await this.db.query(`UPDATE payroll_journals SET status = 'rejected' WHERE id = $1 AND status = 'pending'`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE payroll_journals SET status = 'returned' WHERE id = $1 AND status = 'pending'`, [req.doc_id]); },
    });
  }

  /** Totals from HR's payroll export for a month: no individual pay is returned. The gross is base pay for days worked plus allowances. */
  async exportSummary(month: string, user: Pick<AuthUser, 'email'>) {
    const exp = await this.payroll.inputs(month);
    let base = 0, prorated = 0, allowances = 0, deductions = 0, withSalary = 0;
    for (const r of exp.rows as any[]) {
      allowances += r.allowances_kobo ?? 0; deductions += r.deductions_kobo ?? 0;
      if (r.base_salary_kobo != null) {
        withSalary++; base += r.base_salary_kobo;
        const worked = r.working_days > 0 ? Math.max(0, r.working_days - (r.unpaid_leave_days ?? 0)) / r.working_days : 1;
        prorated += Math.round(r.base_salary_kobo * worked);
      }
    }
    return {
      month, headcount: exp.employees, with_salary: withSalary, missing_salary: exp.employees - withSalary,
      base_pay_kobo: base, base_pay_after_unpaid_leave_kobo: prorated, allowances_kobo: allowances, hr_deductions_kobo: deductions,
      suggested_gross_kobo: prorated + allowances, suggested_other_deductions_kobo: deductions,
    };
  }

  async create(input: { month: string; gross_kobo: number; paye_kobo: number; pension_kobo: number; employer_pension_kobo?: number; other_deductions_kobo: number; bank_account_id: string; entry_date?: string; note?: string }, user: AuthUser) {
    await this.setup.ensure();
    if (input.month > today().slice(0, 7)) throw new UnprocessableEntityException('Payroll cannot be posted for a month that has not started');
    const deductions = input.paye_kobo + input.pension_kobo + input.other_deductions_kobo;
    if (deductions > input.gross_kobo) throw new UnprocessableEntityException('Deductions cannot be more than gross pay');
    const bank = await this.db.one(`SELECT id FROM bank_accounts WHERE id = $1 AND active`, [input.bank_account_id]);
    if (!bank) throw new NotFoundException('Bank account not found');
    const dup = await this.db.one(`SELECT payroll_no, status FROM payroll_journals WHERE month = $1 AND status IN ('pending','posted')`, [input.month]);
    if (dup) throw new ConflictException(`Payroll for ${input.month} is already ${dup.status === 'posted' ? 'posted' : 'waiting for approval'} (${dup.payroll_no})`);
    const end = monthEnd(input.month);
    const date = input.entry_date ?? (end > today() ? today() : end);
    let snapshot: any = {};
    try { snapshot = await this.exportSummary(input.month, user); } catch { snapshot = {}; }
    const no = await this.numbering.next('payroll_journal', 'PRJ', { date });
    const net = input.gross_kobo - deductions;
    const row = await this.db.one(
      `INSERT INTO payroll_journals (company_id, payroll_no, month, entry_date, gross_kobo, paye_kobo, pension_kobo, employer_pension_kobo, other_deductions_kobo, net_kobo, bank_account_id, note, export_snapshot, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [this.db.companyId, no, input.month, date, input.gross_kobo, input.paye_kobo, input.pension_kobo, input.employer_pension_kobo ?? 0, input.other_deductions_kobo, net, input.bank_account_id, input.note ?? null, JSON.stringify(snapshot), user.id]);
    const req = await this.approvals.submit({ docType: 'payroll_journal', docId: row!.id, title: `Payroll ${input.month} (${no})`, amountKobo: input.gross_kobo, payload: { month: input.month, net_kobo: net } }, user);
    await this.audit.record({ action: 'payroll_journal.created', entity: 'payroll_journal', entityId: row!.id, after: { payroll_no: no, month: input.month, gross_kobo: input.gross_kobo, net_kobo: net } });
    return { ...row, approval_request_id: req.id };
  }

  /** Posts an approved payroll journal. Called by the approvals engine. */
  private async post(id: string) {
    const p = await this.db.one(`SELECT * FROM payroll_journals WHERE id = $1 FOR UPDATE`, [id]);
    if (!p || p.status !== 'pending') return;
    // Salaries are the expense, and so is the employer's pension. What is owed onwards: net pay to staff, PAYE (and other deductions) to the tax authority, pension to the fund.
    const employer = Number(p.employer_pension_kobo);
    const lines: any[] = [{ account_code: ACC.SALARIES, debit_kobo: p.gross_kobo, memo: `Payroll ${p.month}` }];
    if (employer) lines.push({ account_code: '6020', debit_kobo: employer, memo: `Employer pension ${p.month}` });
    if (p.net_kobo) lines.push({ account_code: '2060', credit_kobo: p.net_kobo, memo: 'Net pay owed to staff' });
    if (p.paye_kobo + p.other_deductions_kobo) lines.push({ account_code: ACC.PAYROLL_DEDUCTIONS, credit_kobo: p.paye_kobo + p.other_deductions_kobo, memo: `PAYE ${p.paye_kobo} · other ${p.other_deductions_kobo}` });
    if (p.pension_kobo + employer) lines.push({ account_code: '2130', credit_kobo: p.pension_kobo + employer, memo: `Pension: employee ${p.pension_kobo} · employer ${employer}` });
    const { journal } = await this.ledger.post({ date: p.entry_date, memo: `Payroll ${p.month} (${p.payroll_no})`, sourceType: 'payroll_journal', sourceId: id, lines });
    await this.db.query(`UPDATE payroll_journals SET status = 'posted', journal_id = $2 WHERE id = $1`, [id, journal.id]);
    await this.audit.record({ action: 'payroll_journal.posted', entity: 'payroll_journal', entityId: id, meta: { journal_no: journal.journal_no, gross_kobo: p.gross_kobo } });
  }

  /** Pays the net salaries: clears 2060 against the bank the run was raised for (or another bank account chosen now). */
  async pay(id: string, input: { paid_from_code?: string }, user: AuthUser) {
    const p = await this.db.one<any>(`SELECT * FROM payroll_journals WHERE id = $1 FOR UPDATE`, [id]);
    if (!p) throw new NotFoundException('Payroll journal not found');
    if (p.status !== 'posted') throw new ConflictException(p.status === 'paid' ? 'These salaries are already paid' : `Only a posted payroll can be paid (this one is ${p.status})`);
    let code = input.paid_from_code;
    if (!code) code = (await this.db.one<any>(`SELECT ledger_account_code FROM bank_accounts WHERE id = $1`, [p.bank_account_id]))?.ledger_account_code;
    const a = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [code]);
    if (!a || a.sub_type !== 'bank') throw new UnprocessableEntityException('Choose the bank account the salaries are paid from');
    if (Number(p.net_kobo) > 0) {
      await this.ledger.post({ memo: `Salaries paid: ${p.month} (${p.payroll_no})`, sourceType: 'payroll_payment', sourceId: id, lines: [{ account_code: '2060', debit_kobo: Number(p.net_kobo), memo: p.payroll_no }, { account_code: code!, credit_kobo: Number(p.net_kobo), memo: p.payroll_no }] });
    }
    await this.db.query(`UPDATE payroll_journals SET status = 'paid', paid_at = now(), paid_by = $2, paid_from_code = $3 WHERE id = $1`, [id, user.id, code]);
    await this.audit.record({ action: 'payroll_journal.paid', entity: 'payroll_journal', entityId: id, meta: { net_kobo: Number(p.net_kobo), from: code, by: user.id } });
    return this.get(id);
  }

  async list(q: { status?: string } = {}) {
    return this.db.rows(
      `SELECT p.*, j.journal_no, u.full_name AS created_by_name, b.name AS bank_account_name,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'payroll_journal' AND a.doc_id = p.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM payroll_journals p LEFT JOIN journals j ON j.id = p.journal_id LEFT JOIN users u ON u.id = p.created_by LEFT JOIN bank_accounts b ON b.id = p.bank_account_id
        ${q.status ? 'WHERE p.status = $1' : ''} ORDER BY p.month DESC, p.created_at DESC`, q.status ? [q.status] : []);
  }

  async get(id: string) {
    const p = (await this.list()).find((x: any) => x.id === id);
    if (!p) throw new NotFoundException('Payroll journal not found');
    return p;
  }

  /** Whether a payroll journal for the month is waiting for approval (period close check). */
  async pendingFor(month: string): Promise<number> {
    return (await this.db.one(`SELECT count(*)::int AS n FROM payroll_journals WHERE month = $1 AND status = 'pending'`, [month]))!.n;
  }
}
