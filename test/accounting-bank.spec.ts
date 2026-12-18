import { boot, Ctx, freshPlot } from './helpers';

/** Specification section 11: every payment, receipt and transfer names its bank and carries its proof; development banks are for development. Figures are the specification's examples. */
const N = (n: number) => n * 100;
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', EXEC = 'coo@triconna.demo', STAFF = 'staff@triconna.demo', ADMIN = 'admin@triconna.demo';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const day = () => new Date().toISOString().slice(0, 10);

describe('Bank payments, receipts and transfers (section 11)', () => {
  let c: Ctx; let estate: any;
  const upload = async (who = FIN1) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', Buffer.concat([PDF, Buffer.from(String(Math.random()))]), 'proof.pdf')).body.ref as string;
  const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
  const snap = async (...codes: string[]) => Object.fromEntries(await Promise.all(codes.map(async (k) => [k, await bal(k)])));
  const proof = async (docType: string, id: string, label: string, who = FIN1) => c.post(who, '/accounting/expenses/attachments', { doc_type: docType, doc_id: id, file: await upload(who), label });
  const approve = (id: string, who: string) => c.post(who, `/approvals/${id}/approve`, {});

  beforeAll(async () => { c = await boot(); estate = (await c.get(FIN1, '/estates')).body.data[0]; });
  afterAll(async () => { await c.app.close(); });

  it('shows every bank and cash account in its group with live balances', async () => {
    const b = (await c.get(FIN1, '/accounting/bank/balances')).body;
    const by = (code: string) => b.accounts.find((a: any) => a.code === code);
    expect(by('1010')).toMatchObject({ group: 'operations', kind: 'bank' }); expect(by('1011')).toMatchObject({ group: 'sub_operations' }); expect(by('1012')).toMatchObject({ group: 'savings' }); expect(by('1013')).toMatchObject({ group: 'investments' }); expect(by('1014')).toMatchObject({ group: 'development' }); expect(by('1050')).toMatchObject({ group: 'cash', kind: 'cash' });
    const sum = (g: string) => b.accounts.filter((a: any) => a.group === g).reduce((s: number, a: any) => s + a.ledger_kobo, 0);
    expect(b.totals.operations_kobo).toBe(sum('operations')); expect(b.totals.development_kobo).toBe(sum('development')); expect(b.totals.all_kobo).toBe(b.totals.operations_kobo + b.totals.development_kobo + b.totals.cash_kobo);
    expect(b.development_bank_rule).toBe('block');
  });

  it('requires the bank, and refuses an account that is not a bank', async () => {
    const line = { account_code: '6210', amount_kobo: N(1_000) };
    expect((await c.post(FIN1, '/accounting/bank/payments', { payee: 'X Ltd', method: 'transfer', lines: [line] })).status).toBe(400);
    expect((await c.post(FIN1, '/accounting/bank/payments', { paid_from_code: '6200', payee: 'X Ltd', method: 'transfer', lines: [line] })).status).toBe(422);
    expect((await c.post(STAFF, '/accounting/bank/payments', { paid_from_code: '1012', payee: 'X Ltd', method: 'transfer', lines: [line] })).status).toBe(403);
    expect((await c.post(FIN1, '/accounting/bank/payments', { paid_from_code: '1012', payee: 'X Ltd', method: 'transfer', lines: [{ account_code: '1014', amount_kobo: N(1_000) }] })).status).toBe(422);     // moving money between banks is a transfer
  });

  it('diesel by POS from GTBank: cannot be approved without the POS slip, then posts 6210 / 1012', async () => {
    const b = await snap('6210', '1012');
    const r = await c.post(FIN1, '/accounting/bank/payments', { paid_from_code: '1012', payee: 'Total Filling Station', method: 'pos', bank_reference: 'POS-8841', lines: [{ account_code: '6210', description: 'Diesel', amount_kobo: N(85_000) }] });
    expect(r.status).toBe(201); expect(r.body.payment_no).toMatch(/^PV-/); expect(r.body.proof).toMatchObject({ missing: true, required_labels: ['pos_slip', 'receipt'] });
    const refused = await approve(r.body.approval_request_id, FIN2);
    expect(refused.status).toBe(422); expect(JSON.stringify(refused.body)).toContain('POS slip');
    expect((await c.get(FIN1, `/accounting/bank/payments/${r.body.id}`)).body.status).toBe('pending');        // nothing was posted
    expect((await snap('6210', '1012'))['1012']).toBe(b['1012']);
    expect((await proof('bank_payment', r.body.id, 'teller')).status).toBe(201);                              // the wrong kind of proof does not count
    expect((await approve(r.body.approval_request_id, FIN2)).status).toBe(422);
    expect((await proof('bank_payment', r.body.id, 'pos_slip')).status).toBe(201);
    expect((await approve(r.body.approval_request_id, FIN2)).status).toBe(201);
    const a = await snap('6210', '1012');
    expect(a['6210'] - b['6210']).toBe(N(85_000)); expect(a['1012'] - b['1012']).toBe(-N(85_000));
    expect((await c.get(FIN1, `/accounting/bank/payments/${r.body.id}`)).body).toMatchObject({ status: 'approved', proof: { missing: false } });
  });

  it('funds the development account by transfer: no income or expense, proof is the transfer confirmation', async () => {
    const b = await snap('1010', '1014', '6200');
    expect((await c.post(FIN1, '/accounting/bank/transfers', { from_code: '1010', to_code: '1010', amount_kobo: N(1_000) })).status).toBe(422);
    const t = await c.post(FIN1, '/accounting/bank/transfers', { from_code: '1010', to_code: '1014', amount_kobo: N(5_000_000), bank_reference: 'NIP-5521', note: 'Phase 2 drainage' });
    expect(t.status).toBe(201); expect(t.body.transfer_no).toMatch(/^TRF-/);
    expect((await approve(t.body.approval_request_id, FIN2)).status).toBe(422);                                // no confirmation yet
    expect((await proof('bank_transfer', t.body.id, 'transfer_confirmation')).status).toBe(201);
    expect((await approve(t.body.approval_request_id, FIN2)).status).toBe(201);
    const a = await snap('1010', '1014', '6200');
    expect(a['1014'] - b['1014']).toBe(N(5_000_000)); expect(a['1010'] - b['1010']).toBe(-N(5_000_000)); expect(a['6200'] - b['6200']).toBe(0);
  });

  it('development banks are for development only', async () => {
    const odd = { paid_from_code: '1014', payee: 'Office Supplies Ltd', method: 'transfer', lines: [{ account_code: '6500', amount_kobo: N(20_000), estate_id: estate.id }] };
    const blocked = await c.post(FIN1, '/accounting/bank/payments', odd);
    expect(blocked.status).toBe(422); expect(JSON.stringify(blocked.body)).toContain('estate development only');
    expect((await c.post(FIN1, '/accounting/bank/payments', { ...odd, lines: [{ account_code: '1210', amount_kobo: N(20_000) }] })).status).toBe(422);        // development account but no estate tag
    expect((await c.put(FIN2, '/accounting/bank/development-rule', { development_bank_rule: 'md_approval' })).status).toBe(200);
    const exc = await c.post(FIN1, '/accounting/bank/payments', odd);
    expect(exc.status).toBe(201); expect(exc.body.md_exception).toBe(true);
    await proof('bank_payment', exc.body.id, 'invoice');
    expect((await approve(exc.body.approval_request_id, FIN2)).status).toBe(201);
    expect((await c.get(FIN1, `/accounting/bank/payments/${exc.body.id}`)).body.status).toBe('pending');       // still waits for the Managing Director
    expect((await approve(exc.body.approval_request_id, EXEC)).status).toBe(201);
    expect((await c.get(FIN1, `/accounting/bank/payments/${exc.body.id}`)).body.status).toBe('approved');
    expect((await c.put(FIN2, '/accounting/bank/development-rule', { development_bank_rule: 'block' })).status).toBe(200);
  });

  it('pays a development contractor from Wema with 5% WHT and a bank charge', async () => {
    const b = await snap('1210', '6800', '1014', '2110');
    const r = await c.post(FIN1, '/accounting/bank/payments', { paid_from_code: '1014', payee: 'Phase 2 Drainage Contractor', method: 'transfer', bank_reference: 'NIP-9912', wht_pct: 5, bank_charge_kobo: N(50),
      lines: [{ account_code: '1210', description: 'Phase 2 drainage', amount_kobo: N(4_000_000), estate_id: estate.id }] });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ total_kobo: N(4_000_000), wht_kobo: N(200_000), md_exception: false });
    await proof('bank_payment', r.body.id, 'invoice'); await proof('bank_payment', r.body.id, 'transfer_confirmation');
    expect((await approve(r.body.approval_request_id, FIN2)).status).toBe(201);
    expect((await c.get(FIN1, `/accounting/bank/payments/${r.body.id}`)).body.status).toBe('pending');          // above ₦1,000,000 the Managing Director approves too
    expect((await approve(r.body.approval_request_id, EXEC)).status).toBe(201);
    const a = await snap('1210', '6800', '1014', '2110');
    expect(a['1210'] - b['1210']).toBe(N(4_000_000)); expect(a['6800'] - b['6800']).toBe(N(50));
    expect(a['1014'] - b['1014']).toBe(-N(3_800_050)); expect(a['2110'] - b['2110']).toBe(N(200_000));
    const line = (await c.get(FIN1, '/accounting/accounts/1210/ledger')).body.lines.find((l: any) => l.debit_kobo === N(4_000_000));
    expect(line.estate).toBe(estate.name);
  });

  it('a client pays cash into Moniepoint: the teller is required, then 1010 up and the receivable down', async () => {
    const plot = await freshPlot(c, 24);
    const lead = (await c.post(ADMIN, '/leads', { name: 'Cash Depositor', phone: '08075550001' })).body;
    const sale = (await c.post(ADMIN, `/leads/${lead.id}/convert`, { plot_id: plot.id, price_kobo: N(3_000_000) })).body.sale;
    const b = await snap('1010', '1100');
    const base = { sale_id: sale.id, amount_kobo: N(700_000), method: 'cash_deposit', bank_code: '1010', bank_reference: 'TELLER-0451' };
    expect((await c.post(FIN1, '/accounting/bank/receipts', base)).status).toBe(422);                                  // no teller
    expect((await c.post(FIN1, '/accounting/bank/receipts', { ...base, bank_code: '1050', proof_file: await upload() })).status).toBe(422);   // not a bank
    const r = await c.post(FIN1, '/accounting/bank/receipts', { ...base, proof_file: await upload() });
    expect(r.status).toBe(201);
    expect((await approve(r.body.approval_request_id, FIN2)).status).toBe(201);
    const a = await snap('1010', '1100');
    expect(a['1010'] - b['1010']).toBe(N(700_000)); expect(a['1100'] - b['1100']).toBe(-N(700_000));
  });

  it('lists what is still missing proof, by bank, staff and month', async () => {
    const pending = (await c.post(FIN1, '/accounting/bank/payments', { paid_from_code: '1011', payee: 'Landlord', method: 'transfer', lines: [{ account_code: '6200', amount_kobo: N(300_000) }] })).body;
    expect((await c.get(STAFF, '/accounting/bank/missing-proof')).status).toBe(403);
    const rep = (await c.get(FIN1, '/accounting/bank/missing-proof')).body;
    const row = rep.data.find((x: any) => x.doc_id === pending.id);
    expect(row).toMatchObject({ doc_type: 'bank_payment', bank_code: '1011', amount_kobo: N(300_000), needs: 'the supplier invoice or receipt' });
    expect(rep.by_bank.find((x: any) => x.bank === row.bank).items).toBeGreaterThan(0);
    expect(rep.by_month[0].month).toBe(day().slice(0, 7));
    await proof('bank_payment', pending.id, 'receipt');
    expect((await c.get(FIN1, '/accounting/bank/missing-proof')).body.data.some((x: any) => x.doc_id === pending.id)).toBe(false);
  });
});
