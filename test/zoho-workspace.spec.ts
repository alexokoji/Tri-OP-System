import http from 'node:http';
import { AddressInfo } from 'node:net';
import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', SM = 'sales.manager@triconna.demo', STAFF = 'staff@triconna.demo';

/** A stand-in for Zoho: the token address, WorkDrive's API and its download address. */
describe('Workspace (Zoho WorkDrive)', () => {
  let c: Ctx; let z: http.Server; const seen: string[] = []; let bodies: any[] = []; let revoked = false; let uploadedParent = '';
  const items: Record<string, any[]> = { root1: [{ id: 'f1', attributes: { parent_id: 'root1', name: 'Contracts', is_folder: true, type: 'folder', modified_time_in_millisecond: 1767000000000 } }, { id: 'd1', attributes: { parent_id: 'root1', name: 'Brochure.pdf', type: 'file', is_folder: false, extn: 'pdf', storage_info: { size_in_bytes: 1234 }, modified_time_in_millisecond: 1767100000000, permalink: 'https://workdrive.zoho.com/file/d1' } }, { id: 'd2', attributes: { parent_id: 'root1', name: 'Notes.txt', type: 'file', is_folder: false, storage_info: { size_in_bytes: 9 } } }] };

  beforeAll(async () => {
    z = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x'); seen.push(req.method + ' ' + u.pathname); const auth = String(req.headers.authorization ?? '');
      const chunks: Buffer[] = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8'); res.setHeader('content-type', 'application/json');
        if (u.pathname === '/oauth/v2/token/revoke') { revoked = true; return res.end('{}'); }
        if (u.pathname === '/oauth/v2/token') {
          const p = new URLSearchParams(raw);
          if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'GOOD-CODE' ? res.end(JSON.stringify({ access_token: 'AT-1', refresh_token: 'RT-1', expires_in: 3600 })) : res.end(JSON.stringify({ error: 'invalid_code' }));
          return p.get('refresh_token') === 'RT-1' ? res.end(JSON.stringify({ access_token: 'AT-2', expires_in: 3600 })) : res.end(JSON.stringify({ error: 'invalid_token' }));
        }
        if (u.pathname.startsWith('/dl/')) { res.setHeader('content-type', 'text/plain'); return res.end('hello zoho'); }
        if (!/^Zoho-oauthtoken AT-/.test(auth)) { res.statusCode = 401; return res.end(JSON.stringify({ errors: [{ title: 'INVALID_OAUTHTOKEN' }] })); }
        if (u.pathname === '/users/me') return res.end(JSON.stringify({ data: { id: 'U1', attributes: { email_id: 'files@triconna.com', display_name: 'Triconna Files' } } }));
        if (u.pathname === '/users/U1/teams') return res.end(JSON.stringify({ data: [{ id: 'T1', attributes: { name: 'Triconna' } }] }));
        if (u.pathname === '/teams/T1/workspaces') return res.end(JSON.stringify({ data: [{ id: 'root1', attributes: { name: 'Company files' } }] }));
        if (u.pathname === '/users/U1/privatespace') { res.statusCode = 404; return res.end('{}'); }
        const m = u.pathname.match(/^\/files\/([^/]+)\/files$/); if (m && req.method === 'GET') return res.end(JSON.stringify({ data: items[m[1]] ?? [] }));
        const one = u.pathname.match(/^\/files\/([^/]+)$/);
        if (one && req.method === 'GET') { const f = Object.values(items).flat().find((x: any) => x.id === one[1]); if (!f) { res.statusCode = 404; return res.end(JSON.stringify({ errors: [{ title: 'Not found' }] })); } return res.end(JSON.stringify({ data: f })); }
        if (u.pathname === '/files' && req.method === 'POST') { const b = JSON.parse(raw); bodies.push(b); const a = b.data.attributes; return res.end(JSON.stringify({ data: { id: 'new1', attributes: { name: a.name, is_folder: !a.service_type, type: a.service_type ? 'writer' : 'folder', ...(a.service_type ? { permalink: 'https://writer.zoho.com/writer/open/new1' } : {}) } } })); }
        if (one && req.method === 'PATCH') { bodies.push(JSON.parse(raw)); return res.end(JSON.stringify({ data: { id: one[1], attributes: { name: JSON.parse(raw).data.attributes.name ?? 'x', type: 'file' } } })); }
        if (u.pathname === '/upload') { uploadedParent = /name="parent_id"\r\n\r\n([^\r]+)/.exec(raw)?.[1] ?? ''; return res.end(JSON.stringify({ data: [{ id: 'up1', attributes: { name: /filename="([^"]+)"/.exec(raw)?.[1] ?? 'f', type: 'file', is_folder: false } }] })); }
        if (u.pathname === '/teams/T1/records') { const q = u.searchParams.get('search[all]'); return res.end(JSON.stringify({ data: [{ id: 'd1', attributes: { parent_id: 'root1', name: 'Brochure.pdf', type: 'file', is_folder: false } }, { id: 'x9', attributes: { parent_id: 'f1', name: 'Secret contract.pdf', type: 'file', is_folder: false } }].filter((x) => x.attributes.name.toLowerCase().includes(String(q).toLowerCase())) })); }
        if (/\/trashedfiles$/.test(u.pathname)) return res.end(JSON.stringify({ data: [{ id: 'tr1', attributes: { name: 'Old draft.docx', type: 'file', is_folder: false } }] }));
        if (/^\/files\/[^/]+\/versions$/.test(u.pathname)) return res.end(JSON.stringify({ data: [{ id: 'v2', attributes: { version_number: 2, storage_info: { size_in_bytes: 2000 }, modified_time_in_millisecond: 1767200000000, modified_by: 'Ada' } }, { id: 'v1', attributes: { version_number: 1, storage_info: { size_in_bytes: 1500 } } }] }));
        if (u.pathname === '/permissions' && req.method === 'POST') { bodies.push(JSON.parse(raw)); return res.end(JSON.stringify({ data: { id: 'perm1' } })); }
        { const cp = u.pathname.match(/^\/files\/([^/]+)\/copy$/); if (cp && req.method === 'POST') { bodies.push(JSON.parse(raw)); return res.end(JSON.stringify({ data: [{ id: 'copy1', attributes: { name: 'Copy of file', type: 'file', is_folder: false } }] })); } }
        if (u.pathname === '/links') { bodies.push(JSON.parse(raw)); return res.end(JSON.stringify({ data: { attributes: { link: 'https://workdrive.zoho.com/link/abc' } } })); }
        res.statusCode = 404; res.end('{}');
      });
    });
    await new Promise<void>((r) => z.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(z.address() as AddressInfo).port}`;
    process.env.ZOHO_ACCOUNTS_URL = base; process.env.ZOHO_API_URL = base; process.env.ZOHO_DOWNLOAD_URL = base + '/dl';
    c = await boot();
  });
  afterAll(async () => { delete process.env.ZOHO_ACCOUNTS_URL; delete process.env.ZOHO_API_URL; delete process.env.ZOHO_DOWNLOAD_URL; await new Promise((r) => z.close(r)); await c.app.close(); });

  it('says it is not connected, and only the administrator may connect', async () => {
    const s = (await c.get(ADMIN, '/zoho/status')).body;
    expect(s).toMatchObject({ connected: false, configured: false }); expect(s.scopes).toContain('WorkDrive.files.ALL');
    expect((await c.get(ADMIN, '/zoho/roots')).status).toBe(503);
    expect((await c.post(SM, '/zoho/connect', { dc: 'com', client_id: '1000.ABC123', client_secret: 's', code: 'GOOD-CODE' })).status).toBe(403);
    expect((await c.get(STAFF, '/zoho/status')).status).toBe(403);
  });

  it('refuses a bad code plainly, then connects with a good one and keeps the secrets encrypted', async () => {
    const bad = await c.post(ADMIN, '/zoho/connect', { dc: 'com', client_id: '1000.ABC123', client_secret: 'sec', code: 'WRONG-CODE' });
    expect(bad.status).toBe(400); expect(bad.body.message).toMatch(/did not accept the code/i);
    const ok = await c.post(ADMIN, '/zoho/connect', { dc: 'com', client_id: '1000.ABC123', client_secret: 'sec', code: 'GOOD-CODE' });
    expect(ok.status).toBe(201); expect(ok.body).toMatchObject({ connected: true, account_email: 'files@triconna.com', team_name: 'Triconna', has_secret: true });
    const stored = JSON.stringify((await c.db.system(`SELECT settings->'zoho' AS z FROM companies`)).rows[0].z);
    expect(stored).not.toContain('RT-1'); expect(stored).not.toContain('"sec"');
    expect(JSON.stringify((await c.get(SM, '/zoho/status')).body)).not.toContain('client_id');       // only those who may connect see the client details
  });

  it('shows the team folders, lists a folder with folders first, and gives the details of one file', async () => {
    const r = (await c.get(SM, '/zoho/roots')).body;
    expect(r.roots).toEqual([{ id: 'root1', name: 'Company files', kind: 'team', level: 'upload' }]);
    const l = (await c.get(SM, '/zoho/folders/root1')).body;
    expect(l.items.map((x: any) => x.name)).toEqual(['Contracts', 'Brochure.pdf', 'Notes.txt']);
    expect(l.items[0]).toMatchObject({ folder: true }); expect(l.items[1]).toMatchObject({ folder: false, size: 1234, ext: 'pdf' }); expect(l.items[1].modified).toMatch(/^20\d\d-/);
    expect((await c.get(SM, '/zoho/items/d1')).body.name).toBe('Brochure.pdf');
    expect((await c.get(SM, '/zoho/items/nope')).status).toBe(502);
    expect((await c.get(SM, '/zoho/folders/bad%20id')).status).toBe(400);
  });

  it('downloads a file through Tri-OP, never showing anything but pictures and PDFs inline', async () => {
    const r = await c.http.get('/zoho/items/d2/download?inline=1').set('authorization', `Bearer ${await c.as(SM)}`);
    expect(r.status).toBe(200); expect(r.text).toBe('hello zoho');
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="Notes.txt"/);            // a text file is a download, not shown by the browser
    expect(r.headers['content-security-policy']).toMatch(/sandbox/);
    expect((await c.http.get('/zoho/items/d2/download').set('authorization', `Bearer ${await c.as(STAFF)}`)).status).toBe(403);
  });

  it('uploads, creates folders, renames, trashes and shares, each only for those who may', async () => {
    const up = await c.http.post('/zoho/upload').set('authorization', `Bearer ${await c.as(ADMIN)}`).field('folder_id', 'root1').attach('file', Buffer.from('abc'), 'Plan.txt');
    expect(up.status).toBe(201); expect(up.body.name).toBe('Plan.txt'); expect(uploadedParent).toBe('root1');
    expect((await c.post(ADMIN, '/zoho/folders', { parent_id: 'root1', name: 'Reports' })).body.name).toBe('Reports');
    expect(bodies.at(-1).data.attributes).toEqual({ name: 'Reports', parent_id: 'root1' });
    expect((await c.patch(ADMIN, '/zoho/items/d2', { name: 'Notes 2.txt' })).body.name).toBe('Notes 2.txt');
    expect((await c.delete(ADMIN, '/zoho/items/d2')).body.trashed).toBe(true);
    expect(bodies.at(-1).data.attributes).toEqual({ status: '51' });
    expect((await c.post(ADMIN, '/zoho/items/d2/share', {})).body.url).toBe('https://workdrive.zoho.com/link/abc');
    expect((await c.post(ADMIN, '/zoho/items/d1/share', {})).body.url).toBe('https://workdrive.zoho.com/file/d1');         // an existing link is reused
    expect((await c.post(SM, '/zoho/folders', { parent_id: 'root1', name: 'Sales material' })).status).toBe(201);     // upload level may add
    expect((await c.delete(SM, '/zoho/items/d1')).status).toBe(403);                                              // but not delete
    const audit = (await c.db.system(`SELECT action FROM audit_log WHERE action LIKE 'workspace.%'`)).rows.map((r: any) => r.action);
    expect(audit).toEqual(expect.arrayContaining(['workspace.zoho_connected', 'workspace.uploaded', 'workspace.folder_created', 'workspace.trashed', 'workspace.link_created']));
  });

  it('makes a new document, spreadsheet or presentation in Zoho and gives the link to open it', async () => {
    const w = (await c.post(ADMIN, '/zoho/documents', { parent_id: 'root1', name: 'Board minutes', kind: 'writer' })).body;
    expect(w).toMatchObject({ name: 'Board minutes', url: 'https://writer.zoho.com/writer/open/new1' }); expect(bodies.at(-1).data.attributes).toEqual({ name: 'Board minutes', parent_id: 'root1', service_type: 'zw' });
    await c.post(ADMIN, '/zoho/documents', { parent_id: 'root1', name: 'Budget', kind: 'sheet' }); expect(bodies.at(-1).data.attributes.service_type).toBe('zohosheet');
    await c.post(ADMIN, '/zoho/documents', { parent_id: 'root1', name: 'Pitch', kind: 'show' }); expect(bodies.at(-1).data.attributes.service_type).toBe('zohoshow');
    expect((await c.post(ADMIN, '/zoho/documents', { parent_id: 'root1', name: 'x', kind: 'video' })).status).toBe(400);
  });

  it('copies a file between Tri-OP\'s documents and Zoho, in both directions', async () => {
    const t = await c.as(ADMIN);
    const f = (await c.http.post('/files').set('authorization', `Bearer ${t}`).attach('file', Buffer.from('Quarterly notes\n'), 'notes.txt')).body;
    uploadedParent = '';
    expect((await c.post(ADMIN, '/zoho/send', { file_id: f.id, folder_id: 'f1' })).status).toBe(201); expect(uploadedParent).toBe('f1');
    const saved = await c.post(ADMIN, '/zoho/items/d2/save-to-documents', {});
    expect(saved.status).toBe(201); expect(saved.body.title).toBe('Notes');
    expect((await c.get(ADMIN, '/library')).body.data.some((d: any) => d.title === 'Notes')).toBe(true);
  });

  it('moves, copies and restores, and takes the share link options', async () => {
    expect((await c.post(ADMIN, '/zoho/items/d1/move', { to: 'f1' })).status).toBe(201);
    expect(bodies.at(-1).data.attributes).toEqual({ parent_id: 'f1' });
    expect((await c.post(ADMIN, '/zoho/items/d1/move', { to: 'd1' })).status).toBe(400);                         // not into itself
    expect((await c.post(ADMIN, '/zoho/items/d1/copy', { to: 'f1' })).body.name).toBe('Copy of file');
    expect(bodies.at(-1).data.attributes).toEqual({ resource_id: 'f1' });
    expect((await c.post(ADMIN, '/zoho/items/d2/restore', {})).body.restored).toBe(true); expect(bodies.at(-1).data.attributes).toEqual({ status: '1' });
    expect((await c.post(ADMIN, '/zoho/items/d2/share', { allow_download: false, expires: '2027-03-01' })).body.url).toBe('https://workdrive.zoho.com/link/abc');
    expect(bodies.at(-1).data.attributes).toMatchObject({ allow_download: false, expiration_date: '2027-03-01', role_id: '34' });
    expect((await c.post(ADMIN, '/zoho/items/d2/share', { expires: 'tomorrow' })).status).toBe(400);
  });

  it('keeps folders to the people named on them: others do not see them, and an executive gets nothing for free', async () => {
    const FIN = 'finance1@triconna.demo', COO = 'coo@triconna.demo';
    expect((await c.get(COO, '/zoho/roots')).body.roots.map((r: any) => r.id)).toEqual(['root1']);               // no rules yet: the role's permission decides
    const set = await c.put(ADMIN, '/zoho/access/root1', { name: 'Company files', rules: [{ kind: 'role', target_id: 'finance_officer', level: 'view' }, { kind: 'role', target_id: 'sales_manager', level: 'upload' }] });
    expect(set.status).toBe(200); expect(set.body.own).toHaveLength(2);
    expect((await c.get(COO, '/zoho/roots')).body.roots).toEqual([]);                                             // named roles only
    expect((await c.get(COO, '/zoho/folders/root1')).status).toBe(403);
    expect((await c.get(COO, '/zoho/items/d1/download')).status).toBe(403);
    expect((await c.get(FIN, '/zoho/roots')).body.roots).toEqual([{ id: 'root1', name: 'Company files', kind: 'team', level: 'view' }]);
    expect((await c.get(FIN, '/zoho/folders/root1')).body.level).toBe('view');
    expect((await c.post(FIN, '/zoho/folders', { parent_id: 'root1', name: 'Nope' })).status).toBe(403);         // view only: it may not add
    expect((await c.get(SM, '/zoho/folders/root1')).body.items.length).toBe(3);
    expect((await c.get(ADMIN, '/zoho/roots')).body.roots).toHaveLength(1);                                       // whoever looks after Workspace sees everything
    // a folder inside can have its own, stricter rules, and is then hidden from the rest
    expect((await c.put(ADMIN, '/zoho/access/f1', { name: 'Contracts', rules: [{ kind: 'role', target_id: 'finance_officer', level: 'manage' }] })).status).toBe(200);
    expect((await c.get(SM, '/zoho/folders/root1')).body.items.map((i: any) => i.name)).not.toContain('Contracts');
    expect((await c.get(FIN, '/zoho/folders/root1')).body.items.find((i: any) => i.name === 'Contracts').level).toBe('manage');
    expect((await c.get(SM, '/zoho/folders/f1')).status).toBe(403);
    // the rules screen: only those who manage the folder
    expect((await c.get(FIN, '/zoho/access/root1')).status).toBe(403);
    expect((await c.get(ADMIN, '/zoho/access/overview')).body.map((f: any) => f.name).sort()).toEqual(['Company files', 'Contracts']);
    expect((await c.put(ADMIN, '/zoho/access/f1', { name: 'Contracts', rules: [{ kind: 'role', target_id: 'no_such_role', level: 'view' }] })).status).toBe(400);
    // taking the rules off returns the folder to the role permissions
    await c.put(ADMIN, '/zoho/access/root1', { name: 'Company files', rules: [] }); await c.put(ADMIN, '/zoho/access/f1', { name: 'Contracts', rules: [] });
    expect((await c.get(COO, '/zoho/roots')).body.roots).toHaveLength(1);
    const audit = (await c.db.system(`SELECT action FROM audit_log WHERE action = 'workspace.access_changed'`)).rows;
    expect(audit.length).toBeGreaterThanOrEqual(4);
  });

  it('searches all of Workspace but shows only what the person may open, lists the trash and versions, adds a version, and invites a named person', async () => {
    const FIN = 'finance1@triconna.demo';
    expect((await c.get(ADMIN, '/zoho/search?q=co')).body.items.map((i: any) => i.name)).toEqual(['Secret contract.pdf']);
    expect((await c.get(ADMIN, '/zoho/search?q=a')).status).toBe(400);
    await c.put(ADMIN, '/zoho/access/f1', { name: 'Contracts', rules: [{ kind: 'role', target_id: 'finance_officer', level: 'view' }] });
    expect((await c.get(SM, '/zoho/search?q=pdf')).body.items.map((i: any) => i.name)).toEqual(['Brochure.pdf']);        // the Contracts folder is not theirs
    expect((await c.get(FIN, '/zoho/search?q=pdf')).body.items).toHaveLength(2);
    await c.put(ADMIN, '/zoho/access/f1', { name: 'Contracts', rules: [] });
    expect((await c.get(ADMIN, '/zoho/folders/root1/trash')).body.items[0].name).toBe('Old draft.docx');
    expect((await c.get(SM, '/zoho/folders/root1/trash')).status).toBe(403);
    const v = (await c.get(SM, '/zoho/items/d1/versions')).body.versions; expect(v.map((x: any) => x.number)).toEqual([2, 1]); expect(v[0]).toMatchObject({ size: 2000, by: 'Ada' });
    uploadedParent = '';
    const nv = await c.http.post('/zoho/items/d1/versions').set('authorization', `Bearer ${await c.as(ADMIN)}`).attach('file', Buffer.from('new text'), 'whatever.txt');
    expect(nv.status).toBe(201); expect(nv.body.name).toBe('Brochure.pdf'); expect(uploadedParent).toBe('root1');
    expect((await c.post(ADMIN, '/zoho/items/d1/invite', { email: 'partner@example.com', role: 'edit' })).body.ok).toBe(true);
    expect(bodies.at(-1).data.attributes).toMatchObject({ resource_id: 'd1', shared_type: 'personal', email_id: 'partner@example.com', role_id: '5' });
    expect((await c.post(SM, '/zoho/items/d1/invite', { email: 'partner@example.com', role: 'view' })).status).toBe(403);
    expect((await c.post(ADMIN, '/zoho/items/d1/invite', { email: 'not-an-email', role: 'view' })).status).toBe(400);
  });

  it('disconnects and forgets the keys', async () => {
    expect((await c.post(ADMIN, '/zoho/disconnect', {})).body.connected).toBe(false);
    expect(revoked).toBe(true);
    expect((await c.db.system(`SELECT settings ? 'zoho' AS has FROM companies`)).rows[0].has).toBe(false);
    expect((await c.get(ADMIN, '/zoho/roots')).status).toBe(503);
  });
});

