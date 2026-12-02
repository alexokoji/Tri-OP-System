import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { NumberingService } from '../../platform/numbering.service';
import { LedgerService } from '../finance/ledger.service';
import { AccountingFoundationService } from './foundation.service';
import { AccountingSetupService } from './setup.service';

const LOAN = '2500', FINANCE_COST = '8100';
/** Where each liability's entries come from (specification 14). */
const SOURCES: Record<string, string> = { '2010': 'Bills (Payables)', '2020': 'Journals', '2030': 'Receipts before allocation (Receivables)', '2040': 'Sales (Receivables)', '2050': 'Expense claims', '2060': 'Payroll journal', '2100': 'Tax (VAT)', '2110': 'Tax (WHT)', '2120': 'Payroll journal (PAYE)', '2130': 'Payroll journal (pension)', '2140': 'Year-end tax journal', '2500': 'Loans' };

const kobo = (x: number) => Math.round(x);
/** A level monthly payment that clears the loan in `months`, and the schedule split into interest and principal. The last payment takes any rounding. */
export function buildLoanSchedule(principal: number, annualPct: number, months: number, start: string) {
  const r = annualPct / 100 / 12;
  const payment = r === 0 ? kobo(principal / months) : kobo(principal * r / (1 - Math.pow(1 + r, -months)));
  const rows: { seq: number; due_date: string; principal_kobo: number; interest_kobo: number }[] = []; let bal = principal;
  const d0 = new Date(start + 'T00:00:00Z');
  for (let i = 1; i <= months; i++) {
    const interest = kobo(bal * r); const princ = i === months ? bal : Math.min(bal, payment - interest);
    const due = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + i, Math.min(d0.getUTCDate(), 28))).toISOString().slice(0, 10);
    rows.push({ seq: i, due_date: due, principal_kobo: princ, interest_kobo: interest }); bal -= princ;
  }
  return { payment_kobo: payment, rows };
}

/** Liabilities and loans (specification section 14), and the tax codes table (section 17). */
@Injectable()
export class LiabilitiesService implements OnModuleInit {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService, private numbering: NumberingService, private foundation: AccountingFoundationService, private approvals: ApprovalsService, private setup: AccountingSetupService) {}

  onModuleInit() {
    this.approvals.register('loan_repayment', {
      onApproved: async (req) => { await this.postRepayment(req.doc_id); },
      onRejected: async (req) => { await this.db.query(`UPDATE loan_installments SET repay_status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE loan_installments SET repay_status = 'returned' WHERE id = $1`, [req.doc_id]); },
    });
  }

  /** Everything the company owes on a date, current (due within twelve months) and non-current. */
  async page(asAt = today()) {
    const rows = (await this.foundation.balances(asAt)).filter((r) => r.type === 'liability');
    const loanCur = await this.foundation.loanCurrentPortion(asAt);
    const list: any[] = [];
    for (const r of rows) {
      const bal = AccountingFoundationService.shown(r);
      if (r.code >= '2500' && loanCur > 0) { const cur = Math.min(bal, loanCur); list.push({ code: r.code, name: r.name + ' (due within 12 months)', source: SOURCES[r.code] ?? 'Loans', balance_kobo: cur, current: true }, { code: r.code, name: r.name + ' (after 12 months)', source: SOURCES[r.code] ?? 'Loans', balance_kobo: bal - cur, current: false }); continue; }
      list.push({ code: r.code, name: r.name, source: SOURCES[r.code] ?? 'Journals', balance_kobo: bal, current: r.code < '2500' });
    }
    for (let i = list.length - 1; i >= 0; i--) if (list[i].balance_kobo === 0) list.splice(i, 1);
    const cur = list.filter((r) => r.current), non = list.filter((r) => !r.current);
    const sum = (a: any[]) => a.reduce((s, r) => s + r.balance_kobo, 0);
    return { as_at: asAt, current: cur, non_current: non, total_current_kobo: sum(cur), total_non_current_kobo: sum(non), total_kobo: sum(list) };
  }

  // ───────── loans (14.1) ─────────

  async createLoan(input: { lender: string; principal_kobo: number; start_date: string; annual_rate_pct: number; months: number; funding?: 'bank' | 'opening' | 'none'; funded_to_code?: string; note?: string }, userId: string) {
    const funding = input.funding ?? 'none';
    if (funding === 'bank') {
      const a = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [input.funded_to_code]);
      if (!a || a.sub_type !== 'bank') throw new UnprocessableEntityException('Choose the bank the loan was paid into');
    }
    const sch = buildLoanSchedule(input.principal_kobo, input.annual_rate_pct, input.months, input.start_date);
    const no = await this.numbering.next('loan', 'LN', { date: input.start_date });
    const loan = await this.db.one<any>(`INSERT INTO loans (company_id, loan_no, lender, principal_kobo, start_date, annual_rate_pct, months, monthly_payment_kobo, account_code, funding, funded_to_code, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [this.db.companyId, no, input.lender, input.principal_kobo, input.start_date, input.annual_rate_pct, input.months, sch.payment_kobo, LOAN, funding, input.funded_to_code ?? null, input.note ?? null, userId]);
    for (const r of sch.rows) await this.db.query(`INSERT INTO loan_installments (company_id, loan_id, seq, due_date, principal_kobo, interest_kobo) VALUES ($1,$2,$3,$4,$5,$6)`, [this.db.companyId, loan.id, r.seq, r.due_date, r.principal_kobo, r.interest_kobo]);
    if (funding === 'bank') {
      await this.ledger.post({ date: input.start_date, memo: `Loan ${no} from ${input.lender}`, sourceType: 'loan_drawdown', sourceId: loan.id, lines: [{ account_code: input.funded_to_code!, debit_kobo: input.principal_kobo, memo: no }, { account_code: LOAN, credit_kobo: input.principal_kobo, memo: input.lender }] });
    }
    await this.audit.record({ action: 'loan.created', entity: 'loan', entityId: loan.id, after: { loan_no: no, lender: input.lender, principal_kobo: input.principal_kobo, funding, monthly_payment_kobo: sch.payment_kobo }, meta: { by: userId } });
    return this.loan(loan.id);
  }

  async loans() {
    const rows = await this.db.rows<any>(
      `SELECT l.*, (SELECT coalesce(sum(i.principal_kobo),0)::bigint FROM loan_installments i WHERE i.loan_id = l.id AND i.paid_on IS NULL) AS outstanding_kobo,
              (SELECT min(i.due_date)::text FROM loan_installments i WHERE i.loan_id = l.id AND i.paid_on IS NULL) AS next_due,
              (SELECT count(*)::int FROM loan_installments i WHERE i.loan_id = l.id AND i.paid_on IS NOT NULL) AS paid_count
         FROM loans l ORDER BY l.start_date DESC`);
    return rows.map((r) => ({ ...r, principal_kobo: Number(r.principal_kobo), monthly_payment_kobo: Number(r.monthly_payment_kobo), outstanding_kobo: Number(r.outstanding_kobo), annual_rate_pct: Number(r.annual_rate_pct) }));
  }

  async loan(id: string) {
    const l = (await this.loans()).find((x) => x.id === id);
    if (!l) throw new NotFoundException('Loan not found');
    const schedule = await this.db.rows<any>(`SELECT id, seq, due_date::text AS due_date, principal_kobo, interest_kobo, paid_on::text AS paid_on, paid_from_code, repay_status FROM loan_installments WHERE loan_id = $1 ORDER BY seq`, [id]);
    return { ...l, schedule: schedule.map((s) => ({ ...s, principal_kobo: Number(s.principal_kobo), interest_kobo: Number(s.interest_kobo), total_kobo: Number(s.principal_kobo) + Number(s.interest_kobo) })) };
  }

  /** Asks for the next instalment to be paid. Nothing is posted until a second person approves it (the money leaves a bank). */
  async repay(id: string, input: { paid_from_code: string; paid_on?: string }, user: { id: string }) {
    await this.setup.ensure();
    const l = await this.db.one<any>(`SELECT * FROM loans WHERE id = $1 FOR UPDATE`, [id]);
    if (!l) throw new NotFoundException('Loan not found');
    const a = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [input.paid_from_code]);
    if (!a || a.sub_type !== 'bank') throw new UnprocessableEntityException('Choose the bank the repayment is paid from');
    const next = await this.db.one<any>(`SELECT * FROM loan_installments WHERE loan_id = $1 AND paid_on IS NULL ORDER BY seq LIMIT 1 FOR UPDATE`, [id]);
    if (!next) throw new ConflictException('This loan is fully repaid');
    if (next.repay_status === 'pending') throw new ConflictException('This instalment is already waiting for approval');
    const date = input.paid_on ?? today();
    if (date > today()) throw new UnprocessableEntityException('The date is in the future');
    const total = Number(next.principal_kobo) + Number(next.interest_kobo);
    await this.db.query(`UPDATE loan_installments SET repay_status = 'pending', repay_date = $2, repay_from_code = $3, repay_by = $4 WHERE id = $1`, [next.id, date, input.paid_from_code, user.id]);
    const req = await this.approvals.submit({ docType: 'loan_repayment', docId: next.id, title: `${l.loan_no}: instalment ${next.seq} of ${l.months} to ${l.lender}, ₦${Math.round(total / 100).toLocaleString('en-NG')}`, amountKobo: total }, user);
    await this.db.query(`UPDATE loan_installments SET repay_request_id = $2 WHERE id = $1`, [next.id, req.id]);
    await this.audit.record({ action: 'loan.repayment_requested', entity: 'loan', entityId: id, meta: { seq: next.seq, total_kobo: total, from: input.paid_from_code } });
    return { ...(await this.loan(id)), approval_request_id: req.id };
  }

  /** Posts an approved instalment: principal reduces the loan, interest is a finance cost, the whole payment leaves the chosen bank. */
  private async postRepayment(installmentId: string) {
    const next = await this.db.one<any>(`SELECT * FROM loan_installments WHERE id = $1 FOR UPDATE`, [installmentId]);
    if (!next || next.paid_on) return;
    const l = await this.db.one<any>(`SELECT * FROM loans WHERE id = $1 FOR UPDATE`, [next.loan_id]);
    const date = String(next.repay_date ?? today()).slice(0, 10), bank = next.repay_from_code;
    const princ = Number(next.principal_kobo), interest = Number(next.interest_kobo);
    const lines: any[] = [{ account_code: LOAN, debit_kobo: princ, memo: `${l.loan_no} instalment ${next.seq}: principal` }];
    if (interest) lines.push({ account_code: FINANCE_COST, debit_kobo: interest, memo: `${l.loan_no} instalment ${next.seq}: interest` });
    lines.push({ account_code: bank, credit_kobo: princ + interest, memo: `${l.loan_no} instalment ${next.seq}` });
    await this.ledger.post({ date, memo: `Loan repayment ${l.loan_no} (${next.seq} of ${l.months})`, sourceType: 'loan_repayment', sourceId: next.id, lines });
    await this.db.query(`UPDATE loan_installments SET paid_on = $2, paid_from_code = $3, repay_status = NULL WHERE id = $1`, [next.id, date, bank]);
    const left = await this.db.one<any>(`SELECT count(*)::int AS n FROM loan_installments WHERE loan_id = $1 AND paid_on IS NULL`, [next.loan_id]);
    if (!left.n) await this.db.query(`UPDATE loans SET status = 'closed' WHERE id = $1`, [next.loan_id]);
    await this.audit.record({ action: 'loan.repaid', entity: 'loan', entityId: next.loan_id, meta: { seq: next.seq, principal_kobo: princ, interest_kobo: interest, from: bank } });
  }

  // ───────── tax codes (17) ─────────

  async taxCodes() {
    return (await this.db.rows<any>(`SELECT id, name, kind, rate_pct, account_code, start_date::text AS start_date, end_date::text AS end_date FROM tax_codes ORDER BY kind, name, start_date DESC`)).map((r) => ({ ...r, rate_pct: Number(r.rate_pct) }));
  }

  /** A new rate for a tax: the earlier code ends the day before. The current VAT and WHT rates are also kept in the company settings the invoices read. */
  async setTaxRate(input: { name: string; kind: 'vat' | 'wht' | 'other'; rate_pct: number; account_code: string; start_date: string }, userId: string) {
    const acc = await this.db.one<any>(`SELECT type FROM accounts WHERE code = $1 AND active`, [input.account_code]);
    if (!acc) throw new UnprocessableEntityException(`Account ${input.account_code} does not exist`);
    const prev = await this.db.one<any>(`SELECT id, start_date::text AS start_date FROM tax_codes WHERE name = $1 AND end_date IS NULL ORDER BY start_date DESC LIMIT 1`, [input.name]);
    if (prev && prev.start_date >= input.start_date) throw new ConflictException(`A rate for ${input.name} already starts on or after ${prev.start_date}. Choose a later start date.`);
    if (prev) await this.db.query(`UPDATE tax_codes SET end_date = ($2::date - 1) WHERE id = $1`, [prev.id, input.start_date]);
    const row = await this.db.one<any>(`INSERT INTO tax_codes (company_id, name, kind, rate_pct, account_code, start_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [this.db.companyId, input.name, input.kind, input.rate_pct, input.account_code, input.start_date, userId]);
    if (input.start_date <= today()) {
      if (input.name === 'VAT Standard') await this.db.query(`UPDATE companies SET settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{vat_rate}', to_jsonb($2::numeric)) WHERE id = $1`, [this.db.companyId, input.rate_pct]);
      if (input.name === 'WHT Standard') await this.db.query(`UPDATE companies SET settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{wht_rate}', to_jsonb($2::numeric)) WHERE id = $1`, [this.db.companyId, input.rate_pct]);
    }
    await this.audit.record({ action: 'tax_code.rate_set', entity: 'tax_code', entityId: row.id, after: { name: input.name, rate_pct: input.rate_pct, start_date: input.start_date }, meta: { by: userId } });
    return { ...row, rate_pct: Number(row.rate_pct) };
  }
}
