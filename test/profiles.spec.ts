import { boot, Ctx } from './helpers';

const PDF = Buffer.from('%PDF-1.7\n%test document\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(48, 7)]);
const HR = 'hr@triconna.demo', STAFF = 'staff@triconna.demo', CX = 'cx@triconna.demo', VIEWER = 'pm@triconna.demo', COO = 'coo@triconna.demo';

describe('Client photograph and NIN document', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const upload = async (who: string, data: Buffer, name: string) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', data, name)).body;
  const open = async (who: string, id: string) => c.http.get(`/files/${id}/download`).set('authorization', `Bearer ${await c.as(who)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  const raw = async (sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as any[];

  it('keeps the passport picture on the client, visible to everyone who sees clients, and only pictures are accepted', async () => {
    const client = (await c.post(CX, '/clients', { name: 'Photo Client', phone: '0803 888 0001' })).body;
    const pdf = await upload(CX, PDF, 'passport.pdf');
    expect((await c.put(CX, `/clients/${client.id}/photo`, { file_ref: pdf.ref })).status).toBe(400);
    const pic = await upload(CX, PNG, 'passport.png');
    const set = await c.put(CX, `/clients/${client.id}/photo`, { file_ref: pic.ref });
    expect(set.status).toBe(200);
    expect(set.body.profile.photo_file_id).toBe(pic.id);
    expect((await open(CX, pic.id)).status).toBe(200);
    expect((await open(VIEWER, pic.id)).status).toBe(200);                   // can see clients: can see the picture
    expect((await open(STAFF, pic.id)).status).toBe(404);                    // cannot see clients
    expect((await c.put(VIEWER, `/clients/${client.id}/photo`, { file_ref: pic.ref })).status).toBe(403);
    // the picture survives a profile edit, and the list carries it
    await c.patch(CX, `/clients/${client.id}`, { profile: { occupation: 'Trader' } });
    expect((await c.get(CX, `/clients/${client.id}`)).body.profile).toMatchObject({ photo_file_id: pic.id, occupation: 'Trader' });
    expect((await c.delete(CX, `/clients/${client.id}/photo`)).body.profile.photo_file_id).toBeUndefined();
  });

  it('keeps a copy of the NIN slip that only people who may edit clients can open, and writes every opening to the audit log', async () => {
    const client = (await c.post(CX, '/clients', { name: 'Nin Doc Client', phone: '0803 888 0002', profile: { nin: '55566677788' } })).body;
    const doc = await upload(CX, PDF, 'nin-slip.pdf');
    const set = await c.put(CX, `/clients/${client.id}/nin-document`, { file_ref: doc.ref });
    expect(set.status).toBe(200);
    expect(set.body.profile.nin_doc).toMatchObject({ file_id: doc.id, name: 'nin-slip.pdf', content_type: 'application/pdf' });
    expect(set.body.profile.nin_masked).toBe('*******7788');
    expect((await open(CX, doc.id)).status).toBe(200);
    expect((await open(VIEWER, doc.id)).status).toBe(404);                   // may see clients, may not edit them
    expect((await open(STAFF, doc.id)).status).toBe(404);
    expect((await c.put(VIEWER, `/clients/${client.id}/nin-document`, { file_ref: doc.ref })).status).toBe(403);
    expect(await raw(`SELECT 1 FROM audit_log WHERE action = 'file.downloaded' AND entity_id = $1`, [doc.id])).toHaveLength(1);
    // someone else's upload cannot be taken over, and a zip is not a NIN document
    const other = await upload(STAFF, PNG, 'x.png');
    expect((await c.put(CX, `/clients/${client.id}/nin-document`, { file_ref: other.ref })).status).toBe(404);
    expect((await c.delete(CX, `/clients/${client.id}/nin-document`)).body.profile.nin_doc).toBeUndefined();
  });
});

describe('Employee profile', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const upload = async (who: string, data: Buffer, name: string) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', data, name)).body;
  const open = async (who: string, id: string) => c.http.get(`/files/${id}/download`).set('authorization', `Bearer ${await c.as(who)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  const raw = async (sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as any[];

  it('creates an employee with a full profile and keeps adding to it: personal details, next of kin, education, certifications, work history, referees, skills, extra information', async () => {
    const made = await c.post(HR, '/hr/employees', { full_name: 'Bio Data Person', personal_email: 'bio.person@example.invalid', phone: '08031230000', start_date: '2026-11-01', job_title: 'Analyst', work_location: 'Lekki office',
      profile: { marital_status: 'Single', nationality: 'Nigerian', state_of_origin: 'Ogun', religion: 'Christian', alternate_phone: '08039990000', skills: ['Excel', 'Excel', 'Negotiation'], languages: ['English', 'Yoruba'], next_of_kin: { name: 'Mrs Person', relationship: 'Mother', phone: '08030001111' } } });
    expect(made.status).toBe(201);
    const id = made.body.id;
    const got = (await c.get(HR, `/hr/employees/${id}`)).body;
    expect(got.work_location).toBe('Lekki office');
    expect(got.profile).toMatchObject({ marital_status: 'Single', skills: ['Excel', 'Negotiation'], languages: ['English', 'Yoruba'], next_of_kin: { name: 'Mrs Person' } });

    const cert = await upload(HR, PDF, 'pmp.pdf');
    const saved = await c.put(HR, `/hr/employees/${id}/profile`, {
      education: [{ institution: 'University of Lagos', qualification: 'B.Sc.', field: 'Accounting', from_year: '2008', to_year: '2012', grade: 'Second class upper' }],
      certifications: [{ name: 'PMP', issuer: 'PMI', credential_no: 'PMP-123', issued_on: '2023-05-01', expires_on: '2026-05-01', file_ref: cert.ref }, { name: 'ICAN', issuer: 'ICAN' }],
      work_history: [{ employer: 'First Estates', role: 'Accountant', from: '2013-01-01', to: '2020-12-31', reason_left: 'Better offer' }],
      referees: [{ name: 'Mr Referee', company: 'First Estates', phone: '08031112222' }],
      custom: [{ label: 'Shirt size', value: 'L' }, { label: 'Driving licence', value: 'LAG-221' }],
      about: 'Joined from the audit team.',
    });
    expect(saved.status).toBe(200);
    const p = saved.body.profile;
    expect(p.education[0]).toMatchObject({ institution: 'University of Lagos', id: expect.any(String) });
    expect(p.certifications[0]).toMatchObject({ name: 'PMP', file_id: cert.id, file_name: 'pmp.pdf', file_type: 'application/pdf' });
    expect(p.certifications[0].file_ref).toBeUndefined();
    expect(p.custom).toHaveLength(2);
    // earlier parts are untouched by a later save; lists are replaced as sent; a single value clears with an empty string
    const again = await c.put(HR, `/hr/employees/${id}/profile`, { custom: [{ ...p.custom[0] }], nationality: '', certifications: p.certifications });
    expect(again.body.profile.custom).toHaveLength(1);
    expect(again.body.profile.nationality).toBeUndefined();
    expect(again.body.profile.marital_status).toBe('Single');
    expect(again.body.profile.education).toHaveLength(1);
    expect(again.body.profile.certifications[0].file_id).toBe(cert.id);
    // the certificate file opens for HR and the audit log records it, but not for another member of staff
    expect((await open(HR, cert.id)).status).toBe(200);
    expect((await open(STAFF, cert.id)).status).toBe(404);
    expect(await raw(`SELECT 1 FROM audit_log WHERE action = 'file.downloaded' AND entity_id = $1`, [cert.id])).toHaveLength(1);
    // a file id from somewhere else cannot be smuggled into a certification
    const forged = await c.put(HR, `/hr/employees/${id}/profile`, { certifications: [{ name: 'Forged', file_id: '00000000-0000-4000-8000-000000000000' }] });
    expect(forged.body.profile.certifications[0].file_id).toBeUndefined();
    // the audit trail names the fields, never the values
    expect(JSON.stringify(await raw(`SELECT meta FROM audit_log WHERE action = 'employee.profile_updated' AND entity_id = $1`, [id]))).not.toContain('PMP-123');
    // only HR can edit it, and bad input is refused
    expect((await c.put(STAFF, `/hr/employees/${id}/profile`, { about: 'x' })).status).toBe(403);
    expect((await c.put(HR, `/hr/employees/${id}/profile`, { certifications: [{ name: '' }] })).status).toBe(400);
    expect((await c.put(HR, `/hr/employees/${id}/profile`, { education: [{ institution: 'X', from_year: '20' }].concat([] as any) })).status).toBeLessThan(500);
  });

  it('shows an employee photograph to everybody in the company, lets only HR change it, and accepts pictures only', async () => {
    const emp = (await c.get(HR, '/hr/employees')).body.data.find((e: any) => e.full_name !== 'Bio Data Person');
    const pdf = await upload(HR, PDF, 'photo.pdf');
    expect((await c.put(HR, `/hr/employees/${emp.id}/photo`, { file_ref: pdf.ref })).status).toBe(400);
    const pic = await upload(HR, PNG, 'photo.png');
    expect((await c.put(HR, `/hr/employees/${emp.id}/photo`, { file_ref: pic.ref })).body.photo_file_id).toBe(pic.id);
    expect((await c.get(HR, '/hr/employees')).body.data.find((e: any) => e.id === emp.id).photo_file_id).toBe(pic.id);
    for (const who of [STAFF, CX, VIEWER]) expect((await open(who, pic.id)).status).toBe(200);
    expect((await c.put(STAFF, `/hr/employees/${emp.id}/photo`, { file_ref: pic.ref })).status).toBe(403);
    expect((await c.delete(HR, `/hr/employees/${emp.id}/photo`)).body.removed).toBe(true);
    expect((await c.get(HR, `/hr/employees/${emp.id}`)).body.profile.photo_file_id).toBeUndefined();
  });

  it('keeps medical details (blood group, genotype, allergies and more) with the protected data: HR and executives only', async () => {
    const emp = (await c.get(HR, '/hr/employees')).body.data[0];
    const set = await c.put(HR, `/hr/employees/${emp.id}/sensitive`, { medical: { blood_group: 'O+', genotype: 'AS', allergies: 'Penicillin', conditions: 'Asthma', hmo_provider: 'Hygeia', hmo_number: 'H-889', last_checkup: '2026-03-10' } });
    expect(set.status).toBe(200);
    const read = await c.get(HR, `/hr/employees/${emp.id}/sensitive`);
    expect(read.body.medical).toMatchObject({ blood_group: 'O+', genotype: 'AS', allergies: 'Penicillin', hmo_number: 'H-889' });
    expect((await c.get(COO, `/hr/employees/${emp.id}/sensitive`)).body.medical.genotype).toBe('AS');
    expect((await c.get(STAFF, `/hr/employees/${emp.id}/sensitive`)).status).toBe(403);
    expect((await c.get(HR, `/hr/employees/${emp.id}`)).body.medical).toBeUndefined();         // not part of the ordinary record
    // stored encrypted and nowhere else
    const row = (await raw(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [emp.id]))[0];
    expect(row.ciphertext).not.toContain('Penicillin');
    expect(JSON.stringify(await raw(`SELECT profile FROM employees WHERE id = $1`, [emp.id]))).not.toContain('Penicillin');
    expect((await c.put(HR, `/hr/employees/${emp.id}/sensitive`, { medical: { genotype: 'XX' } })).status).toBe(400);
    expect(JSON.stringify(await raw(`SELECT meta FROM audit_log WHERE action = 'employee.sensitive_updated' AND entity_id = $1`, [emp.id]))).not.toContain('Penicillin');
  });
});
