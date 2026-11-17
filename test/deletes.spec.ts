import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', ADMIN = 'admin@triconna.demo', COO = 'coo@triconna.demo', SALES = 'sales1@triconna.demo', RD = 'rd.manager@triconna.demo';

describe('Delete functions', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const seen = async (who: string) => (await c.get(who, '/hr/announcements')).body.data.map((x: any) => x.title);

  it('deletes an announcement for everyone, keeps the record, and protects private messages', async () => {
    const a = (await c.post(HR, '/hr/announcements', { title: 'Office closed Friday', body: 'Public holiday' })).body;
    expect(await seen(SALES)).toContain('Office closed Friday');
    expect((await c.delete(SALES, `/hr/announcements/${a.id}`)).status).toBe(403);
    expect((await c.delete(HR, `/hr/announcements/${a.id}`)).status).toBe(200);
    expect(await seen(SALES)).not.toContain('Office closed Friday'); expect(await seen(HR)).not.toContain('Office closed Friday');
    expect((await c.post(SALES, `/hr/announcements/${a.id}/acknowledge`)).status).toBe(404);
    expect((await c.delete(HR, `/hr/announcements/${a.id}`)).status).toBe(404);
    expect((await c.db.system(`SELECT deleted_at FROM announcements WHERE id = $1`, [a.id])).rows[0].deleted_at).toBeTruthy();
    expect((await c.get(COO, '/audit?action=announcement.deleted')).body.data.length).toBe(1);
    // a private message can be deleted only by the person who sent it
    const sales1 = (await c.get(HR, '/directory')).body.users.find((u: any) => u.email === SALES);
    const pm = (await c.post(HR, '/hr/announcements', { title: 'Private note', body: 'Hello', recipient_ids: [sales1.id] })).body;
    await c.post(ADMIN, '/admin/users', { email: 'hr2@triconna.demo', full_name: 'Second HR', role_keys: ['hr_officer'], password: 'Second-HR-Pass-2026!' });
    expect((await c.http.delete(`/hr/announcements/${pm.id}`).set('authorization', `Bearer ${(await c.http.post('/auth/login').send({ email: 'hr2@triconna.demo', password: 'Second-HR-Pass-2026!' })).body.access_token}`)).status).toBe(404);   // another HR officer cannot see or delete it
    expect((await c.delete(HR, `/hr/announcements/${pm.id}`)).status).toBe(200);
  });

  it('removes a document from the vault and hides it from lists and expiry alerts', async () => {
    const e = (await c.post(HR, '/hr/employees', { full_name: 'Vault Person', start_date: '2026-01-01' })).body;
    const f = (await c.http.post('/files').set('authorization', `Bearer ${await c.as(HR)}`).attach('file', Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'), 'contract.pdf')).body;
    const d = (await c.post(HR, `/hr/employees/${e.id}/documents`, { doc_type: 'contract', title: 'Signed contract', file_ref: f.ref, expires_on: '2026-12-01' })).body;
    expect((await c.get(HR, `/hr/employees/${e.id}/documents`)).body.data.map((x: any) => x.title)).toContain('Signed contract');
    expect((await c.delete(SALES, `/hr/documents/${d.id}`)).status).toBe(403);
    expect((await c.delete(HR, `/hr/documents/${d.id}`)).status).toBe(200);
    expect((await c.get(HR, `/hr/employees/${e.id}/documents`)).body.data.map((x: any) => x.title)).not.toContain('Signed contract');
    expect((await c.get(HR, '/hr/documents')).body.data.map((x: any) => x.title)).not.toContain('Signed contract');
    expect((await c.get(HR, '/hr/documents/expiring?days=400')).body.data.map((x: any) => x.title)).not.toContain('Signed contract');
    expect((await c.delete(HR, `/hr/documents/${d.id}`)).status).toBe(404);
    expect((await c.get(COO, '/audit?action=employee_document.deleted')).body.data.length).toBe(1);
  });

  it('deletes a public holiday', async () => {
    const h = (await c.post(HR, '/hr/holidays', { holiday_date: '2027-05-05', name: 'Mistaken holiday' })).body;
    expect((await c.delete(SALES, `/hr/holidays/${h.id}`)).status).toBe(403);
    expect((await c.delete(HR, `/hr/holidays/${h.id}`)).status).toBe(200);
    expect((await c.get(HR, '/hr/holidays?year=2027')).body.data.map((x: any) => x.name)).not.toContain('Mistaken holiday');
    expect((await c.delete(HR, `/hr/holidays/${h.id}`)).status).toBe(404);
  });

  it('deletes a department only when nothing depends on it', async () => {
    const empty = (await c.post(ADMIN, '/admin/departments', { name: 'Temporary Unit' })).body;
    const sales = (await c.get(ADMIN, '/admin/departments')).body.data.find((d: any) => d.name === 'Sales');
    expect((await c.delete(HR, `/admin/departments/${empty.id}`)).status).toBe(403);
    expect((await c.delete(ADMIN, `/admin/departments/${sales.id}`)).status).toBe(409);                  // has people
    const parent = (await c.post(ADMIN, '/admin/departments', { name: 'Parent Unit' })).body;
    await c.post(ADMIN, '/admin/departments', { name: 'Child Unit', parent_id: parent.id });
    expect((await c.delete(ADMIN, `/admin/departments/${parent.id}`)).status).toBe(409);                 // has a sub-department
    expect((await c.delete(ADMIN, `/admin/departments/${empty.id}`)).status).toBe(200);
    expect((await c.get(ADMIN, '/admin/departments')).body.data.map((d: any) => d.name)).not.toContain('Temporary Unit');
    expect((await c.delete(ADMIN, `/admin/departments/${empty.id}`)).status).toBe(404);
  });

  it('deletes a campaign only when no realtor came through it', async () => {
    const unused = (await c.post(RD, '/realtors/campaigns', { kind: 'brand', name: 'Never used billboard', budget_kobo: 100 })).body;
    const used = (await c.post(RD, '/realtors/campaigns', { kind: 'brand', name: 'Used billboard', budget_kobo: 100 })).body;
    await c.http.post('/public/realtor-signup').set('x-form-key', (await c.get(ADMIN, '/admin/company')).body.settings.web_form_key).send({ name: 'Camp Person', phone: '08055550101', c: used.slug });
    expect((await c.delete(SALES, `/realtors/campaigns/${unused.id}`)).status).toBe(403);
    expect((await c.delete(RD, `/realtors/campaigns/${used.id}`)).status).toBe(409);
    expect((await c.delete(RD, `/realtors/campaigns/${unused.id}`)).status).toBe(200);
    expect((await c.get(RD, '/realtors/campaigns')).body.data.map((x: any) => x.name)).not.toContain('Never used billboard');
  });
});
