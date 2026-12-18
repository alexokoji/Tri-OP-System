import { boot, Ctx } from './helpers';
import { LedgerService } from '../src/modules/finance/ledger.service';
import { seedInvoices } from './acc-invoices';

const F1 = 'finance1@triconna.demo', F2 = 'finance2@triconna.demo', COO = 'coo@triconna.demo', MD = 'md@triconna.demo', AUD = 'auditor@triconna.demo', ADMIN = 'admin@triconna.demo';
const SALES = 'sales1@triconna.demo', HR = 'hr@triconna.demo', PROP = 'property@triconna.demo';
const day = (n = 0) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const thisMonth = () => day().slice(0, 7);
const prevMonths = (n: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 7); };

describe('Accounting: cash flow, consolidation, period close, tax, payroll journal and fixed assets', () => {
  let c: Ctx, ledger: LedgerService, co: string, bank: any, ops: any;
  const post = (date: string, lines: any[], key: string, memo = 'Test posting', cid?: string) =>
    c.db.runInTenant(cid ?? co, undefined, () => ledger.post({ date, memo, sourceType: 'test', sourceId: key, lines }));
  beforeAll(async () => {
    c = await boot();
    ledger = c.app.get(LedgerService);
    co = await c.companyId();
    const accts = (await c.get(F1, '/accounting/bank-accounts')).body.data;
    bank = accts.find((a: any) => a.ledger_account_code === '1010'); ops = accts.find((a: any) => a.ledger_account_code === '1011');
  });
  afterAll(async () => { await c.app.close(); });

  // ───────── ACC-04 ─────────
  it('computes the cash flow from ledger movements, split into operating, investing and financing, and agreeing with the bank balances', async () => {
    await post(day(), [{ account_code: '1010', debit_kobo: 20_000_000_00 }, { account_code: '3010', credit_kobo: 20_000_000_00 }], 'cap-1', 'Capital introduced');
    const r = (await c.get(F1, `/accounting/cash-flow?from=${day(-365)}&to=${day()}`)).body;
    expect(r.reconciles).toBe(true);
    expect(r.operating.lines.map((l: any) => l.label)).toContain('Receipts from clients');
    expect(r.operating.lines.find((l: any) => l.label === 'Receipts from clients').inflow_kobo).toBeGreaterThan(0);
    expect(r.investing.lines.map((l: any) => l.label)).toContain('Purchase of fixed assets');          // the seeded drone, paid from the operations bank
    expect(r.investing.net_kobo).toBeLessThan(0);
    expect(r.financing).toMatchObject({ net_kobo: 20_000_000_00, lines: [{ label: 'Capital introduced', inflow_kobo: 20_000_000_00 }] });
    expect(r.opening_kobo + r.net_change_kobo).toBe(r.closing_kobo);
    // a window before anything happened has no movement
    const empty = (await c.get(F1, `/accounting/cash-flow?from=2020-01-01&to=2020-12-31`)).body;
    expect(empty).toMatchObject({ net_change_kobo: 0, opening_kobo: 0, closing_kobo: 0, reconciles: true });
    expect((await c.get(AUD, '/accounting/cash-flow')).status).toBe(200);
    expect((await c.get(SALES, '/accounting/cash-flow')).status).toBe(403);
    expect((await c.get(F1, '/accounting/cash-flow?from=yesterday')).status).toBe(400);
  });

  it('consolidates the trial balance, profit and loss and balance sheet across companies for group-wide roles only', async () => {
    const created = await c.post(ADMIN, '/admin/companies', { code: 'TRF', name: 'Triconna Facilities' });
    expect(created.status).toBe(201);
    const co2 = created.body.id;
    await post(day(-1), [{ account_code: '1010', debit_kobo: 5_000_00 * 100 }, { account_code: '4010', credit_kobo: 5_000_00 * 100 }], 'sale-x', 'Facility fee', co2);
    await post(day(-1), [{ account_code: '6200', debit_kobo: 1_000_00 * 100 }, { account_code: '1010', credit_kobo: 1_000_00 * 100 }], 'exp-x', 'Rent', co2);
    const g = await c.get(MD, `/accounting/consolidation?from=${day(-365)}&to=${day()}`);
    expect(g.status).toBe(200);
    expect(g.body.companies.map((x: any) => x.code).sort()).toEqual(['TRC', 'TRF']);
    const iTrc = g.body.companies.findIndex((x: any) => x.code === 'TRC'), iTrf = 1 - iTrc;
    const income = g.body.profit_and_loss.income.find((r: any) => r.code === '4010');
    expect(income.by_company[iTrf]).toBe(5_000_00 * 100);
    expect(income.total_kobo).toBe(income.by_company[iTrc] + income.by_company[iTrf]);
    expect(g.body.profit_and_loss.net_by_company[iTrf]).toBe(4_000_00 * 100);
    expect(g.body.profit_and_loss.net_profit_kobo).toBe(g.body.profit_and_loss.net_by_company[0] + g.body.profit_and_loss.net_by_company[1]);
    expect(g.body.trial_balance.balanced).toBe(true);
    expect(g.body.balance_sheet.balanced).toBe(true);
    const bankRow = g.body.balance_sheet.assets.find((r: any) => r.code === '1010');
    expect(bankRow.by_company[iTrf]).toBe(4_000_00 * 100);
    expect(g.body.cash_flow.operating.by_company).toHaveLength(2);
    expect((await c.get(COO, '/accounting/consolidation')).status).toBe(403);       // one company only
    expect((await c.get(F1, '/accounting/consolidation')).status).toBe(403);
    expect((await c.get(SALES, '/accounting/consolidation')).status).toBe(403);
    // the second company's books stay out of the first one's own statements
    expect((await c.get(F1, '/accounting/profit-and-loss?from=2020-01-01')).body.income.find((r: any) => r.code === '4010')?.amount_kobo ?? 0).toBe(income.by_company[iTrc]);
  });

  // ───────── ACC-05 ─────────
  describe('period close', () => {
    let p1: any, p2: any;
    beforeAll(async () => {
      await post('2025-01-15', [{ account_code: '6200', debit_kobo: 1000 }, { account_code: '2020', credit_kobo: 1000 }], 'old-1');
      await post('2025-02-15', [{ account_code: '6200', debit_kobo: 1000 }, { account_code: '2020', credit_kobo: 1000 }], 'old-2');
    });
    const periods = async () => (await c.get(F1, '/accounting/period-close')).body.data;

    it('lists periods and a checklist of real checks plus manual items', async () => {
      p1 = (await periods()).find((p: any) => p.month === '2025-01'); p2 = (await periods()).find((p: any) => p.month === '2025-02');
      expect(p1).toMatchObject({ status: 'open', reopen_count: 0, pending_request: null });
      const cl = (await c.get(F1, `/accounting/period-close/${p1.id}/checklist`)).body;
      expect(cl.items.map((i: any) => i.key)).toEqual(['payments', 'journals', 'bills', 'bank', 'depreciation', 'payroll', 'trial_balance', 'missing_proof', 'advances', 'plots_costed', 'controls', 'accruals', 'receivables', 'tax', 'pack']);
      expect(cl.items.filter((i: any) => i.kind === 'auto').every((i: any) => i.ok)).toBe(true);
      expect(cl.ready).toBe(false);
      expect((await c.get(SALES, `/accounting/period-close/${p1.id}/checklist`)).status).toBe(403);
    });

    it('turns an automatic check red when the books have an open item in the month', async () => {
      // a manual journal and a vendor bill waiting for approval, dated in the month
      const mj = await c.post(F1, '/accounting/manual-journals', { entry_date: '2025-02-20', memo: 'Accrual', lines: [{ account_code: '6200', debit_kobo: 500 }, { account_code: '2020', credit_kobo: 500 }] });
      expect(mj.status).toBe(201);
      const v = (await c.get(F1, '/accounting/vendors')).body.data.find((x: any) => x.status === 'approved');
      const bill = await c.post(F1, '/accounting/bills', { vendor_id: v.id, description: 'Old bill', bill_date: '2025-02-10', lines: [{ description: 'x', unit_cost_kobo: 1000 }] });
      expect(bill.status).toBe(201);
      const cl = (await c.get(F1, `/accounting/period-close/${p2.id}/checklist`)).body;
      expect(cl.items.find((i: any) => i.key === 'journals')).toMatchObject({ ok: false, open: 1 });
      expect(cl.items.find((i: any) => i.key === 'bills')).toMatchObject({ ok: false, open: 1 });
      const r = await c.post(F1, `/accounting/periods/${p2.id}/close`);
      expect(r.status).toBe(409);
      expect(r.body.checklist.map((i: any) => i.key)).toEqual(expect.arrayContaining(['journals', 'bills', 'accruals']));
      // approving the journal and rejecting the bill clears the checks
      await c.post(F2, `/approvals/${mj.body.approval_request_id}/approve`, {});
      await c.post(COO, `/approvals/${mj.body.approval_request_id}/approve`, {});
      await c.post(F2, `/approvals/${bill.body.approval_request_id}/reject`, { comment: 'Not valid' });
      const after = (await c.get(F1, `/accounting/period-close/${p2.id}/checklist`)).body;
      expect(after.items.filter((i: any) => i.kind === 'auto').every((i: any) => i.ok)).toBe(true);
    });

    it('records sign-offs by name, refuses unknown items and sign-offs from people who cannot close, and closes only when everything is done', async () => {
      expect((await c.post(AUD, `/accounting/period-close/${p1.id}/checklist/accruals`, {})).status).toBe(403);
      expect((await c.post(F1, `/accounting/period-close/${p1.id}/checklist/payments`, {})).status).toBe(404);          // automatic items cannot be ticked
      const s1 = await c.post(F1, `/accounting/period-close/${p1.id}/checklist/accruals`, { note: 'Reviewed' });
      expect(s1.body.items.find((i: any) => i.key === 'accruals')).toMatchObject({ ok: true, signed_by_name: 'Funke Finance', note: 'Reviewed' });
      expect((await c.post(F1, `/accounting/periods/${p1.id}/close`)).status).toBe(409);
      await c.post(F1, `/accounting/period-close/${p1.id}/checklist/receivables`, {});
      await c.post(F1, `/accounting/period-close/${p1.id}/checklist/pack`, {});
      await c.post(F1, `/accounting/period-close/${p1.id}/checklist/tax`, {});
      await c.post(F1, `/accounting/period-close/${p1.id}/checklist/tax`, { signed: false });
      expect((await c.post(F1, `/accounting/periods/${p1.id}/close`)).status).toBe(409);                                  // an un-signed item blocks the close
      await c.post(F2, `/accounting/period-close/${p1.id}/checklist/tax`, {});
      expect((await c.post(AUD, `/accounting/periods/${p1.id}/close`)).status).toBe(403);
      const closed = await c.post(F1, `/accounting/periods/${p1.id}/close`);
      expect(closed.status).toBe(201);
      expect(closed.body.status).toBe('closed');
      const row = (await periods()).find((p: any) => p.id === p1.id);
      expect(row).toMatchObject({ status: 'closed', closed_by_name: 'Funke Finance' });
      expect((await c.post(F1, `/accounting/period-close/${p1.id}/checklist/tax`, { signed: false })).status).toBe(409);   // locked
    });

    it('refuses postings into a closed month', async () => {
      await expect(post('2025-01-20', [{ account_code: '6200', debit_kobo: 100 }, { account_code: '2020', credit_kobo: 100 }], 'late-1')).rejects.toThrow(/closed/);
    });

    it('lets a non-executive request a reopen, sends it to the executives, and reopens once approved', async () => {
      expect((await c.post(SALES, `/accounting/periods/${p1.id}/reopen-requests`, { reason: 'Missed an invoice' })).status).toBe(403);
      expect((await c.post(F1, `/accounting/periods/${p1.id}/reopen-requests`, { reason: 'x' })).status).toBe(400);
      expect((await c.post(F1, `/accounting/periods/${p2.id}/reopen-requests`, { reason: 'Not closed yet' })).status).toBe(409);
      const r = await c.post(F1, `/accounting/periods/${p1.id}/reopen-requests`, { reason: 'A supplier invoice was missed' });
      expect(r.status).toBe(201);
      expect(r.body.approval_request_id).toBeTruthy();
      expect((await c.post(F1, `/accounting/periods/${p1.id}/reopen-requests`, { reason: 'Again please' })).status).toBe(409);
      expect((await periods()).find((p: any) => p.id === p1.id).pending_request).toMatchObject({ reason: 'A supplier invoice was missed', requested_by_name: 'Funke Finance' });
      // it sits in an executive's approvals, and the requester can neither approve it nor reopen directly
      expect((await c.get(COO, '/approvals/inbox')).body.data.map((a: any) => a.id)).toContain(r.body.approval_request_id);
      expect((await c.post(F1, `/approvals/${r.body.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post(F1, `/accounting/periods/${p1.id}/reopen`, { reason: 'I will just do it myself' })).status).toBe(403);
      expect((await c.post(COO, `/approvals/${r.body.approval_request_id}/approve`, { comment: 'Fine' })).status).toBe(201);
      const row = (await periods()).find((p: any) => p.id === p1.id);
      expect(row).toMatchObject({ status: 'open', reopen_count: 1, pending_request: null });
      const log = (await c.get(F1, `/accounting/period-close/${p1.id}/checklist`)).body.period;
      expect(log.reopen_log[0].meta.reason).toMatch(/A supplier invoice was missed/);
      expect(log.reopen_requests[0]).toMatchObject({ status: 'approved' });
    });

    it('records a rejected request, and an executive can still reopen directly with the reason logged', async () => {
      await c.post(F1, `/accounting/period-close/${p1.id}/checklist/tax`, {});            // already signed; harmless
      await c.post(F1, `/accounting/period-close/${p1.id}/checklist/pack`, {});
      expect((await c.post(F1, `/accounting/periods/${p1.id}/close`)).status).toBe(201);
      const r = await c.post(F1, `/accounting/periods/${p1.id}/reopen-requests`, { reason: 'Second thoughts about a date' });
      expect((await c.post(COO, `/approvals/${r.body.approval_request_id}/reject`, {})).status).toBe(400);
      expect((await c.post(COO, `/approvals/${r.body.approval_request_id}/reject`, { comment: 'No, it stays closed' })).status).toBe(201);
      expect((await c.get(F1, '/accounting/reopen-requests?status=rejected')).body.data[0]).toMatchObject({ status: 'rejected', decision_note: 'No, it stays closed', month: '2025-01' });
      expect((await c.post(F1, `/accounting/periods/${p1.id}/reopen`, { reason: 'Please let me' })).status).toBe(403);
      expect((await c.post(COO, `/accounting/periods/${p1.id}/reopen`, { reason: 'Executive decision to reopen' })).status).toBe(201);
      expect((await periods()).find((p: any) => p.id === p1.id)).toMatchObject({ status: 'open', reopen_count: 2 });
    });
  });

  // ───────── ACC-06 ─────────
  describe('VAT and WHT', () => {
    let wht: any;
    it('reads the company rates and computes input VAT and WHT from approved bills', async () => {
      expect((await c.get(F1, '/accounting/tax/settings')).body).toMatchObject({ vat_rate: 7.5, wht_rate: 5, remittance_due_day: 21 });
      const before = (await c.get(F1, '/accounting/tax/schedule?months=2')).body.months[0];
      const v = (await c.get(F1, '/accounting/vendors')).body.data.find((x: any) => x.wht_applies && x.status === 'approved');
      const bill = (await c.post(F1, '/accounting/bills', { vendor_id: v.id, description: 'Survey', bill_date: day(), lines: [{ description: 'Survey work', quantity: 1, unit_cost_kobo: 900_000_00 }] })).body;
      expect(bill).toMatchObject({ vat_kobo: 67_500_00, wht_kobo: 45_000_00 });
      await c.post(F2, `/approvals/${bill.approval_request_id}/approve`, {});
      const after = (await c.get(F1, '/accounting/tax/schedule?months=2')).body.months[0];
      expect(after.input_vat_kobo - before.input_vat_kobo).toBe(67_500_00);
      expect(after.wht_kobo - before.wht_kobo).toBe(45_000_00);
      expect(after).toMatchObject({ month: thisMonth(), vat_rate: 7.5, wht_rate: 5 });
      expect(after.due_date).toMatch(/-21$/);
    });

    it('takes the rates from the company settings', async () => {
      await c.patch(ADMIN, '/admin/company/settings', {});
      await c.db.system(`UPDATE tax_codes SET rate_pct = 10 WHERE company_id = $1 AND name = 'VAT Standard'`, [co]);
      expect((await c.get(F1, '/accounting/tax/settings')).body.vat_rate).toBe(10);
      await c.db.system(`UPDATE tax_codes SET rate_pct = 7.5 WHERE company_id = $1 AND name = 'VAT Standard'`, [co]);
    });

    it('computes output VAT from invoices, puts WHT and VAT on the remittance list, and records remittances with a ledger posting', async () => {
      expect((await c.post(SALES, '/accounting/tax/remittances', { tax_type: 'WHT', month: thisMonth() })).status).toBe(403);
      expect((await c.post(AUD, '/accounting/tax/remittances', { tax_type: 'WHT', month: thisMonth() })).status).toBe(403);
      expect((await c.post(F1, '/accounting/tax/remittances', { tax_type: 'PAYE', month: thisMonth() })).status).toBe(400);
      expect((await c.post(F1, '/accounting/tax/remittances', { tax_type: 'VAT', month: '2099-01' })).status).toBe(422);
      expect((await c.post(F1, '/accounting/tax/remittances', { tax_type: 'VAT', month: thisMonth() })).status).toBe(422);          // input VAT only: a credit, nothing to pay
      const { hasVat } = await seedInvoices(c, [
        { no: 'INV-T1', customer: 'Acme', type: 'consultancy', issue: day(), due: day(14), total: 1075000000, paid: 0, status: 'issued' },
        { no: 'INV-T2', customer: 'Draft Co', type: 'rent', issue: day(), due: day(14), total: 500000000, paid: 0, status: 'draft' },
      ]);
      const m = (await c.get(F1, '/accounting/tax/schedule?months=1')).body.months[0];
      expect(m.output_vat_kobo).toBe(75_000_000_00 / 100 * 1);            // 10,750,000 naira includes 750,000 of VAT; the draft is left out
      expect(m.net_vat_kobo).toBe(m.output_vat_kobo - m.input_vat_kobo);
      wht = (await c.post(F1, '/accounting/tax/remittances', { tax_type: 'WHT', month: thisMonth() })).body;
      expect(wht).toMatchObject({ status: 'pending', amount_kobo: m.wht_kobo, due_date: expect.stringMatching(/-21$/) });
      const vat = (await c.post(F1, '/accounting/tax/remittances', { tax_type: 'VAT', month: thisMonth() })).body;
      expect(vat.amount_kobo).toBe(m.net_vat_kobo);
      expect((await c.post(F1, '/accounting/tax/remittances', { tax_type: 'VAT', month: thisMonth() })).body.id).toBe(vat.id);   // refreshed, not duplicated
      const list = (await c.get(F1, '/accounting/tax/remittances')).body.data;
      expect(list.map((r: any) => r.tax_type).sort()).toEqual(expect.arrayContaining(['VAT', 'WHT']));

      expect((await c.post(AUD, `/accounting/tax/remittances/${vat.id}/remit`, { reference: 'FIRS-1', remitted_on: day(), bank_account_id: bank.id })).status).toBe(403);
      expect((await c.post(F1, `/accounting/tax/remittances/${vat.id}/remit`, { reference: '', remitted_on: day(), bank_account_id: bank.id })).status).toBe(400);
      expect((await c.post(F1, `/accounting/tax/remittances/${vat.id}/remit`, { reference: 'FIRS-1', remitted_on: '2020-01-01', bank_account_id: bank.id })).status).toBe(422);
      const done = await c.post(F1, `/accounting/tax/remittances/${vat.id}/remit`, { reference: 'FIRS-VAT-1', remitted_on: day(), bank_account_id: bank.id });
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ status: 'remitted', reference: 'FIRS-VAT-1', journal_no: expect.any(String) });
      const j = (await c.get(F1, '/accounting/journals?source_type=tax_remittance')).body.data.find((x: any) => x.source_id === vat.id);
      const net = (code: string) => j.lines.filter((l: any) => l.code === code).reduce((s: number, l: any) => s + l.debit_kobo - l.credit_kobo, 0);
      expect(net(hasVat ? '2100' : '4030')).toBe(m.output_vat_kobo);      // output VAT: from the VAT account when invoices post it, else taken out of income
      expect(net('1320')).toBe(-m.input_vat_kobo);                      // input VAT cleared
      expect(net('1010')).toBe(-m.net_vat_kobo);                        // the net goes to the tax authority
      expect((await c.post(F1, `/accounting/tax/remittances/${vat.id}/remit`, { reference: 'FIRS-VAT-1', remitted_on: day(), bank_account_id: bank.id })).status).toBe(409);
      expect((await c.post(F1, '/accounting/tax/remittances', { tax_type: 'VAT', month: thisMonth() })).status).toBe(409);
      const w = await c.post(F1, `/accounting/tax/remittances/${wht.id}/remit`, { reference: 'FIRS-WHT-1', remitted_on: day(), bank_account_id: bank.id });
      const jw = (await c.get(F1, '/accounting/journals?source_type=tax_remittance')).body.data.find((x: any) => x.source_id === wht.id);
      expect(jw.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1010', 0, wht.amount_kobo], ['2110', wht.amount_kobo, 0]]);
      expect(w.body.status).toBe('remitted');
      expect((await c.get(F1, '/accounting/tax/remittances?status=pending')).body.data.every((r: any) => r.status === 'pending')).toBe(true);
    });
  });

  // ───────── ACC-07 ─────────
  describe('payroll journal', () => {
    let month: string, pj: any;
    it('summarises HR\'s payroll export without revealing individual pay', async () => {
      month = prevMonths(2);
      const s = await c.get(F1, `/accounting/payroll/export-summary?month=${month}`);
      expect(s.status).toBe(200);
      expect(s.body).toMatchObject({ month, headcount: expect.any(Number), with_salary: 4, suggested_gross_kobo: expect.any(Number) });
      expect(s.body.suggested_gross_kobo).toBeGreaterThan(0);
      expect(JSON.stringify(s.body)).not.toMatch(/account_number|employee_no/);
      expect((await c.get(SALES, `/accounting/payroll/export-summary?month=${month}`)).status).toBe(403);
      expect((await c.get(F1, '/accounting/payroll/export-summary?month=2026-13')).status).toBe(400);
    });

    it('raises a payroll journal that needs two approvals and then posts salaries, deductions and net pay', async () => {
      const body = { month, gross_kobo: 2_000_000_00, paye_kobo: 150_000_00, pension_kobo: 160_000_00, other_deductions_kobo: 10_000_00, bank_account_id: ops.id };
      expect((await c.post(HR, '/accounting/payroll-journals', body)).status).toBe(403);
      expect((await c.post(AUD, '/accounting/payroll-journals', body)).status).toBe(403);
      expect((await c.post(F1, '/accounting/payroll-journals', { ...body, paye_kobo: 2_500_000_00 })).status).toBe(422);
      expect((await c.post(F1, '/accounting/payroll-journals', { ...body, month: '2099-01' })).status).toBe(422);
      expect((await c.post(F1, '/accounting/payroll-journals', { ...body, gross_kobo: 0 })).status).toBe(400);
      const r = await c.post(F1, '/accounting/payroll-journals', body);
      expect(r.status).toBe(201);
      pj = r.body;
      expect(pj).toMatchObject({ payroll_no: expect.stringMatching(/^PRJ-/), net_kobo: 1_680_000_00, status: 'pending' });
      expect((await c.post(F1, '/accounting/payroll-journals', body)).status).toBe(409);                 // one per month
      expect((await c.get(F1, '/accounting/journals?source_type=payroll_journal')).body.data).toHaveLength(0);
      expect((await c.post(F1, `/approvals/${pj.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post(F2, `/approvals/${pj.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.get(F1, '/accounting/payroll-journals')).body.data.find((p: any) => p.id === pj.id).status).toBe('pending');
      expect((await c.post(COO, `/approvals/${pj.approval_request_id}/approve`, {})).status).toBe(201);
      const posted = (await c.get(F1, '/accounting/payroll-journals')).body.data.find((p: any) => p.id === pj.id);
      expect(posted).toMatchObject({ status: 'posted', journal_no: expect.any(String) });
      const j = (await c.get(F1, '/accounting/journals?source_type=payroll_journal')).body.data[0];
      expect(j.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['2060', 0, 1_680_000_00], ['2120', 0, 160_000_00], ['2130', 0, 160_000_00], ['6010', 2_000_000_00, 0]]);      // net pay is owed to staff until it is paid
      const paid = await c.post(F1, `/accounting/payroll-journals/${pj.id}/pay`, { paid_from_code: '1011' });
      expect(paid.status).toBe(201); expect(paid.body.status).toBe('paid');
      const pay = (await c.get(F1, '/accounting/journals?source_type=payroll_payment')).body.data[0];
      expect(pay.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1011', 0, 1_680_000_00], ['2060', 1_680_000_00, 0]]);
      expect((await c.post(F1, `/accounting/payroll-journals/${pj.id}/pay`, {})).status).toBe(409);
      expect(posted.export_snapshot.headcount).toBeGreaterThan(0);
    });

    it('can be rejected, which leaves nothing in the ledger and lets the month be raised again', async () => {
      const m2 = prevMonths(3);
      const r = await c.post(F1, '/accounting/payroll-journals', { month: m2, gross_kobo: 1_000_000_00, bank_account_id: ops.id });
      expect((await c.post(F2, `/approvals/${r.body.approval_request_id}/reject`, { comment: 'Totals look wrong' })).status).toBe(201);
      expect((await c.get(F1, '/accounting/payroll-journals?status=rejected')).body.data).toHaveLength(1);
      expect((await c.post(F1, '/accounting/payroll-journals', { month: m2, gross_kobo: 900_000_00, bank_account_id: ops.id })).status).toBe(201);
    });
  });

  // ───────── ACC-08 / OPS-14 ─────────
  describe('fixed assets', () => {
    let asset: any, emps: any[];
    it('shows the register to finance, HR, property, executives and the auditor but not to sales', async () => {
      for (const u of [F1, HR, PROP, COO, AUD]) expect((await c.get(u, '/accounting/assets')).status).toBe(200);
      expect((await c.get(SALES, '/accounting/assets')).status).toBe(403);
      const list = (await c.get(F1, '/accounting/assets')).body.data;
      expect(list.length).toBeGreaterThanOrEqual(6);
      const hilux = list.find((a: any) => a.name.startsWith('Toyota'));
      expect(hilux).toMatchObject({ asset_tag: expect.stringMatching(/^FA-/), category: 'Vehicle', location: 'Head office, Lagos', monthly_depreciation_kobo: Math.round(4_000_000_00 / 60), nbv_kobo: hilux.cost_kobo - hilux.accumulated_kobo });
      expect(hilux.accumulated_kobo).toBeGreaterThan(700_000_00);                            // opening depreciation plus last month's run
      expect(list.find((a: any) => a.holder_name)).toBeTruthy();
      const sum = (await c.get(F1, '/accounting/assets/summary')).body;
      expect(sum).toMatchObject({ active: expect.any(Number), assigned: expect.any(Number) });
    });

    it('pays for an asset from a bank account in the chart even when no bank record has been added', async () => {
      const body = { name: 'Generator', category: 'Equipment', acquired_on: day(), cost_kobo: 500_000_00, residual_kobo: 0, life_months: 24, funding: 'bank' };
      expect((await c.post(F1, '/accounting/assets', { ...body, paid_from_code: '4000' })).status).toBe(422);   // not a bank account
      const r = await c.post(F1, '/accounting/assets', { ...body, paid_from_code: '1011' });
      expect(r.status).toBe(201);
      const j = (await c.get(F1, '/accounting/journals?limit=5')).body;
      expect(JSON.stringify(j)).toContain('Generator');
    });

    it('adds an asset, posting its purchase to the ledger, and validates the inputs', async () => {
      const body = { name: 'Projector', category: 'Equipment', location: 'Boardroom', acquired_on: day(), cost_kobo: 1_200_000_00, residual_kobo: 0, life_months: 12, funding: 'bank', bank_account_id: ops.id };
      expect((await c.post(HR, '/accounting/assets', body)).status).toBe(403);
      expect((await c.post(AUD, '/accounting/assets', body)).status).toBe(403);
      expect((await c.post(F1, '/accounting/assets', { ...body, residual_kobo: 2_000_000_00 })).status).toBe(422);
      expect((await c.post(F1, '/accounting/assets', { ...body, category: 'Boat' })).status).toBe(400);
      expect((await c.post(F1, '/accounting/assets', { ...body, bank_account_id: undefined })).status).toBe(422);
      expect((await c.post(F1, '/accounting/assets', { ...body, opening_accumulated_kobo: 1 })).status).toBe(422);
      const r = await c.post(F1, '/accounting/assets', body);
      expect(r.status).toBe(201);
      asset = r.body;
      const j = (await c.get(F1, '/accounting/journals?source_type=asset_purchase')).body.data.find((x: any) => x.source_id === asset.id);
      expect(j.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1011', 0, 1_200_000_00], ['1520', 1_200_000_00, 0]]);
      expect((await c.patch(F1, `/accounting/assets/${asset.id}`, { location: 'Training room', life_months: 24 })).body).toMatchObject({ location: 'Training room', life_months: 24 });
      await c.patch(F1, `/accounting/assets/${asset.id}`, { life_months: 12 });
    });

    it('previews and posts the monthly straight-line depreciation once, and fixes the life afterwards', async () => {
      const pv = (await c.get(F1, `/accounting/asset-depreciation/preview?month=${thisMonth()}`)).body;
      expect(pv.items.find((i: any) => i.asset_id === asset.id).amount_kobo).toBe(100_000_00);
      expect((await c.post(AUD, '/accounting/asset-depreciation/run', { month: thisMonth() })).status).toBe(403);
      expect((await c.post(F1, '/accounting/asset-depreciation/run', { month: prevMonths(-2) })).status).toBe(422);        // not started yet
      const run = await c.post(F1, '/accounting/asset-depreciation/run', { month: thisMonth() });
      expect(run.status).toBe(201);
      expect(run.body.total_kobo).toBe(pv.total_kobo);
      const j = (await c.get(F1, '/accounting/journals?source_type=depreciation')).body.data.find((x: any) => x.id === run.body.journal_id);
      expect(j.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1590', 0, pv.total_kobo], ['6700', pv.total_kobo, 0]]);
      expect((await c.post(F1, '/accounting/asset-depreciation/run', { month: thisMonth() })).status).toBe(409);            // already posted
      const a = (await c.get(F1, `/accounting/assets/${asset.id}`)).body;
      expect(a).toMatchObject({ accumulated_kobo: 100_000_00, nbv_kobo: 1_100_000_00, months_remaining: 11 });
      expect(a.depreciation[0]).toMatchObject({ period_month: thisMonth(), amount_kobo: 100_000_00 });
      expect((await c.patch(F1, `/accounting/assets/${asset.id}`, { life_months: 24 })).status).toBe(409);
      expect((await c.get(F1, '/accounting/assets/summary')).body.pending_assets).toBe(0);
    });

    it('assigns an asset to staff with history, reassigns and takes it back', async () => {
      emps = (await c.get(HR, '/accounting/asset-assignees')).body.data;
      expect(emps.length).toBeGreaterThan(5);
      expect(emps[0]).not.toHaveProperty('salary_kobo');
      expect((await c.get(SALES, '/accounting/asset-assignees')).status).toBe(403);
      expect((await c.post(SALES, `/accounting/assets/${asset.id}/assign`, { employee_id: emps[0].id })).status).toBe(403);
      expect((await c.post(AUD, `/accounting/assets/${asset.id}/assign`, { employee_id: emps[0].id })).status).toBe(403);
      expect((await c.post(HR, `/accounting/assets/${asset.id}/assign`, { employee_id: '00000000-0000-0000-0000-000000000000' })).status).toBe(404);
      const one = await c.post(HR, `/accounting/assets/${asset.id}/assign`, { employee_id: emps[0].id, condition: 'New' });
      expect(one.status).toBe(201);
      expect(one.body.holder_name).toBe(emps[0].full_name);
      expect((await c.post(PROP, `/accounting/assets/${asset.id}/assign`, { employee_id: emps[0].id })).status).toBe(409);       // already theirs
      const two = await c.post(PROP, `/accounting/assets/${asset.id}/assign`, { employee_id: emps[1].id, note: 'Moved to the new office' });
      expect(two.body.holder_name).toBe(emps[1].full_name);
      expect(two.body.assignments).toHaveLength(2);
      expect(two.body.assignments.find((h: any) => h.employee_id === emps[0].id).returned_on).toBeTruthy();
      expect((await c.get(HR, `/accounting/assets?assigned_to=${emps[1].id}`)).body.data.map((a: any) => a.id)).toContain(asset.id);
      const back = await c.post(HR, `/accounting/assets/${asset.id}/return`, { condition: 'Scratched lens' });
      expect(back.body.holder_name).toBeNull();
      expect(back.body.assignments.find((h: any) => h.employee_id === emps[1].id)).toMatchObject({ condition_in: 'Scratched lens' });
      expect((await c.post(HR, `/accounting/assets/${asset.id}/return`, {})).status).toBe(409);
    });

    it('disposes of an asset, posting the gain or loss, and refuses a second disposal or a new assignment', async () => {
      expect((await c.post(HR, `/accounting/assets/${asset.id}/dispose`, { disposed_on: day(), proceeds_kobo: 1, reason: 'Sold it' })).status).toBe(403);
      expect((await c.post(F1, `/accounting/assets/${asset.id}/dispose`, { disposed_on: day(), proceeds_kobo: 1_300_000_00, reason: 'Sold it' })).status).toBe(422);   // which bank account?
      expect((await c.post(F1, `/accounting/assets/${asset.id}/dispose`, { disposed_on: '2001-01-01', proceeds_kobo: 0, reason: 'Sold it' })).status).toBe(422);
      const d = await c.post(F1, `/accounting/assets/${asset.id}/dispose`, { disposed_on: day(), proceeds_kobo: 1_300_000_00, bank_account_id: ops.id, reason: 'Sold to staff' });
      expect(d.status).toBe(201);
      expect(d.body).toMatchObject({ status: 'disposed', gain_kobo: 200_000_00 });
      const j = (await c.get(F1, '/accounting/journals?source_type=asset_disposal')).body.data.find((x: any) => x.source_id === asset.id);
      expect(j.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1011', 1_300_000_00, 0], ['1520', 0, 1_200_000_00], ['1590', 100_000_00, 0], ['4090', 0, 200_000_00]]);
      expect((await c.post(F1, `/accounting/assets/${asset.id}/dispose`, { disposed_on: day(), proceeds_kobo: 0, reason: 'Again' })).status).toBe(409);
      expect((await c.post(HR, `/accounting/assets/${asset.id}/assign`, { employee_id: emps[0].id })).status).toBe(409);
      expect((await c.get(F1, '/accounting/assets?status=disposed')).body.data).toHaveLength(1);
      // the preview no longer includes it
      expect((await c.get(F1, `/accounting/asset-depreciation/preview?month=${thisMonth()}`)).body.items.find((i: any) => i.asset_id === asset.id)).toBeUndefined();
    });

    it('registers an asset that was already on the books without posting, and one brought in with opening balances', async () => {
      const n0 = (await c.get(F1, '/accounting/journals?source_type=asset_purchase&limit=500')).body.data.length;
      const none = await c.post(F1, '/accounting/assets', { name: 'Old printer', category: 'IT equipment', acquired_on: '2024-05-01', cost_kobo: 300_000_00, life_months: 36, funding: 'none' });
      expect(none.status).toBe(201);
      expect((await c.get(F1, '/accounting/journals?source_type=asset_purchase&limit=500')).body.data).toHaveLength(n0);
      const open = await c.post(F1, '/accounting/assets', { name: 'Old van', category: 'Vehicle', acquired_on: '2024-05-01', cost_kobo: 2_400_000_00, life_months: 48, funding: 'opening', opening_accumulated_kobo: 600_000_00 });
      expect(open.body).toMatchObject({ accumulated_kobo: 600_000_00, nbv_kobo: 1_800_000_00 });
      const j = (await c.get(F1, '/accounting/journals?source_type=asset_purchase&limit=500')).body.data.find((x: any) => x.source_id === open.body.id);
      expect(j.lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1520', 2_400_000_00, 0], ['1590', 0, 600_000_00], ['3010', 600_000_00, 0], ['3010', 0, 2_400_000_00]].sort());
      // the next run catches up the months not yet depreciated
      const pv = (await c.get(F1, `/accounting/asset-depreciation/preview?month=${thisMonth()}`)).body;
      expect(pv.items.find((i: any) => i.asset_id === none.body.id).amount_kobo).toBeGreaterThan(300_000_00 / 36);
    });
  });

  it('keeps every accounting figure inside the company of the signed-in person (tenancy)', async () => {
    const mdToken = (await c.post(MD, '/auth/switch-company', { company_id: (await c.db.system(`SELECT id FROM companies WHERE code = 'TRF'`)).rows[0].id })).body.access_token;
    const r = await c.http.get('/accounting/vendors').set('authorization', `Bearer ${mdToken}`);
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(0);
    expect((await c.http.get('/accounting/assets').set('authorization', `Bearer ${mdToken}`)).body.data).toHaveLength(0);
    const other = (await c.http.get('/accounting/bank-accounts').set('authorization', `Bearer ${mdToken}`)).body.data;      // the other company has only its own banks, none of this company's
    const mine = (await c.get(F1, '/accounting/bank-accounts')).body.data.map((x: any) => x.id);
    expect(other.filter((x: any) => mine.includes(x.id))).toHaveLength(0);
  });
});
