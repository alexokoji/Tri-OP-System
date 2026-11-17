import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', ADMIN = 'admin@triconna.demo', OPS = 'opsdirector@triconna.demo', COO = 'coo@triconna.demo', SALES = 'sales1@triconna.demo';

describe('HR: users from any route, and staff removal by approval', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('lists logins that have no employee record, and drops them once a record is attached', async () => {
    const u = (await c.post(ADMIN, '/admin/users', { email: 'newcomer@triconna.demo', full_name: 'Nora Newcomer', role_keys: ['staff'], password: 'Newcomer-Pass-2026!' })).body;
    const list = (await c.get(HR, '/hr/unlinked-users')).body.data;
    expect(list.map((x: any) => x.email)).toContain('newcomer@triconna.demo');
    expect((await c.get(SALES, '/hr/unlinked-users')).status).toBe(403);
    const e = (await c.post(HR, '/hr/employees', { full_name: 'Nora Newcomer', start_date: '2026-11-01', job_title: 'Analyst', user_id: u.id, gender: 'Female' })).body;
    expect(e.user_id).toBe(u.id);
    expect((await c.get(HR, '/hr/unlinked-users')).body.data.map((x: any) => x.email)).not.toContain('newcomer@triconna.demo');
    // an existing record can be attached to a login later
    const lone = (await c.post(HR, '/hr/employees', { full_name: 'Lone Record', start_date: '2026-11-02' })).body;
    const u2 = (await c.post(ADMIN, '/admin/users', { email: 'lone@triconna.demo', full_name: 'Lone Record', role_keys: ['staff'], password: 'Lone-Pass-2026!' })).body;
    expect((await c.patch(HR, `/hr/employees/${lone.id}`, { user_id: u2.id })).body.user_id).toBe(u2.id);
    expect((await c.patch(HR, `/hr/employees/${e.id}`, { user_id: u2.id })).status).toBe(409);        // already linked to someone else
  });

  it('removes a staff member only after approval, keeps the record, and switches the login off', async () => {
    const e = (await c.post(HR, '/hr/employees', { full_name: 'Remo Leaver', start_date: '2026-01-05', personal_email: 'remo@mail.example' })).body;
    const u = (await c.post(ADMIN, '/admin/users', { email: 'remo@triconna.demo', full_name: 'Remo Leaver', role_keys: ['staff'], password: 'Remo-Pass-2026!' })).body;
    await c.patch(HR, `/hr/employees/${e.id}`, { user_id: u.id });
    expect((await c.post(SALES, `/hr/employees/${e.id}/removal`, { reason: 'No longer needed' })).status).toBe(403);
    expect((await c.post(HR, `/hr/employees/${e.id}/removal`, { reason: 'x' })).status).toBe(400);
    const r = await c.post(HR, `/hr/employees/${e.id}/removal`, { reason: 'Role made redundant' });
    expect(r.status).toBe(201);
    // nothing has changed yet
    let row = (await c.get(HR, '/hr/employees?q=Remo')).body.data.find((x: any) => x.id === e.id);
    expect(row.removed_at).toBeNull(); expect(row.removal_request_id).toBe(r.body.approval_request_id);
    expect((await c.post(HR, `/hr/employees/${e.id}/removal`, { reason: 'Role made redundant' })).status).toBe(409);       // already waiting
    expect((await c.post(HR, `/approvals/${r.body.approval_request_id}/approve`, {})).status).toBe(403);                    // not the requester, not the approver
    expect((await c.post(OPS, `/approvals/${r.body.approval_request_id}/approve`, {})).status).toBe(201);
    row = (await c.get(HR, '/hr/employees?q=Remo')).body.data.find((x: any) => x.id === e.id);
    expect(row.removed_at).toBeNull();                                                                                    // one more step
    expect((await c.post(COO, `/approvals/${r.body.approval_request_id}/approve`, {})).status).toBe(201);
    // archived: hidden from the directory, kept and readable, login off
    expect((await c.get(HR, '/hr/employees?q=Remo')).body.data.find((x: any) => x.id === e.id)).toBeUndefined();
    const arch = (await c.get(HR, '/hr/employees?removed=only')).body.data.find((x: any) => x.id === e.id);
    expect(arch).toMatchObject({ status: 'exited', removal_reason: 'Role made redundant' });
    expect((await c.get(HR, `/hr/employees/${e.id}`)).body.removed_at).toBeTruthy();
    const login = await c.http.post('/auth/login').send({ email: 'remo@triconna.demo', password: 'Remo-Pass-2026!' });
    expect(login.status).toBeGreaterThanOrEqual(400);
    expect((await c.post(HR, `/hr/employees/${e.id}/removal`, { reason: 'Again please' })).status).toBe(409);               // already removed
    expect((await c.get(COO, '/audit?action=employee.removed')).body.data.length).toBe(1);
  });

  it('leaves the person in place when the removal is rejected', async () => {
    const e = (await c.post(HR, '/hr/employees', { full_name: 'Stay Put', start_date: '2026-02-01' })).body;
    const r = (await c.post(HR, `/hr/employees/${e.id}/removal`, { reason: 'Mistaken request' })).body;
    expect((await c.post(OPS, `/approvals/${r.approval_request_id}/reject`, { comment: 'Not approved' })).status).toBe(201);
    const row = (await c.get(HR, '/hr/employees?q=Stay')).body.data.find((x: any) => x.id === e.id);
    expect(row.removed_at).toBeNull(); expect(row.removal_request_id).toBeNull();
    expect((await c.post(HR, `/hr/employees/${e.id}/removal`, { reason: 'Second attempt later' })).status).toBe(201);        // can be asked again
  });
});
