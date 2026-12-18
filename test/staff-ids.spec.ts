import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', SALES = 'sales1@triconna.demo', ADMIN = 'admin@triconna.demo';

/** Staff IDs read TR-SLS-FSTA-012: company, department, employment type, staff number. HR and admin can edit them. */
describe('Staff IDs', () => {
  let c: Ctx;
  const dept: Record<string, string> = {};
  beforeAll(async () => {
    c = await boot();
    for (const d of (await c.get(ADMIN, '/admin/departments')).body.data) dept[d.name] = d.id;
  });
  afterAll(async () => { await c.app.close(); });
  const hire = (name: string, department: string, type: string) => c.post(HR, '/hr/employees', { full_name: name, start_date: '2026-11-02', department_id: dept[department], employment_type: type });

  it('builds the ID from company, department code, employment type and a running number', async () => {
    const a = await hire('Ada Seller', 'Sales', 'full_time');
    const b = await hire('Bola Remote', 'Marketing', 'remote');
    const d = await hire('Chi Consult', 'Realtors Development', 'consultant');
    const e = await hire('Dayo Hybrid', 'Customer Experience', 'hybrid');
    const f = await hire('Efe Intern', 'Operations', 'intern');
    expect(a.body.employee_no).toMatch(/^TR-SLS-FSTA-\d{3}$/);
    expect(b.body.employee_no).toMatch(/^TR-MKT-RMTE-\d{3}$/);
    expect(d.body.employee_no).toMatch(/^TR-RGD-CONST-\d{3}$/);
    expect(e.body.employee_no).toMatch(/^TR-CMX-HSTA-\d{3}$/);
    expect(f.body.employee_no).toMatch(/^TR-OPS-INTN-\d{3}$/);
    const n = (x: any) => Number(x.body.employee_no.split('-').pop());
    expect(n(b)).toBe(n(a) + 1);
  });

  it('lets HR and admin change the ID, refuses a duplicate, and suggests the right one after a move', async () => {
    const a = await hire('Gina Mover', 'Sales', 'full_time');
    const id = a.body.id;
    const r = await c.patch(HR, `/hr/employees/${id}`, { employee_no: 'TR-SLS-FSTA-900' });
    expect(r.status).toBe(200);
    expect(r.body.employee_no).toBe('TR-SLS-FSTA-900');
    const other = await hire('Hakeem Other', 'Sales', 'full_time');
    expect((await c.patch(ADMIN, `/hr/employees/${other.body.id}`, { employee_no: 'TR-SLS-FSTA-900' })).status).toBe(409);
    expect((await c.patch(HR, `/hr/employees/${other.body.id}`, { employee_no: 'bad id!' })).status).toBe(400);
    await c.patch(HR, `/hr/employees/${id}`, { department_id: dept.Finance, employment_type: 'hybrid' });
    const s = await c.get(HR, `/hr/employees/${id}/staff-id-suggestion`);
    expect(s.body).toEqual({ current: 'TR-SLS-FSTA-900', suggested: 'TR-FIN-HSTA-900' });
    expect((await c.patch(SALES, `/hr/employees/${id}`, { employee_no: 'TR-X-Y-1' })).status).toBe(403);
    const log = (await c.get('coo@triconna.demo', `/audit?action=employee.updated&entity_id=${id}`)).body.data.find((x: any) => x.after?.employee_no);
    expect(log.before.employee_no).toMatch(/^TR-SLS-FSTA-/);
  });

  it('lets admin set a department\'s code', async () => {
    const r = await c.patch(ADMIN, `/admin/departments/${dept.Finance}`, { code: 'fnc' });
    expect(r.status).toBe(200);
    expect(r.body.code).toBe('FNC');
    expect((await hire('Ife Finance', 'Finance', 'full_time')).body.employee_no).toMatch(/^TR-FNC-FSTA-\d{3}$/);
    await c.patch(ADMIN, `/admin/departments/${dept.Finance}`, { code: 'FIN' });
  });
});
