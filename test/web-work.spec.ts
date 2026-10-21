import { boot, Ctx } from './helpers';

/** Endpoints and fields the tasks and projects screens rely on. */
describe('Web interface: tasks and projects', () => {
  let c: Ctx;
  const PM = 'pm@triconna.demo', PROP = 'property@triconna.demo', STAFF = 'staff@triconna.demo', COO = 'coo@triconna.demo';
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);

  it('lists tasks with their creator, followers, dependencies and repeat rule', async () => {
    const rows = (await c.get(PM, '/tasks?include_subtasks=true')).body.data;
    const t = rows.find((x: any) => x.title === 'Clear and grade the land');
    expect(t).toMatchObject({ created_by: expect.any(String), follower_ids: expect.any(Array), depends_on_ids: [expect.any(String)] });
    expect(rows.every((x: any) => 'recur_freq' in x && 'recurring_rule_id' in x)).toBe(true);
  });

  it('gives comment authors and activity actors by id', async () => {
    const t = (await c.get(PM, '/tasks?q=Clear and grade')).body.data[0];
    const d = (await c.get(PM, `/tasks/${t.id}`)).body;
    expect(d.comments[0].author_id).toEqual(expect.any(String));
    expect(d.activity[0]).toHaveProperty('actor_id');
  });

  it('moves a task to another project only when it has no dependencies or subtasks', async () => {
    const proj = (await c.post(PM, '/projects', { name: 'Move target', start_date: '2026-11-02', due_date: '2026-11-30' })).body;
    const t = (await c.post(PM, '/tasks', { title: 'Loose task' })).body;
    const r = await c.patch(PM, `/tasks/${t.id}`, { project_id: proj.id });
    expect(r.status).toBe(200);
    expect(r.body.project_id).toBe(proj.id);
    expect((await c.patch(PM, `/tasks/${t.id}`, { project_id: null })).body.project_id).toBeNull();
    const linked = (await c.get(PM, '/tasks?q=Clear and grade')).body.data[0];
    expect((await c.patch(PM, `/tasks/${linked.id}`, { project_id: proj.id })).status).toBe(409);
  });

  it('marks the task a repeat rule was made from', async () => {
    const t = (await c.post(STAFF, '/tasks', { title: 'Weekly report' })).body;
    const r = await c.post(STAFF, '/ops/recurring', { title: 'Weekly report', recurrence: { freq: 'weekly', weekdays: [1] }, task_id: t.id });
    expect(r.status).toBe(201);
    const row = (await c.get(STAFF, '/tasks?q=Weekly report')).body.data.find((x: any) => x.id === t.id);
    expect(row).toMatchObject({ recurring_rule_id: r.body.id, recur_freq: 'weekly' });
    expect((await c.post(STAFF, '/ops/recurring', { title: 'Not mine', recurrence: { freq: 'daily' }, task_id: (await c.get(PM, '/tasks?q=Clear and grade')).body.data[0].id })).status).toBe(404);
  });

  it('lists projects with description and members, templates with their structure, and issues across projects', async () => {
    const p = (await c.get(PM, '/projects')).body.data.find((x: any) => x.name === 'Velcrest site works');
    expect(p).toMatchObject({ description: expect.any(String), member_ids: expect.arrayContaining([p.owner_id]) });
    const tpl = (await c.get(STAFF, '/project-templates')).body.data[0];
    expect(tpl.structure.tasks.length).toBe(tpl.tasks);
    const issues = (await c.get(PM, '/issues')).body.data;
    expect(issues[0]).toMatchObject({ project_name: 'Velcrest site works', severity: 'high' });
    expect((await c.get(STAFF, '/issues')).body.data).toHaveLength(0);
  });

  it('marks a project as estate development and passes explicit mentions in the discussion', async () => {
    const p = (await c.get(PM, '/projects')).body.data.find((x: any) => x.name === 'Velcrest site works');
    expect((await c.patch(PM, `/projects/${p.id}`, { linked_type: 'estate_development' })).body.linked_type).toBe('estate_development');
    const prop = (await c.get(PM, '/directory')).body.users.find((u: any) => u.email === PROP);
    const r = await c.post(PM, `/projects/${p.id}/discussion`, { body: 'Over to you, Peju', mentions: [prop.id] });
    expect(r.body.mentions).toContain(prop.id);
    const disc = (await c.get(PM, `/projects/${p.id}/discussion`)).body.data;
    expect(disc.at(-1).author_id).toBe(p.owner_id);
  });

  it('lists my timesheets, and those waiting for my approval', async () => {
    const t = (await c.get(PROP, '/tasks?mine=true')).body.data[0];
    expect((await c.post(PROP, '/time/entries', { task_id: t.id, minutes: 90 })).status).toBe(201);
    expect((await c.post(PROP, '/time/timesheet/submit', {})).status).toBe(201);
    const own = (await c.get(PROP, '/time/timesheets')).body.data;
    expect(own[0]).toMatchObject({ status: 'submitted', can_decide: false });
    const waiting = (await c.get(COO, '/time/timesheets')).body.data.find((x: any) => x.id === own[0].id);
    expect(waiting).toMatchObject({ can_decide: true, approval_request_id: expect.any(String) });
    expect((await c.get(STAFF, '/time/timesheets')).body.data.find((x: any) => x.id === own[0].id)).toBeUndefined();
    void del;
  });
});
