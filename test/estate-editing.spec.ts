import { boot, Ctx } from './helpers';

const PM = 'property@triconna.demo';

describe('Estates: prices, number of plots and documentation types can be changed after creation', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  async function newEstate(n = 4) {
    const code = 'ED' + Math.random().toString(36).slice(2, 6).toUpperCase();
    const e = (await c.post(PM, '/estates', { code, name: `Edit Test ${code}`, location: 'Abuja' })).body;
    const plots = Array.from({ length: n }, (_, i) => ({ plot_number: `A${i + 1}`, size_sqm: i % 2 ? 600 : 450, price_kobo: i % 2 ? 6_000_000_00 : 4_500_000_00, property_type: 'land' }));
    expect((await c.post(PM, `/estates/${e.id}/plots/bulk`, { plots })).status).toBe(201);
    return e;
  }
  const plotsOf = async (id: string) => (await c.db.system(`SELECT id, plot_number, size_sqm, price_kobo, status FROM plots WHERE estate_id = $1 ORDER BY plot_number`, [id])).rows as any[];

  it('edits the price of each size, adds a size, and unsold plots follow while sold plots keep their price', async () => {
    const e = await newEstate(4);
    const before = await plotsOf(e.id);
    // one plot of size 450 is sold: it must keep its price
    const sold = before.find((p) => Number(p.size_sqm) === 450)!;
    await c.db.system(`UPDATE plots SET status = 'allocated' WHERE id = $1`, [sold.id]);
    const r = await c.put(PM, `/estates/${e.id}/prices`, { prices: [{ size_sqm: 450, price_kobo: 5_000_000_00 }, { size_sqm: 600, price_kobo: 7_000_000_00 }, { size_sqm: 900, price_kobo: 9_000_000_00 }] });
    expect(r.status).toBe(200);
    expect(r.body.changed).toBe(3);
    const after = await plotsOf(e.id);
    expect(after.find((p) => p.id === sold.id)!.price_kobo).toBe(sold.price_kobo);
    for (const p of after.filter((x) => x.id !== sold.id)) expect(Number(p.price_kobo)).toBe(Number(p.size_sqm) === 450 ? 5_000_000_00 : 7_000_000_00);
    const list = (await c.get(PM, `/estates/${e.id}/plans`)).body.prices as any[];
    expect(list.map((x) => x.size_sqm)).toEqual([450, 600, 900]);
    const audit = (await c.db.system(`SELECT meta FROM audit_log WHERE action = 'estate.prices_edited' AND entity_id = $1`, [e.id])).rows;
    expect(audit).toHaveLength(1);
    expect((await c.put(PM, `/estates/${e.id}/prices`, { prices: [{ size_sqm: 450, price_kobo: 1 }, { size_sqm: 450, price_kobo: 2 }] })).status).toBe(400);
    expect((await c.put('staff@triconna.demo', `/estates/${e.id}/prices`, { prices: [{ size_sqm: 450, price_kobo: 1 }] })).status).toBe(403);
  });

  it('removes several plots at once and keeps any that were used', async () => {
    const e = await newEstate(5);
    const ps = await plotsOf(e.id);
    await c.db.system(`UPDATE plots SET status = 'reserved' WHERE id = $1`, [ps[0].id]);
    await c.db.system(`INSERT INTO plot_status_history (company_id, plot_id, from_status, to_status, reason) SELECT company_id, id, 'available', 'reserved', 'test' FROM plots WHERE id = $1`, [ps[0].id]);
    const r = await c.post(PM, `/estates/${e.id}/plots/remove`, { plot_ids: ps.slice(0, 3).map((p) => p.id) });
    expect(r.status).toBe(201);
    expect(r.body.deleted).toBe(2);
    expect(r.body.kept).toHaveLength(1);
    expect(r.body.kept[0].plot_number).toBe(ps[0].plot_number);
    expect(await plotsOf(e.id)).toHaveLength(3);
    // more can be added afterwards
    expect((await c.post(PM, `/estates/${e.id}/plots/bulk`, { plots: [{ plot_number: 'A9', size_sqm: 450, price_kobo: 1, property_type: 'land' }] })).status).toBe(201);
    expect((await c.post('staff@triconna.demo', `/estates/${e.id}/plots/remove`, { plot_ids: [ps[4].id] })).status).toBe(403);
  });

  it('keeps the list of documentation types per company: defaults first, then the company\'s own', async () => {
    const d = (await c.get(PM, '/title-types')).body.data as string[];
    expect(d).toEqual(expect.arrayContaining(['C of O', "Governor's Consent", 'Deed of Assignment']));
    const r = await c.put(PM, '/title-types', { types: [...d, 'Registered Survey', '  registered   survey ', 'Excision'] });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual([...d, 'Registered Survey', 'Excision']);
    expect((await c.get(PM, '/title-types')).body.data).toContain('Excision');
    expect((await c.put(PM, '/title-types', { types: [] })).status).toBe(400);
    // an estate can be set to the new type
    const e = await newEstate(1);
    expect((await c.patch(PM, `/estates/${e.id}`, { title_type: 'Excision' })).body.title_type).toBe('Excision');
    expect((await c.put('staff@triconna.demo', '/title-types', { types: ['X'] })).status).toBe(403);
  });
});
