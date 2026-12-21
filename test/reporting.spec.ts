import { JobsService } from '../src/platform/jobs/jobs.service';
import { ReportingService } from '../src/modules/reporting/reporting.service';
import { periodContaining } from '../src/modules/reporting/periods';
import { boot, Ctx } from './helpers';

const COO = 'coo@triconna.demo', OPS = 'opsdirector@triconna.demo', MD = 'md@triconna.demo', HOD = 'hod.sales@triconna.demo', PM = 'pm@triconna.demo', CXL = 'cxlead@triconna.demo', HR = 'hr@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', AUD = 'auditor@triconna.demo', ADMIN = 'admin@triconna.demo', RD = 'rd.manager@triconna.demo', FIN = 'finance1@triconna.demo';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 864e5));
const thisWeek = periodContaining('weekly', iso(new Date())).key;
const lastWeek = periodContaining('weekly', daysAgo(7)).key;
const weekBefore = periodContaining('weekly', daysAgo(14)).key;

const complete = (extra: object = {}) => ({ achievements: 'Closed the open site issues.', next_week: 'Start phase two.', declaration: true, ...extra });

describe('Departmental reporting', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const mineOf = async (who: string, key = 'weekly_department', period = thisWeek) => (await c.get(who, '/reports/mine')).body.data.find((r: any) => r.template_key === key && r.period_key === period);
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  let seq = 0;

  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  describe('Templates (RPT-01)', () => {
    it('ships the weekly, monthly and annual departmental reports as forms', async () => {
      const t = (await c.get(COO, '/reports/templates')).body.data;
      expect(t.map((x: any) => x.key)).toEqual(expect.arrayContaining(['weekly_department', 'monthly_department', 'annual_department']));
      const weekly = t.find((x: any) => x.key === 'weekly_department');
      expect(weekly.sections.map((s: any) => s.type)).toEqual(['followups', 'text', 'figures', 'text', 'text', 'declaration']);
      expect(weekly.cadence).toBe('weekly');
    });

    it('is configured by Operations and the COO (and IT), not by HR or department heads', async () => {
      const body = { key: 'quarterly_review', name: 'Quarterly review', cadence: 'quarterly', sections: [{ type: 'text', key: 'summary', title: 'Summary', required: true }, { type: 'declaration', key: 'declaration', title: 'Declaration', text: 'True and fair' }] };
      for (const who of [HR, HOD, STAFF]) expect((await c.post(who, '/reports/templates', body)).status).toBe(403);
      const ok = await c.post(OPS, '/reports/templates', body);
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ key: 'quarterly_review', version: 1, reviewer: 'line_manager', due_days_after: 2 });
      expect((await c.post(COO, '/reports/templates', body)).status).toBe(409);
    });

    it('rejects broken forms and unknown data sources', async () => {
      const bad = await c.post(OPS, '/reports/templates', { key: `broken_${++seq}`, name: 'Broken form', cadence: 'monthly', sections: [{ type: 'text', key: 'a', title: 'A' }, { type: 'text', key: 'a', title: 'A' }] });
      expect(bad.status).toBe(422);
      expect(bad.body.issues.map((i: any) => i.message)).toContain('Duplicate section key');
      const src = await c.post(OPS, '/reports/templates', { key: `badsrc_${++seq}`, name: 'Bad source', cadence: 'monthly', sections: [{ type: 'figures', key: 'figs', title: 'Figures', rows: [{ key: 'x', label: 'X', source: 'telepathy' }] }] });
      expect(src.status).toBe(400);
      expect((await c.post(OPS, '/reports/templates', { key: `adhoc_sched_${++seq}`, name: 'Odd', cadence: 'adhoc', submitters: { type: 'department_heads' }, sections: [{ type: 'text', key: 'a1', title: 'A' }] })).status).toBe(400);
    });

    it('raises the version when the form changes but leaves reports already raised as they were', async () => {
      const t = (await c.get(OPS, '/reports/templates')).body.data.find((x: any) => x.key === 'quarterly_review');
      const upd = await c.patch(OPS, `/reports/templates/${t.id}`, { sections: [...t.sections, { type: 'text', key: 'risks', title: 'Risks' }] });
      expect(upd.body.version).toBe(2);
      expect((await c.patch(OPS, `/reports/templates/${t.id}`, { name: 'Quarterly review (renamed)' })).body.version).toBe(2);
      expect((await c.patch(OPS, `/reports/templates/${t.id}`, { cadence: 'weekly' })).status).toBe(400);
      expect((await c.patch(OPS, `/reports/templates/${t.id}`, { active: false })).body.active).toBe(false);
      const wk = await raw(`SELECT s.template_version, jsonb_array_length(s.sections) AS n FROM report_submissions s JOIN report_templates t ON t.id = s.template_id WHERE t.key = 'weekly_department' LIMIT 1`);
      expect(wk[0]).toMatchObject({ template_version: 1, n: 6 });
    });
  });

  describe('Obligations: who owes what, when', () => {
    it('raises this week\'s report for every department head, and none for other staff', async () => {
      for (const head of [HOD, CXL, HR, RD, PM, FIN]) expect(await mineOf(head)).toMatchObject({ status: expect.stringMatching(/due|draft/), template_key: 'weekly_department' });
      expect(await mineOf(S1)).toBeUndefined();
      expect(await mineOf(STAFF)).toBeUndefined();
      const r = await mineOf(HOD);
      expect(r.ref).toMatch(/^RPT-20\d\d-\d{5}$/);
      expect(new Date(r.due_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('sets the deadline for the day after the week ends and is idempotent', async () => {
      const r = await mineOf(HOD);
      const end = periodContaining('weekly', iso(new Date())).to;
      expect(iso(new Date(r.due_at))).toBe(iso(new Date(new Date(end + 'T00:00:00Z').getTime() + 864e5)));
      const before = (await raw(`SELECT count(*)::int AS n FROM report_submissions`))[0].n;
      expect((await c.post(OPS, '/reports/obligations/run', {})).body.raised).toBe(0);
      expect((await raw(`SELECT count(*)::int AS n FROM report_submissions`))[0].n).toBe(before);
      expect((await c.post(STAFF, '/reports/obligations/run', {})).status).toBe(403);
    });

    it('can raise the reports for a past period, and numbers them without gaps', async () => {
      const { body } = await c.post(OPS, '/reports/obligations/run', { as_of: daysAgo(21) });
      expect(body.raised).toBeGreaterThan(0);
      const refs = (await raw<{ ref: string }>(`SELECT ref FROM report_submissions ORDER BY ref`)).map((r) => Number(r.ref.slice(-5)));
      expect(refs).toEqual(refs.map((_, i) => i + 1));
    });

    it('lets a template name who owes it: a role, within chosen departments', async () => {
      const t = await c.post(OPS, '/reports/templates', { key: `sales_monthly_${++seq}`, name: 'Sales officer monthly note', cadence: 'monthly', due_days_after: 5, submitters: { type: 'role', role_keys: ['sales_executive'] },
        sections: [{ type: 'text', key: 'note', title: 'Note', required: true }] });
      expect(t.status).toBe(201);
      await c.post(OPS, '/reports/obligations/run', {});
      const month = periodContaining('monthly', iso(new Date())).key;
      expect((await mineOf(S1, t.body.key, month))).toBeTruthy();
      expect((await mineOf(S2, t.body.key, month))).toBeTruthy();
      expect((await mineOf(HOD, t.body.key, month))).toBeUndefined();
    });

    it('supports one-off requests from named people', async () => {
      const t = await c.post(OPS, '/reports/templates', { key: `adhoc_status_${++seq}`, name: 'Status update', cadence: 'adhoc', sections: [{ type: 'text', key: 'status', title: 'Status', required: true }] });
      const s1 = await uid(S1), s2 = await uid(S2);
      const due = new Date(Date.now() + 2 * 864e5).toISOString();
      expect((await c.post(OPS, `/reports/templates/${t.body.id}/request`, { user_ids: [s1, s2], due_at: due, title: 'Site status' })).body.requested).toBe(2);
      const mine = (await c.get(S1, '/reports/mine')).body.data.find((r: any) => r.template_key === t.body.key);
      expect(mine).toMatchObject({ status: 'due', title: expect.stringContaining('Status update') });
      expect((await notes(S1, 'report.requested')).length).toBeGreaterThan(0);
      expect((await c.post(OPS, `/reports/templates/${t.body.id}/request`, { user_ids: [s1], due_at: new Date(Date.now() - 1000).toISOString() })).status).toBe(400);
      const weekly = (await c.get(OPS, '/reports/templates')).body.data.find((x: any) => x.key === 'weekly_department');
      expect((await c.post(OPS, `/reports/templates/${weekly.id}/request`, { user_ids: [s1], due_at: due })).status).toBe(400);
    });
  });

  describe('Writing and submitting (RPT-02)', () => {
    let id: string;
    beforeAll(async () => { id = (await mineOf(PM)).id; });

    it('opens with the system\'s own figures and the last report\'s open items', async () => {
      const r = (await c.get(PM, `/reports/submissions/${id}`)).body;
      expect(r.editable).toBe(true);
      expect(r.system_figures.figures).toHaveProperty('tasks_completed');
      expect(r.system_figures.figures).not.toHaveProperty('meetings_held');
      expect(r.suggested_followups).toEqual([{ section: 'followups', items: [] }]);
    });

    it('carries unfinished follow-ups forward from the previous report', async () => {
      const r = (await c.get(HOD, `/reports/submissions/${(await mineOf(HOD)).id}`)).body;
      expect(r.suggested_followups[0].items).toEqual([{ item: 'Finalise Q4 campaign brief', status: 'in_progress', comment: '' }]);
    });

    it('refuses an incomplete submission, listing what is missing', async () => {
      const r = await c.post(PM, `/reports/submissions/${id}/submit`, {});
      expect(r.status).toBe(422);
      expect(r.body.issues.map((i: any) => `${i.section}:${i.message}`)).toEqual(expect.arrayContaining(['achievements:Required', 'next_week:Required', 'declaration:The declaration must be confirmed']));
    });

    it('saves a draft in pieces, merging sections, and validates the shape', async () => {
      const a = await c.put(PM, `/reports/submissions/${id}`, { content: { achievements: 'Roads graded.' } });
      expect(a.status).toBe(200);
      expect(a.body.status).toBe('draft');
      await c.put(PM, `/reports/submissions/${id}`, { content: { challenges: 'Rain delays.' } });
      expect((await c.get(PM, `/reports/submissions/${id}`)).body.content).toMatchObject({ achievements: 'Roads graded.', challenges: 'Rain delays.' });
      expect((await c.put(PM, `/reports/submissions/${id}`, { content: { nonsense: 1 } })).status).toBe(422);
      expect((await c.put(PM, `/reports/submissions/${id}`, { content: { figures: { meetings_held: { value: 'lots' } } } })).status).toBe(422);
      expect((await c.put(HOD, `/reports/submissions/${id}`, { content: { achievements: 'Not mine' } })).status).toBe(404);
    });

    it('makes a typed figure that disagrees with the system explain itself', async () => {
      const sys = (await c.get(PM, `/reports/submissions/${id}`)).body.system_figures.figures.tasks_completed;
      const bad = await c.post(PM, `/reports/submissions/${id}/submit`, { content: complete({ figures: { tasks_completed: { value: sys + 7 } } }) });
      expect(bad.status).toBe(422);
      expect(bad.body.issues[0].message).toContain('Explain the difference');
    });

    it('submits on time, fills blank figures from the system, and routes it to a reviewer', async () => {
      const sys = (await c.get(PM, `/reports/submissions/${id}`)).body.system_figures.figures.tasks_completed;
      const ok = await c.post(PM, `/reports/submissions/${id}/submit`, { content: complete({ figures: { tasks_completed: { value: sys + 2, note: 'Two done offline' }, meetings_held: { value: 4 } } }) });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ status: 'submitted', late: false, revisions: 1 });
      const r = (await c.get(PM, `/reports/submissions/${id}`)).body;
      expect(r.content.figures.tasks_completed).toEqual({ value: sys + 2, note: 'Two done offline' });
      expect(r.content.figures.overdue_tasks.value).toBe(r.system_figures.figures.overdue_tasks);
      expect(r.editable).toBe(false);
      expect(r.reviewer_id).toBeTruthy();
      expect((await c.put(PM, `/reports/submissions/${id}`, { content: { challenges: 'Late edit' } })).status).toBe(409);
      expect((await c.post(PM, `/reports/submissions/${id}/submit`, {})).status).toBe(409);
    });
  });

  describe('Review (RPT-03)', () => {
    let id: string, reviewer: string;
    beforeAll(async () => {
      id = (await mineOf(PM)).id;
      const row = (await raw(`SELECT u.email FROM report_submissions s JOIN users u ON u.id = s.reviewer_id WHERE s.id = $1`, [id]))[0];
      reviewer = row.email;
    });

    it('goes to a company executive when the submitter has no manager above them', async () => {
      expect(reviewer).toBe(COO);
      const q = (await c.get(COO, '/reports/to-review')).body.data;
      expect(q.map((r: any) => r.id)).toContain(id);
      expect((await c.get(PM, '/reports/to-review')).status).toBe(403);
      expect((await notes(COO, 'report.submitted')).length).toBeGreaterThan(0);
    });

    it('does not let people review their own report, or reports outside their reach', async () => {
      expect((await c.post(PM, `/reports/submissions/${id}/review`, { decision: 'accept' })).status).toBe(403);
      expect((await c.post(S1, `/reports/submissions/${id}/review`, { decision: 'accept' })).status).toBe(403);
      expect((await c.post(HOD, `/reports/submissions/${id}/review`, { decision: 'accept' })).status).toBe(404);
      expect((await c.post(CXL, `/reports/submissions/${id}/review`, { decision: 'accept' })).status).toBe(404);
    });

    it('requires a reason to return a report, then lets the author revise and resubmit it', async () => {
      expect((await c.post(COO, `/reports/submissions/${id}/review`, { decision: 'return' })).status).toBe(400);
      const ret = await c.post(COO, `/reports/submissions/${id}/review`, { decision: 'return', comment: 'Add the road lengths completed.' });
      expect(ret.body.status).toBe('returned');
      const n = (await notes(PM, 'report.returned'))[0];
      expect(n).toMatchObject({ critical: true, body: 'Add the road lengths completed.' });
      expect((await mineOf(PM)).status).toBe('returned');
      expect((await c.put(PM, `/reports/submissions/${id}`, { content: { achievements: 'Roads graded: 4.2km.' } })).status).toBe(200);
      const again = await c.post(PM, `/reports/submissions/${id}/submit`, {});
      expect(again.body).toMatchObject({ status: 'submitted', revisions: 2, late: false });
      expect((await c.post(COO, `/reports/submissions/${id}/review`, { decision: 'accept', comment: 'Good.' })).body.status).toBe('accepted');
      expect((await notes(PM, 'report.accepted')).length).toBe(1);
    });

    it('keeps every decision on the record and locks an accepted report', async () => {
      const r = (await c.get(PM, `/reports/submissions/${id}`)).body;
      expect(r.reviews.map((x: any) => `${x.revision}:${x.decision}`)).toEqual(['1:return', '2:accept']);
      expect(r.editable).toBe(false);
      expect(r.accepted_at).toBeTruthy();
      expect((await c.post(COO, `/reports/submissions/${id}/review`, { decision: 'return', comment: 'Changed my mind' })).status).toBe(409);
      await expect(c.db.system(`UPDATE report_reviews SET comment = 'edited' WHERE submission_id = $1`, [id])).rejects.toThrow(/append-only/);
    });

    it('sends a line manager\'s team report to that manager', async () => {
      const s = await mineOf(CXL, 'weekly_department', lastWeek);
      expect(s.status).toBe('submitted');
      const mgr = await c.get(CXL, `/reports/submissions/${s.id}`);
      expect(mgr.body.reviewer_id).toBeTruthy();
      // seeded after the deadline had passed, except on a Monday, when last week's deadline (that night) is still to come
      expect(mgr.body.due_at).toBeTruthy(); expect(mgr.body.first_submitted_at ?? mgr.body.submitted_at).toBeTruthy();
      expect(mgr.body.late).toBe(new Date(mgr.body.due_at).getTime() < new Date(mgr.body.first_submitted_at ?? mgr.body.submitted_at).getTime());
    });
  });

  describe('Visibility', () => {
    it('lets people read their own, managers their department\'s, executives and auditors all, and not IT or peers', async () => {
      const hodRpt = await mineOf(HOD), pmRpt = await mineOf(PM);
      expect((await c.get(HOD, `/reports/submissions/${hodRpt.id}`)).status).toBe(200);
      expect((await c.get(COO, `/reports/submissions/${hodRpt.id}`)).status).toBe(200);
      expect((await c.get(MD, `/reports/submissions/${hodRpt.id}`)).status).toBe(200);
      expect((await c.get(AUD, `/reports/submissions/${hodRpt.id}`)).status).toBe(200);
      expect((await c.get(S1, `/reports/submissions/${hodRpt.id}`)).status).toBe(404);
      expect((await c.get(HOD, `/reports/submissions/${pmRpt.id}`)).status).toBe(404);
      expect((await c.get(ADMIN, `/reports/submissions/${hodRpt.id}`)).status).toBe(403);
    });

    it('scopes the register to the caller', async () => {
      const all = (await c.get(COO, '/reports/register')).body;
      const hod = (await c.get(HOD, '/reports/register')).body;
      const staff = (await c.get(STAFF, '/reports/register')).body;
      expect(all.data.length).toBeGreaterThan(hod.data.length);
      expect(new Set(hod.data.map((r: any) => r.department))).toEqual(new Set(['Sales']));
      expect(staff.data).toHaveLength(0);
      expect((await c.get(ADMIN, '/reports/register')).status).toBe(403);
    });
  });

  describe('Register (RPT-04)', () => {
    it('shows every report owed with its status, lateness and reviewer, with totals', async () => {
      const r = (await c.get(COO, '/reports/register')).body;
      expect(r.summary.total).toBe(r.data.length);
      expect(r.summary.accepted).toBeGreaterThanOrEqual(2);
      expect(r.summary.overdue).toBeGreaterThanOrEqual(1);
      expect(r.summary.on_time_pct).toBeGreaterThanOrEqual(0);
      const sales = r.by_department.find((d: any) => d.department === 'Sales');
      expect(sales.reports).toBeGreaterThanOrEqual(3);
      const accepted = r.data.find((x: any) => x.status === 'accepted');
      expect(accepted).toMatchObject({ reviewer: expect.any(String), submitter: expect.any(String) });
    });

    it('filters by period, template, status, department and overdue', async () => {
      expect((await c.get(COO, `/reports/register?period=${thisWeek}&template_key=weekly_department`)).body.data.every((x: any) => x.period_key === thisWeek && x.template_key === 'weekly_department')).toBe(true);
      const od = (await c.get(COO, '/reports/register?overdue=true')).body.data;
      expect(od.length).toBeGreaterThan(0);
      expect(od.every((x: any) => x.overdue && ['due', 'draft'].includes(x.status))).toBe(true);
      expect((await c.get(COO, '/reports/register?status=accepted')).body.data.every((x: any) => x.status === 'accepted')).toBe(true);
      const dept = (await raw(`SELECT id FROM departments WHERE name = 'Sales'`))[0].id;
      expect((await c.get(COO, `/reports/register?department_id=${dept}`)).body.data.every((x: any) => x.department === 'Sales')).toBe(true);
    });

    it('records late submissions against the person', async () => {
      const row = (await c.get(FIN, '/reports/mine')).body.data.find((r: any) => r.period_key === lastWeek && r.template_key === 'weekly_department');
      await c.db.system(`UPDATE report_submissions SET due_at = now() - interval '1 day' WHERE id = $1`, [row.id]);     // last week's deadline is still ahead on a Monday
      const row2 = (await c.get(FIN, '/reports/mine')).body.data.find((r: any) => r.id === row.id);
      expect(row2.overdue).toBe(true);
      const done = await c.post(FIN, `/reports/submissions/${row.id}/submit`, { content: complete() });
      expect(done.body.late).toBe(true);
      const reg = (await c.get(COO, '/reports/register?status=submitted')).body;
      expect(reg.data.find((x: any) => x.id === row.id).late).toBe(true);
      expect(reg.summary.late).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Deadlines: reminders, overdue notices, escalation', () => {
    const run = () => c.app.get(ReportingService).runJobs();
    const inTenant = async <T>(fn: () => Promise<T>) => c.db.runInTenant(await c.companyId(), undefined, fn);

    it('tells the author and their reviewer once when a report goes overdue', async () => {
      const r = (await c.get(RD, '/reports/mine')).body.data.find((x: any) => x.period_key === weekBefore && x.template_key === 'weekly_department');
      expect(r).toBeTruthy();
      const about = async () => (await notes(RD, 'report.overdue')).filter((n: any) => n.link?.submission_id === r.id).length;
      expect(await about()).toBe(1);
      await inTenant(run);
      expect(await about()).toBe(1);
    });

    it('reminds before the deadline, once', async () => {
      const r = await mineOf(HR);
      await raw(`UPDATE report_submissions SET due_at = now() + interval '6 hours', reminded_at = NULL WHERE id = $1`, [r.id]);
      const out = await inTenant(run);
      expect(out.reminded).toBeGreaterThanOrEqual(1);
      expect((await notes(HR, 'report.reminder')).some((n: any) => n.title.includes('Due soon'))).toBe(true);
      expect((await inTenant(run)).reminded).toBe(0);
    });

    it('escalates to the head of department, or an executive for a head, once it is badly late', async () => {
      const r = (await c.get(RD, '/reports/mine')).body.data.find((x: any) => x.period_key === weekBefore && x.template_key === 'weekly_department');
      await raw(`UPDATE report_submissions SET due_at = now() - interval '3 days', escalated_at = NULL WHERE id = $1`, [r.id]);
      const out = await inTenant(run);
      expect(out.escalated).toBeGreaterThanOrEqual(1);
      expect((await notes(COO, 'report.escalated')).length).toBeGreaterThanOrEqual(1);
      expect((await inTenant(run)).escalated).toBe(0);
    });

    it('does not chase reports that were handed in', async () => {
      const r = await mineOf(PM);
      expect(['accepted', 'submitted']).toContain(r.status);
      expect((await notes(PM, 'report.overdue')).filter((n: any) => n.link?.submission_id === r.id)).toHaveLength(0);
    });

    it('runs from the scheduler', async () => {
      const out = await c.app.get(JobsService).tick();
      expect(JSON.stringify(out)).toContain('reports');
    });
  });
});
