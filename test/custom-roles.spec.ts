import { boot, Ctx } from './helpers';

/** A company can create its own roles, give them permissions, hand them to people, rename them and remove them. */
describe('Custom roles', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const admin = 'admin@triconna.demo';
  const del = async (id: string) => c.http.delete(`/admin/roles/${id}`).set('authorization', `Bearer ${await c.as(admin)}`);

  it('creates a role, grants permissions, assigns it, and the holder gets exactly those permissions', async () => {
    const made = await c.post(admin, '/admin/roles', { key: 'site_visitor', name: 'Site visitor', description: 'Books inspections only', requires_mfa: false, permissions: [{ module: 'inventory', action: 'view', scope: 'company' }] });
    expect(made.status).toBe(201);
    expect(made.body.is_system).toBe(false);
    const grant = await c.put(admin, `/admin/roles/${made.body.id}/permissions`, { permissions: [{ module: 'inventory', action: 'view', scope: 'company' }, { module: 'crm', action: 'view', scope: 'own' }] });
    expect(grant.status).toBe(200);
    const user = await c.post(admin, '/admin/users', { email: 'visitor@triconna.demo', full_name: 'Vera Visitor', role_keys: ['site_visitor'], password: 'Visitor-Pass-2026!' });
    expect(user.status).toBe(201);
    const login = await c.http.post('/auth/login').send({ email: 'visitor@triconna.demo', password: 'Visitor-Pass-2026!' });
    expect(login.status).toBe(200);
    const auth = { authorization: `Bearer ${login.body.access_token}` };
    expect((await c.http.get('/estates').set(auth)).status).toBe(200);
    expect((await c.http.get('/hr/employees').set(auth)).status).toBe(403);
  });

  it('refuses a duplicate key, an invalid key, and unknown permissions', async () => {
    expect((await c.post(admin, '/admin/roles', { key: 'site_visitor', name: 'Again' })).status).toBeGreaterThanOrEqual(400);
    expect((await c.post(admin, '/admin/roles', { key: 'Bad Key', name: 'Bad' })).status).toBe(400);
    expect((await c.post(admin, '/admin/roles', { key: 'odd_role', name: 'Odd', permissions: [{ module: 'crm', action: 'fly', scope: 'company' }] })).status).toBe(400);
  });

  it('renames a custom role and refuses to rename a system role', async () => {
    const roles = (await c.get(admin, '/admin/roles')).body.data;
    const mine = roles.find((r: any) => r.key === 'site_visitor'); const staff = roles.find((r: any) => r.key === 'staff');
    const up = await c.patch(admin, `/admin/roles/${mine.id}`, { name: 'Site visit officer', description: 'Books and runs inspections', requires_mfa: true });
    expect(up.status).toBe(200);
    expect(up.body.name).toBe('Site visit officer');
    expect(up.body.requires_mfa).toBe(true);
    expect((await c.patch(admin, `/admin/roles/${staff.id}`, { name: 'Renamed' })).status).toBe(409);
    expect((await c.get('coo@triconna.demo', '/audit?action=role.updated')).body.data.length).toBe(1);
  });

  it('only people who may manage roles can create them', async () => {
    expect((await c.post('sales1@triconna.demo', '/admin/roles', { key: 'sneaky', name: 'Sneaky' })).status).toBe(403);
  });

  it('will not delete a role that still has holders, then deletes it once they are moved', async () => {
    const roles = (await c.get(admin, '/admin/roles')).body.data;
    const mine = roles.find((r: any) => r.key === 'site_visitor');
    expect(mine.users).toBe(1);
    expect((await del(mine.id)).status).toBe(409);
    const users = (await c.get(admin, '/admin/users')).body.data; const v = users.find((u: any) => u.email === 'visitor@triconna.demo');
    expect((await c.patch(admin, `/admin/users/${v.id}`, { role_keys: ['staff'] })).status).toBe(200);
    expect((await del(mine.id)).status).toBe(200);
  });
});
