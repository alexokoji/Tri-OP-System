import { boot, Ctx } from './helpers';

/** The main administrator permanently deletes users together with everything they created. */
const ROOT = 'admin@triconna.demo', SALES = 'sales1@triconna.demo', FIN = 'finance1@triconna.demo', COO = 'coo@triconna.demo';

describe('Deleting users for good', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const users = async () => (await c.get(ROOT, '/admin/users')).body.data as any[];
  const idOf = async (email: string) => (await users()).find((u) => u.email === email).id;
  const count = async (sql: string, p: any[] = []) => Number((await c.db.system(sql, p)).rows[0].n);

  it('marks the first Super Admin as the main administrator, and nobody can delete or disable that account', async () => {
    const list = await users(); const root = list.find((u) => u.email === ROOT);
    expect(root.is_root_admin).toBe(true); expect(list.filter((u) => u.is_root_admin)).toHaveLength(1);
    const other = (await c.post(ROOT, '/admin/users', { email: 'second.admin@triconna.demo', full_name: 'Second Admin', role_keys: ['super_admin'], password: 'TriOP-Demo-2026!' })).body;
    expect((await c.as('second.admin@triconna.demo'))).toBeTruthy();
    const pw = (await c.post(ROOT, '/admin/users', { email: 'temp.person@triconna.demo', full_name: 'Temp Person', role_keys: ['staff'] })).body; expect(pw.id).toBeTruthy();
    // the other Super Admin cannot delete, purge, disable or reset the main administrator
    expect((await c.delete('second.admin@triconna.demo', `/admin/users/${root.id}`)).status).toBe(409);
    expect((await c.patch('second.admin@triconna.demo', `/admin/users/${root.id}`, { status: 'disabled' })).status).toBe(409);
    expect((await c.patch('second.admin@triconna.demo', `/admin/users/${root.id}/password`, { password: 'Another-Strong-1!' })).status).toBe(403);
    expect((await c.post('second.admin@triconna.demo', '/admin/users/purge/preview', { user_ids: [pw.id] })).status).toBe(403);       // only the main administrator may purge
    // and not even the main administrator can purge themselves
    expect((await c.post(ROOT, '/admin/users/purge/preview', { user_ids: [root.id] })).status).toBe(409);
    expect(other.id).toBeTruthy();
  });

  it('previews exactly what would go without changing anything, then deletes it after the typed confirmation', async () => {
    const id = await idOf(SALES);
    const leads = await count(`SELECT count(*)::int AS n FROM leads WHERE created_by = $1 OR assigned_to = $1`, [id]);
    const pre = await c.post(ROOT, '/admin/users/purge/preview', { user_ids: [id] });
    expect(pre.status).toBe(201); expect(pre.body.users).toEqual([expect.objectContaining({ id, email: SALES })]);
    expect(pre.body.deleted.total).toBeGreaterThan(0); expect(pre.body.deleted.areas.length).toBeGreaterThan(0);
    expect(await count(`SELECT count(*)::int AS n FROM users WHERE id = $1`, [id])).toBe(1);                      // a preview deletes nothing
    expect(await count(`SELECT count(*)::int AS n FROM leads WHERE created_by = $1 OR assigned_to = $1`, [id])).toBe(leads);
    expect((await c.post(ROOT, '/admin/users/purge', { user_ids: [id], confirm: 'delete' })).status).toBe(400);   // wrong phrase
    expect((await c.post(SALES, '/admin/users/purge', { user_ids: [id], confirm: 'DELETE 1 USER' })).status).toBe(403);
    const journals = await count(`SELECT count(*)::int AS n FROM journals`);
    const done = await c.post(ROOT, '/admin/users/purge', { user_ids: [id], confirm: 'DELETE 1 USER' });
    expect(done.status).toBe(201); expect(done.body.records_deleted).toBe(pre.body.deleted.total);                // what the preview said is what happened
    expect(await count(`SELECT count(*)::int AS n FROM users WHERE id = $1`, [id])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM leads WHERE created_by = $1`, [id])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM journals`)).toBe(journals);                                // the ledger is never touched
    expect((await c.post(SALES, '/auth/login', { email: SALES, password: 'TriOP-Demo-2026!' })).status).toBeGreaterThanOrEqual(400);
    const audit = (await c.get(ROOT, '/audit?action=users.purged')).body;
    expect(JSON.stringify(audit)).toContain('users.purged');
  });

  it('deletes many users at once, and every other person is left able to work', async () => {
    const all = (await users()).filter((u) => !u.is_root_admin && u.email !== 'second.admin@triconna.demo');
    const ids = all.map((u: any) => u.id);
    const snap = async () => JSON.stringify(await Promise.all(['users', 'leads', 'clients', 'sales', 'tasks', 'employees', 'expense_requisitions', 'chat_messages', 'approval_requests', 'files', 'journals', 'audit_log'].map((t) => count(`SELECT count(*)::int AS n FROM ${t}`))));
    const before = await snap();
    const made = async () => (await count(`SELECT count(*)::int AS n FROM clients`)) + (await count(`SELECT count(*)::int AS n FROM leads`)) + (await count(`SELECT count(*)::int AS n FROM employees`));
    const madeBefore = await made();
    const pre = await c.post(ROOT, '/admin/users/purge/preview', { user_ids: ids });
    expect(pre.status).toBe(201); expect(pre.body.users.length + pre.body.skipped.length).toBe(ids.length);
    expect(await snap()).toBe(before);                                                                              // even for everyone at once, a preview changes nothing
    expect(await count(`SELECT count(*)::int AS n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'O'`)).toBe(0);   // and every rule is still switched on
    expect(pre.body.deleted.areas.map((a: any) => a.area)).toEqual(expect.arrayContaining(['Sales and CRM', 'HR']));
    expect(pre.body.kept.ledger_entries).toBeGreaterThan(0);
    const phrase = `DELETE ${pre.body.users.length} ${pre.body.users.length === 1 ? 'USER' : 'USERS'}`;
    const done = await c.post(ROOT, '/admin/users/purge', { user_ids: ids, confirm: phrase });
    expect(done.status).toBe(201); expect(done.body.records_deleted).toBe(pre.body.deleted.total);
    expect(await count(`SELECT count(*)::int AS n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'O'`)).toBe(0);
    expect(await made()).toBeLessThan(madeBefore);                                                                 // what they made is gone
    expect(await count(`SELECT count(*)::int AS n FROM journals`)).toBeGreaterThan(0);                           // the books are kept
    expect(await count(`SELECT count(*)::int AS n FROM audit_log`)).toBeGreaterThan(0);
    // the audit chain is still unbroken after all of this
    expect((await c.get(ROOT, '/audit/verify')).body).toMatchObject({ intact: true });
    const left = await users();
    expect(left.some((u) => u.is_root_admin)).toBe(true); expect(left.some((u) => u.email === 'second.admin@triconna.demo')).toBe(true);
    expect(left.length).toBe(2 + done.body.skipped.length);
    expect((await c.get(ROOT, '/admin/users')).status).toBe(200);
    // new people can be added and start from a clean slate
    const fresh = await c.post(ROOT, '/admin/users', { email: 'new.person@triconna.demo', full_name: 'New Person', role_keys: ['staff'] });
    expect(fresh.status).toBe(201);
  });
});
