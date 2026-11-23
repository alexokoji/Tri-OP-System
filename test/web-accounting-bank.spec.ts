import { boot, Ctx } from './helpers';

const ExcelJS = require('exceljs');
const F1 = 'finance1@triconna.demo', AUD = 'auditor@triconna.demo', SALES = 'sales1@triconna.demo';
const day = (n = 0) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const dmy = (n: number) => day(n).split('-').reverse().join('/');

describe('Accounting: bank accounts, statement import and reconciliation (ACC-03)', () => {
  let c: Ctx;
  let coll: any, ops: any;
  const upload = async (email: string, id: string, file: Buffer, name: string, fields: Record<string, string> = {}) => {
    let r = c.http.post(`/accounting/bank-accounts/${id}/import`).set('authorization', `Bearer ${await c.as(email)}`).attach('file', file, name);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r;
  };
  beforeAll(async () => {
    c = await boot();
    const accts = (await c.get(F1, '/accounting/bank-accounts')).body.data;
    coll = accts.find((a: any) => a.ledger_account_code === '1010'); ops = accts.find((a: any) => a.ledger_account_code === '1011');
  });
  afterAll(async () => { await c.app.close(); });

  it('lists bank accounts with their reconciliation status, and keeps account setup to people who can post', async () => {
    expect(coll).toMatchObject({ bank_name: 'Demo Bank', reconciliation: { status: 'not_started', lines: expect.any(Number) } });
    expect(coll.reconciliation.unmatched).toBeGreaterThan(3);
    expect(ops.reconciliation.status).toBe('no_statement');
    expect((await c.post(F1, '/accounting/bank-accounts', { name: 'Xx', bank_name: 'Bank', account_no: '1234', ledger_account_code: '4010' })).status).toBe(422);   // not an asset
    expect((await c.post(F1, '/accounting/bank-accounts', { name: 'Xx', bank_name: 'Bank', account_no: '1234', ledger_account_code: '7777' })).status).toBe(422);
    expect((await c.post(AUD, '/accounting/bank-accounts', { name: 'Xx', bank_name: 'Bank', account_no: '1234', ledger_account_code: '1050' })).status).toBe(403);
    const ok = await c.post(F1, '/accounting/bank-accounts', { name: 'Petty cash bank', bank_name: 'Demo Bank', account_no: '5550001', ledger_account_code: '1050' });
    expect(ok.status).toBe(201);
    expect((await c.post(F1, '/accounting/bank-accounts', { name: 'Again', bank_name: 'Demo Bank', account_no: '5550001', ledger_account_code: '1050' })).status).toBe(409);
    expect((await c.patch(F1, `/accounting/bank-accounts/${ok.body.id}`, { active: false })).body.active).toBe(false);
  });

  it('previews a CSV import with suggested columns, then imports it, skipping duplicates and reporting bad rows', async () => {
    const csv = ['Value Date,Details,Cheque No,Withdrawals,Deposits,Running Balance', `${dmy(-3)},Transfer in,R1,,100000.00,100000.00`, `${dmy(-2)},"POS, fuel",R2,2500.50,,97499.50`,
      `not a date,Broken,R3,1.00,,`, `${dmy(-2)},Zero line,R4,0,,`, `${dmy(-1)},Transfer in,R1,,100000.00,`].join('\n');
    const dry = await upload(F1, ops.id, Buffer.from(csv), 'ops.csv', { dry_run: 'true' });
    expect(dry.status).toBe(201);
    expect(dry.body).toMatchObject({ dry_run: true, ready: true, kind: 'csv', total_rows: 5, valid: 3, invalid: 2, importable: 3, money_in_kobo: 200_000_00, money_out_kobo: 2500_50 });
    expect(dry.body.suggested_mapping).toMatchObject({ date: 'Value Date', description: 'Details', reference: 'Cheque No', debit: 'Withdrawals', credit: 'Deposits', balance: 'Running Balance' });
    expect(dry.body.errors.map((e: any) => e.row)).toEqual([4, 5]);
    expect((await c.get(F1, `/accounting/bank-transactions?bank_account_id=${ops.id}`)).body.data).toHaveLength(0);       // a dry run stores nothing
    const real = await upload(F1, ops.id, Buffer.from(csv), 'ops.csv');
    expect(real.body).toMatchObject({ dry_run: false, imported: 3, invalid: 2 });
    const again = await upload(F1, ops.id, Buffer.from(csv), 'ops.csv');                                                // the same file again
    expect(again.body).toMatchObject({ imported: 0, duplicates: 3 });
    expect((await c.get(F1, `/accounting/bank-transactions?bank_account_id=${ops.id}`)).body.data).toHaveLength(3);
    // two real identical lines inside one file are both kept
    const twin = ['Date,Description,Amount', `${dmy(-1)},Cash lodgement,5000`, `${dmy(-1)},Cash lodgement,5000`].join('\n');
    expect((await upload(F1, ops.id, Buffer.from(twin), 'twin.csv')).body.imported).toBe(2);
    expect((await upload(F1, ops.id, Buffer.from(twin), 'twin.csv')).body.duplicates).toBe(2);
    expect((await c.get(F1, `/accounting/bank-import-batches?bank_account_id=${ops.id}`)).body.data.length).toBeGreaterThanOrEqual(3);
  });

  it('asks for a mapping when the columns cannot be guessed, and refuses bad files and mappings', async () => {
    const odd = ['When,Stuff,Thing', `${day()},abc,12.00`].join('\n');
    const dry = await upload(F1, ops.id, Buffer.from(odd), 'odd.csv', { dry_run: 'true' });
    expect(dry.body).toMatchObject({ ready: false, headers: ['When', 'Stuff', 'Thing'] });
    expect((await upload(F1, ops.id, Buffer.from(odd), 'odd.csv')).status).toBe(400);
    const mapped = await upload(F1, ops.id, Buffer.from(odd), 'odd.csv', { mapping: JSON.stringify({ date: 'When', description: 'Stuff', amount: 'Thing' }) });
    expect(mapped.body.imported).toBe(1);
    expect((await upload(F1, ops.id, Buffer.from(odd), 'odd.csv', { mapping: JSON.stringify({ date: 'Nope', description: 'Stuff', amount: 'Thing' }) })).status).toBe(400);
    expect((await upload(F1, ops.id, Buffer.from(odd), 'odd.csv', { mapping: 'not json' })).status).toBe(400);
    expect((await upload(F1, ops.id, Buffer.from(''), 'empty.csv')).status).toBe(400);
    expect((await upload(AUD, ops.id, Buffer.from(odd), 'odd.csv')).status).toBe(403);
    expect((await upload(SALES, ops.id, Buffer.from(odd), 'odd.csv')).status).toBe(403);
  });

  it('imports an Excel statement with real dates and numbers', async () => {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Statement');
    ws.addRow(['Account statement']); ws.addRow([]);
    ws.addRow(['Date', 'Narration', 'Debit', 'Credit']);
    ws.addRow([new Date(`${day(-4)}T00:00:00Z`), 'Excel transfer', null, 7500.25]);
    ws.addRow([new Date(`${day(-4)}T00:00:00Z`), 'Excel payment', 1200, null]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const r = await upload(F1, ops.id, buf, 'statement.xlsx');
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ imported: 2, money_in_kobo: 7500_25, money_out_kobo: 1200_00 });
    const line = (await c.get(F1, `/accounting/bank-transactions?bank_account_id=${ops.id}`)).body.data.find((t: any) => t.description === 'Excel transfer');
    expect(line).toMatchObject({ amount_kobo: 7500_25, txn_date: day(-4) });
  });

  it('suggests matches against payments and journals, and refuses to match different amounts', async () => {
    const lines = (await c.get(F1, `/accounting/bank-transactions?bank_account_id=${coll.id}&status=unmatched`)).body.data;
    const suggested = lines.filter((t: any) => t.suggestion);
    expect(suggested.length).toBeGreaterThan(2);
    expect(suggested.map((t: any) => t.suggestion.source_label)).toContain('Client payment');
    const s = suggested[0];
    expect(s.suggestion).toMatchObject({ amount_kobo: s.amount_kobo, days_apart: expect.any(Number) });
    const other = suggested.find((t: any) => t.amount_kobo !== s.amount_kobo);
    expect((await c.post(F1, `/accounting/bank-transactions/${s.id}/match`, { journal_id: other.suggestion.journal_id })).status).toBe(422);
    expect((await c.post(AUD, `/accounting/bank-transactions/${s.id}/match`, { journal_id: s.suggestion.journal_id })).status).toBe(403);
    const m = await c.post(F1, `/accounting/bank-transactions/${s.id}/match`, { journal_id: s.suggestion.journal_id });
    expect(m.body).toMatchObject({ status: 'matched', journal_no: s.suggestion.journal_no });
    expect((await c.post(F1, `/accounting/bank-transactions/${s.id}/match`, { journal_id: s.suggestion.journal_id })).status).toBe(409);
    const twin = lines.find((t: any) => t.id !== s.id && t.amount_kobo === s.amount_kobo);
    if (twin) expect((await c.post(F1, `/accounting/bank-transactions/${twin.id}/match`, { journal_id: s.suggestion.journal_id })).status).toBe(409);   // one journal backs one line
    expect((await c.post(F1, `/accounting/bank-transactions/${s.id}/unmatch`)).body.status).toBe('unmatched');
    expect((await c.post(F1, `/accounting/bank-transactions/${s.id}/unmatch`)).status).toBe(409);
    const cand = (await c.get(F1, `/accounting/bank-transactions/${s.id}/candidates`)).body.data;
    expect(cand[0]).toMatchObject({ exact: true });
  });

  it('matches everything it is sure about, gives entries for charges and interest, ignores a line, then reconciles and signs off', async () => {
    expect((await c.post(AUD, `/accounting/bank-accounts/${coll.id}/auto-match`)).status).toBe(403);
    const auto = await c.post(F1, `/accounting/bank-accounts/${coll.id}/auto-match`);
    expect(auto.body.matched).toBeGreaterThan(2);
    const rest = (await c.get(F1, `/accounting/bank-transactions?bank_account_id=${coll.id}&status=unmatched`)).body.data;
    expect(rest.map((t: any) => t.description).sort()).toEqual(['Account maintenance charge', 'Interest on balance', 'Transfer from unknown sender']);
    let rep = (await c.get(F1, `/accounting/bank-accounts/${coll.id}/reconciliation`)).body;
    expect(rep).toMatchObject({ status: 'in_progress', unmatched: 3, balanced: true });
    expect((await c.post(F1, `/accounting/bank-accounts/${coll.id}/reconciliation/sign-off`, {})).status).toBe(409);       // lines still to resolve
    const charge = rest.find((t: any) => t.description.startsWith('Account maintenance')), interest = rest.find((t: any) => t.description.startsWith('Interest')), unknown = rest.find((t: any) => t.description.startsWith('Transfer from'));
    expect((await c.post(F1, `/accounting/bank-transactions/${charge.id}/create-entry`, { account_code: '1010' })).status).toBe(422);        // the bank itself
    expect((await c.post(F1, `/accounting/bank-transactions/${charge.id}/create-entry`, { account_code: '2010' })).status).toBe(422);        // not P&L
    expect((await c.post(F1, `/accounting/bank-transactions/${charge.id}/create-entry`, { account_code: '6800' })).body).toMatchObject({ status: 'matched', journal_no: expect.any(String) });
    expect((await c.post(F1, `/accounting/bank-transactions/${interest.id}/create-entry`, { account_code: '4040', memo: 'Interest, October' })).status).toBe(201);
    const j = (await c.get(F1, '/accounting/journals?source_type=bank_entry')).body.data;
    expect(j).toHaveLength(2);
    expect(j.find((x: any) => x.memo === 'Interest, October').lines.map((l: any) => [l.code, l.debit_kobo, l.credit_kobo]).sort()).toEqual([['1010', 120000, 0], ['4040', 0, 120000]]);
    expect((await c.post(F1, `/accounting/bank-transactions/${unknown.id}/ignore`, { note: '' })).status).toBe(400);
    expect((await c.post(F1, `/accounting/bank-transactions/${unknown.id}/ignore`, { note: 'Not ours: bank is correcting it' })).body.status).toBe('ignored');
    rep = (await c.get(F1, `/accounting/bank-accounts/${coll.id}/reconciliation`)).body;
    expect(rep).toMatchObject({ status: 'ready', unmatched: 0, ignored: 1, balanced: true, difference_kobo: 0, unmatched_ledger_count: 1, unmatched_ledger_kobo: -334_325_00 });
    expect(rep.statement_balance_kobo - rep.ledger_balance_kobo).toBe(45_000_00 + 334_325_00);                                               // the ignored line is the whole gap
    expect((await c.post(F1, `/accounting/bank-accounts/${coll.id}/reconciliation/sign-off`, { note: 'October' })).status).toBe(201);
    expect((await c.get(F1, `/accounting/bank-accounts/${coll.id}/reconciliations`)).body.data).toHaveLength(1);
    expect((await c.get(F1, '/accounting/bank-accounts')).body.data.find((a: any) => a.id === coll.id).reconciliation.last_signoff).toBeTruthy();
    // an opening balance that does not agree with the books shows up as a difference, and blocks the sign-off
    await c.patch(F1, `/accounting/bank-accounts/${coll.id}`, { opening_balance_kobo: 10_000_00 });
    rep = (await c.get(F1, `/accounting/bank-accounts/${coll.id}/reconciliation`)).body;
    expect(rep).toMatchObject({ balanced: false, difference_kobo: 10_000_00 });
    expect((await c.post(F1, `/accounting/bank-accounts/${coll.id}/reconciliation/sign-off`, {})).status).toBe(409);
    await c.patch(F1, `/accounting/bank-accounts/${coll.id}`, { opening_balance_kobo: 0 });
    // unmatching a line reopens the reconciliation
    const m = (await c.get(F1, `/accounting/bank-transactions?bank_account_id=${coll.id}&status=matched`)).body.data[0];
    await c.post(F1, `/accounting/bank-transactions/${m.id}/unmatch`);
    expect((await c.get(F1, `/accounting/bank-accounts/${coll.id}/reconciliation`)).body.status).not.toBe('reconciled');
  });
});
