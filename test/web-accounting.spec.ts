import { boot, Ctx } from './helpers';
import { seedInvoices } from './acc-invoices';

const F1 = 'finance1@triconna.demo', F2 = 'finance2@triconna.demo', COO = 'coo@triconna.demo', MD = 'md@triconna.demo', AUD = 'auditor@triconna.demo';
const SALES = 'sales1@triconna.demo', HR = 'hr@triconna.demo', PROP = 'property@triconna.demo';
const day = (n = 0) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** Accounting beyond the ledger: payables, bank, cash flow, consolidation, period close, tax, payroll journal, fixed assets. */
describe('Accounting: payables (ACC-02)', () => {
  let c: Ctx;
  let vendor: any, bank: any;
  beforeAll(async () => {
    c = await boot();
    // opening an accounting screen in demo mode creates the demo vendors, statement, assets ...
    expect((await c.get(F1, '/accounting/vendors')).status).toBe(200);
    bank = (await c.get(F1, '/accounting/bank-accounts')).body.data.find((b: any) => b.ledger_account_code === '1010');
  });
  afterAll(async () => { await c.app.close(); });

  it('lists the seeded vendors, with their bank details and approval status, to finance, executives and the auditor but not sales', async () => {
    const vs = (await c.get(F1, '/accounting/vendors')).body.data;
    expect(vs.length).toBeGreaterThanOrEqual(5);
    expect(vs.find((v: any) => v.name === 'Prime Office Supplies Ltd')).toMatchObject({ status: 'approved', bank_account_no: '0112233445', vendor_no: expect.stringMatching(/^VND-/) });
    expect(vs.find((v: any) => v.name.startsWith('Guardline'))).toMatchObject({ status: 'approved' });   // raised by a finance officer, so released by migration 080
    expect((await c.get(COO, '/accounting/vendors')).status).toBe(200);
    expect((await c.get(AUD, '/accounting/vendors')).status).toBe(200);
    expect((await c.get(SALES, '/accounting/vendors')).status).toBe(403);
  });

  it('creates a vendor that must be approved by a second officer before bills can be raised for it', async () => {
    expect((await c.post(SALES, '/accounting/vendors', { name: 'Nope Ltd' })).status).toBe(403);
    expect((await c.post(AUD, '/accounting/vendors', { name: 'Nope Ltd' })).status).toBe(403);
    expect((await c.post(F1, '/accounting/vendors', { name: 'x' })).status).toBe(400);
    const r = await c.post(F1, '/accounting/vendors', { name: 'Cleanwell Facilities', wht_applies: true, payment_terms_days: 21, bank_name: 'Demo Bank', bank_account_no: '0999888777' });
    expect(r.status).toBe(201);
    vendor = r.body;
    expect(vendor).toMatchObject({ status: 'approved', approval_request_id: null });                            // Finance is the approver, so a supplier a finance officer enters is approved on entry
    expect((await c.post(F1, '/accounting/vendors', { name: 'cleanwell facilities' })).status).toBe(409);
    const bill = { vendor_id: vendor.id, description: 'Cleaning', bill_date: day(-1), lines: [{ description: 'Monthly cleaning', quantity: 1, unit_cost_kobo: 100000 }] };
    expect((await c.post(F1, '/accounting/bills', bill)).status).toBe(201);
    // a supplier entered by anyone who is not Finance waits for a finance officer, who cannot be the one who entered it
    const other = (await c.post('admin@triconna.demo', '/accounting/vendors', { name: 'Admin Entered Ltd' })).body;
    expect(other).toMatchObject({ status: 'pending', approval_request_id: expect.any(String) });
    expect((await c.post('admin@triconna.demo', `/approvals/${other.approval_request_id}/approve`, {})).status).toBe(403);
    expect((await c.post(F1, `/approvals/${other.approval_request_id}/approve`, {})).status).toBe(201);
    expect((await c.get(F1, `/accounting/vendors/${other.id}`)).body.status).toBe('approved');
  });

  it('lets a department put a supplier forward, which a finance officer then approves', async () => {
    const SM = 'sales.manager@triconna.demo';
    expect((await c.post(SM, '/accounting/vendors', { name: 'Dept Direct Ltd' })).status).toBe(403);   // the supplier ledger itself stays with Finance
    const p = await c.post(SM, '/accounting/suppliers/propose', { name: 'Billboard Works Ltd', category: 'Signage', bank_name: 'GTBank', bank_account_no: '0123456780' });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ status: 'pending', approval_request_id: expect.any(String) });
    expect((await c.post(SM, `/approvals/${p.body.approval_request_id}/approve`, {})).status).toBe(403);   // the proposer can't approve their own
    const mine = (await c.get(SM, '/accounting/suppliers/mine')).body.data;
    expect(mine.find((v: any) => v.name === 'Billboard Works Ltd')).toMatchObject({ status: 'pending' });
    expect(mine.find((v: any) => v.name === 'Prime Office Supplies Ltd')).toBeUndefined();   // only their own
    expect((await c.post(F1, `/approvals/${p.body.approval_request_id}/approve`, {})).status).toBe(201);
    expect((await c.get(SM, '/accounting/suppliers/mine')).body.data.find((v: any) => v.name === 'Billboard Works Ltd').status).toBe('approved');
    expect((await c.post(AUD, '/accounting/suppliers/propose', { name: 'Auditor Pick Ltd' })).status).toBe(403);
  });

  it("approves a finance officer's own supplier changes as they are made", async () => {
    const r = await c.patch(F1, `/accounting/vendors/${vendor.id}`, { phone: '08000000001' });
    expect(r.body.status).toBe('approved');
    const b = await c.patch(F1, `/accounting/vendors/${vendor.id}`, { bank_account_no: '0111111111' });
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ status: 'approved' });                                                          // a finance officer's own change needs no second approval
    expect(b.body.approval_request_id).toBeUndefined();
    expect((await c.get(F1, `/accounting/vendors/${vendor.id}`)).body.bank_account_no).toBe('0111111111');
  });

  it('records a bill with lines at the company VAT and WHT rates, and posts expense and payable only once approved', async () => {
    const before = (await c.get(F1, '/accounting/trial-balance')).body;
    const r = await c.post(F1, '/accounting/bills', {
      vendor_id: vendor.id, vendor_invoice_no: 'CF-001', description: 'Cleaning, October', bill_date: day(-2), vat_applies: true,
      lines: [{ description: 'Office cleaning', quantity: 2, unit_cost_kobo: 500_000_00 }, { description: 'Consumables', quantity: 1, unit_cost_kobo: 100_000_00, expense_account_code: '6100' }],
    });
    expect(r.status).toBe(201);
    const bill = r.body;
    // 1,100,000 naira; VAT 7.5% = 82,500; WHT 5% = 55,000 (this vendor has WHT); net = 1,127,500
    expect(bill).toMatchObject({ bill_no: expect.stringMatching(/^BILL-/), amount_kobo: 1_100_000_00, vat_kobo: 82_500_00, wht_kobo: 55_000_00, net_kobo: 1_127_500_00, status: 'pending' });
    const mid = (await c.get(F1, '/accounting/trial-balance')).body;
    expect(mid.totals).toEqual(before.totals);                                                        // nothing posted yet
    expect((await c.post(F1, '/accounting/bills', { vendor_id: vendor.id, vendor_invoice_no: 'cf-001', description: 'Dup', bill_date: day(), lines: [{ description: 'x', unit_cost_kobo: 100 }] })).status).toBe(409);
    const detail = (await c.get(F1, `/accounting/bills/${bill.id}`)).body;
    expect(detail.lines).toHaveLength(2);
    // over 1,000,000 naira: finance review, then an executive
    const ap = (await c.get(F1, `/approvals/${bill.approval_request_id}`)).body;
    expect(ap.steps.map((s: any) => s.role)).toEqual(['finance_officer', 'company_executive']);
    expect((await c.post(F2, `/approvals/${bill.approval_request_id}/approve`, {})).status).toBe(201);
    expect((await c.get(F1, `/accounting/bills/${bill.id}`)).body.status).toBe('pending');
    expect((await c.post(COO, `/approvals/${bill.approval_request_id}/approve`, {})).status).toBe(201);
    const posted = (await c.get(F1, `/accounting/bills/${bill.id}`)).body;
    expect(posted.status).toBe('approved');
    const j = (await c.get(F1, '/accounting/journals?source_type=bill&limit=50')).body.data.find((x: any) => x.source_id === bill.id);
    const byCode = (code: string) => j.lines.filter((l: any) => l.code === code).reduce((s: number, l: any) => s + l.debit_kobo - l.credit_kobo, 0);
    expect(byCode('6200')).toBe(1_000_000_00); expect(byCode('6100')).toBe(100_000_00); expect(byCode('1320')).toBe(82_500_00);
    expect(byCode('2010')).toBe(-1_127_500_00); expect(byCode('2110')).toBe(-55_000_00);
    // the vendor's price history picks up the lines
    const v = (await c.get(F1, `/accounting/vendors/${vendor.id}`)).body;
    expect(v.prices.map((p: any) => p.item)).toContain('Office cleaning');
    expect(v.payable_kobo).toBe(1_127_500_00);
    (global as any).__bill = posted;
  });

  it('validates bills', async () => {
    const base = { vendor_id: vendor.id, description: 'Test bill', bill_date: day(), lines: [{ description: 'x', unit_cost_kobo: 1000 }] };
    expect((await c.post(F1, '/accounting/bills', { ...base, lines: [] })).status).toBe(400);
    expect((await c.post(F1, '/accounting/bills', { ...base, bill_date: '01/01/2026' })).status).toBe(400);
    expect((await c.post(F1, '/accounting/bills', { ...base, lines: [{ description: 'x', unit_cost_kobo: 1000, expense_account_code: '4010' }] })).status).toBe(422);
    expect((await c.post(F1, '/accounting/bills', { ...base, lines: [{ description: 'x', unit_cost_kobo: 1000, expense_account_code: '9999' }] })).status).toBe(422);
    expect((await c.post(F1, '/accounting/bills', { ...base, due_date: day(-30) })).status).toBe(422);
    expect((await c.post(SALES, '/accounting/bills', base)).status).toBe(403);
  });

  it('schedules and pays a bill against a bank account, posting payable against the bank, and tracks part payments', async () => {
    const bill = (global as any).__bill;
    expect((await c.post(F1, `/accounting/bills/${bill.id}/schedule`, { scheduled_for: day(3), bank_account_id: bank.id, amount_kobo: 2_000_000_00 })).status).toBe(422);   // more than owed
    const s = await c.post(F1, `/accounting/bills/${bill.id}/schedule`, { scheduled_for: day(3), bank_account_id: bank.id, amount_kobo: 500_000_00 });
    expect(s.status).toBe(201);
    expect((await c.get(F1, '/accounting/bill-payments?status=scheduled')).body.data.map((p: any) => p.id)).toContain(s.body.id);
    expect((await c.post(AUD, `/accounting/bill-payments/${s.body.id}/pay`, {})).status).toBe(403);
    const paid = await c.post(F1, `/accounting/bill-payments/${s.body.id}/pay`, { paid_on: day(), reference: 'TRF-1' });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ bill_status: 'approved', paid_kobo: 500_000_00 });
    expect((await c.post(F1, `/accounting/bill-payments/${s.body.id}/pay`, {})).status).toBe(409);
    const j = (await c.get(F1, '/accounting/journals?source_type=bill_payment&limit=50')).body.data.find((x: any) => x.source_id === s.body.id);
    expect(j.lines.map((l: any) => l.code).sort()).toEqual(['1010', '2010']);
    // pay the rest now
    const rest = await c.post(F1, `/accounting/bills/${bill.id}/pay`, { bank_account_id: bank.id, reference: 'TRF-2' });
    expect(rest.body).toMatchObject({ bill_status: 'paid', paid_kobo: 1_127_500_00 });
    expect((await c.post(F1, `/accounting/bills/${bill.id}/pay`, { bank_account_id: bank.id })).status).toBe(409);
    const cancelled = await c.post(F1, `/accounting/bills/${(await c.get(F1, '/accounting/bills?status=approved')).body.data[0].id}/schedule`, { scheduled_for: day(5), bank_account_id: bank.id });
    expect((await c.post(F1, `/accounting/bill-payments/${cancelled.body.id}/cancel`)).body.status).toBe('cancelled');
  });

  it('gives a vendor statement with a running balance', async () => {
    const st = (await c.get(F1, `/accounting/vendors/${vendor.id}/statement`)).body;
    expect(st.lines.map((l: any) => l.kind)).toEqual(['bill', 'payment', 'payment']);
    expect(st.total_billed_kobo).toBe(1_127_500_00);
    expect(st.closing_balance_kobo).toBe(0);
    expect((await c.get(F1, `/accounting/vendors/${vendor.id}/statement?from=bad`)).status).toBe(400);
  });

  it('returns a bill for changes, lets its maker revise and resubmit, and voids unapproved bills only', async () => {
    const mk = async () => (await c.post(F1, '/accounting/bills', { vendor_id: vendor.id, description: 'Ad hoc', bill_date: day(), lines: [{ description: 'Item', unit_cost_kobo: 10_000_00 }] })).body;
    const b = await mk();
    expect((await c.post(F2, `/approvals/${b.approval_request_id}/return`, {})).status).toBe(400);           // a comment is needed
    expect((await c.post(F2, `/approvals/${b.approval_request_id}/return`, { comment: 'Wrong account' })).status).toBe(201);
    expect((await c.get(F1, `/accounting/bills/${b.id}`)).body.status).toBe('returned');
    expect((await c.put(F2, `/accounting/bills/${b.id}`, { vendor_id: vendor.id, description: 'Ad hoc', bill_date: day(), lines: [{ description: 'Item', unit_cost_kobo: 1 }] })).status).toBe(409);
    const rev = await c.put(F1, `/accounting/bills/${b.id}`, { vendor_id: vendor.id, description: 'Ad hoc (fixed)', bill_date: day(), lines: [{ description: 'Item', unit_cost_kobo: 20_000_00, expense_account_code: '6100' }] });
    expect(rev.status).toBe(200);
    expect(rev.body).toMatchObject({ status: 'pending', amount_kobo: 20_000_00 });
    const b2 = await mk();
    expect((await c.post(AUD, `/accounting/bills/${b2.id}/void`, { reason: 'No longer needed' })).status).toBe(403);
    expect((await c.post(F1, `/accounting/bills/${b2.id}/void`, { reason: 'x' })).status).toBe(400);
    expect((await c.post(F1, `/accounting/bills/${b2.id}/void`, { reason: 'Entered twice' })).body.status).toBe('void');
    const approved = (global as any).__bill;
    expect((await c.post(F1, `/accounting/bills/${approved.id}/void`, { reason: 'Changed my mind' })).status).toBe(409);
  });

  it('shows what is owed by age, and receivables from the invoices table when the finance area has it', async () => {
    const aging = (await c.get(F1, '/accounting/payables/aging')).body;
    expect(aging.total_kobo).toBeGreaterThan(0);
    expect(aging.items.some((i: any) => i.bucket === '31_60' || i.bucket === '1_30')).toBe(true);           // the seeded overdue internet bill
    expect((await c.get(F1, '/accounting/receivables')).body.available).toBe(true);
    await seedInvoices(c, [
      { no: 'INV-1', customer: 'Acme Ltd', type: 'consultancy', issue: day(-70), due: day(-50), total: 1075000, paid: 0, status: 'issued' },
      { no: 'INV-2', customer: 'Beta Ltd', type: 'rent', issue: day(-70), due: day(10), total: 500000, paid: 200000, status: 'part_paid' },
      { no: 'INV-3', customer: 'Gamma', type: 'rent', issue: day(-70), due: day(10), total: 900000, paid: 900000, status: 'paid' },
      { no: 'INV-4', customer: 'Delta', type: 'rent', issue: day(-70), due: day(10), total: 100000, paid: 0, status: 'draft' },
      { no: 'INV-5', customer: 'Void Co', type: 'rent', issue: day(-70), due: day(10), total: 100000, paid: 0, status: 'void' },
    ]);
    const rec = (await c.get(F1, '/accounting/receivables')).body;
    expect(rec).toMatchObject({ available: true, count: 2, total_kobo: 1_075_000 + 300_000, overdue_kobo: 1_075_000 });
    expect(rec.buckets['31_60'].total_kobo).toBe(1_075_000);
    expect(rec.buckets.current.total_kobo).toBe(300_000);
  });
});
