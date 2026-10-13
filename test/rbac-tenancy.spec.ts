import { boot, Ctx } from './helpers';

describe('RBAC, data scopes and multi-company isolation', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('scopes leads: executive sees own, manager sees team, staff has no CRM access', async () => {
    const own = await c.get('sales1@triconna.demo', '/leads?page_size=200');
    const names = new Set(own.body.data.map((l: any) => l.assignee_name));
    expect(own.body.data.length).toBeGreaterThan(0);
    expect([...names]).toEqual(['Sade Sales Executive']);
    const team = await c.get('sales.manager@triconna.demo', '/leads?page_size=200');
    expect(new Set(team.body.data.map((l: any) => l.assignee_name)).size).toBeGreaterThanOrEqual(2);
    expect(team.body.data.length).toBeGreaterThan(own.body.data.length);
    expect((await c.get('staff@triconna.demo', '/leads')).status).toBe(403);
  });

  it("does not let an executive open another executive's lead", async () => {
    const other = await c.get('sales.manager@triconna.demo', '/leads?assigned_to=' + (await c.get('sales2@triconna.demo', '/me')).body.id);
    const id = other.body.data[0].id;
    expect((await c.get('sales1@triconna.demo', `/leads/${id}`)).status).toBe(404);
    expect((await c.get('sales.manager@triconna.demo', `/leads/${id}`)).status).toBe(200);
  });

  it('keeps Super Admin out of business approvals', async () => {
    const inbox = await c.get('admin@triconna.demo', '/approvals/inbox');
    expect(inbox.status).toBe(200);
    expect(inbox.body.data).toEqual([]);   // holds no approver role, so nothing is waiting for it
    const req = (await c.get('finance2@triconna.demo', '/approvals/inbox')).body.data[0];
    expect((await c.post('admin@triconna.demo', `/approvals/${req.id}/approve`, {})).status).toBe(403);
  });

  it('applies permission changes immediately, and audits them', async () => {
    const roles = (await c.get('admin@triconna.demo', '/admin/roles')).body.data;
    const staff = roles.find((r: any) => r.key === 'staff');
    expect((await c.get('staff@triconna.demo', '/clients')).status).toBe(403);
    const upd = await c.put('admin@triconna.demo', `/admin/roles/${staff.id}/permissions`, {
      permissions: [...staff.permissions, { module: 'crm', action: 'view', scope: 'own' }],
    });
    expect(upd.status).toBe(200);
    expect((await c.get('staff@triconna.demo', '/clients')).status).toBe(200);
    const log = await c.get('coo@triconna.demo', '/audit?action=role.permissions_changed');
    expect(log.body.data.length).toBe(1);
    expect(log.body.data[0].before).toBeDefined();
  });

  it('rejects unknown permissions and protects system roles', async () => {
    const roles = (await c.get('admin@triconna.demo', '/admin/roles')).body.data;
    const staff = roles.find((r: any) => r.key === 'staff');
    expect((await c.put('admin@triconna.demo', `/admin/roles/${staff.id}/permissions`, { permissions: [{ module: 'crm', action: 'fly', scope: 'company' }] })).status).toBe(400);
    const del = await c.http.delete(`/admin/roles/${staff.id}`).set('authorization', `Bearer ${await c.as('admin@triconna.demo')}`);
    expect(del.status).toBe(409);
  });

  it('isolates companies: a second company sees none of the first', async () => {
    const created = await c.post('admin@triconna.demo', '/admin/companies', { code: 'TRG', name: 'Triconna Group Test Co' });
    expect(created.status).toBe(201);
    const sw = await c.post('admin@triconna.demo', '/auth/switch-company', { company_id: created.body.id });
    expect(sw.status).toBe(200);
    const tok = sw.body.access_token;
    const estates = await c.http.get('/estates').set('authorization', `Bearer ${tok}`);
    // Super Admin has no inventory.view in the new company only if roles differ; it has full module access via provisioning:
    expect(estates.status).toBe(200);
    expect(estates.body.data).toEqual([]);
    const leads = await c.http.get('/leads').set('authorization', `Bearer ${tok}`);
    expect(leads.body.data).toEqual([]);
    // Same plot numbers can exist independently in each company
    const e = await c.http.post('/estates').set('authorization', `Bearer ${tok}`).send({ code: 'ACH', name: 'Achievers (test co)' });
    expect(e.status).toBe(201);
    // Non-group-wide users cannot switch
    const other = await c.post('sales1@triconna.demo', '/auth/switch-company', { company_id: created.body.id });
    expect(other.status).toBe(403);
  });

  it('fails closed at the database: no tenant means no rows, and cross-tenant writes are blocked', async () => {
    const rows = await c.db.runInTenant('00000000-0000-0000-0000-000000000000', undefined, () => c.db.rows(`SELECT * FROM leads`));
    expect(rows).toEqual([]);
    const trc = await c.companyId();
    const other = (await c.db.system(`SELECT id FROM companies WHERE code <> 'TRC' LIMIT 1`)).rows[0].id;
    await expect(c.db.runInTenant(other, undefined, () =>
      c.db.query(`INSERT INTO estates (company_id, code, name) VALUES ($1,'HACK','Hack')`, [trc]))).rejects.toThrow();
  });
});
