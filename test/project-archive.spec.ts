import { boot, Ctx } from './helpers';

const PM = 'pm@triconna.demo', STAFF = 'staff@triconna.demo';

describe('Finished projects and the archive', () => {
  let c: Ctx; let seq = 0;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const mk = async () => (await c.post(PM, '/projects', { name: `Archive project ${++seq}` })).body;
  const find = async (id: string) => ((await c.get(PM, '/projects')).body.data as any[]).find((p) => p.id === id);

  it('keeps a completed project in the list until it is a month old or someone archives it, and restores it by changing its status', async () => {
    const p = await mk();
    expect((await c.post(PM, `/projects/${p.id}/archive`)).status).toBe(409);                      // an active project cannot be archived
    expect((await c.post(PM, `/projects/${p.id}/status`, { status: 'completed', force: true })).status).toBeLessThan(300);
    expect(await find(p.id)).toMatchObject({ status: 'completed', archived: false });
    await c.db.system(`UPDATE projects SET completed_at = now() - interval '31 days' WHERE id = $1`, [p.id]);
    expect((await find(p.id)).archived).toBe(true);                                                  // moved by itself
    expect((await c.post(PM, `/projects/${p.id}/status`, { status: 'active' })).status).toBeLessThan(300);
    expect(await find(p.id)).toMatchObject({ status: 'active', archived: false });                    // restored
  });

  it('archives on request, and deletes only from the archive, taking its tasks with it', async () => {
    const p = await mk();
    const t = (await c.post(PM, '/tasks', { title: 'Task inside the archived project', project_id: p.id })).body;
    expect((await c.delete(PM, `/projects/${p.id}`)).status).toBe(409);                              // not archived yet
    await c.post(PM, `/projects/${p.id}/status`, { status: 'completed', force: true });
    expect((await c.delete(PM, `/projects/${p.id}`)).status).toBe(409);                              // completed but not archived
    expect((await c.post(PM, `/projects/${p.id}/archive`)).status).toBeLessThan(300);
    expect((await find(p.id)).archived).toBe(true);
    expect((await c.delete(STAFF, `/projects/${p.id}`)).status).toBeGreaterThanOrEqual(403);        // only the owner or an editor
    expect((await c.delete(PM, `/projects/${p.id}`)).status).toBeLessThan(300);
    expect(await find(p.id)).toBeUndefined();
    expect((await c.get(PM, `/projects/${p.id}`)).status).toBe(404);
    expect((await c.get(PM, `/tasks/${t.id}`)).status).toBe(404);
    const audit = (await c.db.system(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'project.deleted' AND entity_id = $1`, [p.id])).rows[0] as any;
    expect(audit.n).toBe(1);
  });
});
