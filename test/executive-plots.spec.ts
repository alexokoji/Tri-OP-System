import { boot, Ctx } from './helpers';

const MD = 'md@triconna.demo', COO = 'coo@triconna.demo', SALES1 = 'sales1@triconna.demo';

describe('MD and COO manage estates and plots', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('lets the MD and COO edit, add and delete plots, while sales staff still cannot', async () => {
    const estate = (await c.get(MD, '/estates')).body.data[0];
    for (const who of [MD, COO]) {
      const add = await c.post(who, `/estates/${estate.id}/plots/bulk`, { plots: [{ plot_number: `X${who.slice(0, 2)}1`, size_sqm: 500, price_kobo: 100_000_000 }, { plot_number: `X${who.slice(0, 2)}2`, size_sqm: 500, price_kobo: 100_000_000 }] });
      expect(add.status).toBe(201);
      const plots = (await c.get(who, `/estates/${estate.id}/grid`)).body.plots.filter((p: any) => p.plot_number.startsWith(`X${who.slice(0, 2)}`));
      expect(plots).toHaveLength(2);
      expect((await c.patch(who, `/plots/${plots[0].id}`, { price_kobo: 150_000_000 })).status).toBe(200);
      const gone = await c.post(who, `/estates/${estate.id}/plots/remove`, { plot_ids: plots.map((p: any) => p.id) });
      expect(gone.status).toBe(201); expect(gone.body.deleted).toBe(2);
    }
    const p = (await c.get(MD, `/estates/${estate.id}/grid`)).body.plots[0];
    expect((await c.patch(SALES1, `/plots/${p.id}`, { price_kobo: 1 })).status).toBe(403);
  });
});
