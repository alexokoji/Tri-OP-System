import { boot, Ctx, freshPlot } from './helpers';

/**
 * Specification section 10.3, Plot B12: price ₦10,000,000, plot cost ₦4,200,000, realtor commission 10%, a 30% deposit, then the plot is allocated,
 * then a later instalment of ₦700,000. Each entry the specification shows must be what the ledger holds.
 */
const N = (n: number) => n * 100;
const ADMIN = 'admin@triconna.demo', FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', STAFF = 'staff@triconna.demo';

describe('Receivables: deposits, allocation, receipts, statement and aging', () => {
  let c: Ctx; let sale: any; let plot: any; let client: any; let estate: any;
  const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
  const snap = async (...codes: string[]) => Object.fromEntries(await Promise.all(codes.map(async (k) => [k, await bal(k)])));
  const CODES = ['1010', '1100', '1200', '2030', '2040', '4010', '5010', '6030'];
  const diff = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(a).map((k) => [k, b[k] - a[k]]));
  let base: Record<string, number>;

  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('recognises a sale at the contract by default, as the company always has', async () => {
    const s = (await c.get(FIN1, '/accounting/receivables/settings')).body;
    expect(s).toMatchObject({ sale_recognition: 'contract' });
    expect(s.options.map((o: any) => o.value)).toEqual(['contract', 'allocation', 'full_payment']);
    expect((await c.put(STAFF, '/accounting/receivables/settings', { sale_recognition: 'allocation' })).status).toBe(403);
    expect((await c.put(FIN1, '/accounting/receivables/settings', { sale_recognition: 'nonsense' })).status).toBe(400);
  });

  it('holds a booked sale back until allocation when the company recognises at allocation', async () => {
    expect((await c.put(FIN1, '/accounting/receivables/settings', { sale_recognition: 'allocation' })).body.sale_recognition).toBe('allocation');
    plot = await freshPlot(c, 21);
    await c.db.system(`UPDATE plots SET cost_kobo = $2 WHERE id = $1`, [plot.id, N(4_200_000)]);
    estate = (await c.db.system(`SELECT e.id, e.name FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1`, [plot.id])).rows[0];
    const lead = (await c.post(ADMIN, '/leads', { name: 'Sample Client', phone: '08071230000' })).body;
    base = await snap(...CODES);
    const conv = await c.post(ADMIN, `/leads/${lead.id}/convert`, { plot_id: plot.id, price_kobo: N(10_000_000), deposit_kobo: N(3_000_000) });
    expect(conv.status).toBe(201); sale = conv.body.sale; client = conv.body.client ?? { id: sale.client_id };
    expect((await c.patch(FIN1, `/accounting/receivables/contracts/${sale.id}/terms`, { commission_pct: 10 })).body).toMatchObject({ commission_pct: 10, commission_accrued_kobo: 0 });
    const now = diff(base, await snap(...CODES));
    expect(now['1100']).toBe(0); expect(now['4010']).toBe(0);                                 // nothing recognised yet
    const row = (await c.get(FIN1, '/accounting/receivables/contracts?recognised=no')).body.data.find((x: any) => x.id === sale.id);
    expect(row).toMatchObject({ recognised_at: null, receivable_kobo: 0, deposits_held_kobo: 0 });
  });

  it('holds the deposit as a customer deposit (2030): bank in, 2030 up, receipt numbered', async () => {
    const off = await c.post(FIN1, '/finance/offline-payments', { sale_id: sale.id, amount_kobo: N(3_000_000), channel: 'bank_lodgement', paid_on: new Date().toISOString().slice(0, 10), bank_code: '1010', bank_reference: 'MP-20261101-001' });
    expect(off.status).toBe(201);
    expect((await c.post(FIN2, `/approvals/${off.body.approval_request_id}/approve`, {})).status).toBe(201);
    const d = diff(base, await snap(...CODES));
    expect(d['1010']).toBe(N(3_000_000)); expect(d['2030']).toBe(N(3_000_000)); expect(d['1100']).toBe(0); expect(d['4010']).toBe(0);
    const rec = (await c.get(FIN1, '/accounting/receivables/receipts')).body.data.find((r: any) => r.sale_id === sale.id);
    expect(rec).toMatchObject({ status: 'confirmed', held_as_deposit: true, bank_code: '1010', bank_reference: 'MP-20261101-001', amount_kobo: N(3_000_000) });
    expect(rec.receipt_ref).toMatch(/^RCT-/);
    expect((await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => x.id === sale.id).deposits_held_kobo).toBe(N(3_000_000));
  });

  it('on allocation: deposits become sales, the rest a receivable, the plot cost and commission are posted', async () => {
    expect((await c.post(STAFF, `/accounting/receivables/contracts/${sale.id}/allocate`, {})).status).toBe(403);
    const r = await c.post(FIN1, `/accounting/receivables/contracts/${sale.id}/allocate`, {});
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ price_kobo: N(10_000_000), deposits_applied_kobo: N(3_000_000), receivable_kobo: N(7_000_000), cost_kobo: N(4_200_000), commission_kobo: N(1_000_000) });
    const d = diff(base, await snap(...CODES));
    expect(d['2030']).toBe(0);                                  // the deposit left 2030
    expect(d['1100']).toBe(N(7_000_000)); expect(d['4010']).toBe(N(10_000_000));
    expect(d['5010']).toBe(N(4_200_000)); expect(d['1200']).toBe(-N(4_200_000));
    expect(d['6030']).toBe(N(1_000_000)); expect(d['2040']).toBe(N(1_000_000));
    const sales = (await c.get(FIN1, '/accounting/accounts/4010/ledger')).body.lines.find((l: any) => l.credit_kobo === N(10_000_000));
    expect(sales.estate).toBe(estate.name);                      // the income carries the estate
    expect((await c.post(FIN1, `/accounting/receivables/contracts/${sale.id}/allocate`, {})).status).toBe(409);       // only once
  });

  it('a later instalment reduces the receivable; the commission Tri-Pay approves is not expensed twice', async () => {
    const ev = `rv-${Date.now()}`;
    expect((await c.webhook('payment.confirmed', { payment_id: `${ev}-1`, sale_ref: sale.sale_no, amount_kobo: N(700_000), paid_on: new Date().toISOString().slice(0, 10), receipt_ref: 'RCT-TP-1' })).status).toBe(200);
    let d = diff(base, await snap(...CODES));
    expect(d['1010']).toBe(N(3_700_000)); expect(d['1100']).toBe(N(6_300_000)); expect(d['2030']).toBe(0);
    const before = await snap('6030', '2040');
    expect((await c.webhook('commission.approved', { commission_id: `${ev}-c`, sale_ref: sale.sale_no, realtor_ref: 'R-1', amount_kobo: N(1_000_000), approved_by: 'Ops Director' })).status).toBe(200);
    const after = await snap('6030', '2040');
    expect(after['6030'] - before['6030']).toBe(0); expect(after['2040'] - before['2040']).toBe(0);        // already accrued at allocation
    d = diff(base, await snap(...CODES));
    expect(d['6030']).toBe(N(1_000_000));
  });

  it('shows the statement of account: price, receipts, running balance', async () => {
    const st = (await c.get(FIN1, `/accounting/receivables/statement?sale_id=${sale.id}&from=2020-01-01`)).body;
    expect(st.client.id).toBe(sale.client_id);
    expect(st.lines.map((l: any) => [l.charge, l.payment])).toEqual([[N(10_000_000), 0], [0, N(3_000_000)], [0, N(700_000)]]);
    expect(st.lines.map((l: any) => l.balance_kobo)).toEqual([N(10_000_000), N(7_000_000), N(6_300_000)]);
    expect(st.totals).toMatchObject({ charges_kobo: N(10_000_000), payments_kobo: N(3_700_000), balance_kobo: N(6_300_000) });
    expect(st.lines[1].ref).toMatch(/^RCT-/);
    const later = (await c.get(FIN1, `/accounting/receivables/statement?sale_id=${sale.id}&from=${new Date().toISOString().slice(0, 10)}`)).body;
    expect(later.brought_forward_kobo).toBeGreaterThanOrEqual(0);
  });

  it('ages what the client owes, and the aging agrees with account 1100', async () => {
    const a = (await c.get(FIN1, '/accounting/receivables/aging')).body;
    const row = a.rows.find((r: any) => r.client_id === sale.client_id);
    expect(row.total_kobo).toBe(N(6_300_000));
    expect(row.current + row.d30 + row.d60 + row.d90 + row.over90).toBe(row.total_kobo);
    expect(a.totals.total_kobo).toBe(a.rows.reduce((s: number, r: any) => s + r.total_kobo, 0));
    expect(a.ledger_account).toBe('1100');
    // a date before the sale existed: the client is not in the aging
    expect((await c.get(FIN1, '/accounting/receivables/aging?as_at=2020-01-01')).body.rows.find((r: any) => r.client_id === sale.client_id)).toBeUndefined();
  });

  it('recognises at full payment when the company chooses that', async () => {
    expect((await c.put(FIN1, '/accounting/receivables/settings', { sale_recognition: 'full_payment' })).status).toBe(200);
    const p2 = await freshPlot(c, 22);
    const lead = (await c.post(ADMIN, '/leads', { name: 'Full Pay Client', phone: '08071230001' })).body;
    const conv = (await c.post(ADMIN, `/leads/${lead.id}/convert`, { plot_id: p2.id, price_kobo: N(2_000_000) })).body;
    const b = await snap('2030', '1100', '4010');
    const pay = async (amount: number, id: string) => c.webhook('payment.confirmed', { payment_id: id, sale_ref: conv.sale.sale_no, amount_kobo: amount, paid_on: new Date().toISOString().slice(0, 10), receipt_ref: id });
    await pay(N(500_000), `fp-${Date.now()}-1`);
    let d = diff(b, await snap('2030', '1100', '4010'));
    expect(d['2030']).toBe(N(500_000)); expect(d['4010']).toBe(0);
    await pay(N(1_500_000), `fp-${Date.now()}-2`);
    d = diff(b, await snap('2030', '1100', '4010'));
    expect(d['2030']).toBe(0); expect(d['1100']).toBe(0); expect(d['4010']).toBe(N(2_000_000));         // the deposits became the whole sale
    expect((await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => x.id === conv.sale.id).recognised_at).toBeTruthy();
  });

  it('a revoked sale that was never recognised refunds from the deposit account', async () => {
    expect((await c.put(FIN1, '/accounting/receivables/settings', { sale_recognition: 'allocation' })).status).toBe(200);
    const p3 = await freshPlot(c, 23);
    const lead = (await c.post(ADMIN, '/leads', { name: 'Revoked Client', phone: '08071230002' })).body;
    const conv = (await c.post(ADMIN, `/leads/${lead.id}/convert`, { plot_id: p3.id, price_kobo: N(1_000_000) })).body;
    await c.webhook('payment.confirmed', { payment_id: `rv-${Date.now()}`, sale_ref: conv.sale.sale_no, amount_kobo: N(400_000), paid_on: new Date().toISOString().slice(0, 10), receipt_ref: 'RCT-RV' });
    const held = (await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => x.id === conv.sale.id);
    expect(held).toMatchObject({ deposits_held_kobo: N(400_000), recognised_at: null });
    const before = await snap('2030', '4010', '1100', '1010');
    const r = await c.post('sales.manager@triconna.demo', `/sales/${conv.sale.id}/requests`, { type: 'revocation', reason: 'Client withdrew', refund_kobo: N(300_000) });
    expect(r.status).toBe(201);
    expect((await c.post('opsdirector@triconna.demo', `/approvals/${r.body.approval_id}/approve`, {})).status).toBe(201);
    const d = diff(before, await snap('2030', '4010', '1100', '1010'));
    expect(d['2030']).toBe(-N(400_000));                // the whole deposit leaves 2030
    expect(d['1010']).toBe(-N(300_000));                // the refund goes back to the bank
    expect(d['4010']).toBe(N(100_000)); expect(d['1100']).toBe(0);      // what is kept becomes income; there is no receivable to write off
    expect((await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => x.id === conv.sale.id)).toMatchObject({ status: 'revoked', deposits_held_kobo: 0 });
  });
});
