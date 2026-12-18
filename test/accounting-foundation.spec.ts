import { boot, Ctx } from './helpers';

/**
 * The accounting specification's own sample figures (section 20.1 to 20.3). A fresh company gets the starter chart; the balances at 30 June 2026 go in as
 * opening balances; the movement to 31 October 2026 is posted as one journal. The three statements must then agree with the specification to the naira.
 */
const N = (n: number) => n * 100;
const ADMIN = 'admin@triconna.demo';

describe('Accounting foundation: the specification\'s sample figures', () => {
  let c: Ctx; let tok: string; let companyId: string;
  const get = (p: string) => c.http.get(p).set('authorization', `Bearer ${tok}`);
  const post = (p: string, b?: object) => c.http.post(p).set('authorization', `Bearer ${tok}`).send(b ?? {});
  const patch = (p: string, b?: object) => c.http.patch(p).set('authorization', `Bearer ${tok}`).send(b ?? {});

  // Balances at 30 June 2026 (opening) and the specification's trial balance at 31 October 2026, in naira; debit-normal accounts positive, credit-normal accounts positive too
  const OPEN_DR: Record<string, number> = { '1010': 10_000_000, '1011': 1_500_000, '1012': 1_500_000, '1013': 800_000, '1014': 100_000, '1050': 100_000, '1100': 15_000_000, '1200': 81_500_000, '1210': 5_000_000, '1300': 1_000_000, '1510': 36_000_000 };
  const OPEN_CR: Record<string, number> = { '2010': 6_000_000, '2020': 1_500_000, '2030': 28_000_000, '2040': 2_000_000, '2100': 600_000, '2110': 400_000, '2500': 44_000_000, '3010': 10_000_000, '3020': 60_000_000 };
  const OCT_DR: Record<string, number> = { '1010': 12_000_000, '1011': 1_800_000, '1012': 2_500_000, '1013': 1_500_000, '1014': 500_000, '1050': 100_000, '1100': 22_000_000, '1200': 85_000_000, '1210': 15_000_000, '1300': 1_500_000, '1510': 36_000_000, '1520': 18_400_000,
    '5010': 48_000_000, '6010': 18_000_000, '6030': 9_000_000, '6100': 4_500_000, '6200': 4_900_000, '6300': 1_200_000, '6700': 2_400_000, '8100': 1_500_000, '8200': 9_900_000 };
  const OCT_CR: Record<string, number> = { '1590': 2_400_000, '2010': 8_500_000, '2020': 2_000_000, '2030': 35_000_000, '2040': 3_950_000, '2100': 900_000, '2110': 550_000, '2140': 9_900_000, '2500': 40_000_000, '3010': 10_000_000, '3020': 60_000_000, '4010': 120_000_000, '4030': 2_500_000 };

  beforeAll(async () => {
    c = await boot();
    const created = await c.post(ADMIN, '/admin/companies', { code: 'ACF', name: 'Foundation Test Co' });
    expect(created.status).toBe(201); companyId = created.body.id;
    tok = (await c.post(ADMIN, '/auth/switch-company', { company_id: companyId })).body.access_token;
  });
  afterAll(async () => { await c.app.close(); });

  it('starts every company with the specification\'s chart of accounts', async () => {
    const r = await get('/accounting/chart');
    expect(r.status).toBe(200);
    const by = new Map<string, any>(r.body.data.map((a: any) => [a.code, a]));
    expect(by.size).toBeGreaterThanOrEqual(50);
    expect(by.get('1010')).toMatchObject({ name: expect.stringContaining('Moniepoint'), type: 'asset', sub_type: 'bank', bank_group: 'operations' });
    expect(by.get('1011')).toMatchObject({ bank_group: 'sub_operations' }); expect(by.get('1012')).toMatchObject({ bank_group: 'savings' }); expect(by.get('1013')).toMatchObject({ bank_group: 'investments' }); expect(by.get('1014')).toMatchObject({ bank_group: 'development' });
    expect(by.get('1100')).toMatchObject({ is_control: true, sub_type: 'receivable' });
    expect(by.get('2030')).toMatchObject({ type: 'liability', sub_type: 'customer_deposit' });
    expect(by.get('5010')).toMatchObject({ type: 'expense', sub_type: 'cost_of_sales' });
    expect(by.get('3900')).toMatchObject({ type: 'equity', sub_type: 'opening_balance' });
  });

  it('checks the code range, sub-type and parent when an account is added or changed', async () => {
    expect((await post('/accounting/accounts', { code: '4999', name: 'Wrong kind', type: 'asset' })).status).toBe(400);               // 4xxx is income
    expect((await post('/accounting/accounts', { code: '1999', name: 'Odd', type: 'asset', sub_type: 'payable' })).status).toBe(400);  // payable is a liability sub-type
    expect((await post('/accounting/accounts', { code: '12', name: 'Short', type: 'asset' })).status).toBe(400);
    const ok = await post('/accounting/accounts', { code: '1015', name: 'Zenith – Development', type: 'asset', sub_type: 'bank', bank_group: 'development', parent_code: '1010' });
    expect(ok.status).toBe(201); expect(ok.body).toMatchObject({ sub_type: 'bank', bank_group: 'development' });
    expect((await post('/accounting/accounts', { code: '1015', name: 'Again', type: 'asset' })).status).toBe(409);
    expect((await patch('/accounting/accounts/1015', { name: 'Zenith – Dev reserve', description: 'Set aside' })).body.name).toBe('Zenith – Dev reserve');
    expect((await patch('/accounting/accounts/1015', { active: false })).body.active).toBe(false);
  });

  it('refuses opening balances on income or expense accounts, and posts the rest as one journal that balances into 3900', async () => {
    const lines = (dr: Record<string, number>, cr: Record<string, number>) => [...Object.entries(dr).map(([a, v]) => ({ account_code: a, debit_kobo: N(v) })), ...Object.entries(cr).map(([a, v]) => ({ account_code: a, credit_kobo: N(v) }))];
    expect((await post('/accounting/opening-balances', { as_at: '2026-06-29', lines: [{ account_code: '4010', credit_kobo: 100 }, { account_code: '1010', debit_kobo: 100 }] })).status).toBe(400);
    expect((await post('/accounting/opening-balances', { as_at: '2026-06-29', lines: [{ account_code: '1010', debit_kobo: 100, credit_kobo: 50 }] })).status).toBe(400);
    // a one-sided entry: the difference lands in 3900 and the page says the opening balances are not finished; the other side later clears it
    const other = (await c.post(ADMIN, '/admin/companies', { code: 'ACG', name: 'Foundation Second Co' })).body.id;
    const tok2 = (await c.post(ADMIN, '/auth/switch-company', { company_id: other })).body.access_token;
    const p2 = (b: object) => c.http.post('/accounting/opening-balances').set('authorization', `Bearer ${tok2}`).send(b);
    const part = await p2({ as_at: '2026-06-30', lines: [{ account_code: '1010', debit_kobo: 50_000 }] });
    expect(part.status).toBe(201); expect(part.body.difference_to_3900_kobo).toBe(50_000); expect(part.body.opening_balance_equity_kobo).toBe(50_000); expect(part.body.finished).toBe(false);
    expect((await p2({ as_at: '2026-06-30', lines: [{ account_code: '1010', debit_kobo: 50_000 }] })).status).toBe(409);       // already posted for that date
    const rest = await p2({ as_at: '2026-06-29', lines: [{ account_code: '3010', credit_kobo: 50_000 }] });
    expect(rest.body.opening_balance_equity_kobo).toBe(0); expect(rest.body.finished).toBe(true);
    const open = await post('/accounting/opening-balances', { as_at: '2026-06-30', lines: lines(OPEN_DR, OPEN_CR) });
    expect(open.status).toBe(201); expect(open.body.difference_to_3900_kobo).toBe(0);
  });

  it('shows the specification\'s balance sheet at 30 June 2026 once the opening balances are in', async () => {
    const r = await get('/accounting/reports/balance-sheet?as_at=2026-06-30');
    expect(r.status).toBe(200);
    const b = r.body.current;
    expect(b.total_assets).toBe(N(152_500_000)); expect(b.total_equity).toBe(N(70_000_000)); expect(b.total_liabilities).toBe(N(82_500_000)); expect(b.balanced).toBe(true);
    expect(b.ppe_net).toBe(N(36_000_000)); expect(b.current.cash).toBe(N(14_000_000));
  });

  it('shows the specification\'s trial balance, income statement and balance sheet at 31 October 2026', async () => {
    // The movement from the opening to the trial balance, as one journal (a trial balance that balances needs no other side)
    const all = new Set([...Object.keys(OPEN_DR), ...Object.keys(OPEN_CR), ...Object.keys(OCT_DR), ...Object.keys(OCT_CR)]);
    const lines: any[] = [];
    for (const a of all) {
      const open = (OPEN_DR[a] ?? 0) - (OPEN_CR[a] ?? 0), oct = (OCT_DR[a] ?? 0) - (OCT_CR[a] ?? 0), d = oct - open;
      if (d > 0) lines.push({ account_code: a, debit_kobo: N(d) }); else if (d < 0) lines.push({ account_code: a, credit_kobo: N(-d) });
    }
    await c.db.runInTenant(companyId, undefined, async () => {
      const { LedgerService } = await import('../src/modules/finance/ledger.service');
      await c.app.get(LedgerService).post({ date: '2026-10-31', memo: 'Movement July to October', sourceType: 'test_movement', sourceId: 'jul-oct', lines });
    });

    const tb = (await get('/accounting/reports/trial-balance?as_at=2026-10-31')).body;
    expect(tb.totals.debit_kobo).toBe(N(295_700_000)); expect(tb.totals.credit_kobo).toBe(N(295_700_000)); expect(tb.balanced).toBe(true);
    const row = (code: string) => tb.accounts.find((a: any) => a.code === code);
    expect(row('1010')).toMatchObject({ debit_kobo: N(12_000_000), credit_kobo: 0 });
    expect(row('1590')).toMatchObject({ debit_kobo: 0, credit_kobo: N(2_400_000) });
    expect(row('4010')).toMatchObject({ credit_kobo: N(120_000_000) });
    expect(row('1015')).toBeUndefined();               // zero balances are hidden
    expect(tb.accounts.some((a: any) => a.wrong_side)).toBe(false);

    const is = (await get('/accounting/reports/income-statement?from=2026-07-01&to=2026-10-31')).body;
    expect(is.revenue.total_kobo).toBe(N(120_000_000)); expect(is.cost_of_sales.total_kobo).toBe(N(48_000_000)); expect(is.totals.gross_profit_kobo).toBe(N(72_000_000));
    expect(is.other_income.total_kobo).toBe(N(2_500_000)); expect(is.operating_expenses.total_kobo).toBe(N(40_000_000)); expect(is.totals.operating_profit_kobo).toBe(N(34_500_000));
    expect(is.finance_costs.total_kobo).toBe(N(1_500_000)); expect(is.totals.profit_before_tax_kobo).toBe(N(33_000_000)); expect(is.income_tax.total_kobo).toBe(N(9_900_000)); expect(is.totals.profit_kobo).toBe(N(23_100_000));

    const bs = (await get('/accounting/reports/balance-sheet?as_at=2026-10-31&compare_as_at=2026-06-30')).body;
    const b = bs.current;
    expect(b.ppe_cost).toBe(N(54_400_000)); expect(b.accumulated_depreciation).toBe(N(2_400_000)); expect(b.ppe_net).toBe(N(52_000_000));
    expect(b.current).toMatchObject({ inventory: N(85_000_000), development: N(15_000_000), receivables: N(22_000_000), prepayments: N(1_500_000), cash: N(18_400_000) });
    expect(b.total_current_assets).toBe(N(141_900_000)); expect(b.total_assets).toBe(N(193_900_000));
    expect(b).toMatchObject({ capital: N(10_000_000), retained: N(60_000_000), profit: N(23_100_000), total_equity: N(93_100_000) });
    expect(b.non_current_liabilities).toBe(N(40_000_000)); expect(b.total_current_liabilities).toBe(N(60_800_000)); expect(b.total_liabilities).toBe(N(100_800_000));
    expect(b.total_equity_and_liabilities).toBe(N(193_900_000)); expect(b.balanced).toBe(true);
    expect(bs.compare.total_assets).toBe(N(152_500_000)); expect(bs.compare.total_equity).toBe(N(70_000_000));
    // the three statements agree with each other
    expect(b.profit).toBe(is.totals.profit_kobo);
  });

  it('shows the five cards and the account ledger with a running balance', async () => {
    const s = (await get('/accounting/summary?fy=2027')).body;
    expect(s).toMatchObject({ fy: 2027, assets_kobo: expect.any(Number) });
    // 31 October is in the past only on later dates; the cards use today's date capped by the year end
    const cash = (await get('/accounting/accounts/1010/ledger?from=2026-07-01&to=2026-10-31')).body;
    expect(cash.opening_kobo).toBe(N(10_000_000));
    expect(cash.lines.length).toBeGreaterThanOrEqual(1);
    expect(cash.lines[cash.lines.length - 1].balance_kobo).toBe(cash.closing_kobo);
    expect(cash.closing_kobo).toBe(N(12_000_000));
    const sales = (await get('/accounting/accounts/4010/ledger?from=2026-07-01&to=2026-10-31')).body;
    expect(sales.closing_kobo).toBe(N(120_000_000)); expect(sales.wrong_side).toBe(false);
    expect((await get('/accounting/accounts/9999/ledger')).status).toBe(404);
  });

  it('warns when an account carries a balance on the wrong side, and starts income at zero in a new year', async () => {
    await c.db.runInTenant(companyId, undefined, async () => {
      const { LedgerService } = await import('../src/modules/finance/ledger.service');
      await c.app.get(LedgerService).post({ date: '2026-11-02', memo: 'Overdraft', sourceType: 'test_overdraft', sourceId: 'od', lines: [{ account_code: '1014', credit_kobo: N(900_000) }, { account_code: '6300', debit_kobo: N(900_000) }] });
    });
    const chart = (await get('/accounting/chart?as_of=2026-11-02')).body.data;
    expect(chart.find((a: any) => a.code === '1014')).toMatchObject({ balance_kobo: -N(400_000), wrong_side: true });
    // next financial year: profit and loss accounts start at zero, balance sheet accounts carry forward, and last year's profit sits in equity until it is closed
    const next = (await get('/accounting/reports/balance-sheet?as_at=2027-07-15')).body.current;
    expect(next.profit).toBe(0); expect(next.retained).toBe(N(60_000_000) + N(23_100_000) - N(900_000)); expect(next.balanced).toBe(true);
    const tb = (await get('/accounting/reports/trial-balance?as_at=2027-07-15')).body;
    expect(tb.balanced).toBe(true); expect(tb.accounts.find((a: any) => a.code === '4010')).toBeUndefined();
  });

  it('reports the comparison period and filters by estate', async () => {
    await c.db.runInTenant(companyId, undefined, async () => {
      const { LedgerService } = await import('../src/modules/finance/ledger.service');
      const ledger = c.app.get(LedgerService);
      const estate = (await c.db.one(`INSERT INTO estates (company_id, code, name) VALUES ($1,'FND','Foundation Estate') RETURNING id`, [companyId]))!;
      await ledger.post({ date: '2025-09-15', memo: 'Last year', sourceType: 'test_prior', sourceId: 'p1', lines: [{ account_code: '1010', debit_kobo: N(95_000_000) }, { account_code: '4010', credit_kobo: N(95_000_000), estate_id: estate.id }] });
      await ledger.post({ date: '2025-09-20', memo: 'Last year cost', sourceType: 'test_prior', sourceId: 'p2', lines: [{ account_code: '5010', debit_kobo: N(39_000_000), estate_id: estate.id }, { account_code: '1010', credit_kobo: N(39_000_000) }] });
    });
    const is = (await get('/accounting/reports/income-statement?from=2026-07-01&to=2026-10-31&compare_from=2025-07-01&compare_to=2025-10-31')).body;
    expect(is.revenue.total_kobo).toBe(N(120_000_000)); expect(is.revenue.compare_total_kobo).toBe(N(95_000_000));
    expect(is.compare_totals.gross_profit_kobo).toBe(N(56_000_000));
    const estate = (await c.db.runInTenant(companyId, undefined, () => c.db.one(`SELECT id FROM estates WHERE code = 'FND'`)))!;
    const byEstate = (await get(`/accounting/reports/income-statement?from=2025-07-01&to=2025-10-31&estate_id=${estate.id}`)).body;
    expect(byEstate.totals.gross_profit_kobo).toBe(N(56_000_000));
    expect((await get(`/accounting/reports/income-statement?from=2026-07-01&to=2026-10-31&estate_id=${estate.id}`)).body.totals.profit_kobo).toBe(0);
  });
});
