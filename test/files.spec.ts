import { JobsService } from '../src/platform/jobs/jobs.service';
import { FilesService } from '../src/platform/files/files.service';
import { MemoryStorage } from '../src/platform/storage/adapters';
import { StorageService } from '../src/platform/storage/storage.service';
import { boot, Ctx } from './helpers';

const PM = 'pm@triconna.demo', PROP = 'property@triconna.demo', S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', HR = 'hr@triconna.demo', MGR = 'sales.manager@triconna.demo';
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', ADMIN = 'admin@triconna.demo', AUD = 'auditor@triconna.demo', COO = 'coo@triconna.demo';

const PDF = Buffer.from('%PDF-1.7\n%test document\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

describe('File storage', () => {
  let c: Ctx;
  const store = () => c.app.get(StorageService).provider as MemoryStorage;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const upload = async (who: string, data: Buffer, name: string, qs = '') => c.http.post(`/files${qs}`).set('authorization', `Bearer ${await c.as(who)}`).attach('file', data, name);
  const download = async (who: string, id: string, qs = '') => c.http.get(`/files/${id}/download${qs}`).set('authorization', `Bearer ${await c.as(who)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  const taskId = async () => (await raw(`SELECT id FROM tasks WHERE title ILIKE 'Site survey%' LIMIT 1`))[0].id as string;

  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  describe('Uploading', () => {
    it('stores a document and reports what it really is', async () => {
      const r = await upload(PM, PDF, 'Survey plan.pdf');
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ name: 'Survey plan.pdf', content_type: 'application/pdf', size_bytes: PDF.length, attached: false });
      expect(r.body.ref).toBe(`file:${r.body.id}`);
      expect(r.body.download_url).toBe(`/files/${r.body.id}/download`);
      const row = (await raw(`SELECT storage_key, sha256, uploaded_by FROM files WHERE id = $1`, [r.body.id]))[0];
      expect(row.storage_key).toMatch(new RegExp(`^[0-9a-f-]{36}/20\\d\\d/\\d\\d/${r.body.id}$`));
      expect(store().objects.get(row.storage_key)?.data.equals(PDF)).toBe(true);
      expect(row.uploaded_by).toBe(await uid(PM));
    });

    it('refuses what it should: empty, unknown, disguised, runnable and oversize files', async () => {
      expect((await c.http.post('/files').set('authorization', `Bearer ${await c.as(PM)}`)).status).toBe(400);
      expect((await upload(PM, Buffer.alloc(0), 'empty.pdf')).status).toBe(400);
      for (const [data, name] of [[PDF, 'renamed.png'], [Buffer.from('MZ\x90\x00\x03'), 'setup.exe'], [Buffer.from('<html><script>alert(1)</script>'), 'page.html'], [Buffer.from('<svg onload=alert(1)>'), 'logo.svg'], [Buffer.from('#!/bin/sh\n'), 'run.sh']] as const) {
        const r = await upload(PM, Buffer.from(data), name);
        expect([415]).toContain(r.status);
      }
      expect((await raw(`SELECT count(*)::int AS n FROM files WHERE name IN ('renamed.png', 'setup.exe', 'page.html', 'logo.svg', 'run.sh')`))[0].n).toBe(0);
      process.env.MAX_UPLOAD_MB = '0.0001';
      try { expect((await upload(PM, Buffer.concat([PDF, Buffer.alloc(500)]), 'big.pdf')).status).toBe(413); } finally { delete process.env.MAX_UPLOAD_MB; }
    });

    it('cleans the file name', async () => {
      const r = await upload(PM, PNG, '..\\..\\ev<il>?name.png');
      expect(r.status).toBe(201);
      expect(r.body.name).toBe('ev_il__name.png');
    });

    it('needs a login', async () => {
      expect((await c.http.post('/files').attach('file', PDF, 'a.pdf')).status).toBe(401);
      expect((await c.http.get('/files/00000000-0000-0000-0000-000000000000/download')).status).toBe(401);
    });
  });

  describe('Downloading', () => {
    let id: string;
    beforeAll(async () => { id = (await upload(PM, PDF, 'Plan.pdf')).body.id; });

    it('is private to the uploader until a record takes the file', async () => {
      expect((await download(PM, id)).body.equals(PDF)).toBe(true);
      for (const who of [PROP, S1, COO, HR, ADMIN]) expect((await download(who, id)).status).toBe(404);
      expect((await download(AUD, id)).status).toBe(403);          // auditors have no file rights at all
      expect((await c.get(S1, `/files/${id}`)).status).toBe(404);
      expect((await c.get(PM, `/files/${id}`)).body).toMatchObject({ name: 'Plan.pdf', attached: false });
      expect((await c.get(PM, '/files/not-a-uuid')).status).toBe(400);
    });

    it('is sent as a download, never as a page, with the headers that keep it that way', async () => {
      const r = await download(PM, id);
      expect(r.headers['content-type']).toContain('application/pdf');
      expect(r.headers['content-disposition']).toMatch(/^attachment; filename="Plan\.pdf"/);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['content-security-policy']).toContain('sandbox');
      expect(r.headers['cache-control']).toBe('private, no-store');
      expect((await download(PM, id, '?inline=1')).headers['content-disposition']).toMatch(/^inline;/);
      const txt = (await upload(PM, Buffer.from('<script>alert(1)</script>'), 'note.txt')).body.id;
      const t = await download(PM, txt, '?inline=1');
      expect(t.headers['content-type']).toContain('text/plain');
      expect(t.headers['content-disposition']).toMatch(/^attachment;/);          // plain text is never shown in place
    });

    it('refuses to send a file that no longer matches its record', async () => {
      const r = (await upload(PM, PNG, 'tamper.png')).body;
      const key = (await raw(`SELECT storage_key FROM files WHERE id = $1`, [r.id]))[0].storage_key;
      store().objects.get(key)!.data = Buffer.from('replaced');
      expect((await download(PM, r.id)).status).toBe(409);
      store().objects.delete(key);
      expect((await download(PM, r.id)).status).toBe(404);
    });
  });

  describe('Files on tasks', () => {
    it('go to whoever can open the task, and to nobody else', async () => {
      const task = await taskId();
      const up = (await upload(PM, PDF, 'Survey plan.pdf')).body;
      const a = await c.post(PM, `/tasks/${task}/attachments`, { file_ref: up.ref });
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ file_name: 'Survey plan.pdf', mime_type: 'application/pdf', size_bytes: PDF.length, file_ref: up.ref });
      const detail = (await c.get(PROP, `/tasks/${task}`)).body;
      expect(detail.attachments[0]).toMatchObject({ file_name: 'Survey plan.pdf', download_url: `/files/${up.id}/download` });
      expect((await download(PROP, up.id)).body.equals(PDF)).toBe(true);          // a member of the project
      expect((await download(COO, up.id)).status).toBe(200);
      // the file follows the task's own visibility, whoever that includes
      for (const who of [S1, STAFF, HR, COO, PROP]) expect([who, (await download(who, up.id)).status]).toEqual([who, (await c.get(who, `/tasks/${task}`)).status]);
      for (const who of [S1, STAFF]) expect((await download(who, up.id)).status).toBe(404);
      expect((await c.get(S1, `/files/${up.id}`)).status).toBe(404);
      expect((await c.get(PROP, `/files/${up.id}`)).body).toMatchObject({ attached: true, owner_type: 'task' });
    });

    it('cannot be taken from someone else, or used twice for different records', async () => {
      const task = await taskId();
      const theirs = (await upload(PROP, PDF, 'theirs.pdf')).body;
      expect((await c.post(PM, `/tasks/${task}/attachments`, { file_ref: theirs.ref })).status).toBe(404);
      const mine = (await upload(PM, PDF, 'mine.pdf')).body;
      expect((await c.post(PM, `/tasks/${task}/attachments`, { file_ref: mine.ref })).status).toBe(201);
      const other = (await raw(`SELECT id FROM tasks WHERE id <> $1 LIMIT 1`, [task]))[0].id;
      expect((await c.post(PM, `/tasks/${other}/attachments`, { file_ref: mine.ref })).status).toBe(409);
      expect((await c.post(PM, `/tasks/${task}/attachments`, { file_ref: 'file:00000000-0000-0000-0000-000000000000' })).status).toBe(404);
    });

    it('still takes a link to a file kept elsewhere, but then needs a name', async () => {
      const task = await taskId();
      expect((await c.post(PM, `/tasks/${task}/attachments`, { file_ref: 'https://drive.example.com/x' })).status).toBe(400);
      const ok = await c.post(PM, `/tasks/${task}/attachments`, { file_ref: 'https://drive.example.com/x', file_name: 'Shared drive copy' });
      expect(ok.status).toBe(201);
      expect((await c.get(PM, `/tasks/${task}`)).body.attachments.find((a: any) => a.file_name === 'Shared drive copy').download_url).toBe('https://drive.example.com/x');
    });
  });

  describe('HR documents', () => {
    it('can be opened by the employee and by HR, and every download by HR is recorded', async () => {
      const emp = (await raw(`SELECT id FROM employees WHERE user_id = $1`, [await uid(STAFF)]))[0].id;
      const up = (await upload(HR, PDF, 'Contract.pdf')).body;
      const d = await c.post(HR, `/hr/employees/${emp}/documents`, { doc_type: 'contract', title: 'Employment contract', file_ref: up.ref });
      expect(d.status).toBe(201);
      expect(d.body).toMatchObject({ file_name: 'Contract.pdf', mime_type: 'application/pdf' });
      expect((await download(STAFF, up.id)).status).toBe(200);
      expect((await download(HR, up.id)).status).toBe(200);
      for (const who of [S1, PM, FIN1]) expect((await download(who, up.id)).status).toBe(404);
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'file.downloaded' AND entity_id = $1`, [up.id]))[0].n).toBe(2);
      const list = (await c.get(STAFF, `/hr/employees/${emp}/documents`)).body.data;
      expect(list[0].download_url).toBe(`/files/${up.id}/download`);
    });
  });

  describe('Payment proof', () => {
    it('is attached to an offline payment and visible to Finance only', async () => {
      const sale = (await raw(`SELECT id FROM sales WHERE status = 'active' AND price_kobo - paid_kobo > 5000000 ORDER BY sale_no LIMIT 1`))[0].id;
      const slip = (await upload(FIN1, PNG, 'teller.png')).body;
      expect((await c.post(FIN1, '/finance/offline-payments', { sale_id: sale, amount_kobo: 1_000_00, channel: 'bank_lodgement', proof_file: 'not-a-ref' })).status).toBe(400);
      const p = await c.post(FIN1, '/finance/offline-payments', { sale_id: sale, amount_kobo: 1_000_00, channel: 'bank_lodgement', proof_file: slip.ref });
      expect(p.status).toBe(201);
      expect(p.body.payment.proof_url).toBe(slip.ref);
      expect((await download(FIN2, slip.id)).status).toBe(200);
      expect((await download(COO, slip.id)).status).toBe(200);
      for (const who of [STAFF, PM]) expect((await download(who, slip.id)).status).toBe(404);
      // someone else's slip cannot be used
      const foreign = (await upload(S1, PNG, 'foreign.png')).body;
      expect((await c.post(FIN1, '/finance/offline-payments', { sale_id: sale, amount_kobo: 1_000_00, channel: 'cash', proof_file: foreign.ref })).status).toBe(404);
    });
  });

  describe('Chat attachments', () => {
    it('can be opened by whoever can read the message', async () => {
      const [s2, mgr] = [await uid(S2), await uid(MGR)];
      const room = (await c.post(S1, '/chat/channels', { kind: 'private', name: 'Files room', member_ids: [s2] })).body;
      const up = (await upload(S1, PNG, 'site.png')).body;
      const m = await c.post(S1, `/chat/channels/${room.id}/messages`, { body: 'Photo from the site', attachments: [{ file_id: up.id }] });
      expect(m.status).toBe(201);
      expect(m.body.attachments[0]).toMatchObject({ name: 'site.png', content_type: 'image/png', download_url: `/files/${up.id}/download` });
      expect((await download(S2, up.id)).status).toBe(200);
      expect((await download(MGR, up.id)).status).toBe(404);
      const pub = (await c.post(S1, '/chat/channels', { kind: 'public', name: 'Open files room' })).body;
      const up2 = (await upload(S1, PDF, 'notice.pdf')).body;
      await c.post(S1, `/chat/channels/${pub.id}/messages`, { body: 'Notice', attachments: [{ file_id: up2.id }] });
      expect((await download(MGR, up2.id)).status).toBe(200);
      expect((await c.post(S1, `/chat/channels/${pub.id}/messages`, { body: 'Bad', attachments: [{}] })).status).toBe(400);
      void mgr;
    });
  });

  describe('Learning files', () => {
    it('serves materials to the cohort and submissions to their author and the markers', async () => {
      const prog = (await c.get(HR, '/learning/programmes')).body.data.find((p: any) => p.title === 'Client Excellence').id;
      const mat = (await upload(HR, PDF, 'handout.pdf')).body;
      expect((await c.post(HR, `/learning/programmes/${prog}/materials`, { title: 'Session handout', kind: 'document', url: mat.ref })).status).toBe(201);
      expect((await download(S1, mat.id)).status).toBe(200);
      const list = (await c.get(S1, `/learning/programmes/${prog}/materials`)).body.data.find((m: any) => m.title === 'Session handout');
      expect(list.download_url).toBe(`/files/${mat.id}/download`);
      const a = (await c.get(S1, `/learning/assignments?programme_id=${prog}`)).body.data.find((x: any) => x.title.startsWith('Write up a client'));
      const work = (await upload(S1, PDF, 'my-writeup.pdf')).body;
      const sub = await c.post(S1, `/learning/assignments/${a.id}/submit`, { url: work.ref });
      expect(sub.status).toBe(201);
      expect(sub.body.download_url).toBe(`/files/${work.id}/download`);
      expect((await download(HR, work.id)).status).toBe(200);
      expect((await download(S1, work.id)).status).toBe(200);
      expect((await download(S2, work.id)).status).toBe(404);
      expect((await c.post(S1, `/learning/assignments/${a.id}/submit`, { url: 'ftp://nope' })).status).toBe(400);
    });
  });

  describe('Deleting and housekeeping', () => {
    it('lets the uploader delete a file only before it is attached; IT can always', async () => {
      const free = (await upload(S1, PDF, 'draft.pdf')).body;
      expect((await c.http.delete(`/files/${free.id}`).set('authorization', `Bearer ${await c.as(S2)}`)).status).toBe(403);
      expect((await c.http.delete(`/files/${free.id}`).set('authorization', `Bearer ${await c.as(S1)}`)).body.deleted).toBe(true);
      expect((await download(S1, free.id)).status).toBe(404);
      expect(store().objects.size).toBeGreaterThan(0);
      const task = await taskId();
      const kept = (await upload(PM, PDF, 'kept.pdf')).body;
      await c.post(PM, `/tasks/${task}/attachments`, { file_ref: kept.ref });
      expect((await c.http.delete(`/files/${kept.id}`).set('authorization', `Bearer ${await c.as(PM)}`)).status).toBe(403);
      expect((await c.http.delete(`/files/${kept.id}`).set('authorization', `Bearer ${await c.as(ADMIN)}`)).body.deleted).toBe(true);
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'file.deleted' AND entity_id = $1`, [kept.id]))[0].n).toBe(1);
    });

    it('reports storage use to IT only', async () => {
      const u = await c.get(ADMIN, '/files/admin/usage');
      expect(u.status).toBe(200);
      expect(u.body).toMatchObject({ driver: 'memory' });
      expect(u.body.files).toBeGreaterThan(5);
      expect(u.body.by_owner.map((o: any) => o.owner_type)).toEqual(expect.arrayContaining(['task', 'unattached']));
      for (const who of [HR, COO, PM]) expect((await c.get(who, '/files/admin/usage')).status).toBe(403);
    });

    it('throws away files nobody took within a day, and keeps attached ones', async () => {
      const old = (await upload(S2, PDF, 'forgotten.pdf')).body, fresh = (await upload(S2, PDF, 'recent.pdf')).body;
      const task = await taskId();
      const attached = (await upload(PM, PDF, 'attached-old.pdf')).body;
      await c.post(PM, `/tasks/${task}/attachments`, { file_ref: attached.ref });
      await raw(`UPDATE files SET created_at = now() - interval '25 hours' WHERE id = ANY($1::uuid[])`, [[old.id, attached.id]]);
      const key = (await raw(`SELECT storage_key FROM files WHERE id = $1`, [old.id]))[0].storage_key;
      const out = await c.db.runInTenant(await c.companyId(), undefined, () => c.app.get(FilesService).runJobs());
      expect(out.purged).toBeGreaterThanOrEqual(1);
      expect(store().objects.has(key)).toBe(false);
      expect((await download(S2, old.id)).status).toBe(404);
      expect((await download(S2, fresh.id)).status).toBe(200);
      expect((await download(PM, attached.id)).status).toBe(200);
      expect(JSON.stringify(await c.app.get(JobsService).tick())).toContain('"files"');
    });
  });
});
