import { seedDemoExtras } from '../src/seed/extras.seed';
import { boot, Ctx } from './helpers';

/** Start-up seeding of every area's demo content: it must create it, and be safe to repeat or to run twice at once. */
describe('Demo content for the added areas', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  const count = async (table: string) => (await c.db.system(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  const TABLES = ['estate_plans', 'site_inspections', 'vendors', 'bank_accounts', 'fixed_assets', 'exit_slips', 'facility_requests', 'scheduled_reports', 'document_templates', 'appraisal_cycles', 'lnd_reading_assignments', 'whatsapp_templates', 'linked_documents'];

  it('creates content for every area, and running it twice at once adds nothing twice', async () => {
    await Promise.all([seedDemoExtras(c.app), seedDemoExtras(c.app)]);
    const first: Record<string, number> = {};
    for (const t of TABLES) { first[t] = await count(t); expect(first[t]).toBeGreaterThan(0); }
    await seedDemoExtras(c.app);
    for (const t of TABLES) expect(await count(t)).toBe(first[t]);
  });

  it('leaves the people and screens working afterwards', async () => {
    expect((await c.get('hr@triconna.demo', '/hr/exit-slips')).status).toBe(200);
    expect((await c.get('finance1@triconna.demo', '/accounting/vendors')).status).toBe(200);
    expect((await c.get('hr@triconna.demo', '/performance/appraisal-cycles')).status).toBe(200);
  });
});
