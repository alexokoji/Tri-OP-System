import { boot, Ctx } from './helpers';

/** Endpoints the web interface relies on: the staff directory, demo sign-in cards, estate edits and the plot list. */
describe('Web interface support', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('gives any signed-in person the staff directory with departments, roles and companies', async () => {
    const r = await c.get('staff@triconna.demo', '/directory');
    expect(r.status).toBe(200);
    const hr = r.body.users.find((u: any) => u.email === 'hr@triconna.demo');
    expect(hr).toMatchObject({ full_name: 'Hadiza HR Officer', department: 'HR', roles: ['hr_officer'] });
    expect(r.body.users[0]).not.toHaveProperty('password_hash');
    expect(r.body.departments.map((d: any) => d.name)).toContain('Sales');
    expect(r.body.roles.map((x: any) => x.key)).toContain('staff');
    expect(r.body.companies).toHaveLength(1);
  });

  it('refuses the directory without a session', async () => {
    expect((await c.http.get('/directory')).status).toBe(401);
  });

  it('lists demo accounts for the sign-in screen in demo mode', async () => {
    const r = await c.http.get('/public/demo-accounts');
    expect(r.status).toBe(200);
    expect(r.body.accounts.map((a: any) => a.email)).toContain('md@triconna.demo');
  });

  it('lets inventory editors rename an estate, and no one else', async () => {
    const est = (await c.get('property@triconna.demo', '/estates')).body.data[0];
    const ok = await c.patch('property@triconna.demo', `/estates/${est.id}`, { name: est.name + ' (renamed)', status: 'closed' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: est.name + ' (renamed)', status: 'closed' });
    expect((await c.patch('sales1@triconna.demo', `/estates/${est.id}`, { name: 'Nope' })).status).toBe(403);
    await c.patch('property@triconna.demo', `/estates/${est.id}`, { name: est.name, status: 'active' });
  });

  it('includes the block and current owner on each plot in the list', async () => {
    const plots = (await c.get('property@triconna.demo', '/plots?page_size=200')).body.data;
    expect(plots.every((p: any) => 'block' in p && 'client_name' in p)).toBe(true);
    const sold = plots.find((p: any) => p.sale_id);
    expect(sold.client_name).toEqual(expect.any(String));
  });
});
