import { boot, Ctx, freshPlot } from './helpers';

/** The accounting follow-ups: tax codes on lines, filed periods locked, refunds with charges, the current part of a loan, packs built in the background, client PDFs and email, a transfer from a statement line. */
const N = (n: number) => n * 100;
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', ADMIN = 'admin@triconna.demo', STAFF = 'staff@triconna.demo', OPS = 'opsdirector@triconna.demo', SM = 'sales.manager@triconna.demo';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('Accounting follow-ups', () => {
  let c: Ctx; let vendor: any, whtVendor: any;
  const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
  const snap = async (...codes: string[]) => Object.fromEntries(await Promise.all(codes.map(async (k) => [k, await bal(k)])));
  const mkVendor = async (name: string, wht: boolean) => { const r = (await c.post(FIN1, '/accounting/vendors', { name, wht_applies: wht, payment_terms_days: 14 })).body; if (r.approval_request_id) await c.post(FIN2, `/approvals/${r.approval_request_id}/approve`, {}); return r; };
  const upload = async () => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(FIN1)}`).attach('file', Buffer.concat([PDF, Buffer.from(String(Math.random()))]), 'filing-receipt.pdf')).body.ref as string;

  beforeAll(async () => { c = await boot(); vendor = await mkVendor('Tax Line Supplies', false); whtVendor = await mkVendor('Withholding Supplies', true); });
  afterAll(async () => { await c.app.close(); });

  it('puts a tax code on each bill line: Standard is taxed, Exempt and Zero-rated are not', async () => {
    const line = (tax_code?: string) => ({ description: 'Item', quantity: 1, unit_cost_kobo: N(100_000), tax_code });
    const r = await c.post(FIN1, '/accounting/bills', { vendor_id: vendor.id, description: 'Mixed', bill_date: '2025-03-10', vat_applies: false, lines: [line('VAT Standard'), line('VAT Exempt'), line('VAT Zero-rated')] });
    expect(r.status).toBe(201); expect(r.body.vat_kobo).toBe(N(7_500)); expect(r.body.amount_kobo).toBe(N(300_000));
    expect((await c.post(FIN1, '/accounting/bills', { vendor_id: vendor.id, description: 'Bad code', bill_date: '2025-03-11', vat_applies: false, lines: [line('VAT Nonsense')] })).status).toBe(422);
    expect((await c.post(FIN1, '/accounting/bills', { vendor_id: vendor.id, description: 'WHT is not VAT', bill_date: '2025-03-11', vat_applies: false, lines: [line('WHT Standard')] })).status).toBe(422);
    const plain = await c.post(FIN1, '/accounting/bills', { vendor_id: vendor.id, description: 'Old way', bill_date: '2025-03-12', vat_applies: true, lines: [line()] });
    expect(plain.body.vat_kobo).toBe(N(7_500));                                      // a line with no code follows the bill's VAT setting, as before
  });

  it('puts a tax code on each invoice line', async () => {
    const inv = await c.post(FIN1, '/invoices', { customer_name: 'Mixed Customer Ltd', income_type: 'consultancy', lines: [{ description: 'Advice', unit_price_kobo: N(100_000), tax_code: 'VAT Exempt' }, { description: 'Survey', unit_price_kobo: N(100_000), tax_code: 'VAT Standard' }] });
    expect(inv.status).toBe(201); expect(inv.body).toMatchObject({ subtotal_kobo: N(200_000), vat_kobo: N(7_500), total_kobo: N(207_500) });
  });

  it('locks a tax period once it is filed: no VAT or WHT entry can be added, and the filing receipt stays with it', async () => {
    const co = await c.companyId(); const bank = (await c.get(FIN1, '/accounting/bank-accounts')).body.data.find((b: any) => b.ledger_account_code === '1010');
    await c.db.system(`INSERT INTO tax_remittances (company_id, tax_type, period_month, amount_kobo, due_date, status) VALUES ($1,'WHT','2025-05',100000,'2025-06-21','pending'), ($1,'VAT','2025-05',100000,'2025-06-21','remitted')`, [co]);
    const wht = (await c.db.system(`SELECT id FROM tax_remittances WHERE tax_type = 'WHT' AND period_month = '2025-05'`)).rows[0].id;
    const bill = (d: string, v: any, vat: boolean) => c.post(FIN1, '/accounting/bills', { vendor_id: v.id, description: 'May', bill_date: d, vat_applies: vat, lines: [{ description: 'x', quantity: 1, unit_cost_kobo: N(50_000) }] });
    expect((await bill('2025-05-10', whtVendor, false)).status).toBe(201);                         // not filed yet: allowed
    const rem = await c.post(FIN1, `/accounting/tax/remittances/${wht}/remit`, { reference: 'FIRS-WHT-0525', remitted_on: '2025-06-10', bank_account_id: bank.id, receipt_file: await upload() });
    expect(rem.status).toBe(201); expect(rem.body.receipt_file_id).toBeTruthy();
    expect((await c.get(FIN1, `/files/${rem.body.receipt_file_id}`)).status).toBeLessThan(500);
    const locked = await bill('2025-05-12', whtVendor, false);
    expect(locked.status).toBe(409); expect(JSON.stringify(locked.body)).toContain('WHT for 2025-05');
    expect((await bill('2025-05-12', vendor, false)).status).toBe(201);                              // no WHT on this one: the period is only locked for what was filed
    expect((await bill('2025-05-13', vendor, true)).status).toBe(409);                               // VAT for May was filed
    const draft = (await c.post(FIN1, '/invoices', { customer_name: 'Late VAT Ltd', income_type: 'consultancy', add_vat: true, lines: [{ description: 'Fee', unit_price_kobo: N(10_000) }] })).body;
    expect((await c.post(FIN1, `/invoices/${draft.id}/issue`, { issue_date: '2025-05-20' })).status).toBe(409);
  });

  it('refunds what was paid less the contract\'s charges, from the chosen bank, and puts the plot back into inventory', async () => {
    const plot = await freshPlot(c, 31); await c.db.system(`UPDATE plots SET cost_kobo = $2 WHERE id = $1`, [plot.id, N(300_000)]);
    const lead = (await c.post(ADMIN, '/leads', { name: 'Refund Client', phone: '08074440001' })).body;
    const sale = (await c.post(ADMIN, `/leads/${lead.id}/convert`, { plot_id: plot.id, price_kobo: N(1_000_000) })).body.sale;
    expect((await c.webhook('payment.confirmed', { payment_id: `rf-${Date.now()}`, sale_ref: sale.sale_no, amount_kobo: N(400_000), paid_on: new Date().toISOString().slice(0, 10), receipt_ref: 'RCT-RF' })).status).toBe(200);
    const b = await snap('1012', '4030', '1200', '5010');
    expect((await c.post(SM, `/sales/${sale.id}/requests`, { type: 'revocation', reason: 'Client withdrew', charges_kobo: N(500_000) })).status).toBe(422);          // charges cannot exceed what was paid
    const r = await c.post(SM, `/sales/${sale.id}/requests`, { type: 'revocation', reason: 'Client withdrew', charges_kobo: N(50_000), refund_from_code: '1012' });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ refund_kobo: N(350_000), charges_kobo: N(50_000) });
    expect((await c.post(OPS, `/approvals/${r.body.approval_id}/approve`, {})).status).toBe(201);
    const a = await snap('1012', '4030', '1200', '5010');
    expect(a['1012'] - b['1012']).toBe(-N(350_000)); expect(a['4030'] - b['4030']).toBe(N(50_000));
    expect(a['1200'] - b['1200']).toBe(N(300_000)); expect(a['5010'] - b['5010']).toBe(-N(300_000));
    const row = (await c.get(SM, `/sale-requests/${r.body.id}`)).body; expect(row.result).toMatchObject({ refund_kobo: N(350_000), charges_kobo: N(50_000) });
  });

  it('shows the part of a loan due within twelve months as current', async () => {
    const loan = (await c.post(FIN1, '/accounting/loans', { lender: 'Current Portion Bank', principal_kobo: N(12_000_000), start_date: new Date().toISOString().slice(0, 10), annual_rate_pct: 12, months: 36, funding: 'bank', funded_to_code: '1010' })).body;
    expect(loan.schedule).toHaveLength(36);
    const bs = (await c.get(FIN1, '/accounting/reports/balance-sheet')).body.current;
    const first12 = loan.schedule.slice(0, 12).reduce((s: number, i: any) => s + i.principal_kobo, 0);
    expect(bs.current_liabilities.loan_current).toBeGreaterThanOrEqual(first12 - 1);
    expect(bs.balanced).toBe(true);
    const page = (await c.get(FIN1, '/accounting/liabilities')).body;
    expect(page.current.some((l: any) => l.code === '2500' && /within 12 months/.test(l.name))).toBe(true);
    expect(page.total_kobo).toBe(bs.total_liabilities);
  });

  it('turns a statement line into a transfer between our own banks', async () => {
    const lines = (await c.get(FIN1, '/accounting/bank-transactions?status=unmatched')).body.data;
    const line = lines.find((l: any) => l.amount_kobo < 0 && l.bank_account_name?.includes('Collections')) ?? lines.find((l: any) => l.amount_kobo < 0);
    expect(line).toBeTruthy();
    expect((await c.post(FIN1, `/accounting/bank-transactions/${line.id}/transfer`, { other_code: '6200' })).status).toBe(422);        // not a bank
    const acct = (await c.get(FIN1, '/accounting/bank-accounts')).body.data.find((a: any) => a.id === line.bank_account_id);
    const other = acct.ledger_account_code === '1011' ? '1012' : '1011'; const b = await snap(acct.ledger_account_code, other);
    const r = await c.post(FIN1, `/accounting/bank-transactions/${line.id}/transfer`, { other_code: other });
    expect(r.status).toBe(201); expect(r.body.status).toBe('matched');
    const a = await snap(acct.ledger_account_code, other);
    expect(a[acct.ledger_account_code] - b[acct.ledger_account_code]).toBe(line.amount_kobo); expect(a[other] - b[other]).toBe(-line.amount_kobo);
    expect((await c.post(FIN1, `/accounting/bank-transactions/${line.id}/transfer`, { other_code: other })).status).toBe(409);
  });

  it('issues the official receipt as a PDF and emails it, and a statement too; nothing is sent to a client with no email', async () => {
    const rcpt = (await c.get(FIN1, '/accounting/receivables/receipts')).body.data.find((r: any) => r.status === 'confirmed');
    const pdf = await c.http.get(`/accounting/receivables/receipts/${rcpt.id}/pdf`).set('authorization', `Bearer ${await c.as(FIN1)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(pdf.status).toBe(200); expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-'); expect(pdf.headers['content-disposition']).toContain('Triconna_Receipt_');
    const sale = (await c.db.system(`SELECT s.client_id, s.id FROM sales s WHERE s.id = $1`, [rcpt.sale_id])).rows[0];
    await c.db.system(`UPDATE clients SET email = NULL WHERE id = $1`, [sale.client_id]);
    expect((await c.post(FIN1, `/accounting/receivables/receipts/${rcpt.id}/email`, {})).status).toBe(422);
    await c.db.system(`UPDATE clients SET email = 'client.receipts@example.com' WHERE id = $1`, [sale.client_id]);
    const mail = await c.post(FIN1, `/accounting/receivables/receipts/${rcpt.id}/email`, {});
    expect(mail.status).toBe(201); expect(mail.body).toMatchObject({ queued: true, to: 'client.receipts@example.com' });
    const out = (await c.db.system(`SELECT subject, attachments, to_address FROM outbound_messages WHERE id = $1`, [mail.body.message_id])).rows[0];
    expect(out.subject).toContain('Official receipt'); expect(out.attachments).toHaveLength(1);
    const st = await c.post(FIN1, '/accounting/receivables/statement/email', { sale_id: sale.id, from: '2020-01-01' });
    expect(st.status).toBe(201); expect(st.body.to).toBe('client.receipts@example.com');
    expect((await c.post(STAFF, `/accounting/receivables/receipts/${rcpt.id}/email`, {})).status).toBe(403);
  });

  it('builds the management pack in the background, tells the person, and saves a copy in Documents', async () => {
    const r = await c.post(FIN1, '/accounting/reports/pack', { period: { kind: 'ytd' }, format: 'pdf', include: ['income_statement', 'balance_sheet'] });
    expect(r.status).toBe(201); expect(r.body.status).toBe('building'); expect(r.body.pdf_url).toBeNull();           // it returns at once
    let pack: any;
    for (let i = 0; i < 60; i++) { pack = (await c.get(FIN1, '/accounting/reports/packs')).body.data.find((p: any) => p.id === r.body.id); if (pack?.status !== 'building') break; await new Promise((x) => setTimeout(x, 500)); }
    expect(pack.status).toBe('ready'); expect(pack.pdf_url).toBeTruthy(); expect(pack.library_doc_id).toBeTruthy();
    const note = (await c.get(FIN1, '/notifications')).body.data.find((n: any) => n.type === 'pack.ready');
    expect(note).toBeTruthy();
    const docs = (await c.get(FIN1, '/library')).body.data; expect(docs.some((d: any) => /Management Accounts/.test(d.title))).toBe(true);
  });
});
