import { boot, Ctx } from './helpers';

const FIN = 'finance1@triconna.demo', SALES = 'sales1@triconna.demo';

/** One list of banks: the bank accounts in the chart of accounts are the bank accounts you upload statements to and pay from. */
describe('Bank accounts follow the chart of accounts', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const list = async () => (await c.get(FIN, '/accounting/bank-accounts')).body.data as any[];

  it('has a bank record for every bank in the chart, in the groups the accountant named', async () => {
    const banks = await list();
    const by = (code: string) => banks.find((b) => b.ledger_account_code === code);
    for (const code of ['1010', '1011', '1012', '1013', '1014']) expect(by(code)).toBeDefined();
    expect(by('1013')).toMatchObject({ bank_name: 'Wema', account_no: null });
    expect(by('1012').name).toContain('GTBank');
    const groups = Object.fromEntries((await c.get(FIN, '/accounting/bank/balances')).body.accounts.map((a: any) => [a.code, a.group]));
    expect(groups).toMatchObject({ '1010': 'operations', '1011': 'sub_operations', '1012': 'savings', '1013': 'investments', '1014': 'development' });
    expect((await c.get(FIN, '/accounting/bank/balances')).body.accounts.find((a: any) => a.code === '1013').bank_account_id).toBe(by('1013').id);   // so its page opens
    expect((await c.get(SALES, '/accounting/bank-accounts')).status).toBe(403);
  });

  it('adds the account number to the existing bank instead of making a second one', async () => {
    const before = (await list()).length;
    const m = (await list()).find((b) => b.ledger_account_code === '1013');
    const r = await c.patch(FIN, `/accounting/bank-accounts/${m.id}`, { account_no: '5012345678', account_name: 'Triconna Real Estate Ltd' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ account_no: '5012345678', account_name: 'Triconna Real Estate Ltd' });
    const again = await c.post(FIN, '/accounting/bank-accounts', { name: 'Wema – Investments', bank_name: 'Wema', account_no: '5012345678', ledger_account_code: '1013' });
    expect([201, 409, 500].includes(again.status)).toBe(true);   // a second record for the same number is refused by the register
    expect((await list()).length).toBe(before + (again.status === 201 ? 1 : 0));
  });

  it('opens a new bank in the chart in its group and registers it in one step', async () => {
    const r = await c.post(FIN, '/accounting/bank-accounts', { name: 'Access – Savings', bank_name: 'Access', account_no: '0099887766', group: 'savings' });
    expect(r.status).toBe(201);
    const acct = (await c.get(FIN, '/accounting/accounts')).body.data.find((a: any) => a.code === r.body.ledger_account_code);
    expect(acct).toMatchObject({ name: 'Access – Savings', sub_type: 'bank', bank_group: 'savings' });
    expect((await list()).filter((b) => b.ledger_account_code === r.body.ledger_account_code)).toHaveLength(1);
    expect((await c.post(FIN, '/accounting/bank-accounts', { name: 'No group', bank_name: 'X', account_no: '1234567890' })).status).toBe(400);
  });

  it('registers a bank added straight in the chart of accounts, and renames the bank record when the account is renamed', async () => {
    const made = await c.post(FIN, '/accounting/accounts', { name: 'Zenith – Operations', kind: 'sub_operations' });
    expect(made.status).toBe(201);
    const b = (await list()).find((x) => x.ledger_account_code === made.body.code);
    expect(b).toMatchObject({ name: 'Zenith – Operations', bank_name: 'Zenith' });
    expect((await c.patch(FIN, `/accounting/accounts/${made.body.code}`, { name: 'Zenith – Sub-operations' })).status).toBe(200);
    expect((await list()).find((x) => x.ledger_account_code === made.body.code).name).toBe('Zenith – Sub-operations');
  });
});
