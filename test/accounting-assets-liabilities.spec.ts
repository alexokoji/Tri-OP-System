import { boot, Ctx } from './helpers';

/** Specification sections 13, 14, 16 and 17: estate cost spread over plots, loans, payroll in the specified shape, tax codes, and the assets overview. Figures are the specification's examples. */
const N = (n: number) => n * 100;
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', EXEC = 'coo@triconna.demo', STAFF = 'staff@triconna.demo', ADMIN = 'admin@triconna.demo';
const prevMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 3); return d.toISOString().slice(0, 7); };

describe('Plots, loans, payroll, tax codes and the assets overview', () => {
  let c: Ctx; let companyId: string;
  const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
  const snap = async (...codes: string[]) => Object.fromEntries(await Promise.all(codes.map(async (k) => [k, await bal(k)])));
  const approve = (id: string, who: string) => c.post(who, `/approvals/${id}/approve`, {});
  const post = async (lines: any[], memo: string) => c.db.runInTenant(companyId, undefined, async () => {
    const { LedgerService } = await import('../src/modules/finance/ledger.service');
    await c.app.get(LedgerService).post({ date: new Date().toISOString().slice(0, 10), memo, sourceType: 'test_dev', sourceId: memo, lines });
  });
  const makeEstate = async (code: string, plots: { n: string; size: number }[]) => {
    const e = (await c.db.system(`INSERT INTO estates (company_id, code, name) VALUES ($1,$2,$3) RETURNING id`, [companyId, code, `Estate ${code}`])).rows[0];
    for (const p of plots) await c.db.system(`INSERT INTO plots (company_id, estate_id, plot_number, size_sqm, price_kobo) VALUES ($1,$2,$3,$4,$5)`, [companyId, e.id, p.n, p.size, N(10_000_000)]);
    return e.id as string;
  };

  beforeAll(async () => { c = await boot(); companyId = await c.companyId(); });
  afterAll(async () => { await c.app.close(); });

  describe('Phase 1 costing (13.2)', () => {
    let estateId: string;
    it('spreads ₦168,000,000 over 40 plots of equal size: ₦4,200,000 each, 1210 to 1200', async () => {
      estateId = await makeEstate('ZPH1', Array.from({ length: 40 }, (_, i) => ({ n: `B${i + 1}`, size: 450 })));
      for (const [memo, amount] of [['Land', 120_000_000], ['Survey and documents', 18_000_000], ['Roads and drainage', 30_000_000]] as const) {
        await post([{ account_code: '1210', debit_kobo: N(amount), memo, estate_id: estateId }, { account_code: '1010', credit_kobo: N(amount) }], memo);
      }
      const dev = (await c.get(FIN1, '/accounting/inventory/development')).body;
      expect(dev.data.find((r: any) => r.estate_id === estateId)).toMatchObject({ balance_kobo: N(168_000_000), plots: 40, uncosted: 40 });
      expect((await c.post(STAFF, `/accounting/inventory/estates/${estateId}/allocate`, {})).status).toBe(403);
      const b = await snap('1200', '1210');
      const r = await c.post(FIN1, `/accounting/inventory/estates/${estateId}/allocate`, { method: 'equal' });
      expect(r.status).toBe(201); expect(r.body).toMatchObject({ total_kobo: N(168_000_000), plots: 40, per_plot_kobo: N(4_200_000) });
      const a = await snap('1200', '1210');
      expect(a['1200'] - b['1200']).toBe(N(168_000_000)); expect(a['1210'] - b['1210']).toBe(-N(168_000_000));
      const plots = (await c.get(FIN1, `/accounting/inventory/plots?estate_id=${estateId}`)).body;
      expect(plots.data.every((p: any) => p.cost_kobo === N(4_200_000))).toBe(true);
      expect(plots.by_estate[0]).toMatchObject({ plots: 40, costed: 40, held_cost_kobo: N(168_000_000) });
      expect(plots.control.ok).toBe(true);                                                             // the plot register agrees with account 1200
      expect((await c.post(FIN1, `/accounting/inventory/estates/${estateId}/allocate`, {})).status).toBe(409);      // nothing left to spread
    });

    it('a plot sold before its cost was known is costed when the estate cost is spread', async () => {
      const e2 = await makeEstate('ZPH2', [{ n: 'A1', size: 450 }, { n: 'A2', size: 450 }]);
      const plot = (await c.db.system(`SELECT id FROM plots WHERE estate_id = $1 AND plot_number = 'A1'`, [e2])).rows[0].id;
      const lead = (await c.post(ADMIN, '/leads', { name: 'Early Buyer', phone: '08076660001' })).body;
      expect((await c.post(ADMIN, `/leads/${lead.id}/convert`, { plot_id: plot, price_kobo: N(5_000_000) })).status).toBe(201);
      await post([{ account_code: '1210', debit_kobo: N(2_000_000), memo: 'Ph2 land', estate_id: e2 }, { account_code: '1010', credit_kobo: N(2_000_000) }], 'Ph2 land');
      const b = await snap('5010', '1200');
      expect((await c.post(FIN1, `/accounting/inventory/estates/${e2}/allocate`, { method: 'equal' })).status).toBe(201);
      const a = await snap('5010', '1200');
      expect(a['5010'] - b['5010']).toBe(N(1_000_000));          // the sold plot's share is expensed
      expect(a['1200'] - b['1200']).toBe(N(2_000_000) - N(1_000_000));
      expect((await c.get(FIN1, '/accounting/inventory/plots')).body.control.ok).toBe(true);
    });

    it('spreads by size when asked', async () => {
      const e3 = await makeEstate('ZPH3', [{ n: 'S1', size: 100 }, { n: 'S2', size: 200 }, { n: 'S3', size: 300 }]);
      await post([{ account_code: '1210', debit_kobo: N(600_000), memo: 'Ph3', estate_id: e3 }, { account_code: '1010', credit_kobo: N(600_000) }], 'Ph3');
      const r = await c.post(FIN1, `/accounting/inventory/estates/${e3}/allocate`, { method: 'size' });
      expect(r.body.shares.map((s: any) => s.cost_kobo)).toEqual([N(100_000), N(200_000), N(300_000)]);
    });

    it('takes a plot\'s cost directly for plots brought in with opening balances', async () => {
      const e4 = await makeEstate('ZPH4', [{ n: 'O1', size: 450 }]);
      const p = (await c.db.system(`SELECT id FROM plots WHERE estate_id = $1`, [e4])).rows[0].id;
      expect((await c.put(FIN1, `/accounting/inventory/plots/${p}/cost`, { cost_kobo: N(3_000_000) })).status).toBe(200);
      expect((await c.put(FIN1, `/accounting/inventory/plots/${p}/cost`, { cost_kobo: N(4_000_000) })).status).toBe(409);
    });
  });

  describe('Loans (14.1)', () => {
    let loan: any;
    it('builds a repayment schedule split into interest and principal, and posts each repayment', async () => {
      const b = await snap('1010', '2500');
      const r = await c.post(FIN1, '/accounting/loans', { lender: 'First Bank', principal_kobo: N(25_000_000), start_date: new Date().toISOString().slice(0, 10), annual_rate_pct: 18, months: 24, funding: 'bank', funded_to_code: '1010' });
      expect(r.status).toBe(201); loan = r.body; expect(loan.loan_no).toMatch(/^LN-/);
      const a = await snap('1010', '2500');
      expect(a['1010'] - b['1010']).toBe(N(25_000_000)); expect(a['2500'] - b['2500']).toBe(N(25_000_000));     // the loan came in
      expect(loan.schedule).toHaveLength(24);
      expect(loan.schedule[0].interest_kobo).toBe(N(375_000));                                                // 1.5% a month on ₦25,000,000
      expect(loan.schedule.reduce((s: number, i: any) => s + i.principal_kobo, 0)).toBe(N(25_000_000));          // principal repaid in full
      expect(loan.schedule[0].total_kobo).toBe(loan.monthly_payment_kobo);
      const before = await snap('2500', '8100', '1012');
      const rep = await c.post(FIN1, `/accounting/loans/${loan.id}/repay`, { paid_from_code: '1012' });
      expect(rep.status).toBe(201); expect(rep.body.approval_request_id).toBeTruthy();
      expect(await snap('2500', '8100', '1012')).toEqual(before);                                           // nothing is posted until a second person approves
      expect((await c.post(FIN1, `/accounting/loans/${loan.id}/repay`, { paid_from_code: '1012' })).status).toBe(409); // already waiting
      expect((await approve(rep.body.approval_request_id, FIN1)).status).toBe(403);                         // the maker cannot approve
      await approve(rep.body.approval_request_id, FIN2); await approve(rep.body.approval_request_id, EXEC);  // above ₦1,000,000: two approvers
      const after = await snap('2500', '8100', '1012');
      expect(before['2500'] - after['2500']).toBe(loan.schedule[0].principal_kobo);                          // the loan shrinks by the principal
      expect(after['8100'] - before['8100']).toBe(N(375_000));                                              // interest is a finance cost
      expect(before['1012'] - after['1012']).toBe(loan.monthly_payment_kobo);                                // the whole payment leaves the bank
      expect((await c.get(FIN1, `/accounting/loans/${loan.id}`)).body.paid_count).toBe(1);
      expect((await c.post(FIN1, `/accounting/loans/${loan.id}/repay`, { paid_from_code: '6200' })).status).toBe(422);
      expect((await c.post(STAFF, `/accounting/loans/${loan.id}/repay`, { paid_from_code: '1012' })).status).toBe(403);
    });
    it('lists everything the company owes: current and non-current, with where each comes from', async () => {
      const p = (await c.get(FIN1, '/accounting/liabilities')).body;
      expect(p.non_current.find((x: any) => x.code === '2500')).toMatchObject({ source: 'Loans', current: false });
      expect(p.total_kobo).toBe(p.total_current_kobo + p.total_non_current_kobo);
      const bs = (await c.get(FIN1, '/accounting/reports/balance-sheet')).body.current;
      expect(p.total_kobo).toBe(bs.total_liabilities);                                                     // agrees with the balance sheet
    });
  });

  describe('Payroll (16)', () => {
    it('posts the November example in the specified shape, then pays the net salaries', async () => {
      const ops = (await c.get(FIN1, '/accounting/bank-accounts')).body.data.find((b: any) => b.ledger_account_code === '1011') ?? (await c.get(FIN1, '/accounting/bank-accounts')).body.data[0];
      const month = prevMonth();
      const r = await c.post(FIN1, '/accounting/payroll-journals', { month, gross_kobo: N(6_000_000), paye_kobo: N(620_000), pension_kobo: N(480_000), employer_pension_kobo: N(600_000), bank_account_id: ops.id });
      expect(r.status).toBe(201); expect(r.body.net_kobo).toBe(N(4_900_000));
      const b = await snap('6010', '6020', '2060', '2120', '2130');
      await approve(r.body.approval_request_id, FIN2); await approve(r.body.approval_request_id, EXEC);
      const a = await snap('6010', '6020', '2060', '2120', '2130');
      expect(a['6010'] - b['6010']).toBe(N(6_000_000)); expect(a['6020'] - b['6020']).toBe(N(600_000));
      expect(a['2060'] - b['2060']).toBe(N(4_900_000)); expect(a['2120'] - b['2120']).toBe(N(620_000)); expect(a['2130'] - b['2130']).toBe(N(1_080_000));
      const j = (await c.get(FIN1, '/accounting/journals?source_type=payroll_journal')).body.data.find((x: any) => x.memo.includes(r.body.payroll_no));
      expect(j.lines.reduce((s: number, l: any) => s + l.debit_kobo, 0)).toBe(N(6_600_000));                  // total 6,600,000 both sides
      expect(j.lines.reduce((s: number, l: any) => s + l.credit_kobo, 0)).toBe(N(6_600_000));
      const pay = await snap('2060', '1011');
      expect((await c.post(FIN1, `/accounting/payroll-journals/${r.body.id}/pay`, { paid_from_code: '1011' })).status).toBe(201);
      const done = await snap('2060', '1011');
      expect(pay['2060'] - done['2060']).toBe(N(4_900_000)); expect(pay['1011'] - done['1011']).toBe(N(4_900_000));
    });
  });

  describe('Tax codes (17) and the assets overview (12.1)', () => {
    it('keeps the rates in a table, with a start date, and the books follow the current rate', async () => {
      const list = (await c.get(FIN1, '/accounting/tax-codes')).body.data;
      expect(list.map((t: any) => t.name).sort()).toEqual(['VAT Exempt', 'VAT Standard', 'VAT Zero-rated', 'WHT Standard']);
      expect(list.find((t: any) => t.name === 'VAT Standard')).toMatchObject({ rate_pct: 7.5, account_code: '2100' });
      expect((await c.post(STAFF, '/accounting/tax-codes', { name: 'VAT Standard', kind: 'vat', rate_pct: 10, account_code: '2100', start_date: '2027-01-01' })).status).toBe(403);
      expect((await c.post(FIN1, '/accounting/tax-codes', { name: 'VAT Standard', kind: 'vat', rate_pct: 10, account_code: '2100', start_date: '2019-01-01' })).status).toBe(409);        // not before the current rate began
      const day = new Date().toISOString().slice(0, 10);
      expect((await c.post(FIN1, '/accounting/tax-codes', { name: 'VAT Standard', kind: 'vat', rate_pct: 12.5, account_code: '2100', start_date: day })).status).toBe(201);
      expect((await c.get(FIN1, '/accounting/tax/settings')).body.vat_rate).toBe(12.5);
      const rows = (await c.get(FIN1, '/accounting/tax-codes')).body.data.filter((t: any) => t.name === 'VAT Standard');
      expect(rows).toHaveLength(2); expect(rows.find((t: any) => t.rate_pct === 7.5).end_date).not.toBeNull();       // the old rate ended
    });
    it('groups every asset account the way the balance sheet does, and the groups add up to total assets', async () => {
      const o = (await c.get(FIN1, '/accounting/assets-overview')).body;
      expect(o.groups.map((g: any) => g.key)).toEqual(['non_current', 'inventory', 'receivables', 'prepayments', 'cash']);
      const bs = (await c.get(FIN1, '/accounting/reports/balance-sheet')).body.current;
      expect(o.total_kobo).toBe(bs.total_assets);
      expect(o.groups.find((g: any) => g.key === 'inventory').total_kobo).toBe(bs.current.inventory + bs.current.development);
      expect(o.groups.find((g: any) => g.key === 'cash').total_kobo).toBe(bs.current.cash);
    });
  });
});
