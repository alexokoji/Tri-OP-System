import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', ADMIN = 'admin@triconna.demo', COO = 'coo@triconna.demo', MGR = 'sales.manager@triconna.demo';
const Y = new Date().getUTCFullYear() + 1;
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** n-th given weekday (0=Sun..6=Sat) of a month */
const nth = (year: number, month: number, dow: number, n = 1) => { const d = new Date(Date.UTC(year, month - 1, 1)); while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1); d.setUTCDate(d.getUTCDate() + 7 * (n - 1)); return d; };
const plus = (d: Date, days: number) => new Date(d.getTime() + days * 864e5);

describe('HR and administration', () => {
  let c: Ctx;
  let emp: Record<string, string> = {};
  const userId = async (email: string) => (await c.get(email, '/me')).body.id;
  beforeAll(async () => {
    c = await boot();
    const all = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
    const users = (await c.get(ADMIN, '/admin/users')).body.data;
    for (const e of all) { const u = users.find((x: any) => x.id === e.user_id); if (u) emp[u.email] = e.id; }
  });
  afterAll(async () => { await c.app.close(); });

  describe('Employee records and scopes (HR-01, HR-04)', () => {
    it('HR sees every record; a manager sees their team; staff see only themselves', async () => {
      const hr = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
      expect(hr.length).toBeGreaterThanOrEqual(15);
      const team = (await c.get(MGR, '/hr/employees')).body.data.map((e: any) => e.full_name);
      expect(team).toEqual(expect.arrayContaining(['Samuel Sales Manager', 'Sade Sales Executive', 'Segun Sales Executive']));
      expect(team).not.toContain('Funke Finance');
      const own = (await c.get('staff@triconna.demo', '/hr/employees')).body.data;
      expect(own).toHaveLength(1);
      expect(own[0].full_name).toBe('Sola Staff Member');
      expect((await c.get('staff@triconna.demo', `/hr/employees/${emp['finance1@triconna.demo']}`)).status).toBe(404);
    });

    it('creates and edits employees; edits are audited; only HR can write', async () => {
      const e = await c.post(HR, '/hr/employees', { full_name: 'Newhire Okoro', job_title: 'Analyst', start_date: '2026-11-02', department_id: (await c.get(ADMIN, '/admin/departments')).body.data.find((d: any) => d.name === 'Finance').id, line_manager_id: emp['finance1@triconna.demo'] });
      expect(e.status).toBe(201);
      expect(e.body.employee_no).toMatch(/^TR-FIN-FSTA-\d{3}$/);
      expect((await c.patch(HR, `/hr/employees/${e.body.id}`, { job_title: 'Senior Analyst', grade: 'G6' })).body.job_title).toBe('Senior Analyst');
      const log = (await c.get(COO, `/audit?action=employee.updated&entity_id=${e.body.id}`)).body.data[0];
      expect(log.before.job_title).toBe('Analyst');
      expect(log.after.job_title).toBe('Senior Analyst');
      expect((await c.patch(COO, `/hr/employees/${e.body.id}`, { grade: 'G9' })).status).toBe(403);
      expect((await c.post('sales1@triconna.demo', '/hr/employees', { full_name: 'Nope', start_date: '2026-01-01' })).status).toBe(403);
    });

    it('refuses reporting loops and logins that are already linked', async () => {
      const boss = emp['coo@triconna.demo'], report = emp['staff@triconna.demo'];
      expect((await c.patch(HR, `/hr/employees/${boss}`, { line_manager_id: report })).status).toBe(400);
      expect((await c.patch(HR, `/hr/employees/${report}`, { line_manager_id: report })).status).toBe(400);
      const uid = await userId('staff@triconna.demo');
      expect((await c.post(HR, '/hr/employees', { full_name: 'Dup Login', start_date: '2026-01-01', user_id: uid })).status).toBe(409);
    });

    it('builds the org chart from reporting lines, visible to everyone', async () => {
      const chart = (await c.get('staff@triconna.demo', '/hr/org-chart')).body;
      expect(chart.headcount).toBeGreaterThanOrEqual(15);
      const md = chart.roots.find((r: any) => r.name === 'Mide Managing Director');
      expect(md.reports.map((r: any) => r.name)).toContain('Chidi Chief Operating Officer');
      const coo = md.reports.find((r: any) => r.name === 'Chidi Chief Operating Officer');
      expect(coo.reports.length).toBeGreaterThan(3);
    });

    it('keeps the login\'s manager in step with the HR record', async () => {
      // Moving Sola under the Sales Manager changes who approves Sola\'s leave
      await c.patch(HR, `/hr/employees/${emp['staff@triconna.demo']}`, { line_manager_id: emp[MGR] });
      const r = await c.post('staff@triconna.demo', '/hr/leave/requests', { leave_type: 'annual', start_date: iso(nth(Y, 5, 1)), end_date: iso(nth(Y, 5, 1)) });
      expect(r.status).toBe(201);
      expect((await c.get(MGR, '/approvals/inbox')).body.data.some((a: any) => a.doc_id === r.body.id)).toBe(true);
      await c.patch(HR, `/hr/employees/${emp['staff@triconna.demo']}`, { line_manager_id: emp[COO] });
      await c.post('staff@triconna.demo', `/hr/leave/requests/${r.body.id}/cancel`);
    });
  });

  describe('Protected data (salary, ID, bank, disciplinary)', () => {
    const target = () => emp['sales1@triconna.demo'];
    it('is visible only to HR and executives, and never to Super Admin', async () => {
      expect((await c.get(HR, `/hr/employees/${target()}/sensitive`)).body.salary_kobo).toBeGreaterThan(0);
      expect((await c.get(COO, `/hr/employees/${target()}/sensitive`)).status).toBe(200);
      for (const who of [ADMIN, MGR, 'sales1@triconna.demo', 'finance1@triconna.demo', 'auditor@triconna.demo']) {
        expect((await c.get(who, `/hr/employees/${target()}/sensitive`)).status).toBe(403);
      }
      expect((await c.get(ADMIN, `/hr/employees/${target()}/disciplinary`)).status).toBe(403);
    });

    it('is encrypted at rest and audited without recording the values', async () => {
      const upd = await c.put(HR, `/hr/employees/${target()}/sensitive`, { salary_kobo: 987_654_321, account_number: '0123456789' });
      expect(upd.body.updated_fields).toEqual(['salary_kobo', 'account_number']);
      const raw = (await c.db.system(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [target()])).rows[0].ciphertext as string;
      expect(raw.startsWith('v1.')).toBe(true);
      expect(raw).not.toContain('987654321');
      expect(raw).not.toContain('0123456789');
      const merged = (await c.get(HR, `/hr/employees/${target()}/sensitive`)).body;
      expect(merged).toMatchObject({ salary_kobo: 987_654_321, account_number: '0123456789', bank_name: 'Demo Bank' });   // earlier fields kept
      const audit = (await c.get(COO, '/audit?action=employee.sensitive_updated')).body.data;
      expect(JSON.stringify(audit)).not.toContain('987654321');
      expect(audit[0].meta.fields).toContain('salary_kobo');
      expect((await c.get(COO, '/audit?action=employee.sensitive_viewed')).body.data.length).toBeGreaterThan(0);
      // Executives can read but not write
      expect((await c.put(COO, `/hr/employees/${target()}/sensitive`, { salary_kobo: 1 })).status).toBe(403);
    });

    it('records disciplinary actions for HR only', async () => {
      expect((await c.post(HR, `/hr/employees/${target()}/disciplinary`, { kind: 'warning', occurred_on: '2026-09-01', summary: 'Repeated lateness' })).status).toBe(201);
      expect((await c.get(HR, `/hr/employees/${target()}/disciplinary`)).body.data).toHaveLength(1);
      expect((await c.get('sales1@triconna.demo', `/hr/employees/${target()}/disciplinary`)).status).toBe(403);
    });
  });

  describe('Document vault (HR-02)', () => {
    it('shows an employee only their own documents, HR everyone\'s, and logs every access', async () => {
      const staffEmp = emp['staff@triconna.demo'];
      expect((await c.get('staff@triconna.demo', `/hr/employees/${staffEmp}/documents`)).body.data[0].title).toMatch(/contract/i);
      expect((await c.get('cx@triconna.demo', `/hr/employees/${staffEmp}/documents`)).status).toBe(403);
      expect((await c.get(HR, `/hr/employees/${staffEmp}/documents`)).status).toBe(200);
      expect((await c.get(COO, '/audit?action=employee_document.accessed')).body.data.length).toBeGreaterThanOrEqual(2);
      expect((await c.post('cx@triconna.demo', `/hr/employees/${staffEmp}/documents`, { doc_type: 'id', title: 'x', file_ref: 'a/b' })).status).toBe(403);
    });

    it('lists documents about to expire and alerts HR and the employee once', async () => {
      const exp = (await c.get(HR, '/hr/documents/expiring?days=30')).body.data;
      expect(exp.map((d: any) => d.title)).toContain('Employment contract (fixed term)');
      await c.app.get(JobsService).tick();
      await c.app.get(JobsService).tick();
      const mine = (await c.get('staff@triconna.demo', '/notifications')).body.data.filter((n: any) => n.type === 'hr.document_expiring');
      expect(mine).toHaveLength(1);
      expect((await c.get(HR, '/notifications')).body.data.filter((n: any) => n.type === 'hr.document_expiring')).toHaveLength(1);
    });
  });

  describe('Leave (HR-03)', () => {
    const mon = nth(Y, 3, 1), req = (who: string, start: Date, end: Date, extra: object = {}) =>
      c.post(who, '/hr/leave/requests', { leave_type: 'annual', start_date: iso(start), end_date: iso(end), ...extra });

    let seededUsed = 0, seededPending1 = 0;
    it('shows balances from the leave types', async () => {
      const b = (await c.get('sales2@triconna.demo', `/hr/leave/balance?year=${Y}`)).body.balances;
      // The seeded approved leave can fall in this year when the suite runs near the year end, so compare against what is seeded
      const annual = b.find((x: any) => x.key === 'annual'); seededUsed = annual.used;
      expect(annual).toMatchObject({ entitlement: 20, pending: 0, remaining: 20 - seededUsed });
      expect(b.find((x: any) => x.key === 'unpaid').remaining).toBeNull();
      seededPending1 = (await c.get('sales1@triconna.demo', `/hr/leave/balance?year=${Y}`)).body.balances.find((x: any) => x.key === 'annual').pending;   // the seeded request for sales1 can also fall in this year
    });

    it('counts working days only, excluding weekends and public holidays', async () => {
      const wed = plus(mon, 2);
      await c.post(HR, '/hr/holidays', { holiday_date: iso(wed), name: 'Test holiday' });
      const r = await req('sales2@triconna.demo', mon, plus(mon, 4));                 // Mon–Fri with a Wednesday holiday
      expect(r.body.days).toBe(4);
      expect((await c.post('sales2@triconna.demo', `/hr/leave/requests/${r.body.id}/cancel`)).status).toBe(201);
      expect((await req('sales2@triconna.demo', plus(mon, 5), plus(mon, 6))).status).toBe(422);   // weekend only
      const half = await req('sales2@triconna.demo', mon, mon, { half_day: true });
      expect(half.body.days).toBe(0.5);
      await c.post('sales2@triconna.demo', `/hr/leave/requests/${half.body.id}/cancel`);
    });

    it('refuses year-end crossings, overlaps and requests beyond the balance', async () => {
      expect((await req('sales2@triconna.demo', new Date(Date.UTC(Y, 11, 29)), new Date(Date.UTC(Y + 1, 0, 3)))).status).toBe(422);
      const first = await req('sales2@triconna.demo', nth(Y, 6, 1), plus(nth(Y, 6, 1), 1));
      expect(first.status).toBe(201);
      expect((await req('sales2@triconna.demo', plus(nth(Y, 6, 1), 1), plus(nth(Y, 6, 1), 3))).status).toBe(409);
      const long = await req('sales2@triconna.demo', nth(Y, 8, 1), plus(nth(Y, 8, 1), 40));       // ~29 working days against 20 - 2 pending
      expect(long.status).toBe(422);
      expect(long.body.message).toMatch(/Not enough annual leave/);
      expect((await c.get('sales2@triconna.demo', `/hr/leave/balance?year=${Y}`)).body.balances.find((x: any) => x.key === 'annual')).toMatchObject({ pending: 2, remaining: 18 - seededUsed });
      await c.post('sales2@triconna.demo', `/hr/leave/requests/${first.body.id}/cancel`);
    });

    it('is approved only by the line manager (or their delegate), then reduces the balance', async () => {
      const r = await req('sales1@triconna.demo', nth(Y, 9, 1), plus(nth(Y, 9, 1), 2));
      expect(r.body.days).toBe(3);
      const id = r.body.approval_request_id;
      for (const who of ['finance2@triconna.demo', 'sales2@triconna.demo', 'hod.sales@triconna.demo', ADMIN]) expect((await c.post(who, `/approvals/${id}/approve`, {})).status).toBe(403);
      expect((await c.post('sales1@triconna.demo', `/approvals/${id}/approve`, {})).status).toBe(403);     // maker-checker
      expect((await c.get(MGR, '/approvals/inbox')).body.data.some((a: any) => a.id === id)).toBe(true);
      // The manager goes on leave and delegates
      await c.post(MGR, '/approvals/delegations', { delegate_id: await userId('hod.sales@triconna.demo'), from_date: iso(plus(new Date(), -1)), to_date: iso(plus(new Date(), 5)) });
      expect((await c.post('hod.sales@triconna.demo', `/approvals/${id}/approve`, {})).status).toBe(201);
      expect((await c.get('sales1@triconna.demo', `/hr/leave/balance?year=${Y}`)).body.balances.find((x: any) => x.key === 'annual')).toMatchObject({ used: 3, remaining: 17 - seededPending1 });
      expect((await c.get(HR, '/notifications')).body.data.some((n: any) => n.type === 'leave.approved')).toBe(true);
      expect((await c.post('sales1@triconna.demo', `/hr/leave/requests/${r.body.id}/cancel`)).status).toBe(201);   // future approved leave can be cancelled
      expect((await c.get('sales1@triconna.demo', `/hr/leave/balance?year=${Y}`)).body.balances.find((x: any) => x.key === 'annual').used).toBe(0);
    });

    it('needs a comment to reject, and a rejected request frees the dates', async () => {
      const r = await req('sales1@triconna.demo', nth(Y, 10, 1), nth(Y, 10, 1));
      expect((await c.post(MGR, `/approvals/${r.body.approval_request_id}/reject`, {})).status).toBe(400);
      expect((await c.post(MGR, `/approvals/${r.body.approval_request_id}/reject`, { comment: 'Month-end close' })).status).toBe(201);
      expect((await c.get('sales1@triconna.demo', '/hr/leave/requests?mine=true')).body.data.find((x: any) => x.id === r.body.id).status).toBe('rejected');
      expect((await req('sales1@triconna.demo', nth(Y, 10, 1), nth(Y, 10, 1))).status).toBe(201);
    });

    it('goes to HR when the person has no line manager', async () => {
      const r = await req('md@triconna.demo', nth(Y, 11, 1), nth(Y, 11, 1));
      expect(r.status).toBe(201);
      expect((await c.post(HR, `/approvals/${r.body.approval_request_id}/approve`, {})).status).toBe(201);
    });

    it('shows the team calendar: colleagues see dates, only the team and HR see the type', async () => {
      await req('sales1@triconna.demo', nth(Y, 4, 1), plus(nth(Y, 4, 1), 1));
      const from = iso(nth(Y, 4, 1)), to = iso(plus(nth(Y, 4, 1), 7));
      const colleague = (await c.get('sales2@triconna.demo', `/hr/leave/calendar?from=${from}&to=${to}`)).body.data;
      expect(colleague.find((x: any) => x.name === 'Sade Sales Executive')).toMatchObject({ status: 'pending', days: 2 });
      expect(colleague.find((x: any) => x.name === 'Sade Sales Executive').leave_type).toBeUndefined();
      expect((await c.get('finance1@triconna.demo', `/hr/leave/calendar?from=${from}&to=${to}`)).body.data.some((x: any) => x.name === 'Sade Sales Executive')).toBe(false);
      expect((await c.get(HR, `/hr/leave/calendar?from=${from}&to=${to}`)).body.data.find((x: any) => x.name === 'Sade Sales Executive').leave_type).toBe('Annual leave');
      expect((await c.get(MGR, `/hr/leave/calendar?from=${from}&to=${to}`)).body.data.find((x: any) => x.name === 'Sade Sales Executive').leave_type).toBe('Annual leave');
    });

    it('lets HR adjust balances, with a reason on the record', async () => {
      expect((await c.post(MGR, '/hr/leave/adjustments', { employee_id: emp['sales2@triconna.demo'], leave_type: 'annual', year: Y, days: 5, reason: 'Carry-over' })).status).toBe(403);
      expect((await c.post(HR, '/hr/leave/adjustments', { employee_id: emp['sales2@triconna.demo'], leave_type: 'annual', year: Y, days: 5, reason: 'Carry-over from last year' })).status).toBe(201);
      expect((await c.get('sales2@triconna.demo', `/hr/leave/balance?year=${Y}`)).body.balances.find((x: any) => x.key === 'annual').entitlement).toBe(25);
      // Managers can read their team's balance; peers cannot
      expect((await c.get(MGR, `/hr/leave/balance?employee_id=${emp['sales2@triconna.demo']}&year=${Y}`)).status).toBe(200);
      expect((await c.get('finance1@triconna.demo', `/hr/leave/balance?employee_id=${emp['sales2@triconna.demo']}`)).status).toBe(403);
    });
  });

  describe('Attendance (HR-06)', () => {
    const setSettings = (body: object) => c.patch(ADMIN, '/admin/company/settings', body);
    const clock = (who: string, mode = 'remote', extra: object = {}) => c.post(who, '/hr/attendance/clock-in', { mode, ...extra });

    it('measures lateness against the resumption time and allows one clock-in a day', async () => {
      await setSettings({ work_start: '00:00' });
      const late = await clock('finance1@triconna.demo');
      expect(late.status).toBe(201);
      expect(late.body.late_minutes).toBeGreaterThan(0);
      expect(late.body.flags).toContain('late');
      expect((await clock('finance1@triconna.demo')).status).toBe(409);
      await setSettings({ work_start: '23:59' });
      const onTime = await clock('finance2@triconna.demo', 'field');
      expect(onTime.body.late_minutes).toBe(0);
      expect(onTime.body.flags).toEqual([]);
      expect((await c.post('finance2@triconna.demo', '/hr/attendance/clock-out', {})).body.clock_out).not.toBeNull();
      expect((await c.post('finance2@triconna.demo', '/hr/attendance/clock-out', {})).status).toBe(409);
      expect((await c.post('cx@triconna.demo', '/hr/attendance/clock-out', {})).status).toBe(409);   // never clocked in
      const t = (await c.get('finance1@triconna.demo', '/hr/attendance/today')).body;
      expect(t.entry.id).toBe(late.body.id);
    });

    it('confirms office clock-ins by network or location', async () => {
      const unverified = await clock('property@triconna.demo', 'office');            // nothing configured yet: accepted but flagged
      expect(unverified.body).toMatchObject({ verified: false });
      expect(unverified.body.flags).toContain('unverified_office');
      await setSettings({ office_networks: ['10.20.0.0/16'], office_geofence: { lat: 6.4474, lng: 3.3903, radius_m: 200 } });
      const away = await clock('cx@triconna.demo', 'office', { lat: 6.6, lng: 3.5 });
      expect(away.status).toBe(422);
      const near = await clock('cx@triconna.demo', 'office', { lat: 6.4476, lng: 3.3905 });
      expect(near.body).toMatchObject({ verified: true, verification: 'geofence' });
      await setSettings({ office_networks: ['127.0.0.0/8'] });
      const lan = await clock('hod.sales@triconna.demo', 'office');
      expect(lan.body).toMatchObject({ verified: true, verification: 'network' });
      await setSettings({ office_networks: [], office_geofence: null });
    });

    it('rejects invalid settings', async () => {
      expect((await setSettings({ office_networks: ['not-an-ip'] })).status).toBe(400);
      expect((await setSettings({ work_start: '8:30am' })).status).toBe(400);
    });

    it('flags missed clock-outs once, and corrections need the line manager', async () => {
      const entryDate = iso(plus(new Date(), -1));
      const uid = await userId('sales2@triconna.demo');
      await c.db.system(`DELETE FROM attendance_entries WHERE employee_id = $1 AND work_date = $2`, [emp['sales2@triconna.demo'], entryDate]);   // drop the seeded entry for that day
      const e = (await c.db.system(
        `INSERT INTO attendance_entries (company_id, employee_id, user_id, work_date, clock_in, mode, late_minutes, flags)
         VALUES ($1,$2,$3,$4,$5,'remote',90,'{late}') RETURNING id`, [await c.companyId(), emp['sales2@triconna.demo'], uid, entryDate, `${entryDate}T08:50:00Z`])).rows[0];
      await c.app.get(JobsService).tick();
      await c.app.get(JobsService).tick();
      const entry = (await c.get(HR, `/hr/attendance?from=${entryDate}&to=${entryDate}&employee_id=${emp['sales2@triconna.demo']}`)).body.data[0];
      expect(entry.flags).toEqual(expect.arrayContaining(['late', 'missed_clock_out']));
      expect((await c.get('sales2@triconna.demo', '/notifications')).body.data.filter((n: any) => n.type === 'attendance.missed_clock_out')).toHaveLength(1);
      expect((await c.get(MGR, '/notifications')).body.data.some((n: any) => n.type === 'attendance.missed_clock_out')).toBe(true);

      expect((await c.post('sales1@triconna.demo', `/hr/attendance/${e.id}/corrections`, { clock_out: `${entryDate}T17:00:00Z`, reason: 'Not my entry' })).status).toBe(403);
      expect((await c.post('sales2@triconna.demo', `/hr/attendance/${e.id}/corrections`, { clock_out: `${entryDate}T07:00:00Z`, reason: 'Wrong time' })).status).toBe(400);
      const corr = await c.post('sales2@triconna.demo', `/hr/attendance/${e.id}/corrections`, { clock_in: `${entryDate}T07:20:00Z`, clock_out: `${entryDate}T16:30:00Z`, reason: 'Forgot to tap out; was at site' });
      expect(corr.status).toBe(201);
      expect((await c.post('finance1@triconna.demo', `/approvals/${corr.body.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post(MGR, `/approvals/${corr.body.approval_request_id}/approve`, {})).status).toBe(201);
      const fixed = (await c.get(HR, `/hr/attendance?from=${entryDate}&to=${entryDate}&employee_id=${emp['sales2@triconna.demo']}`)).body.data[0];
      expect(fixed.clock_out).not.toBeNull();
      expect(fixed.flags).toContain('corrected');
      expect(fixed.flags).not.toContain('missed_clock_out');
      expect((await c.get(COO, '/audit?action=attendance.corrected')).body.data).toHaveLength(1);
    });

    it('reports daily and monthly attendance per person and department, within each viewer\'s scope', async () => {
      let d = plus(new Date(), -1); while ([0, 6].includes(d.getUTCDay())) d = plus(d, -1);
      const daily = (await c.get(HR, `/hr/attendance/report/daily?date=${iso(d)}`)).body;
      const s = daily.summary;
      expect(s.present + s.late + s.on_leave + s.absent).toBe(daily.people.length);
      expect(daily.people.length).toBeGreaterThanOrEqual(15);
      expect(Object.keys(daily.by_department)).toEqual(expect.arrayContaining(['Sales', 'Finance']));
      const hod = (await c.get('hod.sales@triconna.demo', `/hr/attendance/report/daily?date=${iso(d)}`)).body;
      expect(hod.people.every((p: any) => p.department === 'Sales')).toBe(true);
      expect((await c.get('staff@triconna.demo', `/hr/attendance/report/daily?date=${iso(d)}`)).body.people).toHaveLength(1);
      const monthly = (await c.get(HR, `/hr/attendance/report/monthly?month=${iso(d).slice(0, 7)}`)).body;
      const sales1 = monthly.people.find((p: any) => p.name === 'Sade Sales Executive');
      expect(sales1.days_present).toBeGreaterThan(0);
      expect(sales1.days_present + sales1.absent_days + sales1.leave_days).toBeLessThanOrEqual(sales1.working_days + 1);
      expect(monthly.departments.Sales.people).toBeGreaterThanOrEqual(3);
      expect((await c.get(HR, '/hr/attendance/report/monthly?month=oct')).status).toBe(400);
    });
  });

  describe('Announcements and acknowledgement (HR-10)', () => {
    it('reaches the right audience and tracks who has read and acknowledged', async () => {
      expect((await c.post('sales1@triconna.demo', '/hr/announcements', { title: 'Hello all', body: 'Not allowed' })).status).toBe(403);
      const salesDept = (await c.get(ADMIN, '/admin/departments')).body.data.find((d: any) => d.name === 'Sales').id;
      const a = (await c.post(HR, '/hr/announcements', { title: 'Sales offsite on Friday', body: 'Venue to follow', department_id: salesDept })).body;
      const policy = (await c.post(HR, '/hr/announcements', { title: 'Data protection policy', body: 'Please acknowledge', requires_ack: true })).body;
      const seen = (who: string) => c.get(who, '/hr/announcements').then((r) => r.body.data.map((x: any) => x.title));
      expect(await seen('sales1@triconna.demo')).toEqual(expect.arrayContaining(['Sales offsite on Friday', 'Data protection policy']));
      expect(await seen('finance1@triconna.demo')).not.toContain('Sales offsite on Friday');
      expect((await c.get('sales1@triconna.demo', '/notifications')).body.data.some((n: any) => n.type === 'announcement' && n.link.announcement_id === a.id)).toBe(true);

      await c.post('sales1@triconna.demo', `/hr/announcements/${policy.id}/read`);
      await c.post('finance1@triconna.demo', `/hr/announcements/${policy.id}/acknowledge`);
      const r = (await c.get(HR, `/hr/announcements/${policy.id}/receipts`)).body;
      expect(r.acknowledged).toBe(1);
      expect(r.read).toBe(2);
      expect(r.outstanding.map((x: any) => x.name)).toContain('Sade Sales Executive');          // read but not acknowledged
      expect(r.outstanding.map((x: any) => x.name)).not.toContain('Funke Finance');
      expect((await c.get('sales1@triconna.demo', `/hr/announcements/${policy.id}/receipts`)).status).toBe(403);
    });
  });

  describe('Private messages to named people (HR-10)', () => {
    it('reaches only the chosen people, with receipts only for the sender', async () => {
      const uid = async (email: string) => (await c.get(ADMIN, '/admin/users')).body.data.find((u: any) => u.email === email).id;
      const sales1 = await uid('sales1@triconna.demo');
      const m = (await c.post(HR, '/hr/announcements', { title: 'About your leave', body: 'Please see me', recipient_ids: [sales1], requires_ack: true })).body;
      expect(m.audience).toBe(1);
      const seen = (who: string) => c.get(who, '/hr/announcements').then((r) => r.body.data.map((x: any) => x.title));
      expect(await seen('sales1@triconna.demo')).toContain('About your leave');
      expect(await seen(HR)).toContain('About your leave');
      expect(await seen('finance1@triconna.demo')).not.toContain('About your leave');
      expect((await c.get('sales1@triconna.demo', '/notifications')).body.data.some((n: any) => n.type === 'announcement' && n.link.announcement_id === m.id)).toBe(true);
      expect((await c.get('finance1@triconna.demo', '/notifications')).body.data.some((n: any) => n.link?.announcement_id === m.id)).toBe(false);
      const mine = (await c.get(HR, '/hr/announcements')).body.data.find((x: any) => x.id === m.id);
      expect(mine.is_private).toBe(true); expect(mine.recipient_names).toEqual(['Sade Sales Executive']); expect(mine.audience).toBe(1);
      // someone not addressed cannot read or acknowledge it, or see its receipts
      expect((await c.post('finance1@triconna.demo', `/hr/announcements/${m.id}/acknowledge`)).status).toBe(404);
      expect((await c.post('finance1@triconna.demo', `/hr/announcements/${m.id}/read`)).status).toBe(404);
      expect((await c.post('sales1@triconna.demo', `/hr/announcements/${m.id}/acknowledge`)).status).toBeLessThan(300);
      const r = (await c.get(HR, `/hr/announcements/${m.id}/receipts`)).body;
      expect(r.audience).toBe(1); expect(r.acknowledged).toBe(1); expect(r.outstanding).toEqual([]);
      expect((await c.post(HR, '/hr/announcements', { title: 'Nobody', body: 'No such person', recipient_ids: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400);
    });
  });

  describe('Onboarding and offboarding (HR-05)', () => {
    it('starts a checklist that creates tasks for HR, IT, Finance and the line manager, once', async () => {
      const e = (await c.post(HR, '/hr/employees', { full_name: 'Tunde Newstarter', start_date: '2026-12-01', line_manager_id: emp[MGR] })).body;
      const p = (await c.post(HR, `/hr/employees/${e.id}/onboarding`)).body;
      expect(p.onboarding.total).toBe(6);
      const assignees = p.onboarding.tasks.map((t: any) => t.assignee);
      expect(assignees).toEqual(expect.arrayContaining(['Hadiza HR Officer', 'Ada Admin (IT)', 'Samuel Sales Manager']));
      expect(assignees.some((a: string) => a.startsWith('F'))).toBe(true);                       // one of the finance officers
      expect((await c.post(HR, `/hr/employees/${e.id}/onboarding`)).status).toBe(409);
      const task = p.onboarding.tasks.find((t: any) => t.assignee === 'Samuel Sales Manager');
      await c.patch(MGR, `/tasks/${task.id}`, { status: 'done' });
      expect((await c.get(HR, `/hr/employees/${e.id}`)).body.checklists.onboarding).toMatchObject({ total: 6, done: 1 });
      expect((await c.get(HR, '/hr/checklist-templates')).body.data.map((t: any) => t.kind)).toEqual(['offboarding', 'onboarding']);
    });

    it('switches off the login on the last day, and does not need anyone to remember', async () => {
      const created = (await c.post(ADMIN, '/admin/users', { email: 'leaver@triconna.demo', full_name: 'Lola Leaver', role_keys: ['staff'], password: 'Leaver-Pass-2026!' })).body;
      const e = (await c.post(HR, '/hr/employees', { full_name: 'Lola Leaver', start_date: '2024-01-10', user_id: created.id })).body;
      const login = await c.http.post('/auth/login').send({ email: 'leaver@triconna.demo', password: 'Leaver-Pass-2026!' });
      expect(login.status).toBe(200);
      const ex = await c.post(HR, `/hr/employees/${e.id}/exit`, { last_day: iso(plus(new Date(), 10)), reason: 'Resigned' });
      expect(ex.body.checklist.offboarding.total).toBe(4);
      expect((await c.post(HR, `/hr/employees/${e.id}/exit`, { last_day: iso(plus(new Date(), 10)), reason: 'Again' })).status).toBe(409);
      expect((await c.http.get('/me').set('authorization', `Bearer ${login.body.access_token}`)).status).toBe(200);   // still works before the last day
      await c.db.system(`UPDATE employees SET end_date = current_date - 1 WHERE id = $1`, [e.id]);
      await c.app.get(JobsService).tick();
      expect((await c.get(HR, `/hr/employees/${e.id}`)).body.status).toBe('exited');
      expect((await c.http.get('/me').set('authorization', `Bearer ${login.body.access_token}`)).status).toBe(401);
      expect((await c.http.post('/auth/login').send({ email: 'leaver@triconna.demo', password: 'Leaver-Pass-2026!' })).status).toBe(403);
      expect((await c.http.post('/auth/refresh').send({ refresh_token: login.body.refresh_token })).status).toBe(401);
    });
  });

  describe('Payroll inputs (HR-07)', () => {
    const month = iso(new Date()).slice(0, 7);
    const FIN = 'finance1@triconna.demo', OPS = 'opsdirector@triconna.demo';
    it('is edited as a draft, sent for approval, and exported only once approved', async () => {
      expect((await c.post(HR, '/hr/payroll/adjustments', { employee_id: emp['sales1@triconna.demo'], month, kind: 'allowance', label: 'Transport', amount_kobo: 25_000_00 })).status).toBe(201);
      const ded = (await c.post(HR, '/hr/payroll/adjustments', { employee_id: emp['sales1@triconna.demo'], month, kind: 'deduction', label: 'Salary advance', amount_kobo: 10_000_00 })).body;
      const unpaidStart = nth(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1);
      await c.db.system(`INSERT INTO leave_requests (company_id, employee_id, leave_type_id, start_date, end_date, days, status)
        SELECT $1, $2, id, $3, $3, 1, 'approved' FROM leave_types WHERE key = 'unpaid' AND company_id = $1`, [await c.companyId(), emp['sales1@triconna.demo'], iso(unpaidStart)]);
      // live figures while it is a draft
      const out = (await c.get(HR, `/hr/payroll/inputs?month=${month}`)).body;
      expect(out).toMatchObject({ status: 'draft', source: 'live' });
      const row = out.rows.find((r: any) => r.name === 'Sade Sales Executive');
      expect(row).toMatchObject({ base_salary_kobo: 987_654_321, allowances_kobo: 25_000_00, deductions_kobo: 10_000_00, bank_name: 'Demo Bank' });
      expect(row.days_present).toBeGreaterThan(0);
      expect(row.working_days).toBeGreaterThan(5);
      for (const who of [COO, ADMIN, MGR]) expect((await c.get(who, `/hr/payroll/inputs?month=${month}`)).status).toBe(403);
      expect((await c.get(HR, '/hr/payroll/inputs?month=oct')).status).toBe(400);
      // not exportable while a draft
      expect((await c.get(HR, `/hr/payroll/inputs.csv?month=${month}`)).status).toBe(409);
      // a line can be edited and removed while a draft
      expect((await c.patch(HR, `/hr/payroll/adjustments/${ded.id}`, { amount_kobo: 12_000_00 })).body.amount_kobo).toBe(12_000_00);
      expect((await c.get(HR, `/hr/payroll/adjustments?month=${month}`)).body.data.map((a: any) => a.label)).toEqual(expect.arrayContaining(['Transport', 'Salary advance']));
      const tmp = (await c.post(HR, '/hr/payroll/adjustments', { employee_id: emp['sales1@triconna.demo'], month, kind: 'deduction', label: 'Entered by mistake', amount_kobo: 100 })).body;
      expect((await c.delete(HR, `/hr/payroll/adjustments/${tmp.id}`)).status).toBe(200);
      // send for approval: figures freeze, editing stops
      const sub = await c.post(HR, `/hr/payroll/${month}/submit`);
      expect(sub.status).toBe(201);
      expect(sub.body).toMatchObject({ status: 'pending_approval', source: 'approved-snapshot' });
      expect((await c.post(HR, '/hr/payroll/adjustments', { employee_id: emp['sales1@triconna.demo'], month, kind: 'allowance', label: 'Late add', amount_kobo: 5_000_00 })).status).toBe(409);
      expect((await c.patch(HR, `/hr/payroll/adjustments/${ded.id}`, { amount_kobo: 1 })).status).toBe(409);
      expect((await c.post(HR, `/hr/payroll/${month}/submit`)).status).toBe(409);
      expect((await c.get(HR, `/hr/payroll/inputs.csv?month=${month}`)).status).toBe(409);
      // approval: Finance review, then Executive; the requester cannot approve
      const req = (await c.get(FIN, '/approvals/inbox')).body.data.find((r: any) => r.doc_type === 'payroll_run');
      expect(req).toBeTruthy();
      expect((await c.post(HR, `/approvals/${req.id}/approve`, {})).status).toBe(403);
      expect((await c.post(FIN, `/approvals/${req.id}/approve`, {})).status).toBe(201);
      expect((await c.get(HR, `/hr/payroll/inputs.csv?month=${month}`)).status).toBe(409);               // one step still to go
      expect((await c.post(COO, `/approvals/${req.id}/approve`, {})).status).toBe(201);
      expect((await c.get(HR, `/hr/payroll/inputs?month=${month}`)).body.status).toBe('approved');
      // now it exports, and the file is the approved figures
      const csv = await c.get(HR, `/hr/payroll/inputs.csv?month=${month}`);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      expect(csv.text.split('\n')[0]).toContain('employee_no,name,department');
      expect(csv.text).toContain('Transport');
      expect((await c.get(COO, '/audit?action=payroll.inputs_exported')).body.data.length).toBeGreaterThanOrEqual(1);
      expect((await c.get(COO, '/audit?action=payroll.approved')).body.data.length).toBe(1);
      // changing an approved payroll means reopening it, and it must be approved again before it can be exported
      expect((await c.post(HR, `/hr/payroll/${month}/reopen`, { reason: 'x' })).status).toBe(400);
      expect((await c.post(HR, `/hr/payroll/${month}/reopen`, { reason: 'A deduction was missed' })).status).toBe(201);
      expect((await c.get(HR, `/hr/payroll/inputs.csv?month=${month}`)).status).toBe(409);
      expect((await c.post(HR, '/hr/payroll/adjustments', { employee_id: emp['sales1@triconna.demo'], month, kind: 'allowance', label: 'Bonus', amount_kobo: 5_000_00 })).status).toBe(201);
    });

    it('goes back to draft when the approvers reject it, and can be withdrawn', async () => {
      const m2 = '2025-01';
      await c.post(HR, '/hr/payroll/adjustments', { employee_id: emp['sales1@triconna.demo'], month: m2, kind: 'allowance', label: 'January allowance', amount_kobo: 1_000_00 });
      expect((await c.post(HR, `/hr/payroll/${m2}/submit`)).status).toBe(201);
      const req = (await c.get(FIN, '/approvals/inbox')).body.data.find((r: any) => r.doc_type === 'payroll_run' && r.title.includes(m2));
      expect((await c.post(FIN, `/approvals/${req.id}/reject`, { comment: 'Check the allowances' })).status).toBe(201);
      const back = (await c.get(HR, `/hr/payroll/inputs?month=${m2}`)).body;
      expect(back.status).toBe('draft'); expect(back.run.note).toContain('Check the allowances');
      expect((await c.post(HR, `/hr/payroll/${m2}/submit`)).status).toBe(201);
      expect((await c.post(HR, `/hr/payroll/${m2}/withdraw`)).body.status).toBe('draft');
      expect((await c.post(HR, `/hr/payroll/${m2}/withdraw`)).status).toBe(409);
    });
  });

  describe('Approval chains with line-manager steps', () => {
    it('can be configured by an administrator without code changes', async () => {
      const ok = await c.put(ADMIN, '/approvals/chains', { doc_type: 'leave_request', min_amount_kobo: 0, steps: [{ name: 'Line manager', line_manager: true, role: 'hr_officer' }, { name: 'HR record', role: 'hr_officer' }] });
      expect(ok.status).toBe(200);
      expect((await c.put(ADMIN, '/approvals/chains', { doc_type: 'leave_request', steps: [{ name: 'Nobody' }] })).status).toBe(400);
    });
  });
});
