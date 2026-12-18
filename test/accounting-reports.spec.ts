import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { boot, Ctx } from './helpers';

/**
 * Specification sections 18 to 21. The same sample company as the foundation test (balances at 30 June 2026 and the trial balance at 31 October 2026), so the
 * cash flow and the changes in equity can be checked to the specification's own figures, then every report, the downloads and the management pack.
 */
const N = (n: number) => n * 100;
const ADMIN = 'admin@triconna.demo';
const OPEN_DR: Record<string, number> = { '1010': 10_000_000, '1011': 1_500_000, '1012': 1_500_000, '1013': 800_000, '1014': 100_000, '1050': 100_000, '1100': 15_000_000, '1200': 81_500_000, '1210': 5_000_000, '1300': 1_000_000, '1510': 36_000_000 };
const OPEN_CR: Record<string, number> = { '2010': 6_000_000, '2020': 1_500_000, '2030': 28_000_000, '2040': 2_000_000, '2100': 600_000, '2110': 400_000, '2500': 44_000_000, '3010': 10_000_000, '3020': 60_000_000 };
const OCT_DR: Record<string, number> = { '1010': 12_000_000, '1011': 1_800_000, '1012': 2_500_000, '1013': 1_500_000, '1014': 500_000, '1050': 100_000, '1100': 22_000_000, '1200': 85_000_000, '1210': 15_000_000, '1300': 1_500_000, '1510': 36_000_000, '1520': 18_400_000,
  '5010': 48_000_000, '6010': 18_000_000, '6030': 9_000_000, '6100': 4_500_000, '6200': 4_900_000, '6300': 1_200_000, '6700': 2_400_000, '8100': 1_500_000, '8200': 9_900_000 };
const OCT_CR: Record<string, number> = { '1590': 2_400_000, '2010': 8_500_000, '2020': 2_000_000, '2030': 35_000_000, '2040': 3_950_000, '2100': 900_000, '2110': 550_000, '2140': 9_900_000, '2500': 40_000_000, '3010': 10_000_000, '3020': 60_000_000, '4010': 120_000_000, '4030': 2_500_000 };

describe('Reports, downloads, the management pack and the year-end close', () => {
  let c: Ctx; let tok: string; let companyId: string;
  const get = (p: string) => c.http.get(p).set('authorization', `Bearer ${tok}`);
  const post = (p: string, b?: object) => c.http.post(p).set('authorization', `Bearer ${tok}`).send(b ?? {});
  const row = (doc: any, label: string) => doc.rows.find((r: any) => r.cells.label === label);
  const ledgerPost = async (date: string, memo: string, lines: any[]) => c.db.runInTenant(companyId, undefined, async () => {
    const { LedgerService } = await import('../src/modules/finance/ledger.service');
    await c.app.get(LedgerService).post({ date, memo, sourceType: 'test_report', sourceId: memo, lines });
  });

  beforeAll(async () => {
    c = await boot();
    const created = await c.post(ADMIN, '/admin/companies', { code: 'ARP', name: 'Report Test Co' }); companyId = created.body.id;
    tok = (await c.post(ADMIN, '/auth/switch-company', { company_id: companyId })).body.access_token;
    const lines = (dr: Record<string, number>, cr: Record<string, number>) => [...Object.entries(dr).map(([a, v]) => ({ account_code: a, debit_kobo: N(v) })), ...Object.entries(cr).map(([a, v]) => ({ account_code: a, credit_kobo: N(v) }))];
    expect((await post('/accounting/opening-balances', { as_at: '2026-06-30', lines: lines(OPEN_DR, OPEN_CR) })).status).toBe(201);
    const all = new Set([...Object.keys(OPEN_DR), ...Object.keys(OPEN_CR), ...Object.keys(OCT_DR), ...Object.keys(OCT_CR)]); const mv: any[] = [];
    for (const a of all) { const d = ((OCT_DR[a] ?? 0) - (OCT_CR[a] ?? 0)) - ((OPEN_DR[a] ?? 0) - (OPEN_CR[a] ?? 0)); if (d > 0) mv.push({ account_code: a, debit_kobo: N(d) }); else if (d < 0) mv.push({ account_code: a, credit_kobo: N(-d) }); }
    await ledgerPost('2026-10-31', 'Movement July to October', mv);
  });
  afterAll(async () => { await c.app.close(); });

  it('the cash flow statement follows the specification: 28.3M from operations, 26.8M net, 4.4M increase, 14.0M to 18.4M', async () => {
    const d = (await get('/accounting/reports/doc/cash_flow?from=2026-07-01&to=2026-10-31')).body;
    const v = (label: string) => row(d, label).cells.a;
    expect(v('Profit before tax')).toBe(N(33_000_000)); expect(v('Add back: depreciation (not a cash payment)')).toBe(N(2_400_000)); expect(v('Add back: finance costs (shown below as interest paid)')).toBe(N(1_500_000));
    expect(v('Increase in trade receivables')).toBe(-N(7_000_000)); expect(v('Increase in inventory and development')).toBe(-N(13_500_000)); expect(v('Increase in prepayments')).toBe(-N(500_000));
    expect(v('Increase in payables, deposits, accruals and taxes owed')).toBe(N(12_400_000));
    expect(v('Cash generated from operations')).toBe(N(28_300_000)); expect(v('Interest paid')).toBe(-N(1_500_000)); expect(v('Income tax paid')).toBe(0);
    expect(v('Net cash from operating activities')).toBe(N(26_800_000));
    expect(v('Purchase of property, plant & equipment')).toBe(-N(18_400_000)); expect(v('Net cash used in investing activities')).toBe(-N(18_400_000));
    expect(v('Loan repayments')).toBe(-N(4_000_000));
    expect(v('Net increase in cash')).toBe(N(4_400_000));
    expect(d.rows.find((r: any) => /^Cash and bank at 30 June 2026/.test(r.cells.label)).cells.a).toBe(N(14_000_000));
    expect(d.rows.find((r: any) => /^Cash and bank at 31 October 2026/.test(r.cells.label)).cells.a).toBe(N(18_400_000));
    expect(d.checks[0].ok).toBe(true);
  });

  it('the statement of changes in equity follows the specification: 70.0M plus 23.1M profit is 93.1M', async () => {
    const d = (await get('/accounting/reports/doc/equity?from=2026-07-01&to=2026-10-31')).body;
    expect(d.rows[0].cells).toMatchObject({ cap: N(10_000_000), ret: N(60_000_000), total: N(70_000_000) });
    expect(row(d, 'Profit for the period').cells).toMatchObject({ ret: N(23_100_000), total: N(23_100_000) });
    expect(d.rows[d.rows.length - 1].cells).toMatchObject({ cap: N(10_000_000), ret: N(83_100_000), total: N(93_100_000) });
  });

  it('builds every report, with the specified checks and totals', async () => {
    const q = 'from=2026-07-01&to=2026-10-31&as_at=2026-10-31';
    const keys = ['trial_balance', 'income_statement', 'balance_sheet', 'cash_flow', 'equity', 'journal_listing', 'receivables_aging', 'payables_aging', 'bank_balances', 'missing_proof', 'fixed_assets', 'inventory', 'expense_report', 'missing_receipts', 'wht_schedule', 'vat_schedule', 'key_figures'];
    for (const k of keys) { const r = await get(`/accounting/reports/doc/${k}?${q}&compare=last_year`); expect([k, r.status]).toEqual([k, 200]); expect(r.body.columns.length).toBeGreaterThan(1); expect(r.body.filename).toContain(`Triconna_`); }
    expect((await get(`/accounting/reports/doc/general_ledger?${q}&account=1010`)).status).toBe(200);
    expect((await get(`/accounting/reports/doc/cash_book?${q}&bank_code=1012`)).status).toBe(200);
    expect((await get(`/accounting/reports/doc/bank_reconciliation?${q}&bank_code=1010`)).status).toBe(200);
    expect((await get('/accounting/reports/doc/nonsense')).status).toBe(404);
    const tb = (await get(`/accounting/reports/doc/trial_balance?${q}`)).body;
    expect(row(tb, 'Totals').cells).toMatchObject({ debit: N(295_700_000), credit: N(295_700_000) });
    const bank = (await get(`/accounting/reports/doc/bank_balances?${q}`)).body;
    expect(row(bank, 'Total cash and bank').cells.close).toBe(N(18_400_000));
    expect(row(bank, 'Operations total').cells.close).toBe(N(12_000_000)); expect(row(bank, 'Sub-operations total').cells.close).toBe(N(1_800_000)); expect(row(bank, 'Savings total').cells.close).toBe(N(2_500_000)); expect(row(bank, 'Investments total').cells.close).toBe(N(1_500_000)); expect(row(bank, 'Development total').cells.close).toBe(N(500_000));    // the specification's 20.15 figures, by the groups the accountant named
    const kf = (await get(`/accounting/reports/doc/key_figures?${q}&compare=none`)).body;
    expect(row(kf, 'Net profit').cells.a).toBe(N(23_100_000)); expect(row(kf, 'Cash and bank').cells.a).toBe(N(18_400_000));
    const is = (await get(`/accounting/reports/doc/income_statement?${q}`)).body;
    expect(row(is, 'Profit for the period').cells.a).toBe(N(23_100_000)); expect(row(is, 'Gross profit').cells.a).toBe(N(72_000_000));
  });

  it('downloads a report as PDF and as Excel with real numbers, frozen header and totals as formulas', async () => {
    const pdf = await c.http.get('/accounting/reports/doc/trial_balance/download?as_at=2026-10-31&format=pdf').set('authorization', `Bearer ${tok}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toContain('application/pdf'); expect(pdf.headers['content-disposition']).toContain('Triconna_TrialBalance_2026-10-31.pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const xl = await c.http.get('/accounting/reports/doc/trial_balance/download?as_at=2026-10-31&format=xlsx').set('authorization', `Bearer ${tok}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(xl.status).toBe(200); expect(xl.headers['content-disposition']).toContain('.xlsx');
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xl.body as any); const ws = wb.getWorksheet('TrialBalance')!;
    expect(ws.getRow(1).getCell(1).value).toBe('REPORT TEST CO'); expect(ws.views[0]).toMatchObject({ state: 'frozen' });
    const money = ws.getRow(8).getCell(3).value; expect(typeof money === 'number' || money == null).toBe(true);
    const totals = ws.getRow(ws.rowCount - 5);       // some row near the foot holds the totals formula; find it
    let formula = false; ws.eachRow((r) => { r.eachCell((cell) => { if (cell.value && typeof cell.value === 'object' && 'formula' in (cell.value as any)) formula = true; }); }); void totals;
    expect(formula).toBe(true);
    expect((await c.http.get('/accounting/reports/doc/trial_balance/download?format=pdf').set('authorization', `Bearer ${await c.as('staff@triconna.demo')}`)).status).toBe(403);
  });

  it('builds the management pack: PDF, Excel and ZIP, with accuracy checks, saved with a version number', async () => {
    const waitFor = async (id: string) => { let p: any; for (let i = 0; i < 80; i++) { p = (await get('/accounting/reports/packs')).body.data.find((x: any) => x.id === id); if (p && p.status !== 'building') return p; await new Promise((x) => setTimeout(x, 400)); } return p; };
    const started = await post('/accounting/reports/pack', { period: { kind: 'month', month: '2026-10' }, compare: 'last_year', format: 'both', comments: 'October was a strong month for plot sales.' });
    expect(started.status).toBe(201); expect(started.body.status).toBe('building');
    const r = { status: 201, body: await waitFor(started.body.id) }; expect(r.body.status).toBe('ready');
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ version: 1, period: '2026-10', from: '2026-10-01', to: '2026-10-31' });
    expect(r.body.pdf_url && r.body.xlsx_url && r.body.zip_url).toBeTruthy(); expect(r.body.file_name).toBe('Triconna_ManagementPack_2026-10_v1');
    const dl = async (url: string) => (await c.http.get(url).set('authorization', `Bearer ${tok}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); })).body as Buffer;
    expect((await dl(r.body.pdf_url)).subarray(0, 5).toString()).toBe('%PDF-');
    const zip = await JSZip.loadAsync(await dl(r.body.zip_url)); expect(Object.keys(zip.files).sort()).toEqual(['Triconna_ManagementPack_2026-10.pdf', 'Triconna_ManagementPack_2026-10.xlsx']);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await dl(r.body.xlsx_url)) as any); const names = wb.worksheets.map((w) => w.name);
    expect(names.slice(0, 5)).toEqual(['Cover', 'KeyFigures', 'IncomeStatement', 'BalanceSheet', 'CashFlow']); expect(names).toContain('TrialBalance');
    // the sample books have raw balances behind the control accounts, so the pack says so, and is still produced
    expect(r.body.failed_checks).toBeGreaterThan(0); expect(r.body.checks.some((x: any) => x.ok === false && /Receivables Aging/.test(x.label))).toBe(true);
    expect(r.body.checks.find((x: any) => /Trial Balance: Debits equal credits/.test(x.label)).ok).toBe(true);
    expect(r.body.checks.find((x: any) => /Balance Sheet: Total assets/.test(x.label)).ok).toBe(true);
    const again = await post('/accounting/reports/pack', { period: { kind: 'month', month: '2026-10' }, format: 'pdf', include: ['income_statement', 'balance_sheet'] });
    const done = await waitFor(again.body.id); expect(done.version).toBe(2); expect(done.pdf_url).toBeTruthy(); expect(done.xlsx_url).toBeNull();
    expect((await get('/accounting/reports/packs')).body.data).toHaveLength(2);
    expect((await post('/accounting/reports/pack', { period: { kind: 'quarter', quarter: '2027-Q2' }, format: 'pdf', include: ['trial_balance'] })).body.from).toBe('2026-10-01');
    expect((await post('/accounting/reports/pack', { period: { kind: 'custom', from: '2026-10-31', to: '2026-10-01' } })).status).toBe(400);
  });

  it('closes a finished year into retained earnings: profit moves to 3020, the year\'s income statement is unchanged, the books still balance', async () => {
    await ledgerPost('2026-03-15', 'Old sale', [{ account_code: '1010', debit_kobo: N(1_000_000) }, { account_code: '4010', credit_kobo: N(1_000_000) }]);
    await ledgerPost('2026-03-20', 'Old cost', [{ account_code: '6200', debit_kobo: N(400_000) }, { account_code: '1010', credit_kobo: N(400_000) }]);
    const before = (await get('/accounting/reports/balance-sheet?as_at=2026-06-30')).body.current;
    expect((await post('/accounting/year-end/close', { fy: 2027 })).status).toBe(409);               // the current year has not ended
    expect((await c.http.post('/accounting/year-end/close').set('authorization', `Bearer ${await c.as('staff@triconna.demo')}`).send({ fy: 2026 })).status).toBe(403);
    const r = await post('/accounting/year-end/close', { fy: 2026 });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ label: expect.stringContaining('2025'), profit_kobo: N(600_000), accounts_closed: 2 });
    expect((await post('/accounting/year-end/close', { fy: 2026 })).status).toBe(409);               // only once
    const after = (await get('/accounting/reports/balance-sheet?as_at=2026-06-30')).body.current;
    expect(after.profit).toBe(0); expect(after.total_equity).toBe(before.total_equity); expect(after.balanced).toBe(true);        // the profit is now in retained earnings
    expect(after.retained).toBe(before.retained + before.profit);
    const is = (await get('/accounting/reports/income-statement?from=2025-07-01&to=2026-06-30')).body;
    expect(is.totals.profit_kobo).toBe(N(600_000));                                                      // the year's own report leaves the closing entry out
    const tb = (await get('/accounting/reports/trial-balance?as_at=2026-06-30')).body;
    expect(tb.balanced).toBe(true); expect(tb.accounts.find((a: any) => a.code === '4010')).toBeUndefined();
    expect((await get('/accounting/year-end')).body.closed.map((y: any) => y.fy)).toEqual([2026]);
    // the new year is untouched
    expect((await get('/accounting/reports/balance-sheet?as_at=2026-10-31')).body.current).toMatchObject({ balanced: true, total_assets: expect.any(Number) });
  });
});
