import { boot, Ctx } from './helpers';

const FIN = 'finance1@triconna.demo', SALES = 'sales1@triconna.demo';

/** The estate inventory the accountant keeps in his sheet: plots, prices, what has been realised, what is owed to landlords. */
describe('Estate position', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const pos = async () => (await c.get(FIN, '/accounting/inventory/estates')).body;

  it('shows each estate with its plots and money, and the totals agree with the rows', async () => {
    const r = await pos();
    expect(r.data.length).toBeGreaterThan(0);
    for (const e of r.data) {
      expect(e.plots_sold + e.plots_remaining).toBe(e.total_plots);
      expect(e.check).toBe(true);
      expect(e.outright_kobo + e.instalment_kobo).toBeLessThanOrEqual(e.realised_kobo);
    }
    const sum = (k: string) => r.data.reduce((t: number, e: any) => t + e[k], 0);
    expect(r.totals.total_plots).toBe(sum('total_plots'));
    expect(r.totals.realised_kobo).toBe(sum('realised_kobo'));
    expect(r.totals.estates).toBe(r.data.length);
    expect((await c.get(SALES, '/accounting/inventory/estates')).status).toBe(403);
  });

  it('works out what is payable to the landlord once the base price is entered', async () => {
    const e = (await pos()).data.find((x: any) => x.plots_remaining > 0);
    expect(e.terms_missing).toBe(true);
    expect(e.payable_to_landlords_kobo).toBe(0);
    const put = await c.put(FIN, `/accounting/inventory/estates/${e.estate_id}/terms`, { base_price_kobo: 40_000_000, agent_fee_kobo: 5_000_000, landlord_name: 'Chief A. Landlord' });
    expect(put.status).toBe(200);
    const after = (await pos()).data.find((x: any) => x.estate_id === e.estate_id);
    expect(after).toMatchObject({ terms_missing: false, base_price_kobo: 40_000_000, agent_fee_kobo: 5_000_000, total_price_kobo: 45_000_000, landlord_name: 'Chief A. Landlord' });
    expect(after.payable_to_landlords_kobo).toBe(40_000_000 * after.plots_remaining);
    expect((await c.put(SALES, `/accounting/inventory/estates/${e.estate_id}/terms`, { base_price_kobo: 1 })).status).toBe(403);
  });

  it('needs an estate on every land remittance to account 2070', async () => {
    const bank = '1010';
    const body = (estate?: string) => ({ paid_from_code: bank, payee: 'Chief A. Landlord', method: 'transfer', lines: [{ account_code: '2070', description: 'Land remittance', amount_kobo: 10_000_000, estate_id: estate }] });
    const no = await c.post(FIN, '/accounting/bank/payments', body());
    expect(no.status).toBe(422);
    expect(JSON.stringify(no.body)).toContain('which estate');
    const e = (await pos()).data[0];
    const ok = await c.post(FIN, '/accounting/bank/payments', body(e.estate_id));
    expect(ok.status).toBe(201);
  });
});
