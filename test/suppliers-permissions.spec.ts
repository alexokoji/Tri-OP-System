import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', F1 = 'finance1@triconna.demo', F2 = 'finance2@triconna.demo', MD = 'md@triconna.demo', COO = 'coo@triconna.demo';
const DEPT = 'sales.manager@triconna.demo', SALES = 'sales1@triconna.demo', AUD = 'auditor@triconna.demo';

/** Suppliers are a permission group: who can see, propose, add, edit, delete, suspend and approve is set per role in Admin → Roles. */
describe('Suppliers permissions', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); expect((await c.get(F1, '/accounting/vendors')).status).toBe(200); });
  afterAll(async () => { await c.app.close(); });

  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);
  const roleOf = async (key: string) => (await c.get(ADMIN, '/admin/roles')).body.data.find((r: any) => r.key === key);
  const setApprove = async (key: string, on: boolean) => {
    const r = await roleOf(key);
    const keep = r.permissions.filter((p: any) => !(p.module === 'suppliers' && p.action === 'approve'));
    const next = on ? [...keep, { module: 'suppliers', action: 'approve', scope: 'company' }] : keep;
    expect((await c.put(ADMIN, `/admin/roles/${r.id}/permissions`, { permissions: next })).status).toBe(200);
  };
  const propose = async (name: string) => (await c.post(DEPT, '/accounting/suppliers/propose', { name })).body;

  it('starts with Finance and the executives able to approve, and Super Admin not', async () => {
    const has = async (key: string) => (await roleOf(key)).permissions.some((p: any) => p.module === 'suppliers' && p.action === 'approve');
    expect(await has('finance_officer')).toBe(true);
    expect(await has('company_executive')).toBe(true);
    expect(await has('super_admin')).toBe(false);
    const sa = await roleOf('super_admin');
    expect((await c.put(ADMIN, `/admin/roles/${sa.id}/permissions`, { permissions: [...sa.permissions, { module: 'suppliers', action: 'approve', scope: 'company' }] })).status).toBe(409);
  });

  it('lets the MD approve a department\'s supplier in Finance\'s place', async () => {
    const p = await propose('MD Approved Traders');
    expect(p).toMatchObject({ status: 'pending', approval_request_id: expect.any(String) });
    expect((await c.get(MD, '/approvals/inbox')).body.data.some((a: any) => a.id === p.approval_request_id)).toBe(true);
    expect((await c.post(MD, `/approvals/${p.approval_request_id}/approve`, {})).status).toBe(201);
    expect((await c.get(DEPT, '/accounting/suppliers/mine')).body.data.find((v: any) => v.name === 'MD Approved Traders').status).toBe('approved');
  });

  it('follows the permission: switch it off for Finance and Finance cannot approve, switch it on for another role and that role can', async () => {
    await setApprove('finance_officer', false);
    const p = await propose('Permission Toggle Ltd');
    expect((await c.post(F1, `/approvals/${p.approval_request_id}/approve`, {})).status).toBe(403);
    expect((await c.get(F2, '/approvals/inbox')).body.data.some((a: any) => a.id === p.approval_request_id)).toBe(false);
    // a supplier a finance officer enters is no longer approved on entry either
    expect((await c.post(F1, '/accounting/vendors', { name: 'Finance Entered Without Approval Right' })).body.status).toBe('pending');
    expect((await c.post(COO, `/approvals/${p.approval_request_id}/approve`, {})).status).toBe(201);
    await setApprove('finance_officer', true);
    expect((await c.post(F1, '/accounting/vendors', { name: 'Finance Entered With Approval Right' })).body.status).toBe('approved');
  });

  it('gates each action by its own permission', async () => {
    expect((await c.get(SALES, '/accounting/vendors')).status).toBe(403);
    expect((await c.get(AUD, '/accounting/vendors')).status).toBe(200);                                         // can see
    expect((await c.post(AUD, '/accounting/vendors', { name: 'Auditor Add' })).status).toBe(403);               // cannot add
    expect((await c.post(DEPT, '/accounting/vendors', { name: 'Dept Direct' })).status).toBe(403);              // proposes, does not add directly
    expect((await c.get(DEPT, '/accounting/vendors')).status).toBe(403);                                        // sees only their own proposals
    const v = (await c.post(F1, '/accounting/vendors', { name: 'Delete Me Ltd' })).body;
    expect((await del(AUD, `/accounting/vendors/${v.id}`)).status).toBe(403);
    expect((await del(F1, `/accounting/vendors/${v.id}`)).status).toBe(200);
    expect((await c.get(F1, `/accounting/vendors/${v.id}`)).status).toBe(404);
  });

  it('will not delete a supplier that already has bills', async () => {
    const v = (await c.post(F1, '/accounting/vendors', { name: 'Billed Supplier Ltd' })).body;
    const b = await c.post(F1, '/accounting/bills', { vendor_id: v.id, description: 'Printing', bill_date: new Date().toISOString().slice(0, 10), vat_applies: false, lines: [{ description: 'Flyers', quantity: 1, unit_cost_kobo: 5_000_00 }] });
    expect(b.status).toBe(201);
    expect((await del(F1, `/accounting/vendors/${v.id}`)).status).toBe(409);
  });
});
