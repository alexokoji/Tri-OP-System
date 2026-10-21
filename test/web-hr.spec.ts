import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', STAFF = 'staff@triconna.demo';

/** Endpoints and list fields the HR screens rely on. */
describe('Web interface: HR', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('lists employees with contact details, annual leave and checklist progress', async () => {
    const rows = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
    const staff = rows.find((e: any) => e.full_name === 'Sola Staff Member');
    expect(staff).toMatchObject({ phone: expect.any(String), annual_entitlement: 20 });
    expect(Number(staff.annual_used)).toBe(0);
    expect(staff.checklist.onboarding_total).toBeGreaterThan(0);
  });

  it('gives the org chart with each person\'s login', async () => {
    const chart = (await c.get(STAFF, '/hr/org-chart')).body;
    expect(chart.roots[0]).toHaveProperty('user_id');
  });

  it('lists the whole document vault for HR only', async () => {
    const docs = (await c.get(HR, '/hr/documents')).body.data;
    expect(docs.map((d: any) => d.title)).toContain('ICAN certificate');
    expect(docs[0]).toHaveProperty('full_name');
    expect((await c.get(STAFF, '/hr/documents')).status).toBe(403);
  });

  it('includes the login on leave requests', async () => {
    const rows = (await c.get(HR, '/hr/leave/requests')).body.data;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toHaveProperty('user_id');
    expect(rows[0]).toHaveProperty('leave_type_key');
  });

  it('counts acknowledgements on announcements and names who acknowledged', async () => {
    const a = (await c.get(STAFF, '/hr/announcements')).body.data[0];
    expect(a.ack_count).toBeGreaterThanOrEqual(1);
    expect(a.audience).toBeGreaterThan(1);
    const r = (await c.get(HR, `/hr/announcements/${a.id}/receipts`)).body;
    expect(r.acknowledged_by.map((x: any) => x.name)).toContain('Chidi Chief Operating Officer');
  });

  it('starts an offboarding checklist without recording an exit, once', async () => {
    const e = (await c.post(HR, '/hr/employees', { full_name: 'Offboard Test', start_date: '2025-01-06' })).body;
    const r = await c.post(HR, `/hr/employees/${e.id}/offboarding`, {});
    expect(r.status).toBe(201);
    expect(r.body.offboarding.total).toBeGreaterThan(0);
    expect((await c.post(HR, `/hr/employees/${e.id}/offboarding`, {})).status).toBe(409);
    expect((await c.post(STAFF, `/hr/employees/${e.id}/offboarding`, {})).status).toBe(403);
  });
});
