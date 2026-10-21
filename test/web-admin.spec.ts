import { boot, Ctx } from './helpers';

/** Endpoints the admin console, approvals inbox, profile and dashboards rely on. */
describe('Web interface: admin, approvals, profile', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('edits one band of an approval chain in place, for approval administrators only', async () => {
    const chains = (await c.get('admin@triconna.demo', '/approvals/chains')).body.data;
    const band = chains.find((x: any) => x.doc_type === 'expense_requisition' && x.max_amount_kobo);
    const steps = [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Head of department', role: 'head_of_department' }];
    const r = await c.patch('admin@triconna.demo', `/approvals/chains/${band.id}`, { max_amount_kobo: 150000000, steps });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: band.id, max_amount_kobo: 150000000, steps, active: true });
    const after = (await c.get('admin@triconna.demo', '/approvals/chains')).body.data.filter((x: any) => x.doc_type === 'expense_requisition');
    expect(after).toHaveLength(chains.filter((x: any) => x.doc_type === 'expense_requisition').length);
    expect((await c.patch('admin@triconna.demo', `/approvals/chains/${band.id}`, { steps: [{ name: 'Nobody' }] })).status).toBe(400);
    expect((await c.patch('sales1@triconna.demo', `/approvals/chains/${band.id}`, { active: false })).status).toBe(403);
    expect((await c.patch('admin@triconna.demo', '/approvals/chains/00000000-0000-0000-0000-000000000000', { active: false })).status).toBe(404);
  });

  it('lists the delegations a person gave or received', async () => {
    const dir = (await c.get('staff@triconna.demo', '/directory')).body.users;
    const fin2 = dir.find((u: any) => u.email === 'finance2@triconna.demo');
    const to = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), from = new Date().toISOString().slice(0, 10);
    expect((await c.post('finance1@triconna.demo', '/approvals/delegations', { delegate_id: fin2.id, from_date: from, to_date: to })).status).toBe(201);
    const mine = (await c.get('finance1@triconna.demo', '/approvals/delegations')).body.data;
    expect(mine).toEqual([expect.objectContaining({ delegate_id: fin2.id, delegate_name: fin2.full_name })]);
    expect((await c.get('finance2@triconna.demo', '/approvals/delegations')).body.data).toHaveLength(1);
    expect((await c.get('hr@triconna.demo', '/approvals/delegations')).body.data).toHaveLength(0);
  });

  it('renames a department and changes its head', async () => {
    const depts = (await c.get('admin@triconna.demo', '/admin/departments')).body.data;
    const d = depts.find((x: any) => x.name === 'Finance');
    const hr = (await c.get('admin@triconna.demo', '/admin/users')).body.data.find((u: any) => u.email === 'hr@triconna.demo');
    const r = await c.patch('admin@triconna.demo', `/admin/departments/${d.id}`, { name: 'Finance and Accounts', head_user_id: hr.id });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Finance and Accounts', head_user_id: hr.id });
    await c.patch('admin@triconna.demo', `/admin/departments/${d.id}`, { name: d.name, head_user_id: d.head_user_id });
    expect((await c.patch('staff@triconna.demo', `/admin/departments/${d.id}`, { name: 'Nope' })).status).toBe(403);
  });

  it('tells a person their two-factor status on the personal dashboard', async () => {
    const r = await c.get('finance1@triconna.demo', '/dashboards/me');
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ totp_enabled: false, mfa_required: true });
    expect((await c.get('staff@triconna.demo', '/dashboards/me')).body.user.mfa_required).toBe(false);
  });
});
