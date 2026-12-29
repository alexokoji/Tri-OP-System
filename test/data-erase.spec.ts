import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', FIN = 'finance1@triconna.demo';
const PASSWORD = 'TriOP-Demo-2026!';

describe('Erasing all data from the Admin Console', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const count = async (t: string) => Number((await c.db.system(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);

  it('shows what would go and what stays, and only to the main administrator', async () => {
    const r = await c.get(ADMIN, '/admin/erase/preview');
    expect(r.status).toBe(200);
    expect(r.body.phrase).toBe('ERASE ALL DATA');
    expect(r.body.users).toBeGreaterThan(5); expect(r.body.records).toBeGreaterThan(100); expect(r.body.stays.length).toBeGreaterThan(3);
    expect([401, 403]).toContain((await c.get(FIN, '/admin/erase/preview')).status);
  });

  it('refuses without the phrase, with a wrong password, or from anyone else', async () => {
    expect((await c.post(ADMIN, '/admin/erase', { password: PASSWORD, confirm: 'erase' })).status).toBe(400);
    expect((await c.post(ADMIN, '/admin/erase', { password: 'nope', confirm: 'ERASE ALL DATA' })).status).toBe(401);
    expect([401, 403]).toContain((await c.post(FIN, '/admin/erase', { password: PASSWORD, confirm: 'ERASE ALL DATA' })).status);
    expect(await count('leads')).toBeGreaterThan(0);
  });

  it('erases everything except the main administrator and the set-up, leaves them signed in, and the system works again', async () => {
    const rolesBefore = await count('roles'), accountsBefore = await count('accounts'), stagesBefore = await count('pipeline_stages'), permsBefore = await count('role_permissions');
    const settingsBefore = (await c.db.system(`SELECT settings FROM companies`)).rows[0].settings;
    const r = await c.post(ADMIN, '/admin/erase', { password: PASSWORD, confirm: 'ERASE ALL DATA' });
    expect(r.status).toBe(201);
    expect(r.body.erased).toBe(true);
    for (const t of ['leads', 'clients', 'sales', 'estates', 'plots', 'journals', 'journal_lines', 'tasks', 'employees', 'realtors', 'notifications', 'outbound_messages', 'client_payments', 'projects']) expect([t, await count(t)]).toEqual([t, 0]);
    expect(await count('users')).toBe(1);
    expect((await c.db.system(`SELECT email, is_root_admin FROM users`)).rows[0]).toEqual({ email: ADMIN, is_root_admin: true });
    expect(await count('user_roles')).toBe(1);
    expect(await count('roles')).toBe(rolesBefore); expect(await count('accounts')).toBe(accountsBefore); expect(await count('pipeline_stages')).toBe(stagesBefore); expect(await count('role_permissions')).toBe(permsBefore);
    expect((await c.db.system(`SELECT settings FROM companies`)).rows[0].settings).toEqual(settingsBefore);
    expect((await c.db.system(`SELECT action FROM audit_log`)).rows.map((x: any) => x.action)).toEqual(['system.data_erased']);

    // still signed in, and the system can be used straight away
    expect((await c.get(ADMIN, '/leads')).status).toBe(200);
    const lead = await c.post(ADMIN, '/leads', { name: 'First Lead', phone: '08011112222' });
    expect(lead.status).toBe(201);
    expect((await c.post(ADMIN, '/marketing/campaigns', { name: 'First campaign' })).status).toBe(201);
    expect((await c.get(ADMIN, '/admin/erase/preview')).body.users).toBe(0);
    // the other people can no longer sign in
    expect((await c.http.post('/auth/login').send({ email: FIN, password: PASSWORD })).status).toBe(401);
  });
});
