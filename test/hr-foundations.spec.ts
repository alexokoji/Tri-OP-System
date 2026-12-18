import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', ADMIN = 'admin@triconna.demo', COO = 'coo@triconna.demo', STAFF = 'staff@triconna.demo', SALES2 = 'sales2@triconna.demo', SALES1 = 'sales1@triconna.demo', MGR = 'sales.manager@triconna.demo';
const NY = new Date().getUTCFullYear() + 1;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plusDays = (n: number) => iso(new Date(Date.now() + n * 864e5));
const monthsAgo = (n: number, extraDays = 0) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - n); d.setUTCDate(d.getUTCDate() + extraDays); return iso(d); };
/** n-th given weekday (0=Sun..6=Sat) of a month */
const nth = (year: number, month: number, dow: number, n = 1) => { const d = new Date(Date.UTC(year, month - 1, 1)); while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1); d.setUTCDate(d.getUTCDate() + 7 * (n - 1)); return d; };

describe('HR foundations: employment status, probation and configurable leave', () => {
  let c: Ctx;
  const emp: Record<string, string> = {};
  const hire = async (name: string, extra: object = {}) => (await c.post(HR, '/hr/employees', { full_name: name, job_title: 'Analyst', start_date: monthsAgo(1), ...extra })).body;
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  const leaveReq = (who: string, key: string, start: string, end: string, extra: object = {}) => c.post(who, '/hr/leave/requests', { leave_type: key, start_date: start, end_date: end, ...extra });

  beforeAll(async () => {
    c = await boot();
    const all = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
    const users = (await c.get(ADMIN, '/admin/users')).body.data;
    for (const e of all) { const u = users.find((x: any) => x.id === e.user_id); if (u) emp[u.email] = e.id; }
  });
  afterAll(async () => { await c.app.close(); });

  describe('Employment status and probation', () => {
    it('keeps everyone already on file Confirmed, and starts new hires on probation with a due date six months after resumption', async () => {
      const list = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
      expect(list.filter((e: any) => e.user_id).every((e: any) => e.employment_status === 'confirmed')).toBe(true);
      const e = await hire('Probation Pat', { start_date: '2027-02-15' });
      expect(e).toMatchObject({ employment_status: 'probationary', probation_end: '2027-08-15' });
      const intern = await hire('Intern Ife', { employment_type: 'intern', start_date: '2027-02-15' });
      expect(intern).toMatchObject({ employment_status: 'intern', probation_end: null });
      const known = await hire('Already Confirmed', { employment_status: 'confirmed' });
      expect(known).toMatchObject({ employment_status: 'confirmed', probation_end: null });
    });

    it('recalculates the due date when the resumption date or period changes, and the period is a company setting', async () => {
      const e = await hire('Moving Date', { start_date: '2027-03-01' });
      expect((await c.patch(HR, `/hr/employees/${e.id}`, { start_date: '2027-04-01' })).body.probation_end).toBe('2027-10-01');
      expect((await c.patch(HR, `/hr/employees/${e.id}`, { probation_months: 3 })).body.probation_end).toBe('2027-07-01');
      expect((await c.put(HR, '/hr/policy/probation', { probation_months: 4 })).body.probation_months).toBe(4);
      expect((await hire('Four Month', { start_date: '2027-01-10' })).probation_end).toBe('2027-05-10');
      await c.put(HR, '/hr/policy/probation', { probation_months: 6 });
      expect((await c.put(STAFF, '/hr/policy/probation', { probation_months: 1 })).status).toBe(403);
    });

    it('only HR may change what employment status someone has, and confirming is not available as a shortcut', async () => {
      const e = await hire('No Shortcut');
      expect((await c.post(STAFF, `/hr/employees/${e.id}/status`, { status: 'intern', reason: 'because' })).status).toBe(403);
      expect((await c.post(HR, `/hr/employees/${e.id}/status`, { status: 'confirmed', reason: 'skip the process' })).status).toBe(422);
      expect((await c.patch(HR, `/hr/employees/${e.id}`, { employment_status: 'confirmed' })).body.employment_status).toBe('probationary');
      const back = await c.post(HR, `/hr/employees/${emp[SALES2]}/status`, { status: 'probationary', reason: 'Returned after a long absence' });
      expect(back.status).toBe(201);
      expect(back.body).toMatchObject({ employment_status: 'probationary' });
      expect(back.body.probation_end).toBeTruthy();
    });

    it('tells HR before probation ends and again once it has passed, once each, and not for people already in confirmation', async () => {
      const soon = await hire('Almost Done', { start_date: monthsAgo(6, 12) });       // ends in about 12 days
      const past = await hire('Past Due', { start_date: monthsAgo(7) });
      const fresh = await hire('Just Started', { start_date: monthsAgo(0, -2) });
      await c.app.get(JobsService).tick();
      await c.app.get(JobsService).tick();
      const soonN = (await notes(HR, 'hr.probation_approaching')).filter((n: any) => n.title.includes('Almost Done'));
      const dueN = (await notes(HR, 'hr.probation_due')).filter((n: any) => n.title.includes('Past Due'));
      expect(soonN).toHaveLength(1);
      expect(dueN).toHaveLength(1);
      expect(dueN[0].body).toMatch(/ready to be confirmed/);
      expect((await notes(HR, 'hr.probation_approaching')).concat(await notes(HR, 'hr.probation_due')).some((n: any) => n.title.includes('Just Started'))).toBe(false);
      // The probation page lists them with how many days are left
      const list = (await c.get(HR, '/hr/probation')).body.data;
      expect(list.find((p: any) => p.id === past.id)).toMatchObject({ stage: 'overdue' });
      expect(list.find((p: any) => p.id === soon.id)).toMatchObject({ stage: 'approaching' });
      expect(list.find((p: any) => p.id === fresh.id)).toMatchObject({ stage: 'on_track' });
      // Once an appraisal has started confirmation, the reminders stop
      await c.post(HR, `/hr/employees/${past.id}/probation/appraisal`, { recommendation: 'confirm', rating: 4, summary: 'Has met every target set for the period.' });
      await c.db.system(`UPDATE employees SET probation_due_alerted_at = now() - interval '8 days' WHERE id = $1`, [past.id]);
      await c.app.get(JobsService).tick();
      expect((await notes(HR, 'hr.probation_due')).filter((n: any) => n.title.includes('Past Due'))).toHaveLength(1);
    });

    it('goes appraisal → approval → HR confirms; the employee then gets confirmed-staff benefits automatically', async () => {
      const e = await hire('Full Journey', { start_date: monthsAgo(6, 1) });
      expect((await c.post(HR, `/hr/employees/${e.id}/probation/confirm`, {})).status).toBe(422);        // nothing approved yet
      expect((await c.post(STAFF, `/hr/employees/${e.id}/probation/appraisal`, { recommendation: 'confirm', summary: 'I like them a lot' })).status).toBe(403);
      const a = await c.post(HR, `/hr/employees/${e.id}/probation/appraisal`, { recommendation: 'confirm', rating: 5, summary: 'Excellent first six months, ready for full staff.' });
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ status: 'pending_approval' });
      expect((await c.post(HR, `/hr/employees/${e.id}/probation/appraisal`, { recommendation: 'extend', summary: 'Second appraisal', extend_to: plusDays(90) })).status).toBe(409);
      expect((await c.post(HR, `/approvals/${a.body.approval_request_id}/approve`, {})).status).toBe(403);           // maker-checker: HR raised it
      expect((await c.post(COO, `/approvals/${a.body.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await notes(HR, 'hr.confirmation_approved')).some((n: any) => n.title.includes('Full Journey'))).toBe(true);
      const done = await c.post(HR, `/hr/employees/${e.id}/probation/confirm`, {});
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ employment_status: 'confirmed', confirmed_on: plusDays(0) });
      expect(done.body.reviews[0].status).toBe('confirmed');
      expect((await c.get(HR, `/hr/employees/${e.id}`)).body).toMatchObject({ employment_status: 'confirmed', employment_type: 'full_time' });
      expect((await c.post(HR, `/hr/employees/${e.id}/probation/confirm`, {})).status).toBe(409);
    });

    it('turns an intern into full staff the same way, and a declined confirmation leaves them where they are', async () => {
      const i = await hire('Intern To Staff', { employment_type: 'intern' });
      const a = await c.post(HR, `/hr/employees/${i.id}/probation/appraisal`, { recommendation: 'confirm', rating: 4, summary: 'Outstanding internship, offering a full-time role.' });
      expect((await c.post(COO, `/approvals/${a.body.approval_request_id}/reject`, { comment: 'Not yet' })).status).toBe(201);
      expect((await c.get(HR, `/hr/employees/${i.id}/probation`)).body.reviews[0].status).toBe('rejected');
      expect((await c.post(HR, `/hr/employees/${i.id}/probation/confirm`, {})).status).toBe(422);
      const again = await c.post(HR, `/hr/employees/${i.id}/probation/appraisal`, { recommendation: 'confirm', rating: 5, summary: 'Reconsidered after another quarter of strong work.' });
      await c.post(COO, `/approvals/${again.body.approval_request_id}/approve`, {});
      const r = await c.post(HR, `/hr/employees/${i.id}/probation/confirm`, {});
      expect(r.body).toMatchObject({ employment_status: 'confirmed' });
      expect((await c.get(HR, `/hr/employees/${i.id}`)).body.employment_type).toBe('full_time');
    });

    it('extends probation from the appraisal, which moves the due date and re-arms the alerts', async () => {
      const e = await hire('Needs Longer', { start_date: monthsAgo(7) });
      await c.app.get(JobsService).tick();
      expect((await notes(HR, 'hr.probation_due')).filter((n: any) => n.title.includes('Needs Longer'))).toHaveLength(1);
      const end = plusDays(60);
      expect((await c.post(HR, `/hr/employees/${e.id}/probation/appraisal`, { recommendation: 'extend', summary: 'Needs more time on reporting.', extend_to: monthsAgo(8) })).status).toBe(422);
      const r = await c.post(HR, `/hr/employees/${e.id}/probation/appraisal`, { recommendation: 'extend', rating: 3, summary: 'Needs more time on reporting.', extend_to: end });
      expect(r.status).toBe(201);
      expect((await c.get(HR, `/hr/employees/${e.id}`)).body.probation_end).toBe(end);
      expect((await c.get(HR, '/hr/probation')).body.data.find((p: any) => p.id === e.id)).toMatchObject({ stage: 'on_track' });
    });

    it('is audited', async () => {
      const rows = (await c.get(ADMIN, '/audit?limit=200')).body.data.map((a: any) => a.action);
      expect(rows).toEqual(expect.arrayContaining(['hr.probation_appraisal', 'hr.employee_confirmed', 'hr.status_changed', 'hr.probation_settings_changed']));
    });
  });

  describe('What each status may use', () => {
    it('shows the matrix and lets only an administrator change it', async () => {
      const p = (await c.get(HR, '/hr/policy')).body;
      expect(p.matrix.staff_loans).toEqual({ probationary: false, confirmed: true, intern: false });
      expect(p.matrix.leave).toEqual({ probationary: true, confirmed: true, intern: true });
      expect((await c.put(HR, '/hr/policy/benefits', { status: 'intern', benefit: 'staff_loans', allowed: true })).status).toBe(403);
      const on = await c.put(ADMIN, '/hr/policy/benefits', { status: 'intern', benefit: 'staff_loans', allowed: true });
      expect(on.body.matrix.staff_loans.intern).toBe(true);
      expect((await c.put(ADMIN, '/hr/policy/benefits', { status: 'intern', benefit: 'nonsense', allowed: true })).status).toBe(400);
      await c.put(ADMIN, '/hr/policy/benefits', { status: 'intern', benefit: 'staff_loans', allowed: false });
    });

    it('blocks leave inside the feature when the status has no leave benefit, and restores it when switched back', async () => {
      await c.post(HR, `/hr/employees/${emp[STAFF]}/status`, { status: 'probationary', reason: 'Testing the benefit switch' });
      const d = nth(NY, 5, 1);
      await c.put(ADMIN, '/hr/policy/benefits', { status: 'probationary', benefit: 'leave', allowed: false });
      const no = await leaveReq(STAFF, 'sick', iso(d), iso(d));
      expect(no.status).toBe(403);
      expect(no.body.message).toMatch(/Leave is not available to probationary staff/);
      await c.put(ADMIN, '/hr/policy/benefits', { status: 'probationary', benefit: 'leave', allowed: true });
      const ok = await leaveReq(STAFF, 'sick', iso(d), iso(d));
      expect(ok.status).toBe(201);
      await c.post(STAFF, `/hr/leave/requests/${ok.body.id}/cancel`);
    });
  });

  describe('Leave types HR can create and manage', () => {
    let typeId = '';
    it('creates a type with its own policy; only HR or an administrator may', async () => {
      const body = { name: 'Exam Leave', days_per_year: 5, paid: true, day_basis: 'calendar', eligible_statuses: ['confirmed', 'probationary'], min_notice_days: 0, approval_mode: 'standard' };
      expect((await c.post(SALES1, '/hr/leave/types', body)).status).toBe(403);
      const r = await c.post(HR, '/hr/leave/types', body);
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ key: 'exam', name: 'Exam Leave', day_basis: 'calendar', days_per_year: 5, active: true });
      typeId = r.body.id;
      expect((await c.post(ADMIN, '/hr/leave/types', body)).status).toBe(409);                               // same name
      expect((await c.post(ADMIN, '/hr/leave/types', { ...body, name: 'Bad carry', carry_forward: 'limited' })).status).toBe(400);   // no limit given
      expect((await c.get(SALES1, '/hr/leave/types')).body.data.map((t: any) => t.key)).toContain('exam');
    });

    it('counts calendar days when the type says so, and tracks it separately for each employee', async () => {
      const fri = nth(NY, 7, 5);
      const r = await leaveReq(SALES1, 'exam', iso(fri), plusIso(fri, 2));                                   // Friday to Sunday: one working day, three calendar days
      expect(r.status).toBe(201);
      expect(r.body.days).toBe(3);
      expect((await c.get(SALES1, `/hr/leave/balance?year=${NY}`)).body.balances.find((b: any) => b.key === 'exam')).toMatchObject({ entitlement: 5, pending: 3, remaining: 2 });
      await c.post(SALES1, `/hr/leave/requests/${r.body.id}/cancel`);
    });

    it('can be renamed, changed and deactivated; deactivated types vanish from new requests but not from history', async () => {
      const renamed = await c.patch(HR, `/hr/leave/types/${typeId}`, { name: 'Examination Leave', description: 'For sitting professional exams' });
      expect(renamed.body).toMatchObject({ name: 'Examination Leave', key: 'exam' });
      const mon = nth(NY, 8, 1);
      const kept = await leaveReq(SALES2, 'exam', iso(mon), iso(mon));
      expect(kept.status).toBe(201);
      expect((await c.patch(SALES1, `/hr/leave/types/${typeId}`, { active: false })).status).toBe(403);
      expect((await c.patch(HR, `/hr/leave/types/${typeId}`, { active: false })).body.active).toBe(false);
      expect((await c.get(SALES1, '/hr/leave/types')).body.data.map((t: any) => t.key)).not.toContain('exam');
      expect((await c.get(HR, '/hr/leave/types?all=true')).body.data.map((t: any) => t.key)).toContain('exam');
      expect((await c.get(SALES1, '/hr/leave/types?all=true')).body.data.map((t: any) => t.key)).not.toContain('exam');
      expect((await leaveReq(SALES2, 'exam', iso(plusDate(mon, 7)), iso(plusDate(mon, 7)))).status).toBe(400);
      expect((await c.get(SALES2, '/hr/leave/requests?mine=true')).body.data.some((r: any) => r.id === kept.body.id)).toBe(true);
      await c.patch(HR, `/hr/leave/types/${typeId}`, { active: true });
      await c.post(SALES2, `/hr/leave/requests/${kept.body.id}/cancel`);
    });

    it('lets HR change the annual allocation from this year or next without rewriting the year before', async () => {
      const annual = (await c.get(HR, '/hr/leave/types')).body.data.find((t: any) => t.key === 'annual');
      expect(annual.days_per_year).toBe(20);
      const ch = await c.patch(HR, `/hr/leave/types/${annual.id}`, { days_per_year: 15, effective_from: 'next_year' });
      expect(ch.body).toMatchObject({ days_per_year: 20, days_next_year: 15 });
      const bal = async (year: number) => (await c.get(STAFF, `/hr/leave/balance?year=${year}`)).body.balances.find((b: any) => b.key === 'annual').entitlement;
      expect(await bal(NY - 1)).toBe(20);
      expect(await bal(NY)).toBe(15);
      await c.patch(HR, `/hr/leave/types/${annual.id}`, { days_per_year: 20, effective_from: 'next_year' });
      expect(await bal(NY)).toBe(20);
    });

    it('limits leave by status, length of service, notice and request size, and says why', async () => {
      const t = (await c.post(HR, '/hr/leave/types', { name: 'Sabbatical', days_per_year: 30, paid: false, eligible_statuses: ['confirmed'], min_service_months: 12, min_notice_days: 14, max_days_per_request: 10 })).body;
      const e = await hire('Short Service', { start_date: monthsAgo(2) });
      // a probationary hire has no login here, so check what the balance says about the people we can sign in as
      await c.post(HR, `/hr/employees/${emp[SALES1]}/status`, { status: 'probationary', reason: 'Testing eligibility' });
      const b = (await c.get(SALES1, `/hr/leave/balance?year=${NY}`)).body.balances.find((x: any) => x.key === 'sabbatical');
      expect(b).toMatchObject({ eligible: false });
      expect(b.eligible_reason).toMatch(/confirmed staff only/);
      const no = await leaveReq(SALES1, 'sabbatical', iso(nth(NY, 9, 1)), iso(nth(NY, 9, 1)));
      expect(no.status).toBe(403);
      expect(no.body.message).toMatch(/confirmed staff only/);
      // service length is judged on the leave's start date
      await c.db.system(`UPDATE employees SET employment_status = 'confirmed', start_date = $2 WHERE id = $1`, [emp[SALES1], monthsAgo(6)]);
      const young = await leaveReq(SALES1, 'sabbatical', iso(nth(NY, 9, 1)), iso(nth(NY, 9, 1)));
      expect(young.status).toBe(201);                                                                       // by Sept next year they have over 12 months
      await c.post(SALES1, `/hr/leave/requests/${young.body.id}/cancel`);
      const soonStart = (() => { let n = 2; for (;;) { const s = plusDays(n); const dow = new Date(s + 'T00:00:00Z').getUTCDay(); if (dow !== 0 && dow !== 6) return s; n++; } })();   // a working day, so the notice rule is what trips
      expect((await leaveReq(SALES1, 'sabbatical', soonStart, soonStart)).status).toBe(403);                // not yet 12 months by then
      await c.db.system(`UPDATE employees SET start_date = $2 WHERE id = $1`, [emp[SALES1], monthsAgo(30)]);
      let notice = await leaveReq(SALES1, 'sabbatical', soonStart, soonStart);
      for (let n = 3; /no working days/.test(String(notice.body.message)) && n < 20; n++) notice = await leaveReq(SALES1, 'sabbatical', plusDays(n), plusDays(n));   // skip public holidays, so the notice rule is what trips
      expect(notice.status).toBe(422);
      expect(notice.body.message).toMatch(/at least 14 days' notice/);
      const tooBig = await leaveReq(SALES1, 'sabbatical', iso(nth(NY, 10, 1)), iso(plusDate(nth(NY, 10, 1), 20)));
      expect(tooBig.status).toBe(422);
      expect(tooBig.body.message).toMatch(/at most 10/);
      expect(e.employment_status).toBe('probationary');
      expect(t.name).toBe('Sabbatical');
    });

    it('can need no approval at all, or the line manager and then HR', async () => {
      const none = (await c.post(HR, '/hr/leave/types', { name: 'Casual Day', days_per_year: 3, paid: true, approval_mode: 'none' })).body;
      const day = nth(NY, 11, 2);
      const r = await leaveReq(SALES2, 'casual_day', iso(day), iso(day));
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ status: 'approved', approval_request_id: null });
      expect((await c.get(SALES2, `/hr/leave/balance?year=${NY}`)).body.balances.find((b: any) => b.key === 'casual_day')).toMatchObject({ used: 1, remaining: 2 });
      const two = (await c.post(HR, '/hr/leave/types', { name: 'Special Leave', days_per_year: 3, paid: true, approval_mode: 'extended' })).body;
      const d2 = nth(NY, 11, 3);
      const x = await leaveReq(SALES2, 'special', iso(d2), iso(d2));
      expect(x.body.approval_request_id).toBeTruthy();
      const req = (await c.get(HR, `/approvals/${x.body.approval_request_id}`)).body;
      expect(req.steps).toHaveLength(2);
      expect(req.doc_type).toBe('leave_request_extended');
      expect((await c.post(MGR, `/approvals/${x.body.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.get(SALES2, '/hr/leave/requests?mine=true')).body.data.find((l: any) => l.id === x.body.id).status).toBe('pending');
      expect((await c.post(HR, `/approvals/${x.body.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.get(SALES2, '/hr/leave/requests?mine=true')).body.data.find((l: any) => l.id === x.body.id).status).toBe('approved');
      expect(none.approval_mode).toBe('none');
    });
  });

  describe('Carry-forward and expiry', () => {
    it('carries unused days up to a limit, and drops carried days that were not used in time', async () => {
      const t = (await c.post(HR, '/hr/leave/types', { name: 'Rest Days', days_per_year: 10, paid: true, carry_forward: 'limited', carry_limit: 4, carry_expires_months: 3 })).body;
      await c.db.system(`UPDATE employees SET start_date = $2 WHERE id = $1`, [emp[SALES2], monthsAgo(40)]);
      const bal = async (year: number) => (await c.get(SALES2, `/hr/leave/balance?year=${year}`)).body.balances.find((b: any) => b.key === 'rest_days');
      // The year before: nothing used, 10 unused, only 4 may be carried
      const next = await bal(NY);
      expect(next).toMatchObject({ carried_in: 4, entitlement: 14, remaining: 14 });
      expect(next.carry_expires_on).toBe(`${NY}-04-01`);
      // Carried days work in the first three months...
      const feb = nth(NY, 2, 1);
      const early = await leaveReq(SALES2, 'rest_days', iso(feb), iso(plusDate(feb, 11)));               // 10 working days… needs the carried days only if beyond 10
      expect(early.status).toBe(201);
      await c.post(SALES2, `/hr/leave/requests/${early.body.id}/cancel`);
      const all = await leaveReq(SALES2, 'rest_days', iso(feb), iso(plusDate(feb, 17)));              // 14 working days = all of it
      expect(all.status).toBe(201);
      await c.post(SALES2, `/hr/leave/requests/${all.body.id}/cancel`);
      // ...but after expiry only the year's own days can be used
      const may = nth(NY, 5, 1);
      const late = await leaveReq(SALES2, 'rest_days', iso(may), iso(plusDate(may, 17)));
      expect(late.status).toBe(422);
      expect(late.body.message).toMatch(/Not enough rest days left: 10 day/);
      expect(t.carry_forward).toBe('limited');
    });

    it('can carry everything, or nothing', async () => {
      const all = (await c.post(HR, '/hr/leave/types', { name: 'Bank Days', days_per_year: 6, paid: true, carry_forward: 'all' })).body;
      const none = (await c.post(HR, '/hr/leave/types', { name: 'Use It Days', days_per_year: 6, paid: true })).body;
      const b = (await c.get(SALES2, `/hr/leave/balance?year=${NY}`)).body.balances;
      expect(b.find((x: any) => x.key === 'bank_days')).toMatchObject({ carried_in: 6, entitlement: 12 });
      expect(b.find((x: any) => x.key === 'use_it_days')).toMatchObject({ carried_in: 0, entitlement: 6 });
      const upd = await c.patch(HR, `/hr/leave/types/${all.id}`, { carry_forward: 'none' });
      expect(upd.body).toMatchObject({ carry_forward: 'none', carry_limit: null, carry_expires_months: null });
      expect(none.carry_forward).toBe('none');
    });
  });
});

function plusIso(d: Date, n: number) { return iso(plusDate(d, n)); }
function plusDate(d: Date, n: number) { return new Date(d.getTime() + n * 864e5); }
