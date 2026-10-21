import { seedFinanceDemo } from '../src/seed/finance.seed';
import { boot, Ctx } from './helpers';

describe('Finance demo content', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('fills invoices, budgets, follow-ups and a quote, once', async () => {
    const run = async () => c.db.runInTenant(await c.companyId(), undefined, () => seedFinanceDemo((t: any) => c.app.get(t)));
    expect((await run()).seeded).toBe(true);
    expect((await run()).seeded).toBe(false);
    const inv = (await c.get('finance1@triconna.demo', '/invoices')).body.data;
    expect(new Set(inv.map((i: any) => i.status))).toEqual(new Set(['draft', 'issued', 'part_paid', 'paid', 'void']));
    expect(inv.some((i: any) => i.overdue)).toBe(true);
    const b = (await c.get('finance1@triconna.demo', '/finance/budgets')).body;
    expect(b.data.some((x: any) => x.flag === 'over')).toBe(true);
    expect(b.data.some((x: any) => x.actual_kobo > 0)).toBe(true);
    expect((await c.get('finance1@triconna.demo', '/finance/budgets/changes')).body.data.some((x: any) => x.status === 'pending')).toBe(true);
    const col = (await c.get('finance1@triconna.demo', '/finance/collections')).body;
    expect(col.data.some((i: any) => i.last_followup)).toBe(true);
    const req = (await c.get('finance1@triconna.demo', '/requisitions')).body.data.find((r: any) => r.attachments.length);
    expect(req.attachments[0].name).toBe('billboard-quote.pdf');
    expect((await c.get('finance1@triconna.demo', '/trial-balance')).status).toBe(404);
    expect((await c.get('finance1@triconna.demo', '/accounting/trial-balance')).body.balanced).toBe(true);
  });
});
