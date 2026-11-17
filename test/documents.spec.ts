import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', SALES = 'sales1@triconna.demo', SALES2 = 'sales2@triconna.demo', FIN = 'finance1@triconna.demo', COO = 'coo@triconna.demo', AUD = 'auditor@triconna.demo';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

describe('Documents module: upload, share with departments, view, delete', () => {
  let c: Ctx; let salesDept: string, financeDept: string;
  beforeAll(async () => {
    c = await boot();
    const deps = (await c.get('admin@triconna.demo', '/admin/departments')).body.data;
    salesDept = deps.find((d: any) => d.name === 'Sales').id; financeDept = deps.find((d: any) => d.name === 'Finance').id;
  });
  afterAll(async () => { await c.app.close(); });
  const upload = async (who: string, name = 'policy.pdf') => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', PDF, name)).body;
  const open = async (who: string, fileId: string) => c.http.get(`/files/${fileId}/download`).set('authorization', `Bearer ${await c.as(who)}`);
  const titles = async (who: string) => (await c.get(who, '/library')).body.data.map((d: any) => d.title);

  it('shares a document with a department: only that department (and the owner) can see and open it', async () => {
    const f = await upload(HR);
    const r = await c.post(HR, '/library', { title: 'Sales commission policy', category: 'Policy', description: 'Rates for 2027', file_ref: f.ref, access: 'restricted', department_ids: [salesDept] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ title: 'Sales commission policy', owner_name: 'Hadiza HR Officer', file_name: 'policy.pdf', can_edit: true });
    expect(r.body.departments.map((d: any) => d.name)).toEqual(['Sales']);
    expect(await titles(SALES)).toContain('Sales commission policy');
    expect(await titles(SALES2)).toContain('Sales commission policy');
    expect(await titles(FIN)).not.toContain('Sales commission policy');
    expect((await c.get(FIN, `/library/${r.body.id}`)).status).toBe(404);
    expect((await open(SALES, r.body.file_id)).status).toBe(200);
    expect((await open(FIN, r.body.file_id)).status).toBeGreaterThanOrEqual(403);
    // the department is told
    expect((await c.get(SALES, '/notifications')).body.data.some((n: any) => n.type === 'document.shared' && n.link.document_id === r.body.id)).toBe(true);
    expect((await c.get(FIN, '/notifications')).body.data.some((n: any) => n.type === 'document.shared')).toBe(false);
    // a viewer cannot change or delete it
    expect((await c.patch(SALES, `/library/${r.body.id}`, { title: 'Hacked' })).status).toBe(403);
    expect((await c.delete(SALES, `/library/${r.body.id}`)).status).toBe(403);
    // sharing with one more department and one person
    const fin = await c.get(FIN, '/directory');
    const sales1 = (await c.get(HR, '/directory')).body.users.find((u: any) => u.email === 'sales1@triconna.demo');
    const up = await c.patch(HR, `/library/${r.body.id}`, { department_ids: [salesDept, financeDept] });
    expect(up.status).toBe(200);
    expect(up.body.departments.map((d: any) => d.name).sort()).toEqual(['Finance', 'Sales']);
    expect(await titles(FIN)).toContain('Sales commission policy');
    expect(fin.status).toBe(200); expect(sales1).toBeTruthy();
  });

  it('shares with named people, with everyone, and refuses documents nobody was given', async () => {
    const coo = (await c.get(HR, '/directory')).body.users.find((u: any) => u.email === 'coo@triconna.demo');
    const f1 = await upload(HR, 'board-note.pdf');
    const priv = (await c.post(HR, '/library', { title: 'Board note', file_ref: f1.ref, access: 'restricted', user_ids: [coo.id] })).body;
    expect(await titles(COO)).toContain('Board note');
    expect(await titles(SALES)).not.toContain('Board note');
    expect((await c.get(AUD, `/library/${priv.id}`)).status).toBe(404);
    const f2 = await upload(HR, 'handbook.pdf');
    const open_ = (await c.post(HR, '/library', { title: 'Staff handbook', file_ref: f2.ref, access: 'company' })).body;
    for (const who of [SALES, FIN, COO, AUD]) expect(await titles(who)).toContain('Staff handbook');
    // only the auditor is read-only: no uploads
    const f3 = await upload(SALES, 'mine.pdf');
    expect((await c.post(AUD, '/library', { title: 'Nope', file_ref: f3.ref, access: 'company' })).status).toBe(403);
    // someone else's file cannot be used, and a file cannot be attached twice
    expect((await c.post(FIN, '/library', { title: 'Borrowed file', file_ref: f3.ref, access: 'company' })).status).toBe(404);
    const mine = (await c.post(SALES, '/library', { title: 'My notes', file_ref: f3.ref, access: 'restricted' })).body;
    expect((await c.post(SALES, '/library', { title: 'Again', file_ref: f3.ref, access: 'restricted' })).status).toBeGreaterThanOrEqual(404);
    expect(await titles(HR)).toContain('My notes');                       // a documents manager sees everything
    expect(await titles(FIN)).not.toContain('My notes');
    expect((await c.get(SALES, '/library?scope=mine')).body.data.map((d: any) => d.title)).toEqual(['My notes']);
    expect((await c.get(HR, '/library?q=handbook')).body.data.map((d: any) => d.title)).toEqual(['Staff handbook']);
    // company-wide documents turn restricted again
    expect((await c.patch(HR, `/library/${open_.id}`, { access: 'restricted' })).body.access).toBe('restricted');
    expect(await titles(FIN)).not.toContain('Staff handbook');
    expect(mine.id).toBeTruthy();
  });

  it('replaces the file, and delete hides the document but keeps the record', async () => {
    const f1 = await upload(SALES, 'v1.pdf');
    const d = (await c.post(SALES, '/library', { title: 'Price list', file_ref: f1.ref, access: 'company' })).body;
    const f2 = await upload(SALES, 'v2.pdf');
    const up = await c.patch(SALES, `/library/${d.id}`, { file_ref: f2.ref });
    expect(up.body.file_name).toBe('v2.pdf');
    expect((await open(FIN, up.body.file_id)).status).toBe(200);
    expect((await c.delete(FIN, `/library/${d.id}`)).status).toBe(403);
    expect((await c.delete(SALES, `/library/${d.id}`)).status).toBe(200);
    expect(await titles(SALES)).not.toContain('Price list');
    expect((await c.get(HR, `/library/${d.id}`)).status).toBe(404);
    expect((await c.db.system(`SELECT deleted_at FROM library_documents WHERE id = $1`, [d.id])).rows[0].deleted_at).toBeTruthy();
    expect((await c.get(COO, '/audit?action=document.deleted')).body.data.length).toBe(1);
    expect((await c.delete(SALES, `/library/${d.id}`)).status).toBe(404);
  });
});
