import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', STAFF = 'staff@triconna.demo', FIN = 'finance1@triconna.demo', SALES1 = 'sales1@triconna.demo', ADMIN = 'admin@triconna.demo';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(48, 9)]);

describe('Staff self-service: own details, picture and payout account', () => {
  let c: Ctx; let empId = '';
  beforeAll(async () => {
    c = await boot();
    const all = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
    const users = (await c.get(ADMIN, '/admin/users')).body.data;
    const uid = users.find((x: any) => x.email === STAFF).id;
    empId = all.find((e: any) => e.user_id === uid).id;
  });
  afterAll(async () => { await c.app.close(); });

  it('lets staff change their non-critical details, and keeps pay and role with HR', async () => {
    const r = await c.patch(STAFF, '/hr/me', { phone: '+234 803 111 2222', alt_phone: '08099990000', personal_email: 'me@example.com', address: '12 Palm Road, Lagos', marital_status: 'Married', emergency_contact: { name: 'Ada', phone: '08011112222', relationship: 'Spouse' } });
    expect(r.status).toBe(200);
    const me = (await c.get(STAFF, '/hr/me')).body;
    expect(me).toMatchObject({ phone: '+234 803 111 2222', personal_email: 'me@example.com', address: '12 Palm Road, Lagos', emergency_contact: { name: 'Ada', relationship: 'Spouse' } });
    expect(me.profile).toMatchObject({ alt_phone: '08099990000', marital_status: 'Married' });
    expect((await c.get(HR, `/hr/employees/${empId}`)).body.phone).toBe('+234 803 111 2222');   // HR sees it too
    // pay, title and manager cannot be set this way: unknown fields are ignored, an empty change is refused
    expect((await c.patch(STAFF, '/hr/me', { job_title: 'CEO' })).status).toBe(400);
    expect((await c.get(STAFF, '/hr/me')).body.job_title).not.toBe('CEO');
    expect((await c.patch(STAFF, '/hr/me', { phone: 'abc' })).status).toBe(400);
  });

  it('keeps the payout account encrypted, validates it, and shows it to HR and Finance on the HR side', async () => {
    expect((await c.get(STAFF, '/hr/me/account')).body).toHaveProperty('account_number');
    expect((await c.put(STAFF, '/hr/me/account', { bank_name: 'GTBank', account_number: '123', account_name: 'Staff Member' })).status).toBe(400);
    const r = await c.put(STAFF, '/hr/me/account', { bank_name: 'GTBank', account_number: '0987654321', account_name: 'Staff Member' });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ bank_name: 'GTBank', account_number: '0987654321', account_name: 'Staff Member' });
    expect((await c.get(STAFF, '/hr/me/account')).body.account_number).toBe('0987654321');
    // HR sees it with the rest of the protected record, Finance and HR through the payout route
    expect((await c.get(HR, `/hr/employees/${empId}/sensitive`)).body).toMatchObject({ bank_name: 'GTBank', account_number: '0987654321', account_name: 'Staff Member' });
    expect((await c.get(FIN, `/hr/employees/${empId}/payout-account`)).body.account_number).toBe('0987654321');
    expect((await c.get(SALES1, `/hr/employees/${empId}/payout-account`)).status).toBe(403);
    // a loan shows HR and Finance where to pay it
    expect((await c.put(HR, `/hr/employees/${empId}/sensitive`, { salary_kobo: 50_000_000 })).status).toBe(200);
    const loan = await c.post(STAFF, '/hr/loans', { amount_kobo: 10_000_000, months: 5, reason: 'School fees for my children' });
    expect(loan.status).toBe(201);
    expect((await c.get(FIN, `/hr/loans/${loan.body.id}`)).body.payout_account).toMatchObject({ bank_name: 'GTBank', account_number: '0987654321' });
    expect((await c.get(STAFF, `/hr/loans/${loan.body.id}`)).body.payout_account.account_number).toBe('0987654321');
    // changing it leaves a trail of which fields changed, never the numbers
    const trail = JSON.stringify((await c.get(ADMIN, '/audit?entity=employee')).body);
    expect(trail).toContain('employee.sensitive_updated'); expect(trail).not.toContain('0987654321');
  });

  it('lets staff add, replace and remove their own picture', async () => {
    const up = async () => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(STAFF)}`).attach('file', Buffer.concat([PNG, Buffer.from(String(Math.random()))]), 'me.png')).body.ref as string;
    const a = await c.put(STAFF, '/hr/me/photo', { file_ref: await up() });
    expect(a.status).toBe(200); expect(a.body.photo_file_id).toBeTruthy();
    expect((await c.get(STAFF, '/hr/me')).body.profile.photo_file_id).toBe(a.body.photo_file_id);
    expect((await c.get(HR, '/hr/employees?page_size=100')).body.data.find((e: any) => e.id === empId).photo_file_id).toBe(a.body.photo_file_id);
    expect((await c.delete(STAFF, '/hr/me/photo')).status).toBe(200);
    expect((await c.get(STAFF, '/hr/me')).body.profile.photo_file_id).toBeUndefined();
  });
});
