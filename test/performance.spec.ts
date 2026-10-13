import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', MD = 'md@triconna.demo', COO = 'coo@triconna.demo', HOD = 'hod.sales@triconna.demo', MGR = 'sales.manager@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', FIN = 'finance1@triconna.demo', AUD = 'auditor@triconna.demo', ADMIN = 'admin@triconna.demo';
const month = new Date().toISOString().slice(0, 7);
const prevMonth = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();

describe('Performance management', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const card = async (who: string, user?: string, period = month) => c.get(who, `/performance/scorecard?period=${period}${user ? `&user_id=${user}` : ''}`);
  const item = (body: any, key: string) => body.items.find((i: any) => i.key === key);

  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  describe('KPI library (PRF-01)', () => {
    it('ships a default library tied to live system data, with role assignments', async () => {
      const lib = (await c.get(HR, '/performance/library')).body.data;
      expect(lib.length).toBeGreaterThanOrEqual(15);
      const sv = lib.find((k: any) => k.key === 'sales_value');
      expect(sv).toMatchObject({ provider: 'sales_value', unit: 'kobo', kind: 'cumulative' });
      expect(sv.assignments.map((a: any) => a.role_key)).toContain('sales_executive');
      expect(lib.find((k: any) => k.key === 'training_completion').provider).toBeNull();
    });

    it('lets HR add a KPI on a system data source and rejects bad definitions', async () => {
      const providers = (await c.get(HR, '/performance/providers')).body.data;
      expect(providers.map((p: any) => p.key)).toEqual(expect.arrayContaining(['sales_value', 'csat', 'ticket_sla']));
      const ok = await c.post(HR, '/performance/kpis', { key: 'tasks_done_test', name: 'Tasks done (test)', provider: 'tasks_completed' });
      expect(ok.status).toBe(201);
      expect(ok.body.unit).toBe('count');
      expect((await c.post(HR, '/performance/kpis', { key: 'tasks_done_test', name: 'Duplicate', provider: 'tasks_completed' })).status).toBe(409);
      expect((await c.post(HR, '/performance/kpis', { key: 'bad_source', name: 'Bad source', provider: 'nope' })).status).toBe(400);
      expect((await c.post(HR, '/performance/kpis', { key: 'manual_nounit', name: 'No unit' })).status).toBe(400);
      expect((await c.post(HR, '/performance/kpis', { key: 'bad_thresholds', name: 'Bad thresholds', unit: 'count', green_pct: 80, amber_pct: 90 })).status).toBe(400);
      const asg = await c.put(HR, `/performance/kpis/${ok.body.id}/assignments`, { role_key: 'sales_executive', weight: 2, default_target: 5 });
      expect(asg.status).toBe(200);
      expect((await c.put(HR, `/performance/kpis/${ok.body.id}/assignments`, { role_key: 'no_such_role' })).status).toBe(400);
      const del = await c.http.delete(`/performance/kpis/${ok.body.id}/assignments/sales_executive`).set('authorization', `Bearer ${await c.as(HR)}`);
      expect(del.status).toBe(200);
      expect((await c.patch(HR, `/performance/kpis/${ok.body.id}`, { active: false })).body.active).toBe(false);
    });

    it('is managed by HR only: sales staff cannot define KPIs', async () => {
      expect((await c.post(S1, '/performance/kpis', { key: 'sneaky_kpi', name: 'Sneaky', unit: 'count' })).status).toBe(403);
      expect((await c.post(MGR, '/performance/kpis', { key: 'sneaky_kpi', name: 'Sneaky', unit: 'count' })).status).toBe(403);
      expect((await c.get(STAFF, '/performance/providers')).status).toBe(403);
    });
  });

  describe('Targets and actuals', () => {
    it('shows the seeded sales targets against live sales on the scorecard (PRF-02)', async () => {
      const s1 = await uid(S1);
      const r = await card(S1);
      expect(r.status).toBe(200);
      const sv = item(r.body, 'sales_value');
      expect(sv).toMatchObject({ target: 600_000_000, target_source: 'user' });
      expect(['green', 'amber', 'red', 'early', 'no_data']).toContain(sv.status);
      expect(r.body.user.id).toBe(s1);
      // role-default targets apply when no personal target exists
      expect(item(r.body, 'attendance_punctuality').target_source).toBe('role_default');
      expect(r.body.overall).toHaveProperty('score');
    });

    it('takes manual actuals only for manual KPIs, and only from people allowed to enter them', async () => {
      const s1 = await uid(S1);
      const man = await card(S1);
      expect(item(man.body, 'training_completion')).toMatchObject({ manual: true, actual: 60 });
      const upd = await c.post(HR, '/performance/actuals', { kpi_key: 'training_completion', user_id: s1, period: month, value: 80, note: 'Fourth module done' });
      expect(upd.status).toBe(201);
      expect(item((await card(S1)).body, 'training_completion').actual).toBe(80);
      const auto = await c.post(HR, '/performance/actuals', { kpi_key: 'sales_value', user_id: s1, period: month, value: 1 });
      expect(auto.status).toBe(400);
      expect((await c.post(S1, '/performance/actuals', { kpi_key: 'training_completion', user_id: s1, period: month, value: 100 })).status).toBe(403);
      expect((await c.post(HR, '/performance/actuals', { kpi_key: 'nope', user_id: s1, period: month, value: 1 })).status).toBe(400);
      expect((await c.post(HR, '/performance/actuals', { kpi_key: 'training_completion', user_id: s1, period: 'next-week', value: 1 })).status).toBe(400);
    });

    it('sets and revises targets, keeping an audit trail, and refuses targets outside the manager\'s reach', async () => {
      const s2 = await uid(S2), fin = await uid(FIN);
      const set = await c.put(MGR, '/performance/targets', { targets: [{ kpi_key: 'sales_count', user_id: s2, period: prevMonth, target_value: 2 }] });
      expect(set.status).toBe(200);
      await c.put(MGR, '/performance/targets', { targets: [{ kpi_key: 'sales_count', user_id: s2, period: prevMonth, target_value: 3 }] });
      const list = (await c.get(MGR, `/performance/targets?period=${prevMonth}&user_id=${s2}`)).body.data;
      expect(list).toHaveLength(1);
      expect(Number(list[0].target_value)).toBe(3);
      const trail = await raw(`SELECT action FROM audit_log WHERE action = 'kpi.target_set' AND meta->>'period' = $1`, [prevMonth]);
      expect(trail.length).toBe(2);
      // the sales manager has no authority over Finance staff
      expect((await c.put(MGR, '/performance/targets', { targets: [{ kpi_key: 'sales_count', user_id: fin, period: month, target_value: 1 }] })).status).toBe(403);
      // both or neither of user/department
      expect((await c.put(MGR, '/performance/targets', { targets: [{ kpi_key: 'sales_count', period: month, target_value: 1 }] })).status).toBe(400);
      expect((await c.put(MGR, '/performance/targets', { targets: [{ kpi_key: 'unknown_kpi', user_id: s2, period: month, target_value: 1 }] })).status).toBe(400);
      expect((await c.put(S1, '/performance/targets', { targets: [{ kpi_key: 'sales_count', user_id: s2, period: month, target_value: 1 }] })).status).toBe(403);
    });

    it('supports quarterly targets', async () => {
      const s2 = await uid(S2);
      const q = `${new Date().getUTCFullYear()}-Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`;
      expect((await c.put(HR, '/performance/targets', { targets: [{ kpi_key: 'sales_count', user_id: s2, period: q, target_value: 9 }] })).status).toBe(200);
      const r = await card(S2, undefined, q);
      expect(item(r.body, 'sales_count').target).toBe(9);
      expect(r.body.period.key).toBe(q);
    });
  });

  describe('Scorecards: who can see whom', () => {
    it('lets a person see their own, and their manager see the team\'s', async () => {
      const s1 = await uid(S1);
      expect((await card(S1)).status).toBe(200);
      expect((await card(MGR, s1)).status).toBe(200);
      expect((await card(HOD, s1)).status).toBe(200);
      expect((await card(HR, s1)).status).toBe(200);
    });

    it('stops peers, other departments and auditors from reading someone else\'s', async () => {
      const s1 = await uid(S1);
      expect((await card(S2, s1)).status).toBe(403);
      expect((await card(STAFF, s1)).status).toBe(403);
      expect((await card(FIN, s1)).status).toBe(403);
      expect((await card(AUD, s1)).status).toBe(403);
    });

    it('does not let the Super Admin read performance data', async () => {
      const s1 = await uid(S1);
      expect((await card(ADMIN, s1)).status).toBe(403);
    });

    it('rejects an invalid period', async () => {
      expect((await c.get(S1, '/performance/scorecard?period=2026-13')).status).toBe(400);
    });
  });

  describe('Department scorecard and overview', () => {
    it('pools the sales team\'s results against the department target', async () => {
      const dept = (await raw(`SELECT d.id FROM departments d WHERE d.name = 'Sales'`))[0]?.id ?? (await raw(`SELECT department_id AS id FROM users WHERE email = $1`, [S1]))[0].id;
      const r = await c.get(HOD, `/performance/department-scorecard?department_id=${dept}&period=${month}`);
      expect(r.status).toBe(200);
      const sv = item(r.body, 'sales_value');
      expect(sv.target).toBe(1_500_000_000);
      expect(r.body.members.length).toBeGreaterThanOrEqual(3);
      expect((await c.get(S1, `/performance/department-scorecard?department_id=${dept}`)).status).toBe(200);
      const finDept = (await raw(`SELECT department_id AS id FROM users WHERE email = $1`, [FIN]))[0].id;
      expect((await c.get(HOD, `/performance/department-scorecard?department_id=${finDept}`)).status).toBe(403);
    });

    it('gives executives a company overview by department, and managers only their own people', async () => {
      const md = (await c.get(MD, `/performance/overview?period=${month}`)).body;
      expect(md.departments.length).toBeGreaterThanOrEqual(3);
      expect(md.people.length).toBeGreaterThanOrEqual(15);
      const mgr = (await c.get(MGR, `/performance/overview?period=${month}`)).body;
      expect(mgr.people.length).toBeLessThan(md.people.length);
      expect(mgr.people.map((p: any) => p.name)).not.toContain('Finance');
      const own = (await c.get(S1, `/performance/overview?period=${month}`)).body;
      expect(own.people).toHaveLength(1);
    });
  });

  describe('Sales targets (CRM-08)', () => {
    it('shows each sales officer\'s actual against target, with team totals', async () => {
      const r = await c.get(MGR, `/crm/targets?period=${month}`);
      expect(r.status).toBe(200);
      const names = r.body.officers.map((o: any) => o.name);
      expect(names.length).toBeGreaterThanOrEqual(2);
      const s1 = r.body.officers.find((o: any) => o.target_kobo === 600_000_000);
      expect(s1).toBeTruthy();
      expect(r.body.team.target_kobo).toBeGreaterThanOrEqual(600_000_000 + 450_000_000);
      expect(r.body.team.actual_kobo).toBe(r.body.officers.reduce((n: number, o: any) => n + o.actual_kobo, 0));
    });

    it('is restricted to those who can see CRM; an executive sees only themselves', async () => {
      const r = await c.get(S1, `/crm/targets?period=${month}`);
      expect(r.status).toBe(200);
      expect(r.body.officers.length).toBeLessThanOrEqual(1);
      expect((await c.get(STAFF, '/crm/targets')).status).toBe(403);
    });

    it('puts the executive\'s own target on their sales dashboard', async () => {
      const d = (await c.get(S1, '/dashboards/sales')).body;
      expect(d.my_target).toMatchObject({ period: month, target_kobo: 600_000_000 });
      expect(d.my_target).toHaveProperty('achievement_pct');
    });

    it('counts a confirmed sale towards the officer\'s actual', async () => {
      const before = (await c.get(MGR, `/crm/targets?period=${month}`)).body.officers.find((o: any) => o.target_kobo === 450_000_000);
      const s2 = await uid(S2);
      await raw(`INSERT INTO sales (company_id, sale_no, client_id, plot_id, price_kobo, officer_id, status)
        SELECT s.company_id, 'PERF-TEST-1', s.client_id, p.id, 100000000, $1, 'active' FROM sales s, plots p WHERE p.status = 'available' LIMIT 1`, [s2]);
      const after = (await c.get(MGR, `/crm/targets?period=${month}`)).body.officers.find((o: any) => o.target_kobo === 450_000_000);
      expect(after.actual_kobo - before.actual_kobo).toBe(100_000_000);
      expect(after.sales - before.sales).toBe(1);
    });
  });

  describe('Alerts to the line manager (PRF-04)', () => {
    it('raised underperformance alerts at seed time to the right manager, once per person and KPI', async () => {
      const alerts = (await c.get(HR, '/performance/alerts')).body.data;
      expect(alerts.length).toBeGreaterThan(0);
      const keys = alerts.map((a: any) => `${a.user_id}|${a.kind}|${a.period}|${a.kpi ?? ''}`);
      expect(new Set(keys).size).toBe(keys.length);
      const mine = alerts.filter((a: any) => a.person === 'Ada Sales Executive' || a.kind === 'underperformance');
      expect(mine.length).toBeGreaterThan(0);
      expect(alerts.every((a: any) => a.notified)).toBe(true);
    });

    it('is idempotent when forced again, and runs at most once a day otherwise', async () => {
      const n = (await c.get(HR, '/performance/alerts')).body.data.length;
      const again = await c.post(HR, '/performance/alerts/run', { force: true });
      expect(again.body.raised).toBe(0);
      expect((await c.get(HR, '/performance/alerts')).body.data).toHaveLength(n);
      const first = await c.post(HR, '/performance/alerts/run', {});
      const second = await c.post(HR, '/performance/alerts/run', {});
      expect(second.body.skipped).toBe('already ran today');
      expect(first.body.skipped).toBeUndefined();
    });

    it('notifies the line manager of someone with several overdue tasks, once a week', async () => {
      const s2 = await uid(S2);
      await raw(`DELETE FROM tasks WHERE title LIKE 'Perf overdue %'`);
      for (let i = 0; i < 4; i++) {
        await raw(`INSERT INTO tasks (company_id, title, assignee_id, created_by, due_at, status) SELECT company_id, $2, id, id, now() - interval '3 days', 'open' FROM users WHERE id = $1`, [s2, `Perf overdue ${i}`]);
      }
      const run = await c.post(HR, '/performance/alerts/run', { force: true });
      expect(run.body.raised).toBeGreaterThanOrEqual(1);
      const alerts = (await c.get(HR, '/performance/alerts')).body.data.filter((a: any) => a.kind === 'missed_deadlines' && a.user_id === s2);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].detail.overdue_tasks).toBeGreaterThanOrEqual(4);
      expect(alerts[0].period).toMatch(/^week-of-\d{4}-\d{2}-\d{2}$/);
      const line = (await raw(`SELECT line_manager_id FROM users WHERE id = $1`, [s2]))[0].line_manager_id ?? (await uid(MGR));
      const notified = (await raw(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'performance.alert'`, [line]))[0].n;
      expect(notified).toBeGreaterThan(0);
      expect((await c.post(HR, '/performance/alerts/run', { force: true })).body.raised).toBe(0);
    });

    it('lets the manager acknowledge an alert once, with a note; others cannot', async () => {
      const alerts = (await c.get(HR, '/performance/alerts?status=open')).body.data;
      const a = alerts[0];
      expect((await c.post(S1, `/performance/alerts/${a.id}/acknowledge`, { note: 'Not mine' })).status).toBe(403);
      const ok = await c.post(HR, `/performance/alerts/${a.id}/acknowledge`, { note: 'Agreed a plan in 1:1' });
      expect(ok.status).toBe(201);
      expect((await c.post(HR, `/performance/alerts/${a.id}/acknowledge`, {})).status).toBe(409);
      const ack = (await c.get(HR, '/performance/alerts?status=acknowledged')).body.data;
      expect(ack.find((x: any) => x.id === a.id)).toMatchObject({ note: 'Agreed a plan in 1:1', acknowledged_by: expect.any(String) });
    });

    it('runs from the scheduler without error', async () => {
      const r = await c.app.get(JobsService).tick();
      expect(JSON.stringify(r)).toContain('performance');
    });
  });
});
