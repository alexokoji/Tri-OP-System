import { boot, Ctx, simpleRequisitionChain } from './helpers';

/** The finer points of the accounting specification: account details, reversal numbers, attachments on every document, payment vouchers. */
const N = (n: number) => n * 100;
const SALES = 'sales1@triconna.demo', MGR = 'sales.manager@triconna.demo', FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', COO = 'coo@triconna.demo', STAFF = 'staff@triconna.demo';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const day = (d = 0) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

describe('Accounting specification details', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const approveAll = async (reqId: string, firstBy = FIN2) => { let a = await c.post(firstBy, `/approvals/${reqId}/approve`, {}); let g = 0; while (a.status === 201 && a.body.status === 'pending' && g++ < 5) a = await c.post(COO, `/approvals/${reqId}/approve`, {}); return a; };
  const upload = async (who = FIN1) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', Buffer.concat([PDF, Buffer.from(String(Math.random()))]), 'proof.pdf')).body.ref as string;
  const getPdf = async (who: string, path: string) => c.http.get(path).set('authorization', `Bearer ${await c.as(who)}`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); });

  it('sends a requisition through the specification\'s bands: Head of Department and Accountant, then Head of Operations above ₦200,000, or the MD above ₦1,000,000', async () => {
    const steps = async (amount: number) => { const r = (await c.post(SALES, '/requisitions', { title: 'Band check', amount_kobo: amount, items: [{ description: 'x', quantity: 1, unit_cost_kobo: amount }] })).body; return (await c.get(FIN1, `/approvals/${r.approval_request_id}`)).body.steps.map((x: any) => x.name); };
    expect(await steps(N(150_000))).toEqual(['Head of Department', 'Accountant']);
    expect(await steps(N(200_000))).toEqual(['Head of Department', 'Accountant']);                       // "up to ₦200,000" includes ₦200,000
    expect(await steps(N(200_001))).toEqual(['Head of Department', 'Accountant', 'Head of Operations']);
    expect(await steps(N(1_000_000))).toEqual(['Head of Department', 'Accountant', 'Head of Operations']);
    expect(await steps(N(1_000_001))).toEqual(['Head of Department', 'Accountant', 'Managing Director']);
  });

  it('an account keeps a default tax, a parent and a status, and an inactive account cannot be chosen for new entries', async () => {
    const taxes = (await c.get(FIN1, '/accounting/tax-codes')).body.data; expect(taxes.length).toBeGreaterThan(0);
    const a = await c.post(FIN1, '/accounting/accounts', { code: '6350', name: 'Security services', type: 'expense', parent_code: '6200', default_tax_code_id: taxes[0].id, description: 'Guards and monitoring' });
    expect(a.status).toBe(201); expect(a.body).toMatchObject({ default_tax_code_id: taxes[0].id });
    const chart = (await c.get(FIN1, '/accounting/chart')).body.data.find((x: any) => x.code === '6350');
    expect(chart).toMatchObject({ parent_code: '6200', default_tax_code_id: taxes[0].id, active: true, description: 'Guards and monitoring' });
    expect((await c.post(FIN1, '/accounting/accounts', { code: '6351', name: 'Bad tax', type: 'expense', default_tax_code_id: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    expect((await c.patch(FIN1, '/accounting/accounts/6350', { name: 'Security and monitoring', default_tax_code_id: null })).body).toMatchObject({ name: 'Security and monitoring', default_tax_code_id: null });
    expect((await c.patch(FIN1, '/accounting/accounts/6350', { active: false })).body.active).toBe(false);
    const j = await c.post(FIN1, '/accounting/manual-journals', { entry_date: day(), memo: 'Inactive account', lines: [{ account_code: '6350', debit_kobo: N(10) }, { account_code: '1012', credit_kobo: N(10) }] });
    expect(j.status).toBe(422); expect(JSON.stringify(j.body)).toMatch(/6350/);
    expect((await c.get(FIN1, '/accounting/accounts/6350/ledger')).body.account).toMatchObject({ active: false });
  });

  it('a reversal carries its original number with -R, and shows as one pair', async () => {
    const j = await c.post(FIN1, '/accounting/manual-journals', { entry_date: day(), memo: 'Accrual to undo', lines: [{ account_code: '6210', debit_kobo: N(350_000) }, { account_code: '2020', credit_kobo: N(350_000) }] });
    expect(j.status).toBe(201); expect((await approveAll(j.body.approval_request_id)).status).toBe(201);
    const mj = (await c.get(FIN1, '/accounting/manual-journals')).body.data.find((m: any) => m.id === j.body.id);
    const rev = await c.post(FIN1, `/accounting/journals/${mj.journal_id}/reverse`, { reason: 'The real bill arrived' });
    expect(rev.status).toBe(201); expect(rev.body.journal_no).toMatch(/^JV-\d{4}-\d{5}-R$/);
    const original = (await c.get(FIN1, '/accounting/journals?limit=500')).body.data.find((x: any) => x.id === mj.journal_id);
    expect(rev.body.journal_no).toBe(`${original.journal_no}-R`);
  });

  it('files can be attached to a journal, a bill, an invoice, a receipt and an asset, with a label, and never removed', async () => {
    const j = await c.post(FIN1, '/accounting/manual-journals', { entry_date: day(), memo: 'With a document', draft: true, lines: [{ account_code: '6200', debit_kobo: N(5) }, { account_code: '1012', credit_kobo: N(5) }] });
    const att = await c.post(FIN1, '/accounting/expenses/attachments', { doc_type: 'manual_journal', doc_id: j.body.id, file: await upload(), label: 'invoice' });
    expect(att.status).toBe(201);
    const list = (await c.get(FIN1, `/accounting/expenses/attachments?doc_type=manual_journal&doc_id=${j.body.id}`)).body.data;
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ label: 'invoice' });
    expect((await c.get(FIN1, `/files/${list[0].file_id}/download`)).status).toBe(200);                                   // finance can open it
    expect((await c.post(STAFF, '/accounting/expenses/attachments', { doc_type: 'manual_journal', doc_id: j.body.id, file: await upload(STAFF), label: 'other' })).status).toBe(403);
    expect((await c.post(FIN1, '/accounting/expenses/attachments', { doc_type: 'manual_journal', doc_id: '00000000-0000-4000-8000-000000000000', file: await upload(), label: 'other' })).status).toBe(404);
    for (const t of ['bill', 'invoice', 'client_receipt', 'fixed_asset']) expect((await c.get(FIN1, `/accounting/expenses/attachments?doc_type=${t}&doc_id=00000000-0000-4000-8000-000000000000`)).status).toBe(200);
  });

  it('every payment to a supplier gets a PV number and a payment voucher PDF; so does a bank payment', async () => {
    const bills = (await c.get(FIN1, '/accounting/bills?status=approved')).body.data;
    const bill = bills.find((b: any) => b.net_kobo - b.paid_kobo > 0);
    expect(bill).toBeTruthy();
    const bank = (await c.get(FIN1, '/accounting/bank-accounts')).body.data.find((b: any) => b.ledger_account_code?.startsWith('10'));
    const paid = await c.post(FIN1, `/accounting/bills/${bill.id}/pay`, { amount_kobo: Math.min(N(1000), bill.net_kobo - bill.paid_kobo), bank_account_id: bank.id, reference: 'NIP-777' });
    expect(paid.status).toBe(201); expect(paid.body.voucher_no).toMatch(/^PV-\d{4}-\d{4}$/);
    const pdf = await getPdf(FIN1, `/accounting/bill-payments/${paid.body.payment_id}/voucher.pdf`);
    expect(pdf.status).toBe(200); expect(String(pdf.headers['content-type'])).toContain('application/pdf'); expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    expect((await getPdf(STAFF, `/accounting/bill-payments/${paid.body.payment_id}/voucher.pdf`)).status).toBe(403);

    const bp = await c.post(FIN1, '/accounting/bank/payments', { paid_from_code: '1012', payee: 'Total Filling Station', method: 'pos', bank_reference: 'POS-1', lines: [{ account_code: '6210', description: 'Diesel', amount_kobo: N(85_000) }] });
    expect(bp.status).toBe(201);
    expect((await getPdf(FIN1, `/accounting/bank/payments/${bp.body.id}/voucher.pdf`)).status).toBe(409);               // not before it is approved and posted
    await c.post(FIN1, '/accounting/expenses/attachments', { doc_type: 'bank_payment', doc_id: bp.body.id, file: await upload(), label: 'pos_slip' });
    expect((await approveAll(bp.body.approval_request_id)).status).toBe(201);
    const v2 = await getPdf(FIN1, `/accounting/bank/payments/${bp.body.id}/voucher.pdf`);
    expect(v2.status).toBe(200); expect(Buffer.from(v2.body).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('estimates income tax from the year\'s profit, provides for it once, and refuses a second provision', async () => {
    const before = (await c.get(FIN1, '/accounting/tax/income-tax?rate_pct=30')).body;
    expect(before).toMatchObject({ rate_pct: 30, rate_from_tax_code: false });
    expect(before.estimate_kobo).toBe(Math.max(0, Math.round(before.profit_before_tax_kobo * 0.3)));
    const chart = (await c.get(FIN1, '/accounting/chart')).body.data;
    const income = chart.find((x: any) => x.type === 'income' && x.active).code;
    const j = await c.post(FIN1, '/accounting/manual-journals', { entry_date: day(), memo: 'Tax test revenue', lines: [{ account_code: '1012', debit_kobo: N(10_000_000) }, { account_code: income, credit_kobo: N(10_000_000) }] });
    expect(j.status).toBe(201); await approveAll(j.body.approval_request_id);
    const after = (await c.get(FIN1, '/accounting/tax/income-tax?rate_pct=30')).body;
    expect(after.profit_before_tax_kobo - before.profit_before_tax_kobo).toBe(N(10_000_000));
    expect(after.estimate_kobo).toBe(Math.round(after.profit_before_tax_kobo * 0.3));
    expect((await c.post(STAFF, '/accounting/tax/income-tax', { rate_pct: 30 })).status).toBe(403);
    const post = await c.post(FIN1, '/accounting/tax/income-tax', { rate_pct: 30 });
    expect(post.status).toBe(201); expect(post.body.journal_id).toBeTruthy();
    await approveAll(post.body.approval_request_id);
    const done = (await c.get(FIN1, '/accounting/tax/income-tax?rate_pct=30')).body;
    expect(done.already_provided_kobo).toBe(after.estimate_kobo); expect(done.to_post_kobo).toBe(0);
    expect((await c.post(FIN1, '/accounting/tax/income-tax', { rate_pct: 30 })).status).toBe(409);
  });

  it('shows what PAYE and pension are due for a month, from the payroll journal', async () => {
    const month = day(-60).slice(0, 7);
    const bank = (await c.get(FIN1, '/accounting/bank-accounts')).body.data[0];
    const none = await c.get(FIN1, `/accounting/reports/doc/payroll_remittance?month=${month}`);
    expect(none.status).toBe(200); expect(none.body.title).toMatch(/PAYE/i);
    const r = await c.post(FIN1, '/accounting/payroll-journals', { month, gross_kobo: N(6_000_000), paye_kobo: N(620_000), pension_kobo: N(480_000), employer_pension_kobo: N(600_000), bank_account_id: bank.id });
    expect(r.status).toBe(201); await approveAll(r.body.approval_request_id);
    const doc = (await c.get(FIN1, `/accounting/reports/doc/payroll_remittance?month=${month}`)).body;
    const text = JSON.stringify(doc.rows);
    expect(text).toContain(String(N(620_000)));                       // PAYE
    expect(text).toContain(String(N(480_000 + 600_000)));             // employee and employer pension
  });

  describe('Accountant feedback, round two', () => {
    it('adds an account by kind with a code the system chooses, remembers sub-types, and bank kinds become bank groups', async () => {
      const ops = await c.post(FIN1, '/accounting/accounts', { name: 'Kuda Operations', kind: 'operations', category: 'Digital banks' });
      expect(ops.status).toBe(201); expect(ops.body).toMatchObject({ type: 'asset', sub_type: 'bank', bank_group: 'operations', category: 'Digital banks' });
      expect(ops.body.code).toMatch(/^10[1-4]\d$/);
      const sav = await c.post(FIN1, '/accounting/accounts', { name: 'Fixed deposit pot', kind: 'savings' });
      expect(sav.body).toMatchObject({ type: 'asset', sub_type: 'bank', bank_group: 'savings' }); expect(Number(sav.body.code)).toBeGreaterThanOrEqual(1060);
      const inv = await c.post(FIN1, '/accounting/accounts', { name: 'Treasury bills', kind: 'investment' });
      expect(inv.body).toMatchObject({ type: 'asset', sub_type: 'investment' }); expect(Number(inv.body.code)).toBeGreaterThanOrEqual(1400);
      const inc = await c.post(FIN1, '/accounting/accounts', { name: 'Interest earned', kind: 'income' }); expect(inc.body.type).toBe('income');
      const e1 = await c.post(FIN1, '/accounting/accounts', { name: 'Cleaning supplies', kind: 'expense', category: 'Office' });
      const e2 = await c.post(FIN1, '/accounting/accounts', { name: 'Security guards', kind: 'expense', category: 'Office' });
      expect(Number(e2.body.code)).toBeGreaterThan(Number(e1.body.code));                     // numbered in order, never reused
      expect((await c.post(FIN1, '/accounting/accounts', { name: 'cleaning SUPPLIES', kind: 'expense' })).status).toBe(409);   // same name twice
      expect((await c.get(FIN1, '/accounting/accounts/sub-types')).body.data).toMatchObject({ operations: ['Digital banks'], expense: ['Office'] });
      const chart = (await c.get(FIN1, '/accounting/chart')).body.data;
      expect(chart.find((x: any) => x.code === ops.body.code)).toMatchObject({ kind: 'operations', category: 'Digital banks' });
      expect(chart.find((x: any) => x.code === sav.body.code).kind).toBe('savings');
      const sum = (await c.get(FIN1, '/accounting/summary')).body; expect(sum).toHaveProperty('income_kobo'); expect(sum).toHaveProperty('expenses_kobo'); expect(sum).toHaveProperty('cash_savings_kobo');
    });

    it('lets staff add an expense category, which is an expense account the system numbers', async () => {
      const r = await c.post(SALES, '/accounting/expenses/categories', { name: 'Generator diesel' });
      expect(r.status).toBe(201); expect(r.body).toMatchObject({ name: 'Generator diesel', created: true });
      const again = await c.post(SALES, '/accounting/expenses/categories', { name: 'generator DIESEL' });
      expect(again.body).toMatchObject({ code: r.body.code, created: false });
      expect((await c.get(SALES, '/accounting/expenses/accounts')).body.data.some((a: any) => a.code === r.body.code)).toBe(true);
    });

    it('lets the accountant put an approved requisition in progress, back, reject it with a reason, or disburse it', async () => {
      await simpleRequisitionChain(c);
    const raise = async () => (await c.post(SALES, '/requisitions', { title: 'Fuel', amount_kobo: N(20_000), expense_account_code: '6200', category: 'Fuel', items: [{ description: 'Fuel', quantity: 1, unit_cost_kobo: N(20_000) }] })).body;
      const r = await raise();
      expect((await c.post(FIN1, `/accounting/expenses/requisitions/${r.id}/progress`, { on: true })).status).toBe(409);       // not approved yet
      await approveAll(r.approval_request_id, FIN1);
      expect((await c.post(SALES, `/accounting/expenses/requisitions/${r.id}/progress`, { on: true })).status).toBe(403);
      expect((await c.post(FIN1, `/accounting/expenses/requisitions/${r.id}/progress`, { on: true })).body.status).toBe('in_progress');
      expect((await c.post(FIN1, `/accounting/expenses/requisitions/${r.id}/progress`, { on: false })).body.status).toBe('approved');
      await c.post(FIN1, `/accounting/expenses/requisitions/${r.id}/progress`, { on: true });
      expect((await c.post(FIN1, `/accounting/expenses/requisitions/${r.id}/reject`, { reason: '' })).status).toBe(400);
      const rej = await c.post(FIN1, `/accounting/expenses/requisitions/${r.id}/reject`, { reason: 'Use the existing stock' });
      expect(rej.body.status).toBe('rejected');
      expect((await c.get(SALES, `/requisitions/${r.id}`)).body).toMatchObject({ status: 'rejected', reject_reason: 'Use the existing stock' });
      const r2 = await raise(); await approveAll(r2.approval_request_id, FIN1);
      await c.post(FIN1, `/accounting/expenses/requisitions/${r2.id}/progress`, { on: true });
      expect((await c.post(FIN1, `/requisitions/${r2.id}/pay`, { paid_from_code: '1012' })).status).toBe(201);               // disbursed straight from in progress
      expect((await c.post(FIN1, `/accounting/expenses/requisitions/${r2.id}/reject`, { reason: 'Too late' })).status).toBe(409);   // not once disbursed
      // proof of payment goes on after it is disbursed, and both the staff member and the accountant can see it
      const pf = await c.post(FIN1, '/accounting/expenses/attachments', { doc_type: 'requisition', doc_id: r2.id, file: await upload(), label: 'payment_proof' });
      expect(pf.status).toBe(201);
      expect((await c.get(SALES, `/accounting/expenses/attachments?doc_type=requisition&doc_id=${r2.id}`)).body.data[0]).toMatchObject({ label: 'payment_proof' });
    });

    it('does the same for an approved claim, and a rejected claim takes back what was posted when it was approved', async () => {
      const line = async () => ({ spent_on: day(), merchant: 'Shell', account_code: '6300', amount_kobo: N(8_000), description: 'Fuel for the site run', receipt: await upload(SALES) });
      const raise = async () => (await c.post(SALES, '/accounting/expenses/claims', { lines: [await line()] })).body;
      const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
      const c1 = await raise(); expect(c1.claim_no).toBeTruthy();
      const before = await bal('6300');
      for (const u of [MGR, FIN1]) await c.post(u, `/approvals/${c1.approval_request_id}/approve`, {}); 
      expect((await c.get(FIN1, `/accounting/expenses/claims/${c1.id}`)).body.status).toBe('approved');
      expect((await bal('6300')) - before).toBe(N(8_000));
      expect((await c.post(FIN1, `/accounting/expenses/claims/${c1.id}/progress`, { on: true })).body.status).toBe('in_progress');
      const rej = await c.post(FIN1, `/accounting/expenses/claims/${c1.id}/reject`, { reason: 'Personal trip' });
      expect(rej.status).toBe(201); expect(rej.body).toMatchObject({ status: 'rejected', reject_reason: 'Personal trip' });
      expect((await bal('6300')) - before).toBe(0);                                                                         // the cost was reversed
      const c2 = await raise(); for (const u of [MGR, FIN1]) await c.post(u, `/approvals/${c2.approval_request_id}/approve`, {});
      expect((await c.post(FIN1, `/accounting/expenses/claims/${c2.id}/pay`, { paid_from_code: '1012' })).status).toBe(201);
      expect((await c.post(FIN1, `/accounting/expenses/claims/${c2.id}/reject`, { reason: 'Late' })).status).toBe(409);
      expect((await c.post(SALES, '/accounting/expenses/attachments', { doc_type: 'claim', doc_id: c2.id, file: await upload(SALES), label: 'payment_proof' })).status).toBe(201);
    });

    it('reports the three cards for the month and prints each journal with its debit and credit', async () => {
      const s = (await c.get(FIN1, '/accounting/expenses/summary')).body.period;
      expect(s).toMatchObject({ month: day().slice(0, 7) });
      expect(s.expenses.n).toBeGreaterThan(0); expect(s.rejected.n).toBeGreaterThan(0); expect(s.approved.n).toBeGreaterThan(0);
      expect(s.expenses.kobo).toBeGreaterThan(0);
      const doc = (await c.get(FIN1, `/accounting/reports/doc/journal_listing?from=${day(-30)}&to=${day()}`)).body;
      const sub = doc.rows.find((r: any) => r.kind === 'sub' && r.cells.debit);
      expect(sub.cells.debit).toBe(sub.cells.credit);
    });
  });

  it('shows a contract\'s instalment schedule with a status on every line', async () => {
    const list = (await c.get(FIN1, '/accounting/receivables/contracts')).body.data;
    const withPlan = list.find((x: any) => x.price_kobo > 0);
    const sch = await c.get(FIN1, `/accounting/receivables/contracts/${withPlan.id}/schedule`);
    expect(sch.status).toBe(200);
    expect(sch.body.rows.length).toBeGreaterThan(0);
    for (const r of sch.body.rows) expect(['Upcoming', 'Due', 'Part-paid', 'Paid', 'Overdue']).toContain(r.status);
    expect(sch.body.totals.balance_kobo).toBe(sch.body.totals.due_kobo - sch.body.totals.paid_kobo);
    expect((await c.get(SALES, `/accounting/receivables/contracts/${withPlan.id}/schedule`)).status).toBe(403);
    expect((await c.get(FIN1, '/accounting/receivables/contracts/00000000-0000-4000-8000-000000000000/schedule')).status).toBe(404);
  });

  it('lets Finance ask for a refund and cancellation from the contract, but not a transfer', async () => {
    const sale = (await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => ['active', 'completed'].includes(x.status) && x.paid_kobo > 0);
    const other = (await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => x.client_id !== sale.client_id);
    expect((await c.post(FIN1, `/sales/${sale.id}/requests`, { type: 'transfer', to_client_id: other.client_id, reason: 'Sold on' })).status).toBe(403);
    const r = await c.post(FIN1, `/sales/${sale.id}/requests`, { type: 'revocation', reason: 'Client asked to cancel', charges_kobo: N(100) });
    expect(r.status).toBe(201); expect(r.body.type).toBe('revocation');
    expect((await c.get(FIN1, '/sale-requests')).body.data.some((x: any) => x.id === r.body.id)).toBe(true);
    expect((await c.post(STAFF, `/sales/${sale.id}/requests`, { type: 'revocation', reason: 'No' })).status).toBe(403);
  });

  it('charges each item of a requisition to its own expense account when it is disbursed', async () => {
    await simpleRequisitionChain(c);
    const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
    const before = { a: await bal('6300'), b: await bal('6500') };
    const r = (await c.post(SALES, '/requisitions', { title: 'Site visit supplies', amount_kobo: N(30_000), expense_account_code: '6300', category: 'Transport & Travel', items: [{ description: 'Fuel', quantity: 2, unit_cost_kobo: N(10_000), account_code: '6300' }, { description: 'Printing', quantity: 1, unit_cost_kobo: N(10_000), account_code: '6500' }] })).body;
    expect(r.items[1].account_code).toBe('6500');
    await approveAll(r.approval_request_id, FIN1);
    expect((await c.post(FIN1, `/requisitions/${r.id}/pay`, { paid_from_code: '1012' })).status).toBe(201);
    expect((await bal('6300')) - before.a).toBe(N(20_000)); expect((await bal('6500')) - before.b).toBe(N(10_000));
  });

  it('makes the net-salary bank file from the payroll HR approved, adding up to the journal\'s net pay', async () => {
    const month = day(-95).slice(0, 7); const companyId = await c.companyId();
    const snapshot = [
      { employee_no: 'E1', name: 'Ada One', bank_name: 'GTBank', account_number: '0123456789', base_salary_kobo: N(600_000), working_days: 20, unpaid_leave_days: 0, allowances_kobo: N(50_000) },
      { employee_no: 'E2', name: 'Bayo Two', bank_name: 'Zenith', account_number: '0987654321', base_salary_kobo: N(400_000), working_days: 20, unpaid_leave_days: 5, allowances_kobo: 0 },
    ];
    await c.db.system(`INSERT INTO payroll_runs (company_id, month, status, snapshot, total_kobo, employee_count, approved_at) VALUES ($1,$2,'approved',$3::jsonb,$4,2,now())`, [companyId, month, JSON.stringify(snapshot), N(950_000)]);
    const bank = (await c.get(FIN1, '/accounting/bank-accounts')).body.data[0];
    const j = await c.post(FIN1, '/accounting/payroll-journals', { month, gross_kobo: N(950_000), paye_kobo: N(60_000), pension_kobo: N(40_000), employer_pension_kobo: N(50_000), bank_account_id: bank.id });
    expect(j.status).toBe(201);
    expect((await c.get(FIN1, `/accounting/payroll-journals/${j.body.id}/bank-file`)).status).toBe(409);        // not posted yet
    await approveAll(j.body.approval_request_id);
    const f = await c.get(FIN1, `/accounting/payroll-journals/${j.body.id}/bank-file`);
    expect(f.status).toBe(200); expect(f.headers['content-type']).toMatch(/text\/csv/);
    const lines = f.text.replace(/^\ufeff/, '').trim().split('\n'); expect(lines[0]).toBe('Employee no,Name,Bank,Account number,Amount (NGN),Narration'); expect(lines).toHaveLength(3);
    const sum = lines.slice(1).reduce((a: number, l: string) => a + Math.round(Number(l.split(',')[4]) * 100), 0);
    expect(sum).toBe(N(950_000) - N(100_000));                                                                     // gross less PAYE and employee pension
    expect((await c.get(SALES, `/accounting/payroll-journals/${j.body.id}/bank-file`)).status).toBe(403);
    // someone with no bank details stops the file
    await c.db.system(`UPDATE payroll_runs SET snapshot = jsonb_set(snapshot, '{1,account_number}', 'null') WHERE company_id = $1 AND month = $2`, [companyId, month]);
    const bad = await c.get(FIN1, `/accounting/payroll-journals/${j.body.id}/bank-file`);
    expect(bad.status).toBe(422); expect(JSON.stringify(bad.body)).toContain('Bayo Two');
  });

  it('does not serve the internal API reference on the site', async () => {
    for (const path of ['/docs', '/docs/', '/openapi.json']) {
      const r = await c.http.get(path);
      expect(r.status).toBe(404);
      expect(JSON.stringify(r.body) + r.text).not.toMatch(/swagger-ui|"paths"|"openapi":/i);
    }
  });
});
