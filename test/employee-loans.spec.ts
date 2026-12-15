import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', ADMIN = 'admin@triconna.demo', COO = 'coo@triconna.demo', FIN = 'finance1@triconna.demo', STAFF = 'staff@triconna.demo', SALES1 = 'sales1@triconna.demo', SALES2 = 'sales2@triconna.demo';
const naira = (n: number) => n * 100;
const nextMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };

describe('Staff loans: eligibility, approval steps, repayment schedule and payroll deductions', () => {
  let c: Ctx;
  const emp: Record<string, string> = {};
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  const reqOf = async (loanId: string) => (await c.db.system(`SELECT approval_request_id FROM staff_loans WHERE id = $1`, [loanId])).rows[0].approval_request_id as string;
  const apply = (who: string, amount: number, months: number, extra: object = {}) => c.post(who, '/hr/loans', { amount_kobo: naira(amount), months, reason: 'School fees for my children', ...extra });
  const walk = async (loanId: string) => {                                    // HR, Finance, Management approve
    const id = await reqOf(loanId);
    for (const who of [HR, FIN, COO]) expect((await c.post(who, `/approvals/${id}/approve`, {})).status).toBe(201);
  };
  const loan = async (who: string, id: string) => (await c.get(who, `/hr/loans/${id}`)).body;

  beforeAll(async () => {
    c = await boot();
    const all = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
    const users = (await c.get(ADMIN, '/admin/users')).body.data;
    for (const e of all) { const u = users.find((x: any) => x.id === e.user_id); if (u) emp[u.email] = e.id; }
    // salary for the people who borrow: ₦500,000 a month
    for (const who of [STAFF, SALES1, SALES2]) expect((await c.put(HR, `/hr/employees/${emp[who]}/sensitive`, { salary_kobo: naira(500_000), bank_name: 'Demo Bank', account_number: '0123456789' })).status).toBe(200);
  });
  afterAll(async () => { await c.app.close(); });

  it('shows the most an employee can borrow before they apply, from their salary and the company limits', async () => {
    const e = (await c.get(STAFF, '/hr/loans/eligibility')).body;
    // 3 x salary = 1,500,000; 50% of salary over 12 months = 3,000,000: the lower figure applies
    expect(e).toMatchObject({ eligible: true, max_kobo: naira(1_500_000), max_months: 12, max_monthly_kobo: naira(250_000), processing_days: 7 });
    expect(e.earliest_payout_date).toBeTruthy();
    expect((await c.get(ADMIN, '/hr/loans/eligibility')).status).toBeLessThan(500);
  });

  it('is available only to the statuses the benefit matrix allows, and is enforced, not just hidden', async () => {
    await c.post(HR, `/hr/employees/${emp[SALES2]}/status`, { status: 'probationary', reason: 'Back on probation for this test' });
    const e = (await c.get(SALES2, '/hr/loans/eligibility')).body;
    expect(e.eligible).toBe(false); expect(e.reason).toMatch(/probationary/i);
    expect((await apply(SALES2, 100_000, 5)).status).toBe(403);
    // an administrator can open loans to probationary staff
    expect((await c.put(ADMIN, '/hr/policy/benefits', { status: 'probationary', benefit: 'staff_loans', allowed: true })).status).toBe(200);
    expect((await c.get(SALES2, '/hr/loans/eligibility')).body.eligible).toBe(true);
    await c.put(ADMIN, '/hr/policy/benefits', { status: 'probationary', benefit: 'staff_loans', allowed: false });
    expect((await apply(SALES2, 100_000, 5)).status).toBe(403);
  });

  it('refuses requests above the limits, with the reason', async () => {
    const tooMuch = await apply(STAFF, 2_000_000, 12);
    expect(tooMuch.status).toBe(422); expect(tooMuch.body.message).toMatch(/most you can borrow/i);
    expect((await apply(STAFF, 600_000, 0)).status).toBe(400);
    const longer = await apply(STAFF, 600_000, 13);
    expect(longer.status).toBe(422); expect(longer.body.message).toMatch(/at most 12 months/i);
    const heavy = await apply(STAFF, 1_500_000, 5);                                              // 300,000 a month is 60% of salary
    expect(heavy.status).toBe(422); expect(heavy.body.message).toMatch(/Choose at least 6 months/);
    expect((await c.post(STAFF, '/hr/loans', { amount_kobo: naira(50_000), months: 3, reason: 'x' })).status).toBe(400);
  });

  let main: any;
  it('takes an application, numbers it, sends it to HR, and allows one open loan at a time', async () => {
    const r = await apply(STAFF, 600_000, 6, { supporting_info: 'Fee invoice attached' });
    expect(r.status).toBe(201);
    main = r.body;
    expect(main).toMatchObject({ status: 'in_review', stage_label: 'Under HR review', amount_kobo: naira(600_000), monthly_salary_kobo: naira(500_000), deduction_mode: 'fixed', monthly_repayment_kobo: naira(100_000), repayment_months: 6 });
    expect(main.loan_no).toMatch(/^LN-\d{4}-\d{4}$/);
    expect((await notes(HR, 'approval.requested')).some((n: any) => n.title.includes(main.loan_no))).toBe(true);
    const again = await apply(STAFF, 100_000, 5);
    expect(again.status).toBe(403); expect(again.body.message).toMatch(/already have an open loan/i);
    // who can see it
    expect((await c.get(SALES1, `/hr/loans/${main.id}`)).status).toBe(403);
    expect((await c.get(SALES1, '/hr/loans')).body.data.some((l: any) => l.id === main.id)).toBe(false);
    for (const who of [STAFF, HR, FIN, COO, ADMIN]) expect((await c.get(who, `/hr/loans/${main.id}`)).status).toBe(200);
    expect((await c.get(HR, '/hr/loans')).body.data.some((l: any) => l.id === main.id)).toBe(true);
  });

  it('lets HR set the repayment (a percentage of salary or a fixed amount) within Management\'s limits', async () => {
    expect((await c.put(STAFF, `/hr/loans/${main.id}/terms`, { mode: 'fixed', value: naira(50_000) })).status).toBe(403);
    expect((await c.put(HR, `/hr/loans/${main.id}/terms`, { mode: 'fixed', value: naira(300_000) })).status).toBe(422);           // above 50% of salary
    const slow = await c.put(HR, `/hr/loans/${main.id}/terms`, { mode: 'percent', value: 5 });                                      // 25,000 a month = 24 months
    expect(slow.status).toBe(422); expect(slow.body.message).toMatch(/longest allowed is 12 months/);
    const ok = await c.put(HR, `/hr/loans/${main.id}/terms`, { mode: 'percent', value: 10, first_deduction_month: nextMonth() });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ deduction_mode: 'percent', monthly_repayment_kobo: naira(50_000), repayment_months: 12, first_deduction_month: nextMonth() });
    expect((await c.put(HR, `/hr/loans/${main.id}/terms`, { mode: 'percent', value: 10, first_deduction_month: '2020-01' })).status).toBe(400);
    expect((await notes(STAFF, 'loan.terms_set')).length).toBe(1);
  });

  it('goes through HR, Finance and Management, then Finance confirms (HR is told), disburses, and the employee acknowledges', async () => {
    const id = await reqOf(main.id);
    expect((await c.post(STAFF, `/approvals/${id}/approve`, {})).status).toBe(403);               // the borrower cannot approve their own loan
    expect((await c.post(FIN, `/approvals/${id}/approve`, {})).status).toBe(403);                 // not Finance's step yet
    expect((await c.post(HR, `/approvals/${id}/approve`, {})).status).toBe(201);
    expect((await loan(HR, main.id)).stage_label).toBe('Escalated to Finance');
    expect((await c.post(FIN, `/approvals/${id}/approve`, {})).status).toBe(201);
    expect((await loan(HR, main.id)).stage_label).toBe('Pending Management approval');
    expect((await c.post(COO, `/approvals/${id}/approve`, {})).status).toBe(201);
    expect(await loan(HR, main.id)).toMatchObject({ status: 'approved', stage_label: expect.stringMatching(/Approved/) });
    expect((await notes(FIN, 'loan.approved')).length).toBe(1);
    // steps cannot be skipped or taken by the wrong person
    expect((await c.post(FIN, `/hr/loans/${main.id}/disburse`, { method: 'transfer' })).status).toBe(409);
    expect((await c.post(HR, `/hr/loans/${main.id}/confirm`, {})).status).toBe(403);
    expect((await c.post(STAFF, `/hr/loans/${main.id}/acknowledge`, {})).status).toBe(409);
    const conf = await c.post(FIN, `/hr/loans/${main.id}/confirm`, {});
    expect(conf.status).toBe(201); expect(conf.body.status).toBe('confirmed');
    expect((await notes(HR, 'loan.confirmed')).length).toBe(1);
    expect((await c.post(FIN, `/hr/loans/${main.id}/disburse`, { method: 'transfer', reference: 'TRF-001', disbursed_on: '2999-01-01' })).status).toBe(400);
    const dis = await c.post(FIN, `/hr/loans/${main.id}/disburse`, { method: 'transfer', reference: 'TRF-001' });
    expect(dis.body).toMatchObject({ status: 'disbursed', disbursement_reference: 'TRF-001', stage_label: expect.stringMatching(/acknowledge/) });
    expect((await notes(STAFF, 'loan.disbursed')).length).toBe(1);
    expect((await c.post(SALES1, `/hr/loans/${main.id}/acknowledge`, {})).status).toBe(403);
    const ack = await c.post(STAFF, `/hr/loans/${main.id}/acknowledge`, {});
    expect(ack.status).toBe(201);
    expect(ack.body).toMatchObject({ status: 'repaying', stage_label: 'Repayment in progress', outstanding_kobo: naira(600_000), repaid_kobo: 0 });
    expect(ack.body.installments).toHaveLength(12);
    expect(ack.body.installments[0]).toMatchObject({ seq: 1, due_month: nextMonth(), amount_kobo: naira(50_000) });
    expect(ack.body.installments.reduce((n: number, i: any) => n + Number(i.amount_kobo), 0)).toBe(naira(600_000));
    expect(ack.body.next_due).toMatchObject({ seq: 1, amount_kobo: naira(50_000) });
    const audit = (await c.get(COO, `/audit?entity=staff_loan&entity_id=${main.id}`)).body.data.map((a: any) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['loan.applied', 'loan.terms_set', 'loan.confirmed', 'loan.disbursed', 'loan.acknowledged']));
  });

  it('takes the instalment out of payroll, records it as repaid when the payroll is approved, and takes it back if the payroll is reopened', async () => {
    const month = nextMonth();
    const row = (out: any) => out.rows.find((r: any) => r.name && r.employee_no === out.rows.find((x: any) => x.deduction_items.some((d: string) => d.includes(main.loan_no)))?.employee_no);
    const live = (await c.get(HR, `/hr/payroll/inputs?month=${month}`)).body;
    const mine = row(live);
    expect(mine.deductions_kobo).toBe(naira(50_000));
    expect(mine.deduction_items).toContain(`Staff loan ${main.loan_no}`);
    expect((await c.post(HR, `/hr/payroll/${month}/submit`)).status).toBe(201);
    const id = (await c.get(FIN, '/approvals/inbox')).body.data.find((r: any) => r.doc_type === 'payroll_run').id;
    expect((await c.post(FIN, `/approvals/${id}/approve`, {})).status).toBe(201);
    expect((await loan(HR, main.id)).repaid_kobo).toBe(0);                                      // not repaid until the payroll is approved
    expect((await c.post(COO, `/approvals/${id}/approve`, {})).status).toBe(201);
    let l = await loan(HR, main.id);
    expect(l).toMatchObject({ repaid_kobo: naira(50_000), outstanding_kobo: naira(550_000) });
    expect(l.payments).toHaveLength(1);
    expect(l.payments[0]).toMatchObject({ method: 'payroll', payroll_month: month, amount_kobo: naira(50_000) });
    expect(l.installments[0].paid_kobo).toBe(naira(50_000));
    // the CSV for the payroll provider is unchanged in shape
    const csv = await c.get(HR, `/hr/payroll/inputs.csv?month=${month}`);
    expect(csv.text.split('\n')[0]).not.toContain('loan_items');
    expect(csv.text).toContain(`Staff loan ${main.loan_no}`);
    // reopen: repayment is taken back; approve again: recorded once
    expect((await c.post(HR, `/hr/payroll/${month}/reopen`, { reason: 'A correction was needed' })).status).toBe(201);
    l = await loan(HR, main.id);
    expect(l).toMatchObject({ repaid_kobo: 0, outstanding_kobo: naira(600_000) }); expect(l.payments).toHaveLength(0);
    expect((await c.post(HR, `/hr/payroll/${month}/submit`)).status).toBe(201);
    const id2 = (await c.get(FIN, '/approvals/inbox')).body.data.find((r: any) => r.doc_type === 'payroll_run').id;
    await c.post(FIN, `/approvals/${id2}/approve`, {}); await c.post(COO, `/approvals/${id2}/approve`, {});
    l = await loan(HR, main.id);
    expect(l.repaid_kobo).toBe(naira(50_000)); expect(l.payments).toHaveLength(1);
  });

  it('lets Finance record other repayments, refuses overpayment, flags overdue instalments once, and closes the loan when repaid', async () => {
    expect((await c.post(HR, `/hr/loans/${main.id}/payments`, { amount_kobo: naira(10_000), method: 'cash' })).status).toBe(403);
    expect((await c.post(STAFF, `/hr/loans/${main.id}/payments`, { amount_kobo: naira(10_000), method: 'cash' })).status).toBe(403);
    const p = await c.post(FIN, `/hr/loans/${main.id}/payments`, { amount_kobo: naira(75_000), method: 'cash', reference: 'RCPT-9' });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ repaid_kobo: naira(125_000), outstanding_kobo: naira(475_000) });
    expect(p.body.installments.slice(0, 3).map((i: any) => i.paid_kobo)).toEqual([naira(50_000), naira(50_000), naira(25_000)]);
    expect((await c.post(FIN, `/hr/loans/${main.id}/payments`, { amount_kobo: naira(9_999_999), method: 'cash' })).status).toBe(422);
    // overdue: an instalment still unpaid well after its date
    await c.db.system(`UPDATE staff_loan_installments SET due_date = current_date - 40 WHERE loan_id = $1 AND seq = 4`, [main.id]);
    await c.app.get(JobsService).tick();
    expect((await notes(FIN, 'loan.overdue')).filter((n: any) => n.title.includes(main.loan_no))).toHaveLength(1);
    expect((await notes(STAFF, 'loan.overdue')).length).toBe(1);
    await c.app.get(JobsService).tick();
    expect((await notes(FIN, 'loan.overdue')).filter((n: any) => n.title.includes(main.loan_no))).toHaveLength(1);
    expect(await loan(STAFF, main.id)).toMatchObject({ overdue_count: expect.any(Number) });
    expect((await loan(STAFF, main.id)).overdue_count).toBeGreaterThanOrEqual(1);
    // pay off the rest
    const done = await c.post(FIN, `/hr/loans/${main.id}/payments`, { amount_kobo: naira(475_000), method: 'transfer' });
    expect(done.body).toMatchObject({ status: 'repaid', stage_label: 'Fully repaid', outstanding_kobo: 0, overdue_count: 0 });
    expect((await notes(STAFF, 'loan.repaid')).length).toBe(1);
    expect((await c.post(FIN, `/hr/loans/${main.id}/payments`, { amount_kobo: 100, method: 'cash' })).status).toBe(409);
  });

  it('returns a loan to the employee to correct and resend, rejects it, and lets them cancel before payout', async () => {
    const a = (await apply(STAFF, 900_000, 9)).body;
    const id = await reqOf(a.id);
    expect((await c.post(HR, `/approvals/${id}/return`, {})).status).toBe(400);                  // a comment is required
    expect((await c.post(HR, `/approvals/${id}/return`, { comment: 'Please attach the fee invoice and reduce the amount' })).status).toBe(201);
    expect(await loan(STAFF, a.id)).toMatchObject({ status: 'returned', stage_label: 'Returned for changes', decision_note: expect.stringContaining('invoice') });
    expect((await notes(STAFF, 'loan.returned')).length).toBe(1);
    expect((await c.post(STAFF, `/hr/loans/${a.id}/resubmit`, { amount_kobo: naira(2_000_000) })).status).toBe(422);
    const re = await c.post(STAFF, `/hr/loans/${a.id}/resubmit`, { amount_kobo: naira(700_000), months: 7, supporting_info: 'Invoice attached' });
    expect(re.status).toBe(201);
    expect(re.body).toMatchObject({ status: 'in_review', amount_kobo: naira(700_000), repayment_months: 7, stage_label: 'Under HR review' });
    const id2 = await reqOf(a.id); expect(id2).not.toBe(id);
    expect((await c.post(HR, `/approvals/${id2}/reject`, { comment: 'Not approved this quarter' })).status).toBe(201);
    expect(await loan(STAFF, a.id)).toMatchObject({ status: 'rejected', stage_label: 'Rejected' });
    expect((await c.post(STAFF, `/hr/loans/${a.id}/cancel`, {})).status).toBe(409);
    // a rejected loan frees the employee to apply again, and a pending one can be withdrawn
    const b = (await apply(STAFF, 200_000, 4)).body;
    expect((await c.post(SALES1, `/hr/loans/${b.id}/cancel`, {})).status).toBe(403);
    expect((await c.post(STAFF, `/hr/loans/${b.id}/cancel`, {})).body.status).toBe('cancelled');
    expect((await c.get(HR, '/approvals/inbox')).body.data.some((r: any) => r.doc_id === b.id)).toBe(false);
    expect((await apply(STAFF, 200_000, 4)).status).toBe(201);
  });

  it('keeps the limits in the company settings, changeable only by an administrator, and they apply to the next application', async () => {
    const s = (await c.get(HR, '/hr/loans/settings')).body;
    expect(s).toMatchObject({ salary_multiple: 3, max_months: 12, max_deduction_pct: 50, processing_days: 7, one_at_a_time: true });
    expect((await c.put(HR, '/hr/loans/settings', { salary_multiple: 6 })).status).toBe(403);
    expect((await c.put(ADMIN, '/hr/loans/settings', { salary_multiple: 0 })).status).toBe(400);
    const r = await c.put(ADMIN, '/hr/loans/settings', { salary_multiple: 1, max_months: 6, processing_days: 10 });
    expect(r.body).toMatchObject({ salary_multiple: 1, max_months: 6, processing_days: 10 });
    expect((await c.get(SALES1, '/hr/loans/eligibility')).body).toMatchObject({ max_kobo: naira(500_000), max_months: 6, processing_days: 10 });
    expect((await c.get(COO, '/audit?action=hr.loan_settings_changed')).body.data.length).toBe(1);
    await c.put(ADMIN, '/hr/loans/settings', { salary_multiple: 3, max_months: 12, processing_days: 7 });
  });
});
