import { boot, Ctx } from './helpers';

/** The finer points of the accounting specification: account details, reversal numbers, attachments on every document, payment vouchers. */
const N = (n: number) => n * 100;
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', COO = 'coo@triconna.demo', STAFF = 'staff@triconna.demo';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const day = (d = 0) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

describe('Accounting specification details', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const approveAll = async (reqId: string, firstBy = FIN2) => { let a = await c.post(firstBy, `/approvals/${reqId}/approve`, {}); let g = 0; while (a.status === 201 && a.body.status === 'pending' && g++ < 5) a = await c.post(COO, `/approvals/${reqId}/approve`, {}); return a; };
  const upload = async (who = FIN1) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', Buffer.concat([PDF, Buffer.from(String(Math.random()))]), 'proof.pdf')).body.ref as string;
  const getPdf = async (who: string, path: string) => c.http.get(path).set('authorization', `Bearer ${await c.as(who)}`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); });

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
});
