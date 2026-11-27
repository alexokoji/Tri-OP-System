import { boot, Ctx } from './helpers';

describe('Admin: reset a password and delete a user', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const login = (email: string, password: string) => c.http.post('/auth/login').send({ email, password });

  it('resets a forgotten password, signs the person out and clears a lockout', async () => {
    const admin = 'admin@triconna.demo';
    const users = (await c.get(admin, '/admin/users')).body.data;
    const target = users.find((u: any) => u.email === 'hr@triconna.demo');
    const old = await login('hr@triconna.demo', 'TriOP-Demo-2026!'); expect(old.status).toBe(200);
    for (let i = 0; i < 5; i++) await login('hr@triconna.demo', 'wrong-password');
    expect((await login('hr@triconna.demo', 'TriOP-Demo-2026!')).status).toBe(403);

    const r = await c.post(admin, `/admin/users/${target.id}/reset-password`, {});
    expect(r.status).toBe(201);
    expect(r.body.temporary_password).toBeTruthy();
    expect((await c.http.post('/auth/refresh').send({ refresh_token: old.body.refresh_token })).status).toBe(401);
    expect((await login('hr@triconna.demo', 'TriOP-Demo-2026!')).status).toBe(401);
    expect((await login('hr@triconna.demo', r.body.temporary_password)).status).toBe(200);
    expect((await c.post(admin, `/admin/users/${target.id}/reset-password`, { password: 'short' })).status).toBe(400);
  });

  it('deletes a user with no history, disables one who has records, and refuses self-delete', async () => {
    const admin = 'admin@triconna.demo';
    const made = await c.post(admin, '/admin/users', { email: 'temp.person@triconna.demo', full_name: 'Temp Person', role_keys: ['staff'] });
    expect(made.status).toBe(201);
    const del = await c.delete(admin, `/admin/users/${made.body.id}`);
    expect(del.body).toMatchObject({ deleted: true });
    expect((await c.get(admin, '/admin/users')).body.data.some((u: any) => u.email === 'temp.person@triconna.demo')).toBe(false);

    const users = (await c.get(admin, '/admin/users')).body.data;
    const sales = users.find((u: any) => u.email === 'sales1@triconna.demo');
    const d2 = await c.delete(admin, `/admin/users/${sales.id}`);
    expect(d2.body).toMatchObject({ deleted: false, disabled: true });
    expect((await login('sales1@triconna.demo', 'TriOP-Demo-2026!')).status).toBeGreaterThanOrEqual(401);

    const me = users.find((u: any) => u.email === 'admin@triconna.demo');
    expect((await c.delete(admin, `/admin/users/${me.id}`)).status).toBe(409);
  });
});
