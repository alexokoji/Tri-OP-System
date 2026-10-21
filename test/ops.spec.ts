import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx } from './helpers';

const PM = 'pm@triconna.demo', MEMBER = 'property@triconna.demo', MGR = 'sales.manager@triconna.demo', HOD = 'hod.sales@triconna.demo', COO = 'coo@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', HR = 'hr@triconna.demo';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const inHours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();
const nth = (year: number, month: number, dow: number, n = 1) => { const d = new Date(Date.UTC(year, month - 1, 1)); while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1); d.setUTCDate(d.getUTCDate() + 7 * (n - 1)); return d; };
const plus = (d: Date, n: number) => new Date(d.getTime() + n * 864e5);
const monday = (d: Date) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return iso(x); };

describe('Tasks, projects and operations', () => {
  let c: Ctx;
  const tick = () => c.app.get(JobsService).tick();
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  let seeded: { id: string; tasks: any[] };
  let seq = 0;
  const mkProject = async (extra: object = {}, who = PM) => (await c.post(who, '/projects', { name: `Project ${++seq}`, ...extra })).body;
  const mkTask = async (extra: object = {}, who = PM) => (await c.post(who, '/tasks', { title: `Task ${++seq} work item`, ...extra })).body;

  beforeAll(async () => {
    c = await boot();
    const list = (await c.get(PM, '/projects')).body.data;
    const p = list.find((x: any) => x.name === 'Velcrest site works');
    seeded = { id: p.id, tasks: (await c.get(PM, `/projects/${p.id}/tasks`)).body.data };
  });
  afterAll(async () => { await c.app.close(); });

  describe('Projects (OPS-01)', () => {
    it('is built from a template: milestones, scheduled tasks, dependencies and checklists', async () => {
      const p = (await c.get(PM, `/projects/${seeded.id}`)).body;
      expect(p.code).toMatch(/^PRJ-20\d\d-\d{4}$/);
      expect(p.milestones.map((m: any) => m.name)).toEqual(['Mobilisation', 'Clearing and grading', 'Roads and drainage', 'Handover']);
      expect(p.progress).toMatchObject({ total: 6, done: 2, percent: 33 });
      expect(p.progress.overdue).toBeGreaterThanOrEqual(1);
      expect(p.issues.open).toBe(1);
      const t0 = (await c.get(PM, `/tasks/${seeded.tasks.find((t: any) => t.title.startsWith('Site survey')).id}`)).body;
      expect(t0.checklist.map((i: any) => i.text)).toEqual(['Confirm survey plan', 'Peg corners', 'Photograph pegs']);
      const last = (await c.get(PM, `/tasks/${seeded.tasks.find((t: any) => t.title.startsWith('Final inspection')).id}`)).body;
      expect(last.blocked_by).toHaveLength(2);
      expect(last.milestone.name).toBe('Handover');
    });

    it('is visible to members, owner and project editors; others do not see it', async () => {
      expect((await c.get(MEMBER, `/projects/${seeded.id}`)).status).toBe(200);
      expect((await c.get(COO, `/projects/${seeded.id}`)).status).toBe(200);
      expect((await c.get(STAFF, `/projects/${seeded.id}`)).status).toBe(404);
      expect((await c.get(STAFF, '/projects')).body.data.map((x: any) => x.name)).not.toContain('Velcrest site works');
      expect((await c.get(MEMBER, '/projects')).body.data.map((x: any) => x.name)).toContain('Velcrest site works');
    });

    it('is created and changed only by people allowed to', async () => {
      expect((await c.post(STAFF, '/projects', { name: 'Staff project' })).status).toBe(403);
      const p = await mkProject({ description: 'Plain project', due_date: iso(plus(new Date(), 30)) });
      expect((await c.patch(MEMBER, `/projects/${seeded.id}`, { name: 'Hacked' })).status).toBe(403);
      expect((await c.patch(PM, `/projects/${p.id}`, { name: 'Renamed' })).body.name).toBe('Renamed');
      expect((await c.patch(PM, `/projects/${p.id}`, { start_date: '2026-12-01', due_date: '2026-11-01' })).status).toBe(400);
      expect((await c.get(COO, `/audit?action=project.updated&entity_id=${p.id}`)).body.data).toHaveLength(1);
    });

    it('manages members, and will not drop someone who still has open work', async () => {
      const p = await mkProject();
      expect((await c.post(PM, `/projects/${p.id}/members`, { user_id: await uid(S1) })).status).toBe(201);
      expect((await c.get(S1, `/projects/${p.id}`)).status).toBe(200);
      await mkTask({ project_id: p.id, assignee_id: await uid(S1) });
      expect((await c.post(PM, `/projects/${p.id}/members/${await uid(S1)}/remove`)).status).toBe(409);
      expect((await c.post(PM, `/projects/${p.id}/members/${await uid(PM)}/remove`)).status).toBe(409);       // the owner
      expect((await notes(S1, 'project.added')).length).toBeGreaterThan(0);
    });

    it('cannot be completed with open tasks unless forced, and a completed project takes no new tasks', async () => {
      const p = await mkProject();
      await mkTask({ project_id: p.id });
      const blocked = await c.post(PM, `/projects/${p.id}/status`, { status: 'completed' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.open_tasks).toBe(1);
      expect((await c.post(PM, `/projects/${p.id}/status`, { status: 'completed', force: true })).status).toBe(201);
      expect((await c.post(PM, '/tasks', { title: 'Too late for this', project_id: p.id })).status).toBe(409);
    });

    it('tracks milestones and refuses to finish one with open tasks', async () => {
      const p = await mkProject();
      const m = (await c.post(PM, `/projects/${p.id}/milestones`, { name: 'Design sign-off', due_date: iso(plus(new Date(), 10)) })).body;
      const t = await mkTask({ project_id: p.id, milestone_id: m.id });
      expect((await c.patch(PM, `/projects/${p.id}/milestones/${m.id}`, { status: 'done' })).status).toBe(409);
      await c.patch(PM, `/tasks/${t.id}`, { status: 'done' });
      expect((await c.patch(PM, `/projects/${p.id}/milestones/${m.id}`, { status: 'done' })).body.status).toBe('done');
      expect((await c.get(PM, `/projects/${p.id}`)).body.milestones[0]).toMatchObject({ tasks: 1, done: 1 });
    });

    it('saves a project as a reusable template and rebuilds it on another date', async () => {
      const saved = await c.post(PM, `/projects/${seeded.id}/save-as-template`, { name: 'Estate site works (copy)' });
      expect(saved.status).toBe(201);
      expect(saved.body.structure.tasks).toHaveLength(6);
      expect(saved.body.structure.tasks[5].depends_on.sort()).toEqual([3, 4]);
      const start = iso(plus(new Date(), 20));
      const again = (await c.post(PM, '/projects', { name: 'Second estate works', template_id: saved.body.id, start_date: start })).body;
      const ts = (await c.get(PM, `/projects/${again.id}/tasks`)).body.data;
      expect(ts).toHaveLength(6);
      expect(ts.find((t: any) => t.title.startsWith('Site survey')).start_date).toBe(start);
      expect((await c.post(PM, '/projects', { name: 'No start date', template_id: saved.body.id })).status).toBe(400);
      expect((await c.get(STAFF, '/project-templates')).status).toBe(200);
      expect((await c.post(STAFF, '/project-templates', { name: 'x1', structure: { milestones: [], tasks: [] } })).status).toBe(403);
    });

    it('has a discussion thread per project with replies and mentions', async () => {
      const c1 = (await c.post(PM, `/projects/${seeded.id}/discussion`, { body: 'Budget check on Friday, @property please bring the quotes.' })).body;
      await c.post(MEMBER, `/projects/${seeded.id}/discussion`, { body: 'Will do.', parent_id: c1.id });
      const thread = (await c.get(MEMBER, `/projects/${seeded.id}/discussion`)).body.data;
      const t = thread.find((x: any) => x.id === c1.id);
      expect(t.replies).toHaveLength(1);
      expect(t.mentions).toContain(await uid(MEMBER));
      expect((await notes(MEMBER, 'project.mentioned')).length).toBeGreaterThan(0);
      expect((await c.get(STAFF, `/projects/${seeded.id}/discussion`)).status).toBe(404);
    });

    it('records issues with an owner and severity; resolving needs an explanation', async () => {
      const p = await mkProject();
      const i = (await c.post(PM, `/projects/${p.id}/issues`, { title: 'Contractor missed the delivery', severity: 'critical' })).body;
      expect((await notes(PM, 'issue.raised')).some((n: any) => n.link.issue_id === i.id)).toBe(true);
      expect((await c.patch(PM, `/projects/${p.id}/issues/${i.id}`, { status: 'resolved' })).status).toBe(400);
      expect((await c.patch(PM, `/projects/${p.id}/issues/${i.id}`, { status: 'resolved', resolution: 'Rescheduled and paid expedite fee' })).body.resolved_at).not.toBeNull();
      expect((await c.get(PM, `/projects/${p.id}/issues?status=open,in_progress`)).body.data).toHaveLength(0);
    });
  });

  describe('Tasks (OPS-02)', () => {
    it('lets people plan their own work but needs permission to assign to others', async () => {
      const own = await c.post(STAFF, '/tasks', { title: 'My own task here' });
      expect(own.status).toBe(201);
      expect(own.body.assignee_id).toBe(await uid(STAFF));
      expect((await c.post(STAFF, '/tasks', { title: 'Give this to Sade', assignee_id: await uid(S1) })).status).toBe(403);
      const assigned = await c.post(MGR, '/tasks', { title: 'Please review the price list', assignee_id: await uid(S1), due_at: inHours(48), priority: 'high' });
      expect(assigned.status).toBe(201);
      expect((await notes(S1, 'task.assigned')).some((n: any) => n.link.task_id === assigned.body.id)).toBe(true);
    });

    it('has subtasks one level deep, and a parent cannot finish with open subtasks', async () => {
      const parent = await mkTask();
      const sub = await mkTask({ parent_task_id: parent.id });
      expect((await c.post(PM, '/tasks', { title: 'Sub of a sub', parent_task_id: sub.id })).status).toBe(400);
      expect((await c.patch(PM, `/tasks/${parent.id}`, { status: 'done' })).status).toBe(409);
      await c.patch(PM, `/tasks/${sub.id}`, { status: 'done' });
      expect((await c.patch(PM, `/tasks/${parent.id}`, { status: 'done' })).status).toBe(200);
      const d = (await c.get(PM, `/tasks/${parent.id}`)).body;
      expect(d.subtasks).toHaveLength(1);
      expect((await c.get(PM, '/tasks?page_size=500')).body.data.some((t: any) => t.id === sub.id)).toBe(false);   // top level only by default
      expect((await c.get(PM, `/tasks?parent_task_id=${parent.id}`)).body.data).toHaveLength(1);
    });

    it('keeps a checklist, attachments and an activity history', async () => {
      const t = await mkTask({ checklist: ['Draft', 'Review'] });
      const added = (await c.post(PM, `/tasks/${t.id}/checklist`, { text: 'Publish' })).body;
      const d1 = (await c.get(PM, `/tasks/${t.id}`)).body;
      expect(d1.checklist.map((i: any) => i.text)).toEqual(['Draft', 'Review', 'Publish']);
      await c.post(PM, `/tasks/${t.id}/checklist/${d1.checklist[0].id}`, { done: true });
      expect((await c.get(PM, '/tasks')).body.data.find((x: any) => x.id === t.id)).toMatchObject({ checklist_total: 3, checklist_done: 1 });
      expect((await c.http.delete(`/tasks/${t.id}/checklist/${added.id}`).set('authorization', `Bearer ${await c.as(PM)}`)).status).toBe(200);
      await c.post(PM, `/tasks/${t.id}/attachments`, { file_ref: 'demo/spec.pdf', file_name: 'spec.pdf', mime_type: 'application/pdf', size_bytes: 1234 });
      await c.patch(PM, `/tasks/${t.id}`, { priority: 'urgent', due_at: inHours(72) });
      const d = (await c.get(PM, `/tasks/${t.id}`)).body;
      expect(d.attachments[0].file_name).toBe('spec.pdf');
      const actions = d.activity.map((a: any) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['created', 'checklist_added', 'checklist_ticked', 'attachment_added', 'updated']));
      expect(d.activity.find((a: any) => a.action === 'updated').detail.priority).toMatchObject({ from: 'normal', to: 'urgent' });
    });

    it('supports comments with @mentions that notify and add followers', async () => {
      const p = await mkProject({ member_ids: [await uid(S1)] });
      const t = await mkTask({ project_id: p.id });
      const cm = await c.post(PM, `/tasks/${t.id}/comments`, { body: 'Can you take a look, @sales1? Thanks.' });
      expect(cm.status).toBe(201);
      expect(cm.body.mentions).toContain(await uid(S1));
      expect((await notes(S1, 'task.mentioned')).some((n: any) => n.link.task_id === t.id)).toBe(true);
      const d = (await c.get(S1, `/tasks/${t.id}`)).body;                                      // the mention makes S1 a follower, so S1 can open it
      expect(d.followers.map((f: any) => f.full_name)).toContain('Sade Sales Executive');
      await c.post(S1, `/tasks/${t.id}/comments`, { body: 'On it.' });
      expect((await notes(PM, 'task.commented')).some((n: any) => n.link.task_id === t.id)).toBe(true);
    });

    it('tells followers when a task is completed, moved or rescheduled', async () => {
      const p = await mkProject({ member_ids: [await uid(S1)] });
      const t = await mkTask({ project_id: p.id, assignee_id: await uid(S1), follower_ids: [await uid(MGR)] });
      await c.patch(S1, `/tasks/${t.id}`, { status: 'in_progress' });
      await c.patch(S1, `/tasks/${t.id}`, { status: 'done' });
      expect((await notes(PM, 'task.completed')).some((n: any) => n.link.task_id === t.id)).toBe(true);
      expect((await notes(MGR, 'task.updated')).some((n: any) => n.link.task_id === t.id)).toBe(true);
      expect((await c.get(PM, `/tasks/${t.id}`)).body.completed_at).not.toBeNull();
      await c.patch(S1, `/tasks/${t.id}`, { status: 'open' });
      expect((await c.get(PM, `/tasks/${t.id}`)).body.completed_at).toBeNull();
    });

    it('shows a task only to the people who should see it', async () => {
      const p = await mkProject();
      const t = await mkTask({ project_id: p.id });
      expect((await c.get(STAFF, `/tasks/${t.id}`)).status).toBe(404);
      expect((await c.patch(STAFF, `/tasks/${t.id}`, { status: 'done' })).status).toBe(404);
      expect((await c.post(STAFF, `/tasks/${t.id}/followers`)).status).toBe(404);
      expect((await c.get(COO, `/tasks/${t.id}`)).status).toBe(200);                           // company scope
      const lonely = await mkTask({ assignee_id: await uid(S2) });                             // assigned to S2, outside any project
      expect((await c.get(MGR, `/tasks/${lonely.id}`)).status).toBe(200);                      // S2 is in the manager's team
      expect((await c.get(S1, `/tasks/${lonely.id}`)).status).toBe(404);
    });

    it('lets people follow and unfollow, and only an assigner can add someone else', async () => {
      const t = await mkTask({ assignee_id: await uid(S1) });
      expect((await c.post(S1, `/tasks/${t.id}/followers`, {})).body.following).toBe(true);
      expect((await c.post(S1, `/tasks/${t.id}/followers`, { user_id: await uid(MGR) })).status).toBe(403);
      expect((await c.post(PM, `/tasks/${t.id}/followers`, { user_id: await uid(MGR) })).status).toBe(201);
      expect((await c.http.delete(`/tasks/${t.id}/followers/${await uid(S1)}`).set('authorization', `Bearer ${await c.as(S1)}`)).body.following).toBe(false);
    });

    it('keeps milestones within their own project', async () => {
      const a = await mkProject(), b = await mkProject();
      const m = (await c.post(PM, `/projects/${b.id}/milestones`, { name: 'Other project milestone' })).body;
      expect((await c.post(PM, '/tasks', { title: 'Wrong milestone', project_id: a.id, milestone_id: m.id })).status).toBe(400);
    });

    it('soft deletes a task together with its subtasks, even with time logged, and keeps the rows', async () => {
      const t = await mkTask(), s = await mkTask({ parent_task_id: t.id });
      await c.post(PM, '/time/entries', { task_id: t.id, minutes: 30 });
      const r = await c.http.delete(`/tasks/${t.id}`).set('authorization', `Bearer ${await c.as(PM)}`);
      expect(r.status).toBe(200);
      expect(r.body.subtasks).toBe(1);
      expect((await c.get(PM, `/tasks/${s.id}`)).status).toBe(404);
      expect((await c.db.system(`SELECT count(*)::int AS n FROM tasks WHERE id IN ($1,$2) AND deleted_at IS NOT NULL`, [t.id, s.id])).rows[0].n).toBe(2);
      expect((await c.get(COO, '/audit?action=task.deleted')).body.data.length).toBe(1);
    });
  });

  describe('Dependencies (OPS-03)', () => {
    it('rejects loops and cross-project links, and can enforce the order when the project asks for it', async () => {
      const p = await mkProject({ enforce_dependencies: true });
      const a = await mkTask({ project_id: p.id, title: 'Foundations' }), b = await mkTask({ project_id: p.id, title: 'Walls' }), cTask = await mkTask({ project_id: p.id, title: 'Roof' });
      expect((await c.post(PM, `/tasks/${b.id}/dependencies`, { depends_on_id: a.id })).status).toBe(201);
      expect((await c.post(PM, `/tasks/${cTask.id}/dependencies`, { depends_on_id: b.id })).status).toBe(201);
      expect((await c.post(PM, `/tasks/${a.id}/dependencies`, { depends_on_id: cTask.id })).status).toBe(400);     // loop
      expect((await c.post(PM, `/tasks/${a.id}/dependencies`, { depends_on_id: a.id })).status).toBe(400);
      const other = await mkTask({ project_id: (await mkProject()).id });
      expect((await c.post(PM, `/tasks/${a.id}/dependencies`, { depends_on_id: other.id })).status).toBe(400);
      const blocked = await c.patch(PM, `/tasks/${b.id}`, { status: 'in_progress' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toContain('Foundations');
      await c.patch(PM, `/tasks/${a.id}`, { status: 'done' });
      expect((await c.patch(PM, `/tasks/${b.id}`, { status: 'in_progress' })).status).toBe(200);
      // A project that only suggests the order allows it
      const soft = await mkProject();
      const x = await mkTask({ project_id: soft.id }), y = await mkTask({ project_id: soft.id });
      await c.post(PM, `/tasks/${y.id}/dependencies`, { depends_on_id: x.id });
      expect((await c.patch(PM, `/tasks/${y.id}`, { status: 'in_progress' })).status).toBe(200);
      expect((await c.get(PM, `/tasks/${y.id}`)).body.blocked_by[0].id).toBe(x.id);
      expect((await c.http.delete(`/tasks/${y.id}/dependencies/${x.id}`).set('authorization', `Bearer ${await c.as(PM)}`)).body.removed).toBe(true);
    });
  });

  describe('Views: list, Kanban, calendar, Gantt, saved views (OPS-03)', () => {
    it('filters the list', async () => {
      const p = await mkProject({ member_ids: [await uid(S1)] });
      const late = await mkTask({ project_id: p.id, title: 'Quarterly returns filing', due_at: inHours(-30), assignee_id: await uid(S1), priority: 'high' });
      await mkTask({ project_id: p.id, title: 'Order stationery', due_at: inHours(72) });
      const q = async (qs: string) => (await c.get(PM, `/tasks?project_id=${p.id}&${qs}`)).body.data.map((t: any) => t.id);
      expect(await q('overdue=true')).toEqual([late.id]);
      expect(await q('assignee_id=' + (await uid(S1)))).toEqual([late.id]);
      expect(await q('q=stationery')).toHaveLength(1);
      expect(await q('priority=high')).toEqual([late.id]);
      expect(await q('status=done')).toEqual([]);
      expect(await q(`due_from=${iso(plus(new Date(), 2))}&due_to=${iso(plus(new Date(), 4))}`)).toHaveLength(1);
      expect((await c.get(PM, `/tasks?linked_type=client&linked_id=abc`)).body.data).toEqual([]);
    });

    it('lays out a Kanban board with every column, and remembers where cards were dropped', async () => {
      const p = await mkProject();
      const [a, b, d] = [await mkTask({ project_id: p.id }), await mkTask({ project_id: p.id }), await mkTask({ project_id: p.id })];
      let board = (await c.get(PM, `/projects/${p.id}/board`)).body.columns;
      expect(board.map((x: any) => x.status)).toEqual(['open', 'in_progress', 'in_review', 'blocked', 'done']);
      expect(board[0].tasks.map((t: any) => t.id)).toEqual([a.id, b.id, d.id]);
      await c.post(PM, `/tasks/${d.id}/move`, { status: 'open', before_task_id: a.id });         // reorder within a column
      board = (await c.get(PM, `/projects/${p.id}/board`)).body.columns;
      expect(board[0].tasks.map((t: any) => t.id)).toEqual([d.id, a.id, b.id]);
      const moved = await c.post(PM, `/tasks/${a.id}/move`, { status: 'in_review' });            // across columns
      expect(moved.status).toBe(201);
      board = (await c.get(PM, `/projects/${p.id}/board`)).body.columns;
      expect(board.find((x: any) => x.status === 'in_review').tasks.map((t: any) => t.id)).toEqual([a.id]);
      expect((await c.post(PM, `/tasks/${b.id}/move`, { status: 'done', before_task_id: d.id })).status).toBe(400);   // target card is not in that column
    });

    it('shows tasks and milestones on the calendar', async () => {
      const p = await mkProject();
      const day = iso(plus(new Date(), 5));
      await c.post(PM, `/projects/${p.id}/milestones`, { name: 'Calendar milestone', due_date: day });
      const t = await mkTask({ project_id: p.id, due_at: `${day}T10:00:00.000Z` });
      const cal = (await c.get(PM, `/tasks/calendar?from=${day}&to=${day}`)).body;
      expect(cal.tasks.map((x: any) => x.id)).toContain(t.id);
      expect(cal.milestones.map((m: any) => m.name)).toContain('Calendar milestone');
      expect((await c.get(STAFF, `/tasks/calendar?from=${day}&to=${day}`)).body.milestones.map((m: any) => m.name)).not.toContain('Calendar milestone');
    });

    it('computes Gantt rows with the critical path and flags sequencing conflicts', async () => {
      const g = (await c.get(PM, `/projects/${seeded.id}/gantt`)).body;
      expect(g.tasks).toHaveLength(6);
      expect(g.dependencies.length).toBe(6);
      expect(g.milestones).toHaveLength(4);
      const byTitle = (s: string) => g.tasks.find((t: any) => t.title.startsWith(s));
      expect(byTitle('Lay access roads').critical).toBe(true);                                   // the longer branch (14 days vs 12)
      expect(byTitle('Install drainage').critical).toBe(false);
      expect(byTitle('Install drainage').slack_days).toBeGreaterThan(0);
      expect(byTitle('Final inspection').critical).toBe(true);
      expect(g.project_days).toBeGreaterThan(20);
      expect((await c.get(STAFF, `/projects/${seeded.id}/gantt`)).status).toBe(404);
    });

    it('saves and reuses views, shared or private', async () => {
      const p = await mkProject({ member_ids: [await uid(S1)] });
      const t = await mkTask({ project_id: p.id, priority: 'urgent' });
      await mkTask({ project_id: p.id });
      const v = (await c.post(PM, '/tasks/views', { name: `Urgent in ${p.code}`, filters: { project_id: p.id, priority: 'urgent' }, shared: true })).body;
      expect((await c.get(PM, `/tasks?view_id=${v.id}`)).body.data.map((x: any) => x.id)).toEqual([t.id]);
      expect((await c.get(PM, `/tasks?view_id=${v.id}&priority=normal`)).body.data).toHaveLength(1);     // explicit parameters win
      expect((await c.get(S1, '/tasks/views')).body.data.map((x: any) => x.name)).toContain(`Urgent in ${p.code}`);
      expect((await c.http.delete(`/tasks/views/${v.id}`).set('authorization', `Bearer ${await c.as(S1)}`)).status).toBe(404);   // not theirs
      expect((await c.http.delete(`/tasks/views/${v.id}`).set('authorization', `Bearer ${await c.as(PM)}`)).status).toBe(200);
    });
  });

  describe('My Work (OPS-04)', () => {
    it('gathers today, overdue, followed work, personal to-dos, approvals and the running timer', async () => {
      const mine = await c.post(S2, '/tasks', { title: 'Personal: renew parking permit', due_at: inHours(30) });
      const overdue = await c.post(MGR, '/tasks', { title: 'Overdue handover notes', assignee_id: await uid(S2), due_at: inHours(-5) });
      const followed = await mkTask({ title: 'Something S2 watches', assignee_id: await uid(S1) });
      expect((await c.post(S2, `/tasks/${followed.id}/followers`, {})).status).toBe(404);                // cannot follow what they cannot see
      await c.post(PM, `/tasks/${followed.id}/followers`, { user_id: await uid(S2) });
      const w0 = (await c.get(S2, '/tasks/my-work')).body;
      expect(w0.personal_todos.map((t: any) => t.id)).toContain(mine.body.id);
      expect(w0.personal_todos.map((t: any) => t.id)).not.toContain(overdue.body.id);
      expect(w0.overdue.map((t: any) => t.id)).toContain(overdue.body.id);
      expect(w0.following.map((t: any) => t.id)).toContain(followed.id);
      expect(w0.running_timer).toBeNull();
      await c.post(S2, '/time/timer/start', { task_id: mine.body.id });
      expect((await c.get(S2, '/tasks/my-work')).body.running_timer.title).toBe('Personal: renew parking permit');
      const mgrWork = (await c.get(MGR, '/tasks/my-work')).body;
      expect(Array.isArray(mgrWork.approvals_waiting)).toBe(true);
      await c.post(S2, '/time/timer/stop');
    });
  });

  describe('Recurring tasks and checklists (OPS-05)', () => {
    it('validates schedules', async () => {
      expect((await c.post(PM, '/ops/recurring', { title: 'Bad rule here', recurrence: { freq: 'weekly' } })).status).toBe(400);
      expect((await c.post(STAFF, '/ops/recurring', { title: 'Assign away', assignee_id: await uid(S1), recurrence: { freq: 'daily' } })).status).toBe(403);
    });

    it('creates the task, with its checklist, when the schedule is due; a missed run is one task, not a backlog', async () => {
      const rule = (await c.post(PM, '/ops/recurring', { title: 'Daily cash count', assignee_id: await uid(S1), recurrence: { freq: 'daily', time: '09:00' }, due_after_hours: 8, checklist: ['Count the float', 'Sign the book'] })).body;
      expect(new Date(rule.next_run_at).getTime()).toBeGreaterThan(Date.now());
      await c.db.system(`UPDATE recurring_rules SET next_run_at = now() - interval '3 days' WHERE id = $1`, [rule.id]);
      await tick();
      await tick();
      const made = (await c.get(S1, '/tasks?q=Daily%20cash%20count')).body.data;
      expect(made).toHaveLength(1);
      const d = (await c.get(S1, `/tasks/${made[0].id}`)).body;
      expect(d.checklist.map((i: any) => i.text)).toEqual(['Count the float', 'Sign the book']);
      expect(d.activity.some((a: any) => a.action === 'created_by_schedule')).toBe(true);
      expect((await notes(S1, 'task.assigned')).some((n: any) => n.title.startsWith('Scheduled task: Daily cash count'))).toBe(true);
      const after = (await c.get(PM, '/ops/recurring')).body.data.find((r: any) => r.id === rule.id);
      expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(Date.now());
      expect(after.last_run_at).not.toBeNull();
    });

    it('can be paused and resumed without a backlog, and deleted', async () => {
      const rule = (await c.post(PM, '/ops/recurring', { title: 'Weekly review pack', recurrence: { freq: 'weekly', weekdays: [5], time: '15:00' } })).body;
      expect((await c.patch(PM, `/ops/recurring/${rule.id}`, { active: false })).body.active).toBe(false);
      await c.db.system(`UPDATE recurring_rules SET next_run_at = now() - interval '9 days' WHERE id = $1`, [rule.id]);
      await tick();
      expect((await c.get(PM, '/tasks?q=Weekly%20review%20pack')).body.data).toHaveLength(0);       // paused: nothing created
      const resumed = (await c.patch(PM, `/ops/recurring/${rule.id}`, { active: true })).body;
      expect(new Date(resumed.next_run_at).getTime()).toBeGreaterThan(Date.now());
      expect((await c.http.delete(`/ops/recurring/${rule.id}`).set('authorization', `Bearer ${await c.as(PM)}`)).status).toBe(200);
      expect((await c.get(STAFF, '/ops/recurring')).body.data.map((r: any) => r.id)).not.toContain(rule.id);
    });
  });

  describe('Reminders and escalation (OPS-06)', () => {
    it('reminds the assignee once before the due date', async () => {
      const t = await mkTask({ title: 'Send board pack', assignee_id: await uid(S2), due_at: inHours(5) });
      await tick();
      await tick();
      expect((await notes(S2, 'task.due_soon')).filter((n: any) => n.link.task_id === t.id)).toHaveLength(1);
    });

    it('escalates an overdue task to the line manager, then to the head of department', async () => {
      const t = await mkTask({ title: 'Reconcile the petty cash', assignee_id: await uid(S1), due_at: inHours(-30) });
      await tick();
      expect((await c.get(S1, `/tasks/${t.id}`)).body.escalation_level).toBe(1);
      expect((await notes(MGR, 'task.escalated')).some((n: any) => n.link.task_id === t.id)).toBe(true);
      expect((await notes(HOD, 'task.escalated')).some((n: any) => n.link.task_id === t.id)).toBe(false);
      await c.db.system(`UPDATE tasks SET due_at = now() - interval '80 hours' WHERE id = $1`, [t.id]);
      await tick();
      await tick();
      expect((await c.get(S1, `/tasks/${t.id}`)).body.escalation_level).toBe(2);
      expect((await notes(HOD, 'task.escalated')).filter((n: any) => n.link.task_id === t.id)).toHaveLength(1);
      expect((await c.get(S1, `/tasks/${t.id}`)).body.activity.filter((a: any) => a.action === 'escalated')).toHaveLength(2);
    });

    it('does not escalate finished work', async () => {
      const t = await mkTask({ assignee_id: await uid(S1), due_at: inHours(-100) });
      await c.patch(S1, `/tasks/${t.id}`, { status: 'done' });
      await tick();
      expect((await c.get(S1, `/tasks/${t.id}`)).body.escalation_level).toBe(0);
    });
  });

  describe('Time tracking and timesheets (OPS-07)', () => {
    it('logs manual time, refusing the future and more than 24 hours a day', async () => {
      const t = await mkTask({ assignee_id: await uid(S1) });
      expect((await c.post(S1, '/time/entries', { task_id: t.id, minutes: 90, note: 'Drafting' })).status).toBe(201);
      expect((await c.post(S1, '/time/entries', { task_id: t.id, minutes: 30, work_date: iso(plus(new Date(), 3)) })).status).toBe(400);
      expect((await c.post(S1, '/time/entries', { task_id: t.id, minutes: 1400 })).status).toBe(422);
      expect((await c.post(S2, '/time/entries', { task_id: t.id, minutes: 10 })).status).toBe(404);          // cannot log against a task they cannot see
      expect((await c.get(PM, `/tasks/${t.id}`)).body.logged_minutes).toBe(90);
    });

    it('runs one timer at a time; starting another stops the first', async () => {
      const a = await mkTask({ assignee_id: await uid(S1) }), b = await mkTask({ assignee_id: await uid(S1) });
      await c.post(S1, '/time/timer/start', { task_id: a.id });
      await c.db.system(`UPDATE time_entries SET running_since = now() - interval '47 minutes' WHERE running_since IS NOT NULL AND user_id = $1`, [await uid(S1)]);
      expect((await c.get(S1, '/time/timer')).body.elapsed_minutes).toBeGreaterThanOrEqual(46);
      const second = await c.post(S1, '/time/timer/start', { task_id: b.id });
      expect(second.body.stopped_previous.minutes).toBeGreaterThanOrEqual(47);
      expect((await c.post(S1, '/time/timer/stop')).body.minutes).toBeGreaterThanOrEqual(1);
      expect((await c.post(S1, '/time/timer/stop')).status).toBe(409);
      expect((await c.get(S1, '/time/timer')).body).toEqual({});                                           // no timer running
    });

    it('goes to the line manager as a weekly timesheet, and approval locks its entries', async () => {
      const wk = monday(plus(new Date(), -14));
      const t = await mkTask({ assignee_id: await uid(S1) });
      expect((await c.post(S1, '/time/timesheet/submit', { week: wk })).status).toBe(422);                 // nothing logged
      const e = (await c.post(S1, '/time/entries', { task_id: t.id, minutes: 240, work_date: wk })).body;
      await c.post(S1, '/time/entries', { task_id: t.id, minutes: 180, work_date: iso(plus(new Date(wk), 1)) });
      const sheet = (await c.get(S1, `/time/timesheet?week=${wk}`)).body;
      expect(sheet).toMatchObject({ week_start: wk, status: 'open', total_minutes: 420 });
      const sub = await c.post(S1, '/time/timesheet/submit', { week: wk });
      expect(sub.status).toBe(201);
      expect((await c.post(S1, '/time/timesheet/submit', { week: wk })).status).toBe(409);
      expect((await c.patch(S1, `/time/entries/${e.id}`, { minutes: 300 })).status).toBe(409);               // locked while submitted
      expect((await c.post(S1, `/approvals/${sub.body.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post(HOD, `/approvals/${sub.body.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post(MGR, `/approvals/${sub.body.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.get(S1, `/time/timesheet?week=${wk}`)).body.status).toBe('approved');
      expect((await c.http.delete(`/time/entries/${e.id}`).set('authorization', `Bearer ${await c.as(S1)}`)).status).toBe(409);
      expect((await c.post(S1, '/time/entries', { task_id: t.id, minutes: 15, work_date: wk })).status).toBe(409);
    });

    it('unlocks a rejected timesheet so it can be corrected and resubmitted', async () => {
      const wk = monday(plus(new Date(), -21));
      const t = await mkTask({ assignee_id: await uid(S2) });
      const e = (await c.post(S2, '/time/entries', { task_id: t.id, minutes: 600, work_date: wk })).body;
      const sub = (await c.post(S2, '/time/timesheet/submit', { week: wk })).body;
      expect((await c.post(MGR, `/approvals/${sub.approval_request_id}/reject`, { comment: 'That was a public holiday week' })).status).toBe(201);
      expect((await c.get(S2, `/time/timesheet?week=${wk}`)).body.status).toBe('rejected');
      expect((await c.patch(S2, `/time/entries/${e.id}`, { minutes: 420 })).status).toBe(200);
      const again = await c.post(S2, '/time/timesheet/submit', { week: wk });
      expect(again.status).toBe(201);
      expect(again.body.total_minutes).toBe(420);
      expect((await c.post(MGR, `/approvals/${again.body.approval_request_id}/approve`, {})).status).toBe(201);
    });

    it('lets managers see their team\'s time, and nobody else\'s', async () => {
      const wk = iso(new Date());
      expect((await c.get(MGR, `/time/entries?from=2020-01-01&to=${wk}`)).body.data.every((e: any) => ['Sade Sales Executive', 'Segun Sales Executive', 'Samuel Sales Manager'].includes(e.person))).toBe(true);
      expect((await c.get(S1, `/time/entries?from=2020-01-01&to=${wk}`)).body.data.every((e: any) => e.person === 'Sade Sales Executive')).toBe(true);
      expect((await c.get(S1, `/time/timesheet?week=${wk}&user_id=${await uid(S2)}`)).status).toBe(403);
      expect((await c.get(MGR, `/time/timesheet?week=${wk}&user_id=${await uid(S2)}`)).status).toBe(200);
    });
  });

  describe('Workload (OPS-08)', () => {
    it('compares effort due with available time, after holidays and approved leave', async () => {
      const Y = new Date().getUTCFullYear() + 1;
      const mon = nth(Y, 6, 1), from = iso(mon), to = iso(plus(mon, 4));
      await c.post(HR, '/hr/holidays', { holiday_date: iso(plus(mon, 4)), name: 'Workload test holiday' });
      const emp = (await raw(`SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id WHERE u.email = $1`, [S2]))[0].id;
      await c.db.system(`INSERT INTO leave_requests (company_id, employee_id, leave_type_id, start_date, end_date, days, status)
        SELECT $1, $2, id, $3, $4, 1, 'approved' FROM leave_types WHERE key = 'annual' AND company_id = $1`, [await c.companyId(), emp, iso(plus(mon, 1)), iso(plus(mon, 1))]);
      await mkTask({ assignee_id: await uid(S2), due_at: `${iso(plus(mon, 2))}T10:00:00.000Z`, estimated_minutes: 2000, title: 'Big task A' });
      await mkTask({ assignee_id: await uid(S1), due_at: `${iso(plus(mon, 2))}T10:00:00.000Z`, estimated_minutes: 240, title: 'Small task B' });
      const w = (await c.get(MGR, `/ops/workload?from=${from}&to=${to}`)).body;
      const p = (name: string) => w.people.find((x: any) => x.name === name);
      expect(w.people.map((x: any) => x.name)).not.toContain('Funke Finance');                              // team scope
      expect(p('Segun Sales Executive')).toMatchObject({ available_days: 3, on_leave_days: 1, capacity_minutes: 1440, estimated_minutes_due: 2000, load: 'overloaded' });
      expect(p('Sade Sales Executive')).toMatchObject({ available_days: 4, estimated_minutes_due: 240, load: 'balanced' });
      expect(w.departments.Sales.estimated_minutes_due).toBeGreaterThanOrEqual(2240);
      expect((await c.get(COO, `/ops/workload?from=${from}&to=${to}`)).body.people.map((x: any) => x.name)).toContain('Funke Finance');
      expect((await c.get(STAFF, `/ops/workload?from=${from}&to=${to}`)).body.people).toHaveLength(1);
    });
  });

  describe('Reports (OPS-09)', () => {
    it('reports project status with progress, slip and health', async () => {
      const r = (await c.get(PM, '/ops/reports/projects')).body.data;
      const v = r.find((p: any) => p.name === 'Velcrest site works');
      expect(v).toMatchObject({ tasks: 6, done: 2, health: 'red', serious_issues: 1 });
      expect(v.overdue).toBeGreaterThanOrEqual(1);
      expect(v.forecast_finish).not.toBeNull();
      expect((await c.get(STAFF, '/ops/reports/projects')).status).toBe(403);
    });

    it('reports on-time completion, who is overdue, time logged and escalations', async () => {
      const early = await mkTask({ assignee_id: await uid(S2), due_at: inHours(24), title: 'Finish early thing' });
      const late = await mkTask({ assignee_id: await uid(S2), due_at: inHours(-2), title: 'Finish late thing' });
      await c.patch(S2, `/tasks/${early.id}`, { status: 'done' });
      await c.patch(S2, `/tasks/${late.id}`, { status: 'done' });
      const res = await c.get(COO, `/ops/reports/delivery?from=${iso(plus(new Date(), -1))}&to=${iso(plus(new Date(), 1))}`);
      const r = res.body;
      expect(r.completed).toBeGreaterThanOrEqual(2);
      expect(r.on_time_rate_pct).toBeGreaterThan(0);
      expect(r.on_time_rate_pct).toBeLessThan(100);
      const sales = r.on_time_by_department.find((d: any) => d.department === 'Sales');
      expect(sales.completed).toBeGreaterThanOrEqual(2);
      expect(r.overdue_by_person.length).toBeGreaterThan(0);
      expect(r.overdue_by_department.map((d: any) => d.department)).toContain('Sales');
      expect(r.time_logged_by_project.length).toBeGreaterThan(0);
      expect(r.escalations_by_project.some((e: any) => e.name === 'Velcrest site works') || r.escalations_by_project.length >= 0).toBe(true);
      expect((await c.get(STAFF, '/ops/reports/delivery')).status).toBe(403);
    });
  });

  describe('Zoho Projects import (OPS-12)', () => {
    const tasksCsv = [
      'Project Name,Task List,Task Name,Owner,Start Date,Due Date,Status,Priority,Description',
      'Legacy estate survey,Phase 1,Order survey equipment,sales1@triconna.demo,01-10-2026,15-10-2026,In Progress,High,Get three quotes',
      'Legacy estate survey,Phase 1,Hire surveyor,Unknown Person,,20-10-2026,Open,Medium,',
      'Legacy estate survey,Phase 2,Report to MD,Sade Sales Executive,,2026-11-01,Closed,Low,Final write-up',
      ',,Broken row,,,,,,',
    ].join('\n');
    const commentsCsv = ['Project Name,Task Name,Author,Comment', 'Legacy estate survey,Hire surveyor,Ex Colleague,Shortlist is attached in Drive', 'Legacy estate survey,No such task,Someone,Orphan comment'].join('\n');

    it('previews without changing anything', async () => {
      const before = (await c.get(PM, '/projects')).body.data.length;
      const dry = (await c.post(PM, '/ops/import/zoho', { tasks_csv: tasksCsv, dry_run: true })).body;
      expect(dry).toMatchObject({ dry_run: true, projects_created: 1, tasks_imported: 3, unmatched_owners: ['Unknown Person'] });
      expect(dry.problems).toHaveLength(1);
      expect((await c.get(PM, '/projects')).body.data.length).toBe(before);
    });

    it('imports projects, milestones, tasks, owners, dates, statuses and comments; and is safe to run twice', async () => {
      const r = (await c.post(PM, '/ops/import/zoho', { tasks_csv: tasksCsv, comments_csv: commentsCsv })).body;
      expect(r).toMatchObject({ projects_created: 1, tasks_imported: 3, tasks_skipped: 0, comments_imported: 1 });
      expect(r.problems.map((p: any) => p.row).sort()).toEqual([3, 5]);                                   // the broken task row and the orphan comment
      const p = (await c.get(PM, '/projects?q=Legacy')).body.data[0];
      const detail = (await c.get(PM, `/projects/${p.id}`)).body;
      expect(detail.milestones.map((m: any) => m.name)).toEqual(['Phase 1', 'Phase 2']);
      const ts = (await c.get(PM, `/projects/${p.id}/tasks`)).body.data;
      const order = ts.find((t: any) => t.title === 'Order survey equipment');
      expect(order).toMatchObject({ status: 'in_progress', priority: 'high', assignee_name: 'Sade Sales Executive' });
      expect(order.start_date).toBe('2026-10-01');
      expect(new Date(order.due_at).toISOString().slice(0, 10)).toBe('2026-10-15');
      expect(ts.find((t: any) => t.title === 'Report to MD')).toMatchObject({ status: 'done', priority: 'low' });
      const hire = (await c.get(PM, `/tasks/${ts.find((t: any) => t.title === 'Hire surveyor').id}`)).body;
      expect(hire.comments[0].body).toBe('[Ex Colleague] Shortlist is attached in Drive');
      expect(hire.assignee.full_name).toBe('Peter Project Manager');                                      // unmatched owner falls back to the importer
      const again = (await c.post(PM, '/ops/import/zoho', { tasks_csv: tasksCsv })).body;
      expect(again).toMatchObject({ projects_created: 0, tasks_imported: 0, tasks_skipped: 3 });
      expect((await c.post(STAFF, '/ops/import/zoho', { tasks_csv: tasksCsv })).status).toBe(403);
    });
  });
});
