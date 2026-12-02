import { boot, Ctx, simpleRequisitionChain } from './helpers';

/** Specification section 8: cash advance and retirement, expense claims, petty cash, what is missing a receipt. Figures follow the specification's examples. */
const N = (n: number) => n * 100;
const SALES = 'sales1@triconna.demo', MGR = 'sales.manager@triconna.demo', FIN = 'finance1@triconna.demo', EXEC = 'coo@triconna.demo', OTHER = 'staff@triconna.demo', HOD = 'hod.sales@triconna.demo';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('Expenses: advances, claims, petty cash and receipts', () => {
  let c: Ctx; let estate: any;
  const upload = async (who: string, name = 'receipt.pdf') => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', Buffer.concat([PDF, Buffer.from(String(Math.random()))]), name)).body.ref as string;
  const bal = async (code: string) => (await c.get(FIN, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
  const snap = async (...codes: string[]) => Object.fromEntries(await Promise.all(codes.map(async (k) => [k, await bal(k)])));
  const approveAll = async (id: string, by: string[]) => { for (const u of by) expect((await c.post(u, `/approvals/${id}/approve`, {})).status).toBe(201); };

  beforeAll(async () => { c = await boot(); await simpleRequisitionChain(c); estate = (await c.get(FIN, '/estates')).body.data[0]; });
  afterAll(async () => { await c.app.close(); });

  describe('Cash advance and retirement (8.1)', () => {
    let req: any; let before: Record<string, number>;
    it('pays an advance as an asset, then retires it: cost to estate development, cash back to the bank', async () => {
      before = await snap('1110', '1210', '1013');
      const r = await c.post(SALES, '/requisitions', { title: 'Cement for drainage, Phase 1', amount_kobo: N(475_000), kind: 'cash_advance', estate_id: estate.id, items: [{ description: 'Cement', quantity: 1, unit_cost_kobo: N(475_000) }] });
      expect(r.status).toBe(201); req = r.body; expect(req.kind).toBe('cash_advance');
      expect((await c.post(FIN, `/requisitions/${req.id}/pay`, { paid_from_code: '1013' })).status).toBe(409);          // not approved yet
      await approveAll(req.approval_request_id, [FIN]);
      expect((await c.post(FIN, `/requisitions/${req.id}/pay`, { paid_from_code: '1010x' })).status).toBe(400);
      expect((await c.post(FIN, `/requisitions/${req.id}/pay`, { paid_from_code: '6200' })).status).toBe(422);           // not a bank
      expect((await c.post(FIN, `/requisitions/${req.id}/pay`, { paid_from_code: '1013' })).status).toBe(201);
      const mid = await snap('1110', '1013');
      expect(mid['1110'] - before['1110']).toBe(N(475_000)); expect(mid['1013'] - before['1013']).toBe(-N(475_000));
      const open = (await c.get(FIN, '/accounting/expenses/unretired-advances')).body;
      expect(open.data.find((a: any) => a.id === req.id)).toMatchObject({ amount_kobo: N(475_000), overdue: false });
    });
    it('will not retire until the whole advance is accounted for, and a receipt is attached', async () => {
      expect((await c.post(FIN, `/accounting/expenses/requisitions/${req.id}/retire`, { spent_kobo: N(400_000), returned_kobo: N(15_000) })).status).toBe(422);            // 60,000 unaccounted
      expect((await c.post(FIN, `/accounting/expenses/requisitions/${req.id}/retire`, { spent_kobo: N(460_000), returned_kobo: N(15_000) })).status).toBe(422);           // no receipt yet
      const att = await c.post(SALES, '/accounting/expenses/attachments', { doc_type: 'requisition', doc_id: req.id, file: await upload(SALES), label: 'receipt', note: 'Cement supplier receipt' });
      expect(att.status).toBe(201);
      expect((await c.post(OTHER, '/accounting/expenses/attachments', { doc_type: 'requisition', doc_id: req.id, file: await upload(OTHER), label: 'receipt' })).status).toBe(403);
      const list = (await c.get(SALES, `/accounting/expenses/attachments?doc_type=requisition&doc_id=${req.id}`)).body.data;
      expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ label: 'receipt', name: 'receipt.pdf' });
    });
    it('retires: 460,000 to Estate Development, 15,000 back to Wema, 475,000 off the advance', async () => {
      const r = await c.post(FIN, `/accounting/expenses/requisitions/${req.id}/retire`, { spent_kobo: N(460_000), returned_kobo: N(15_000), returned_to_code: '1013', note: 'Receipt uploaded' });
      expect(r.status).toBe(201); expect(r.body).toMatchObject({ status: 'retired', owed_to_staff_kobo: 0, cost_account: '1210' });
      const after = await snap('1110', '1210', '1013');
      expect(after['1110'] - before['1110']).toBe(0);                                  // the advance is cleared
      expect(after['1210'] - before['1210']).toBe(N(460_000));
      expect(after['1013'] - before['1013']).toBe(-N(460_000));                         // 475,000 out, 15,000 back
      expect((await c.post(FIN, `/accounting/expenses/requisitions/${req.id}/retire`, { spent_kobo: N(475_000) })).status).toBe(409);
      expect((await c.get(SALES, `/requisitions/${req.id}`)).body.status).toBe('retired');
      const line = (await c.get(FIN, '/accounting/accounts/1210/ledger')).body.lines.find((l: any) => l.estate);
      expect(line.estate).toBe(estate.name);                                           // the cost carries the estate tag
    });
    it('spending more than the advance leaves the difference owed to the staff member', async () => {
      const r = (await c.post(SALES, '/requisitions', { title: 'Site signage', amount_kobo: N(4_000), kind: 'cash_advance' })).body;
      await approveAll(r.approval_request_id, [FIN]); await c.post(FIN, `/requisitions/${r.id}/pay`, {});
      expect((await c.post(SALES, '/accounting/expenses/attachments', { doc_type: 'requisition', doc_id: r.id, file: await upload(SALES), label: 'receipt' })).status).toBe(422);      // the receipt must say what it was for
      expect((await c.post(SALES, '/accounting/expenses/attachments', { doc_type: 'requisition', doc_id: r.id, file: await upload(SALES), label: 'receipt', note: 'Signage boards' })).status).toBe(201);
      const b = await snap('2050', '6200');
      const out = await c.post(FIN, `/accounting/expenses/requisitions/${r.id}/retire`, { spent_kobo: N(4_800), cost_account_code: '6200' });
      expect(out.body.owed_to_staff_kobo).toBe(N(800));
      const a = await snap('2050', '6200');
      expect(a['2050'] - b['2050']).toBe(N(800)); expect(a['6200'] - b['6200']).toBe(N(4_800));
    });
    it('blocks a new advance while an old one is still open, and lists it by staff', async () => {
      const old = (await c.post(HOD, '/requisitions', { title: 'Old advance', amount_kobo: N(50_000), kind: 'cash_advance' })).body;
      await approveAll(old.approval_request_id, [FIN]); await c.post(FIN, `/requisitions/${old.id}/pay`, {});
      expect((await c.post(HOD, '/requisitions', { title: 'Another', amount_kobo: N(10_000), kind: 'cash_advance' })).status).toBe(201);     // still within the allowed days
      await c.db.system(`UPDATE expense_requisitions SET paid_at = now() - interval '30 days' WHERE id = $1`, [old.id]);
      const blocked = await c.post(HOD, '/requisitions', { title: 'A third', amount_kobo: N(10_000), kind: 'cash_advance' });
      expect(blocked.status).toBe(409); expect(JSON.stringify(blocked.body)).toContain('not been retired');
      expect((await c.post(HOD, '/requisitions', { title: 'Ordinary purchase', amount_kobo: N(10_000) })).status).toBe(201);                    // other requisitions are not blocked
      expect((await c.post(SALES, '/requisitions', { title: 'Fine for someone else', amount_kobo: N(10_000), kind: 'cash_advance' })).status).toBe(201);
      const rep = (await c.get(FIN, '/accounting/expenses/unretired-advances')).body;
      expect(rep.by_staff.find((s: any) => s.overdue > 0)).toMatchObject({ advances: 1 });
      expect((await c.get(OTHER, '/accounting/expenses/unretired-advances')).body.data).toEqual([]);                                           // staff see only their own
    });
  });

  describe('Expense claims (8.2)', () => {
    let claim: any;
    it('posts cost against staff reimbursements payable when approved, and clears it when paid', async () => {
      const b = await snap('6300', '2050', '1012');
      const r = await c.post(SALES, '/accounting/expenses/claims', { note: 'Client site inspection', lines: [{ spent_on: new Date().toISOString().slice(0, 10), merchant: 'Bolt', account_code: '6300', amount_kobo: N(4_500), description: 'Transport to site', receipt: await upload(SALES) }, { spent_on: new Date().toISOString().slice(0, 10), merchant: 'Uber', account_code: '6300', amount_kobo: N(4_500), description: 'Ride back from site', receipt: await upload(SALES) }] });
      expect(r.status).toBe(201); claim = r.body; expect(claim.total_kobo).toBe(N(9_000)); expect(claim.claim_no).toMatch(/^EXP-/);
      expect((await c.get(OTHER, `/accounting/expenses/claims/${claim.id}`)).status).toBe(404);                      // nobody else's claim
      expect((await c.post(FIN, `/accounting/expenses/claims/${claim.id}/pay`, {})).status).toBe(409);               // not approved
      expect((await c.post(FIN, `/approvals/${claim.approval_request_id}/approve`, {})).status).toBe(403);           // the manager comes first
      await approveAll(claim.approval_request_id, [MGR, FIN]);
      const mid = await snap('6300', '2050');
      expect(mid['6300'] - b['6300']).toBe(N(9_000)); expect(mid['2050'] - b['2050']).toBe(N(9_000));
      expect((await c.get(SALES, `/accounting/expenses/claims/${claim.id}`)).body.status).toBe('approved');
      const paid = await c.post(FIN, `/accounting/expenses/claims/${claim.id}/pay`, { paid_from_code: '1012' });
      expect(paid.status).toBe(201); expect(paid.body.status).toBe('paid');
      const a = await snap('2050', '1012');
      expect(a['2050'] - b['2050']).toBe(0); expect(a['1012'] - b['1012']).toBe(-N(9_000));
      expect((await c.post(FIN, `/accounting/expenses/claims/${claim.id}/pay`, {})).status).toBe(409);
    });
    it('needs a receipt and a description for any amount, and keeps the claim line\'s estate and department on the ledger', async () => {
      const line = { spent_on: new Date().toISOString().slice(0, 10), merchant: 'Hardware Mart', account_code: '6200', amount_kobo: N(18_500), estate_id: estate.id, description: 'Roofing nails for the site office' };
      const noDesc = await c.post(SALES, '/accounting/expenses/claims', { lines: [{ ...line, description: undefined, receipt: await upload(SALES) }] });
      expect(noDesc.status).toBe(422); expect(JSON.stringify(noDesc.body)).toContain('say what the expense or purchase was');
      const no = await c.post(SALES, '/accounting/expenses/claims', { lines: [line] });
      expect(no.status).toBe(422); expect(JSON.stringify(no.body)).toContain('receipt is required');
      expect(JSON.stringify((await c.post(SALES, '/accounting/expenses/claims', { lines: [{ ...line, amount_kobo: N(300) }] })).body)).toContain('receipt is required');        // even a small amount needs one
      expect((await c.post(SALES, '/accounting/expenses/claims', { lines: [{ ...line, department_id: (await c.db.system(`SELECT id FROM departments LIMIT 1`)).rows[0].id, receipt: await upload(SALES) }] })).status).toBe(422);   // an estate or a department, not both
      expect((await c.post(SALES, '/accounting/expenses/claims', { lines: [{ ...line, account_code: '2010' }] })).status).toBe(422);        // not an expense account
      expect((await c.post(SALES, '/accounting/expenses/claims', { lines: [{ ...line, spent_on: '2999-01-01', receipt: await upload(SALES) }] })).status).toBe(422);
      const ok = await c.post(SALES, '/accounting/expenses/claims', { lines: [{ ...line, receipt: await upload(SALES) }] });
      expect(ok.status).toBe(201); expect(ok.body.attachments[0]).toMatchObject({ label: 'receipt' });
      await approveAll(ok.body.approval_request_id, [MGR, FIN]);
      const led = (await c.get(FIN, '/accounting/accounts/6200/ledger')).body.lines.find((l: any) => /Hardware Mart/.test(l.description ?? ''));
      expect(led.estate).toBe(estate.name);
      // the staff member's manager can open the receipt; an unrelated colleague cannot
      const fid = ok.body.attachments[0].file_id;
      expect((await c.http.get(`/files/${fid}/download`).set('authorization', `Bearer ${await c.as(MGR)}`)).status).toBe(200);
      expect((await c.http.get(`/files/${fid}/download`).set('authorization', `Bearer ${await c.as(OTHER)}`)).status).toBe(404);
    });
    it('splits VAT out of a VAT-inclusive line', async () => {
      const b = await snap('1320', '6500');
      const r = await c.post(SALES, '/accounting/expenses/claims', { lines: [{ spent_on: new Date().toISOString().slice(0, 10), merchant: 'Office Hub', account_code: '6500', amount_kobo: N(1_075), vat_included: true, description: 'Printer paper', receipt: await upload(SALES) }] });
      await approveAll(r.body.approval_request_id, [MGR, FIN]);
      const a = await snap('1320', '6500');
      expect(a['1320'] - b['1320']).toBe(N(75)); expect(a['6500'] - b['6500']).toBe(N(1_000));
    });
  });

  describe('Petty cash (8.3)', () => {
    let box: any;
    const day = new Date().toISOString().slice(0, 10);
    it('records vouchers against the float and shows the cash that should be in the box', async () => {
      expect((await c.post(SALES, '/accounting/expenses/petty-cash/boxes', { name: 'Head Office', account_code: '1050', float_kobo: N(100_000) })).status).toBe(403);
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/boxes', { name: 'Bank box', account_code: '1010', float_kobo: N(100_000) })).status).toBe(422);        // a bank is not petty cash
      const made = await c.post(FIN, '/accounting/expenses/petty-cash/boxes', { name: 'Head Office', account_code: '1050', float_kobo: N(100_000) });
      expect(made.status).toBe(201); box = made.body;
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/boxes', { name: 'Twin', account_code: '1050', float_kobo: N(5_000) })).status).toBe(409);
      const b = await snap('1050', '6500', '6200', '6300');
      const v = (account_code: string, amount: number, payee: string) => async () => c.post(FIN, '/accounting/expenses/petty-cash/vouchers', { box_id: box.id, spent_on: day, payee, account_code, amount_kobo: N(amount), description: 'Supplies from ' + payee, receipt: await upload(FIN) });
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/vouchers', { box_id: box.id, spent_on: day, payee: 'Print shop', account_code: '6500', amount_kobo: N(41_800) })).status).toBe(422);   // receipt needed
      for (const f of [v('6500', 41_800, 'Print shop'), v('6200', 12_000, 'Water vendor'), v('6300', 8_500, 'Dispatch rider')]) expect((await f()).status).toBe(201);
      const a = await snap('1050', '6500', '6200', '6300');
      expect(b['1050'] - a['1050']).toBe(N(62_300)); expect(a['6500'] - b['6500']).toBe(N(41_800)); expect(a['6200'] - b['6200']).toBe(N(12_000)); expect(a['6300'] - b['6300']).toBe(N(8_500));
      const view = (await c.get(FIN, '/accounting/expenses/petty-cash')).body.data.find((x: any) => x.id === box.id);
      expect(view).toMatchObject({ float_kobo: N(100_000), spent_since_topup_kobo: N(62_300), expected_cash_kobo: N(37_700), open_vouchers: 3 });
      expect((await v('6500', 40_000, 'Too much')()).status).toBe(422);                                              // more than is in the box
    });
    it('records a cash count and flags a difference', async () => {
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/counts', { box_id: box.id, counted_kobo: N(37_700) })).body.difference_kobo).toBe(0);
      const short = await c.post(FIN, '/accounting/expenses/petty-cash/counts', { box_id: box.id, counted_kobo: N(37_000), note: 'Counted twice' });
      expect(short.body.difference_kobo).toBe(-N(700));
      expect((await c.get(FIN, '/accounting/expenses/petty-cash')).body.data.find((x: any) => x.id === box.id).last_count).toMatchObject({ difference_kobo: -N(700) });
    });
    it('pays the spent amount back into the box once the top-up is approved', async () => {
      const t = await c.post(FIN, '/accounting/expenses/petty-cash/topups', { box_id: box.id, paid_from_code: '1010' });
      expect(t.status).toBe(201); expect(t.body).toMatchObject({ amount_kobo: N(62_300), vouchers: 3 });
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/topups', { box_id: box.id })).status).toBe(409);        // already waiting
      const b = await snap('1050', '1010');
      await approveAll(t.body.approval_request_id, [EXEC]);
      const a = await snap('1050', '1010');
      expect(a['1050'] - b['1050']).toBe(N(62_300)); expect(a['1010'] - b['1010']).toBe(-N(62_300));
      const view = (await c.get(FIN, '/accounting/expenses/petty-cash')).body.data.find((x: any) => x.id === box.id);
      expect(view).toMatchObject({ spent_since_topup_kobo: 0, expected_cash_kobo: N(100_000), open_vouchers: 0 });
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/topups', { box_id: box.id })).status).toBe(409);        // nothing to pay back
    });
    it('releases the vouchers when a top-up is rejected', async () => {
      expect((await c.post(FIN, '/accounting/expenses/petty-cash/vouchers', { box_id: box.id, spent_on: day, payee: 'Tea', account_code: '6200', amount_kobo: N(3_000), description: 'Tea and sugar', receipt: await upload(FIN) })).status).toBe(201);
      const t = (await c.post(FIN, '/accounting/expenses/petty-cash/topups', { box_id: box.id })).body;
      expect((await c.post(EXEC, `/approvals/${t.approval_request_id}/reject`, { comment: 'Not now' })).status).toBe(201);
      const view = (await c.get(FIN, '/accounting/expenses/petty-cash')).body.data.find((x: any) => x.id === box.id);
      expect(view.open_vouchers).toBe(1); expect(view.pending_topup_id).toBeNull();
    });
  });

  describe('Missing receipts (8.4)', () => {
    it('has no receipt inbox: a receipt is attached to the claim line it belongs to, or added later from the missing list', async () => {
      expect((await c.get(SALES, '/accounting/expenses/receipts')).status).toBe(404);
      const claim = await c.post(SALES, '/accounting/expenses/claims', { lines: [{ spent_on: new Date().toISOString().slice(0, 10), merchant: 'Taxi', account_code: '6300', amount_kobo: N(12_000), description: 'Taxi to the bank', receipt: await upload(SALES, 'taxi.pdf') }] });
      expect(claim.status).toBe(201);
      expect(claim.body.attachments[0]).toMatchObject({ label: 'receipt', name: 'taxi.pdf' });
      expect((await c.http.get(`/files/${claim.body.attachments[0].file_id ?? ''}/download`).set('authorization', `Bearer ${await c.as(MGR)}`)).status).toBeLessThan(500);
    });
    it('lets the receipt be uploaded later from the missing list, and then takes the item off it', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const lines = [{ spent_on: today, merchant: 'Bus hire', account_code: '6300', amount_kobo: N(20_000), description: 'Bus hire for the site tour' }];
      expect((await c.post(SALES, '/accounting/expenses/claims', { lines })).status).toBe(422);                          // a receipt is needed to submit a claim
      const r = (await c.post(HOD, '/requisitions', { title: 'Printing, receipt to follow', amount_kobo: N(60_000) })).body;
      await approveAll(r.approval_request_id, [FIN]); await c.post(FIN, `/requisitions/${r.id}/pay`, {});
      expect((await c.get(FIN, '/accounting/expenses/missing-receipts')).body.data.some((x: any) => x.doc_id === r.id)).toBe(true);
      expect((await c.post(OTHER, '/accounting/expenses/missing-receipts/receipt', { doc_type: 'requisition', doc_id: r.id, file: await upload(OTHER) })).status).toBe(403);
      expect((await c.post(HOD, '/accounting/expenses/missing-receipts/receipt', { doc_type: 'requisition', doc_id: r.id, file: await upload(HOD), label: 'receipt' })).status).toBe(201);
      expect((await c.get(FIN, '/accounting/expenses/missing-receipts')).body.data.some((x: any) => x.doc_id === r.id)).toBe(false);
    });
    it('lists expenses that have no file, by staff and month', async () => {
      const r = (await c.post(HOD, '/requisitions', { title: 'Generator repair, no paper', amount_kobo: N(80_000) })).body;
      await approveAll(r.approval_request_id, [FIN]); await c.post(FIN, `/requisitions/${r.id}/pay`, {});
      const withFile = (await c.post(HOD, '/requisitions', { title: 'Paper trail', amount_kobo: N(80_000), quote_file: await upload(HOD) })).body;
      await approveAll(withFile.approval_request_id, [FIN]); await c.post(FIN, `/requisitions/${withFile.id}/pay`, {});
      expect((await c.get(SALES, '/accounting/expenses/missing-receipts')).status).toBe(403);
      const rep = (await c.get(FIN, '/accounting/expenses/missing-receipts')).body;
      expect(rep.receipt_required_above_kobo).toBe(0);
      expect(rep.data.some((x: any) => x.doc_id === r.id)).toBe(true); expect(rep.data.some((x: any) => x.doc_id === withFile.id)).toBe(false);
      expect(rep.by_staff_month.find((x: any) => x.staff_id === r.requested_by)).toMatchObject({ month: new Date().toISOString().slice(0, 7) });
    });
    it('summarises the page for finance and for staff', async () => {
      const f = (await c.get(FIN, '/accounting/expenses/summary')).body;
      expect(f).toMatchObject({ petty_cash_boxes: 1, rules: { receipt_required_above_kobo: 0, advance_retire_days: 14 } });
      expect(f.advances_open).toBeGreaterThan(0); expect(f.missing_receipts).toBeGreaterThan(0);
      const s = (await c.get(OTHER, '/accounting/expenses/summary')).body;
      expect(s).toMatchObject({ claims_pending: 0, advances_open: 0, petty_cash_boxes: 0 });
    });
  });
});
