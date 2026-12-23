import { boot, Ctx } from './helpers';

const PM = 'pm@triconna.demo', STAFF = 'staff@triconna.demo';

describe('Finished tasks and the archive', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const find = async (id: string, who = PM) => ((await c.get(who, '/tasks?status=open,in_progress,in_review,blocked,done&page_size=200')).body.data as any[]).find((t) => t.id === id);

  it('keeps a finished task in the lists, flagged as not archived, until it is a week old or someone archives it', async () => {
    const t = (await c.post(PM, '/tasks', { title: 'Prepare the allocation letters' })).body;
    expect((await find(t.id)).archived).toBe(false);
    expect((await c.post(PM, `/tasks/${t.id}/archive`)).status).toBe(409);                       // an open task cannot be archived
    expect((await c.patch(PM, `/tasks/${t.id}`, { status: 'done' })).status).toBe(200);
    expect(await find(t.id)).toMatchObject({ status: 'done', archived: false });
    // a week later it moves there by itself
    await c.db.system(`UPDATE tasks SET completed_at = now() - interval '8 days' WHERE id = $1`, [t.id]);
    expect((await find(t.id)).archived).toBe(true);
    // reopening brings it back to the working views
    expect((await c.patch(PM, `/tasks/${t.id}`, { status: 'open' })).status).toBe(200);
    expect(await find(t.id)).toMatchObject({ status: 'open', archived: false });
  });

  it('archives on request, restores by reopening, and still deletes', async () => {
    const t = (await c.post(PM, '/tasks', { title: 'Send the site map to the surveyor' })).body;
    await c.patch(PM, `/tasks/${t.id}`, { status: 'done' });
    expect((await c.post(PM, `/tasks/${t.id}/archive`)).status).toBeLessThan(300);
    expect((await find(t.id)).archived).toBe(true);
    await c.patch(PM, `/tasks/${t.id}`, { status: 'open' });
    expect((await find(t.id)).archived).toBe(false);
    await c.patch(PM, `/tasks/${t.id}`, { status: 'done' }); await c.post(PM, `/tasks/${t.id}/archive`);
    expect((await c.delete(PM, `/tasks/${t.id}`)).status).toBeLessThan(300);                       // delete for good (recycle bin) from the archive
    expect(await find(t.id)).toBeUndefined();
    // someone who cannot see the task cannot archive it
    const other = (await c.post(PM, '/tasks', { title: 'Private to the manager' })).body; await c.patch(PM, `/tasks/${other.id}`, { status: 'done' });
    expect([403, 404]).toContain((await c.post(STAFF, `/tasks/${other.id}/archive`)).status);
  });
});
