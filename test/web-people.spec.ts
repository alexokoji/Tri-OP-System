import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', STAFF = 'staff@triconna.demo', PM = 'pm@triconna.demo', PROP = 'property@triconna.demo', COO = 'coo@triconna.demo', AUDITOR = 'auditor@triconna.demo',
  ADMIN = 'admin@triconna.demo', FIN = 'finance1@triconna.demo', SALES = 'sales1@triconna.demo', CX = 'cx@triconna.demo';

/** Exit access control (HR-08), biometric import (HR-06), training history (HR-09), site works (OPS-13), facility requests (OPS-15), timeline and task soft delete. */
describe('People: exit access, biometric import, site works, facility requests, tasks', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);
  const upload = async (who: string, data: Buffer, name: string) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', data, name)).body;
  const sql = (q: string, p: any[] = []) => c.db.system(q, p);
  const isoDay = (back: number) => new Date(Date.now() - back * 864e5).toISOString().slice(0, 10);
  const newEmployee = async (name: string, extra: object = {}) => (await c.post(HR, '/hr/employees', { full_name: name, start_date: '2024-02-01', ...extra })).body;
  const finishChecklist = (employeeId: string) => sql(`UPDATE tasks SET status = 'done', completed_at = now() WHERE linked_type = 'employee' AND linked_id = $1`, [employeeId]);

  // ───────── HR-08 Exit access control ─────────

  describe('HR-08 exit access control', () => {
    let slip: any, leaver: any;

    it('shows the demo exit log to HR, executives and the auditor, and refuses everyone else', async () => {
      const list = await c.get(HR, '/hr/exit-slips');
      expect(list.status).toBe(200);
      expect(list.body.data.length).toBeGreaterThanOrEqual(3);
      expect(list.body.data[0]).toMatchObject({ slip_no: expect.stringMatching(/^EXS-/), employee_name: expect.any(String), cards: expect.any(String), status: expect.any(String) });
      for (const who of [COO, AUDITOR, ADMIN]) expect((await c.get(who, '/hr/exit-slips')).status).toBe(200);
      for (const who of [STAFF, FIN, SALES]) expect((await c.get(who, '/hr/exit-slips')).status).toBe(403);
    });

    it('issues a slip, which records the exit and starts the offboarding checklist', async () => {
      leaver = await newEmployee('Exit Test Leaver');
      expect((await c.post(STAFF, '/hr/exit-slips', { employee_id: leaver.id, last_day: isoDay(1) })).status).toBe(403);
      expect((await c.post(COO, '/hr/exit-slips', { employee_id: leaver.id, last_day: isoDay(1) })).status).toBe(403);
      expect((await c.post(HR, '/hr/exit-slips', { employee_id: leaver.id, last_day: 'tomorrow' })).status).toBe(400);
      expect((await c.post(HR, '/hr/exit-slips', { employee_id: leaver.id, last_day: '2020-01-01' })).status).toBe(400);     // before the start date
      const r = await c.post(HR, '/hr/exit-slips', { employee_id: leaver.id, last_day: isoDay(1), reason: 'Resignation', cards: 'issued' });
      expect(r.status).toBe(201);
      slip = r.body;
      expect(slip).toMatchObject({ status: 'in_progress', access: 'active', cards: 'issued', slip_no: expect.stringMatching(/^EXS-\d{4}-\d{4}$/) });
      expect(slip.cards_list).toHaveLength(1);
      const e = (await c.get(HR, `/hr/employees/${leaver.id}`)).body;
      expect(e.status).toBe('exiting');
      expect(e.end_date).toBe(isoDay(1));
      expect(e.checklists.offboarding.total).toBeGreaterThan(0);
      expect(slip.checklist.HR.total).toBeGreaterThan(0);
      expect((await c.post(HR, '/hr/exit-slips', { employee_id: leaver.id, last_day: isoDay(1) })).status).toBe(409);        // one open slip per person
      expect((await c.get(HR, '/audit?action=exit_slip.issued')).status).toBe(403);                                           // audit view is not HR's
      expect((await c.get(COO, '/audit?action=exit_slip.issued')).body.data.length).toBeGreaterThan(0);
    });

    it('will not clear a department while its offboarding tasks are open, and will not complete without every clearance', async () => {
      const r = await c.post(HR, `/hr/exit-slips/${slip.id}/clearance`, { item: 'IT', done: true });
      expect(r.status).toBe(409);
      expect(r.body.message).toMatch(/offboarding task/);
      expect((await c.post(HR, `/hr/exit-slips/${slip.id}/clearance`, { item: 'Cafeteria', done: true })).status).toBe(400);
      const early = await c.post(HR, `/hr/exit-slips/${slip.id}/complete`, {});
      expect(early.status).toBe(422);
      expect(early.body.message).toMatch(/clearance box/);
    });

    it('records card issue and return, and revoking access switches the login off (HR and IT only)', async () => {
      const added = await c.post(HR, `/hr/exit-slips/${slip.id}/cards`, { card_type: 'Gate pass', card_no: 'GP-9001' });
      expect(added.body.cards_list).toHaveLength(2);
      const gate = added.body.cards_list.find((k: any) => k.card_no === 'GP-9001');
      const back = await c.post(HR, `/hr/exit-slips/${slip.id}/cards/${gate.id}/return`, {});
      expect(back.body.cards_list.find((k: any) => k.id === gate.id)).toMatchObject({ status: 'returned', received_by_name: expect.any(String) });
      expect((await c.post(HR, `/hr/exit-slips/${slip.id}/cards/${gate.id}/return`, {})).status).toBe(409);                  // already returned
      const state = await c.post(HR, `/hr/exit-slips/${slip.id}/cards/state`, { state: 'returned' });
      expect(state.body.cards).toBe('returned');
      expect((await c.post(HR, `/hr/exit-slips/${slip.id}/cards/state`, { state: 'not_applicable' })).status).toBe(409);       // cards are on file
      // A login to switch off
      const login = await c.post(ADMIN, '/admin/users', { email: 'leaver.test@triconna.demo', full_name: 'Exit Test Leaver', role_keys: ['staff'] });
      expect(login.status).toBe(201);
      await c.patch(HR, `/hr/employees/${leaver.id}`, { user_id: login.body.id });
      expect((await c.post(STAFF, `/hr/exit-slips/${slip.id}/access`, { access: 'revoked' })).status).toBe(403);
      const revoked = await c.post(ADMIN, `/hr/exit-slips/${slip.id}/access`, { access: 'revoked' });
      expect(revoked.status).toBe(201);
      expect(revoked.body).toMatchObject({ access: 'revoked', access_revoked_by_name: expect.any(String) });
      expect((await sql(`SELECT status FROM users WHERE id = $1`, [login.body.id])).rows[0].status).toBe('disabled');
      const again = await c.post(HR, `/hr/exit-slips/${slip.id}/access`, { access: 'active' });
      expect((await sql(`SELECT status FROM users WHERE id = $1`, [login.body.id])).rows[0].status).toBe('active');
      expect(again.body.access).toBe('active');
      await c.post(HR, `/hr/exit-slips/${slip.id}/access`, { access: 'revoked' });
    });

    it('completes once every clearance is in, marks the person exited and keeps the log', async () => {
      await finishChecklist(leaver.id);
      for (const item of ['HR', 'IT', 'Finance', 'Line manager']) {
        const r = await c.post(HR, `/hr/exit-slips/${slip.id}/clearance`, { item, done: true });
        expect(r.status).toBe(201);
      }
      const undo = await c.post(HR, `/hr/exit-slips/${slip.id}/clearance`, { item: 'Finance', done: false });
      expect(undo.body.clearance_done).not.toContain('Finance');
      await c.post(HR, `/hr/exit-slips/${slip.id}/clearance`, { item: 'Finance', done: true });
      const done = await c.post(HR, `/hr/exit-slips/${slip.id}/complete`, {});
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ status: 'completed', completed_by_name: expect.any(String) });
      expect(done.body.exceptions).toHaveLength(0);                                                                           // cards back and access revoked
      const e = (await c.get(HR, `/hr/employees/${leaver.id}`)).body;
      expect(e.status).toBe('exited');
      expect((await c.post(HR, `/hr/exit-slips/${slip.id}/complete`, {})).status).toBe(409);
      expect((await c.post(HR, `/hr/exit-slips/${slip.id}/clearance`, { item: 'HR', done: false })).status).toBe(409);       // a completed slip is closed
    });

    it('raises an exception when an exit completes with a card out or access still on', async () => {
      const e = await newEmployee('Exit Test Card Out');
      const s = (await c.post(HR, '/hr/exit-slips', { employee_id: e.id, last_day: isoDay(0), cards: 'issued' })).body;
      await finishChecklist(e.id);
      for (const item of ['HR', 'IT', 'Finance', 'Line manager']) await c.post(HR, `/hr/exit-slips/${s.id}/clearance`, { item, done: true });
      const done = (await c.post(HR, `/hr/exit-slips/${s.id}/complete`, {})).body;
      expect(done.exceptions.map((x: any) => x.reason).sort()).toEqual(['Access not revoked', 'Cards not returned']);
      expect(done.exceptions.every((x: any) => x.auto && x.status === 'open')).toBe(true);
      const open = (await c.get(HR, '/hr/exit-exceptions?status=open')).body.data;
      expect(open.some((x: any) => x.slip_no === s.slip_no)).toBe(true);
      const closed = await c.post(HR, `/hr/exit-exceptions/${open.find((x: any) => x.slip_no === s.slip_no).id}/close`, { note: 'Card posted back' });
      expect(closed.body).toMatchObject({ status: 'closed', closing_note: 'Card posted back' });
      expect((await c.post(HR, `/hr/exit-exceptions/${closed.body.id}/close`, {})).status).toBe(409);
    });

    it('logs exceptions by hand and cancels a slip, putting the person back to active', async () => {
      expect((await c.post(HR, '/hr/exit-exceptions', { who: 'A', reason: 'x' })).status).toBe(400);
      expect((await c.post(STAFF, '/hr/exit-exceptions', { who: 'Visitor', reason: 'Badge not returned' })).status).toBe(403);
      const x = await c.post(HR, '/hr/exit-exceptions', { who: 'Visitor badge V-77', reason: 'Badge not returned at the gate' });
      expect(x.status).toBe(201);
      expect(x.body).toMatchObject({ status: 'open', auto: false });
      const e = await newEmployee('Exit Test Cancel');
      const s = (await c.post(HR, '/hr/exit-slips', { employee_id: e.id, last_day: isoDay(-20) })).body;
      expect((await c.get(HR, `/hr/employees/${e.id}`)).body.status).toBe('exiting');
      expect((await c.post(HR, `/hr/exit-slips/${s.id}/cancel`, { reason: 'ab' })).status).toBe(400);
      const cancelled = await c.post(HR, `/hr/exit-slips/${s.id}/cancel`, { reason: 'Resignation withdrawn' });
      expect(cancelled.body.status).toBe('cancelled');
      expect((await c.get(HR, `/hr/employees/${e.id}`)).body.status).toBe('active');
    });

    it('gives the monthly compliance report, as JSON and CSV', async () => {
      const m = isoDay(0).slice(0, 7);
      const r = (await c.get(COO, `/hr/exit-slips/report?month=${m}`)).body;
      expect(r).toMatchObject({ month: m, exits: expect.any(Number), completed: expect.any(Number), exceptions_logged: expect.any(Number) });
      expect(r.exits).toBeGreaterThanOrEqual(3);
      expect(r.slips.every((s: any) => typeof s.compliant === 'boolean')).toBe(true);
      expect((await c.get(HR, '/hr/exit-slips/report?month=2026-13')).status).toBe(400);
      const csv = await c.get(HR, `/hr/exit-slips/report.csv?month=${m}`);
      expect(csv.status).toBe(200);
      expect(csv.text).toContain('Slip,Employee,Department');
      expect((await c.get(STAFF, `/hr/exit-slips/report?month=${m}`)).status).toBe(403);
    });
  });

  // ───────── HR-06 Biometric import ─────────

  describe('HR-06 biometric import', () => {
    let staffNo: string, salesNo: string, file: any;
    const log = (rows: string[]) => Buffer.from(['Employee No,Date Time,Direction,Device', ...rows].join('\n'));
    // A weekday far enough back that no demo attendance exists
    const day = (() => { const d = new Date(Date.now() - 40 * 864e5); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();

    beforeAll(async () => {
      const rows = (await c.get(HR, '/hr/employees?page_size=100')).body.data;
      staffNo = rows.find((e: any) => e.full_name === 'Sola Staff Member').employee_no;
      salesNo = rows.find((e: any) => e.full_name === 'Sade Sales Executive').employee_no;
    });

    it('checks a log without saving it (dry run) and reports lateness against 8:30', async () => {
      file = await upload(HR, log([`${staffNo},${day} 08:12:00,IN,Main gate`, `${staffNo},${day} 17:40:00,OUT,Main gate`, `${salesNo},${day} 09:05:00,IN,Main gate`, `${salesNo},${day} 17:00:00,OUT,Main gate`]), 'gate-log.csv');
      const before = (await sql(`SELECT count(*)::int AS n FROM attendance_entries`)).rows[0].n;
      const r = await c.post(HR, '/hr/attendance/import', { file_ref: file.ref, dry_run: true });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ dry_run: true, rows_total: 4, punches_new: 4, duplicates: 0, days_created: 2, error_count: 0, late_days: 1 });
      expect(r.body.mapping).toMatchObject({ employee: 'Employee No', datetime: 'Date Time', direction: 'Direction', device: 'Device' });
      expect(r.body.preview.find((p: any) => p.employee_no === salesNo).late_minutes).toBe(35);
      expect((await sql(`SELECT count(*)::int AS n FROM attendance_entries`)).rows[0].n).toBe(before);
    });

    it('is for HR only', async () => {
      expect((await c.post(STAFF, '/hr/attendance/import', { file_ref: file.ref })).status).toBe(403);
      expect((await c.get(STAFF, '/hr/attendance/imports')).status).toBe(403);
    });

    it('imports the log into attendance records, and importing it again adds nothing', async () => {
      const r = await c.post(HR, '/hr/attendance/import', { file_ref: file.ref });
      expect(r.body).toMatchObject({ dry_run: false, punches_new: 4, days_created: 2, import_id: expect.any(String) });
      const att = (await c.get(HR, `/hr/attendance?from=${day}&to=${day}`)).body.data;
      const mine = att.find((a: any) => a.full_name === 'Sade Sales Executive');
      expect(mine).toMatchObject({ late_minutes: 35, mode: 'office', verified: true, verification: 'biometric' });
      expect(mine.flags).toEqual(expect.arrayContaining(['late', 'imported']));
      expect(new Date(mine.clock_out).getTime()).toBeGreaterThan(new Date(mine.clock_in).getTime());
      const staff = att.find((a: any) => a.full_name === 'Sola Staff Member');
      expect(staff.late_minutes).toBe(0);
      const again = await c.post(HR, '/hr/attendance/import', { file_ref: (await upload(HR, log([`${staffNo},${day} 08:12:00,IN,Main gate`, `${salesNo},${day} 09:05:00,IN,Main gate`]), 'gate-log-2.csv')).ref });
      expect(again.body).toMatchObject({ punches_new: 0, duplicates: 2, days_created: 0, days_updated: 0, days_unchanged: 2 });
      expect((await sql(`SELECT count(*)::int AS n FROM attendance_entries WHERE work_date = $1`, [day])).rows[0].n).toBe(2);
      const hist = (await c.get(HR, '/hr/attendance/imports')).body.data;
      expect(hist[0]).toMatchObject({ file_name: 'gate-log-2.csv', duplicates: 2 });
      expect(hist.some((h: any) => h.file_name === 'gate-log.csv' && h.days_created === 2)).toBe(true);
      expect((await c.get(COO, '/audit?action=attendance.biometric_imported')).body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('lets a later log fill in a missing clock-out without touching the clock-in', async () => {
      const d2 = (() => { const d = new Date(Date.now() - 43 * 864e5); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
      await c.post(HR, '/hr/attendance/import', { file_ref: (await upload(HR, log([`${staffNo},${d2} 08:00:00,,`]), 'in-only.csv')).ref });
      let row = (await c.get(HR, `/hr/attendance?from=${d2}&to=${d2}`)).body.data.find((a: any) => a.full_name === 'Sola Staff Member');
      expect(row.clock_out).toBeNull();
      expect(row.flags).toContain('missed_clock_out');
      const r = await c.post(HR, '/hr/attendance/import', { file_ref: (await upload(HR, log([`${staffNo},${d2} 17:30:00,,`]), 'out.csv')).ref });
      expect(r.body).toMatchObject({ punches_new: 1, days_updated: 1 });
      row = (await c.get(HR, `/hr/attendance?from=${d2}&to=${d2}`)).body.data.find((a: any) => a.full_name === 'Sola Staff Member');
      expect(row.clock_out).not.toBeNull();
      expect(row.flags).not.toContain('missed_clock_out');
    });

    it('reports bad rows with their line numbers instead of failing the whole file', async () => {
      const f = await upload(HR, log([`NOPE-1,${day} 08:00:00,IN,`, `${staffNo},not a date,IN,`, `${staffNo},2999-01-01 08:00:00,IN,`]), 'bad.csv');
      const r = await c.post(HR, '/hr/attendance/import', { file_ref: f.ref, dry_run: true });
      expect(r.status).toBe(422);          // nothing usable at all
      expect(r.body.message).toMatch(/Nothing in this file/);
      const mixed = await upload(HR, log([`NOPE-1,${day} 08:00:00,IN,`, `${staffNo},${day} 08:00:00,IN,`]), 'mixed.csv');
      const m = await c.post(HR, '/hr/attendance/import', { file_ref: mixed.ref, dry_run: true });
      expect(m.body.error_count).toBe(1);
      expect(m.body.errors[0]).toMatchObject({ row: 2, message: expect.stringContaining('No employee with number NOPE-1') });
    });

    it('maps columns named differently, accepts other date styles and a mapping chosen by the user', async () => {
      const csv = Buffer.from(['Badge;Punch Date;Punch Time;State', `${staffNo};${day.slice(8)}/${day.slice(5, 7)}/${day.slice(0, 4)};07:55;Check In`].join('\n'));
      const f = await upload(HR, csv, 'device.csv');
      const r = await c.post(HR, '/hr/attendance/import', { file_ref: f.ref, dry_run: true });
      expect(r.body.mapping).toMatchObject({ employee: 'Badge', date: 'Punch Date', time: 'Punch Time', direction: 'State' });
      expect(r.body.rows_valid).toBe(1);
      expect((await c.post(HR, '/hr/attendance/import', { file_ref: f.ref, dry_run: true, mapping: { employee: 'No such column' } })).status).toBe(400);
    });

    it('reads an Excel log as well', async () => {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Log');
      ws.addRow(['Staff ID', 'Check Time', 'Status']);
      const d3 = (() => { const d = new Date(Date.now() - 50 * 864e5); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1); return d; })();
      const at = (h: number, m: number) => new Date(Date.UTC(d3.getUTCFullYear(), d3.getUTCMonth(), d3.getUTCDate(), h, m));
      ws.addRow([staffNo, at(8, 45), 'Check In']); ws.addRow([staffNo, at(18, 0), 'Check Out']);
      const f = await upload(HR, Buffer.from(await wb.xlsx.writeBuffer()), 'log.xlsx');
      const r = await c.post(HR, '/hr/attendance/import', { file_ref: f.ref });
      expect(r.body).toMatchObject({ punches_new: 2, days_created: 1, late_days: 1, mapping: { employee: 'Staff ID', datetime: 'Check Time', direction: 'Status' } });
    });

    it('rejects a file reference that is not an upload', async () => {
      expect((await c.post(HR, '/hr/attendance/import', { file_ref: 'https://example.com/x.csv' })).status).toBe(400);
      expect((await c.post(HR, '/hr/attendance/import', {})).status).toBe(400);
    });

    it('offers a template', async () => {
      const t = await c.get(HR, '/hr/attendance/imports/template.csv');
      expect(t.text).toContain('Employee No,Date Time,Direction,Device');
    });
  });

  // ───────── HR-09 Training history on the profile ─────────

  describe('HR-09 training history', () => {
    it('gives HR a person\'s programmes, scores, attempts and certificates from the learning data', async () => {
      const sales = (await c.get(HR, '/directory')).body.users.find((u: any) => u.email === SALES);
      const prof = await c.get(HR, `/learning/people/${sales.id}`);
      expect(prof.status).toBe(200);
      expect(prof.body.programmes.length).toBeGreaterThan(0);
      expect(prof.body.programmes[0]).toHaveProperty('score');
      const attempts = (await c.get(HR, `/learning/attempts?user_id=${sales.id}`)).body.data;
      expect(attempts.every((a: any) => a.user_id === sales.id)).toBe(true);
      expect((await c.get(STAFF, `/learning/people/${sales.id}`)).status).toBe(403);       // staff see only their own
    });
  });

  // ───────── OPS-13 Development projects per estate ─────────

  describe('OPS-13 site works', () => {
    let vel: any;
    beforeAll(async () => { vel = (await c.get(PM, '/projects')).body.data.find((p: any) => p.name === 'Velcrest site works'); });

    it('shows the seeded Velcrest project as an estate development with contractors, costs and photos', async () => {
      const v = (await c.get(PM, `/projects/${vel.id}/site-works`)).body;
      expect(v.project).toMatchObject({ linked_type: 'estate_development', estate: { code: 'VEL' } });
      expect(v.contractors.length).toBeGreaterThanOrEqual(3);
      expect(v.summary).toMatchObject({ budget_kobo: 45_000_000_00, over_budget: false });
      expect(v.summary.spent_kobo).toBe(v.costs.filter((x: any) => !x.voided).reduce((n: number, x: any) => n + x.amount_kobo, 0));
      expect(v.summary.remaining_kobo).toBe(v.summary.budget_kobo - v.summary.spent_kobo);
      expect(v.photos.length).toBeGreaterThanOrEqual(2);
      expect(v.contractors.find((k: any) => k.name === 'Greenfield Earthworks Ltd')).toMatchObject({ spent_kobo: expect.any(Number), balance_kobo: expect.any(Number) });
    });

    it('lets the project owner record costs against the budget, and refuses people who do not manage the project', async () => {
      const body = { contractor: 'Greenfield Earthworks Ltd', description: 'Extra grading on the east side', amount_kobo: 1_200_000_00, cost_date: isoDay(1) };
      expect((await c.post(STAFF, `/projects/${vel.id}/costs`, body)).status).toBe(404);          // not on the project
      expect((await c.post(PROP, `/projects/${vel.id}/costs`, body)).status).toBe(403);           // a member, not an editor
      const before = (await c.get(PM, `/projects/${vel.id}/site-works`)).body.summary.spent_kobo;
      const r = await c.post(PM, `/projects/${vel.id}/costs`, body);
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ amount_kobo: 1_200_000_00, contractor_name: 'Greenfield Earthworks Ltd', category: 'works' });
      const v = (await c.get(PM, `/projects/${vel.id}/site-works`)).body;
      expect(v.summary.spent_kobo).toBe(before + 1_200_000_00);
      expect(v.by_contractor.find((x: any) => x.key === 'Greenfield Earthworks Ltd')).toBeTruthy();
      expect((await c.get(COO, `/projects/${vel.id}/site-works`)).status).toBe(200);              // executives read every project
    });

    it('validates costs', async () => {
      const ok = { contractor: 'Greenfield Earthworks Ltd', description: 'Some work', amount_kobo: 1000, cost_date: isoDay(1) };
      expect((await c.post(PM, `/projects/${vel.id}/costs`, { ...ok, amount_kobo: 0 })).status).toBe(400);
      expect((await c.post(PM, `/projects/${vel.id}/costs`, { ...ok, amount_kobo: 12.5 })).status).toBe(400);
      expect((await c.post(PM, `/projects/${vel.id}/costs`, { ...ok, cost_date: '2999-01-01' })).status).toBe(400);
      expect((await c.post(PM, `/projects/${vel.id}/costs`, { ...ok, contractor: undefined })).status).toBe(400);
      expect((await c.post(PM, `/projects/${vel.id}/costs`, { ...ok, description: 'x' })).status).toBe(400);
    });

    it('creates a contractor on the fly from a cost, adds contractors with contract values, and warns when a contractor is paid past their contract', async () => {
      const r = await c.post(PM, `/projects/${vel.id}/costs`, { contractor: 'Newco Fencing', description: 'Perimeter fence panels', amount_kobo: 500_000_00, cost_date: isoDay(0), category: 'materials', reference: 'INV-9' });
      expect(r.status).toBe(201);
      const v = (await c.get(PM, `/projects/${vel.id}/site-works`)).body;
      const nc = v.contractors.find((k: any) => k.name === 'Newco Fencing');
      expect(nc).toMatchObject({ contract_value_kobo: 0, spent_kobo: 500_000_00 });
      expect((await c.post(PM, `/projects/${vel.id}/contractors`, { name: 'newco fencing' })).status).toBe(409);
      const upd = await c.patch(PM, `/projects/${vel.id}/contractors/${nc.id}`, { contract_value_kobo: 600_000_00, trade: 'Fencing' });
      expect(upd.body).toMatchObject({ contract_value_kobo: 600_000_00, trade: 'Fencing' });
      const over = await c.post(PM, `/projects/${vel.id}/costs`, { contractor_id: nc.id, description: 'Gate and posts', amount_kobo: 200_000_00, cost_date: isoDay(0) });
      expect(over.body.warnings.join(' ')).toMatch(/exceed their contract/);
      const done = await c.patch(PM, `/projects/${vel.id}/contractors/${nc.id}`, { status: 'terminated' });
      expect(done.body.status).toBe('terminated');
      expect((await c.post(PM, `/projects/${vel.id}/costs`, { contractor_id: nc.id, description: 'More work', amount_kobo: 1000, cost_date: isoDay(0) })).status).toBe(409);
    });

    it('flags going over budget and notifies the owner, and voids a mistaken entry with a reason', async () => {
      const proj = (await c.post(PM, '/projects', { name: 'Over budget test', start_date: isoDay(5), due_date: isoDay(-30), budget_kobo: 1_000_000_00, linked_type: 'estate_development' })).body;
      expect((await c.get(PM, `/projects/${proj.id}/site-works`)).body.summary).toMatchObject({ budget_kobo: 1_000_000_00, spent_kobo: 0, over_budget: false });
      const a = await c.post(PM, `/projects/${proj.id}/costs`, { contractor: 'Alpha Ltd', description: 'First tranche', amount_kobo: 900_000_00, cost_date: isoDay(1) });
      expect(a.body.warnings.join(' ')).toMatch(/85%/);
      const b = await c.post(PM, `/projects/${proj.id}/costs`, { contractor: 'Alpha Ltd', description: 'Second tranche', amount_kobo: 200_000_00, cost_date: isoDay(0) });
      expect(b.body.warnings.join(' ')).toMatch(/over its budget/);
      const v = (await c.get(PM, `/projects/${proj.id}/site-works`)).body;
      expect(v.summary).toMatchObject({ over_budget: true, remaining_kobo: -100_000_00, used_pct: 110 });
      expect((await c.post(PM, `/projects/${proj.id}/costs/${b.body.id}/void`, { reason: 'x' })).status).toBe(400);
      const voided = await c.post(PM, `/projects/${proj.id}/costs/${b.body.id}/void`, { reason: 'Entered twice by mistake' });
      expect(voided.body).toMatchObject({ void_reason: 'Entered twice by mistake' });
      expect((await c.get(PM, `/projects/${proj.id}/site-works`)).body.summary).toMatchObject({ over_budget: false, spent_kobo: 900_000_00 });
      expect((await c.post(PM, `/projects/${proj.id}/costs/${b.body.id}/void`, { reason: 'Again' })).status).toBe(409);
      expect((await c.get(COO, '/audit?action=project_cost.voided')).body.data.length).toBe(1);
      const csv = await c.get(PM, `/projects/${proj.id}/site-works/costs.csv`);
      expect(csv.text).toContain('Voided: Entered twice by mistake');
    });

    it('stores site photos through the files service, shows them to project members only, and refuses non-images', async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
      const up = await upload(PM, png, 'north-gate.png');
      expect((await c.post(PROP, `/projects/${vel.id}/photos`, { file_ref: up.ref, caption: 'North gate' })).status).toBe(403);
      const r = await c.post(PM, `/projects/${vel.id}/photos`, { file_ref: up.ref, caption: 'North gate after clearing', taken_on: isoDay(0) });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ caption: 'North gate after clearing', download_url: `/files/${up.id}/download` });
      expect((await c.get(PROP, `/files/${up.id}/download`)).status).toBe(200);              // a project member can open it
      expect((await c.get(STAFF, `/files/${up.id}/download`)).status).toBe(404);              // someone outside the project cannot
      const doc = await upload(PM, Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'), 'plan.pdf');
      expect((await c.post(PM, `/projects/${vel.id}/photos`, { file_ref: doc.ref })).status).toBe(400);
      expect((await c.post(PM, `/projects/${vel.id}/photos`, { file_ref: 'http://x/y.png' })).status).toBe(400);
      expect((await del(PM, `/projects/${vel.id}/photos/${r.body.id}`)).status).toBe(200);
      expect((await c.get(PM, `/projects/${vel.id}/site-works`)).body.photos.some((p: any) => p.id === r.body.id)).toBe(false);
    });

    it('links a project to an estate, and lists development projects of an estate', async () => {
      const est = (await c.get(PM, '/estates')).body.data.find((e: any) => e.code === 'ACH');
      const p = (await c.post(PM, '/projects', { name: 'Achievers drainage', start_date: isoDay(0), due_date: isoDay(-60), linked_type: 'estate_development', linked_id: est.id })).body;
      expect(p).toMatchObject({ linked_type: 'estate_development', linked_id: est.id });
      expect((await c.get(PM, `/projects/${p.id}/site-works`)).body.project.estate).toMatchObject({ code: 'ACH' });
      expect((await c.get(PM, `/projects?estate_id=${est.id}`)).body.data.map((x: any) => x.id)).toEqual([p.id]);
      expect((await c.patch(PM, `/projects/${p.id}`, { linked_id: null, linked_type: null })).body).toMatchObject({ linked_type: null, linked_id: null });
    });
  });

  // ───────── OPS-15 Facility requests ─────────

  describe('OPS-15 facility requests', () => {
    let req: any;

    it('lists the seeded requests with client, assignee and linked tasks, scoped to what each person may see', async () => {
      const mgr = (await c.get(PROP, '/facility-requests')).body.data;
      expect(mgr.length).toBeGreaterThanOrEqual(5);
      expect(mgr[0]).toHaveProperty('request_no');
      const withTask = mgr.find((f: any) => f.tasks > 0);
      expect(withTask).toMatchObject({ status: 'in_progress', open_tasks: 1 });
      expect((await c.get(COO, '/facility-requests')).body.data.length).toBe(mgr.length);
      expect((await c.get(STAFF, '/facility-requests')).body.data).toHaveLength(0);          // staff see only their own
      expect((await c.get(AUDITOR, '/facility-requests')).status).toBe(200);
    });

    it('logs a request, numbers it, assigns it and notifies the assignee', async () => {
      const body = { property: 'Test Court, Block 1, Flat 3', category: 'Plumbing', priority: 'high', description: 'Burst pipe in the bathroom' };
      expect((await c.post(STAFF, '/facility-requests', { ...body, category: 'Magic' })).status).toBe(400);
      expect((await c.post(STAFF, '/facility-requests', { ...body, property: 'x' })).status).toBe(400);
      const mine = await c.post(STAFF, '/facility-requests', body);
      expect(mine.status).toBe(201);
      expect(mine.body).toMatchObject({ status: 'new', priority: 'high', request_no: expect.stringMatching(/^FM-\d{4}-\d{4}$/) });
      expect((await c.get(STAFF, '/facility-requests')).body.data.map((f: any) => f.id)).toContain(mine.body.id);
      expect((await c.post(STAFF, `/facility-requests/${mine.body.id}/assign`, { assignee_id: (await c.get(PM, '/directory')).body.users.find((u: any) => u.email === PROP).id })).status).toBe(403);
      const prop = (await c.get(PM, '/directory')).body.users.find((u: any) => u.email === PROP);
      const asg = await c.post(PM, `/facility-requests/${mine.body.id}/assign`, { assignee_id: prop.id });
      expect(asg.status).toBe(201);
      expect(asg.body).toMatchObject({ status: 'assigned', assignee_name: 'Peju Property Manager' });
      expect(asg.body.notes.map((n: any) => n.kind)).toEqual(['status', 'assignment']);
      req = mine.body;
      const inbox = (await c.get(PM, '/notifications')).body.data;
      expect(inbox.length).toBeGreaterThan(0);
      const prop2 = await c.get(PROP, '/notifications');
      expect(prop2.body.data.some((n: any) => n.type === 'facility.assigned' && n.title.includes(req.request_no))).toBe(true);
    });

    it('moves through its statuses, takes notes and a cost, and records who did what', async () => {
      expect((await c.post(STAFF, `/facility-requests/${req.id}/status`, { status: 'in_progress' })).status).toBe(403);       // the logger cannot work it
      expect((await c.post(PROP, `/facility-requests/${req.id}/status`, { status: 'in_progress' })).body.status).toBe('in_progress');
      expect((await c.post(PROP, `/facility-requests/${req.id}/status`, { status: 'completed' })).status).toBe(400);           // completing has its own action
      const noted = await c.post(STAFF, `/facility-requests/${req.id}/notes`, { body: 'Water is still running, please hurry' });
      expect(noted.body.notes.at(-1)).toMatchObject({ kind: 'note', author: 'Sola Staff Member' });
      expect((await c.post(PROP, `/facility-requests/${req.id}/cost`, { cost_kobo: -5 })).status).toBe(400);
      const cost = await c.post(PROP, `/facility-requests/${req.id}/cost`, { cost_kobo: 4_500_00, note: 'Pipe and fittings' });
      expect(cost.body.cost_kobo).toBe(4_500_00);
      const upd = await c.patch(PROP, `/facility-requests/${req.id}`, { priority: 'urgent' });
      expect(upd.body.priority).toBe('urgent');
      expect((await c.patch(CX, `/facility-requests/${req.id}`, { priority: 'low' })).status).toBe(404);                      // not theirs to see
    });

    it('links tasks to a request, and will not complete while they are open unless forced', async () => {
      const t = await c.post(PROP, '/tasks', { title: 'Buy a pipe', linked_type: 'facility', linked_id: req.id });
      expect(t.status).toBe(201);
      expect((await c.get(PROP, `/facility-requests/${req.id}`)).body.linked_tasks).toHaveLength(1);
      const blocked = await c.post(PROP, `/facility-requests/${req.id}/complete`, { note: 'Pipe replaced and tested' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.open_tasks).toBe(1);
      expect((await c.post(PROP, `/facility-requests/${req.id}/complete`, { note: 'x' })).status).toBe(400);
      const done = await c.post(PROP, `/facility-requests/${req.id}/complete`, { note: 'Pipe replaced and tested', force: true, cost_kobo: 5_000_00 });
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ status: 'completed', completion_note: 'Pipe replaced and tested', cost_kobo: 5_000_00 });
      expect(done.body.notes.at(-1).kind).toBe('completion');
      expect((await c.post(PROP, `/facility-requests/${req.id}/status`, { status: 'in_progress' })).status).toBe(409);
      expect((await c.get(STAFF, '/notifications')).body.data.some((n: any) => n.type === 'facility.completed')).toBe(true);        // the person who logged it is told
      const reopened = await c.post(PROP, `/facility-requests/${req.id}/reopen`, {});
      expect(reopened.body.status).toBe('assigned');
      expect((await c.post(STAFF, `/facility-requests/${req.id}/reopen`, {})).status).toBe(403);
    });

    it('texts the client when a request linked to them is completed, and can cancel a request', async () => {
      const client = (await c.get(HR, '/clients?page_size=5')).status === 403 ? (await c.get(SALES, '/clients?page_size=5')).body.data[0] : null;
      const cl = client ?? (await sql(`SELECT id, phone FROM clients WHERE phone IS NOT NULL LIMIT 1`)).rows[0];
      const f = (await c.post(PROP, '/facility-requests', { property: 'Client Court 5', client_id: cl.id, category: 'Security', description: 'Gate card', assignee_id: (await c.get(PM, '/directory')).body.users.find((u: any) => u.email === PROP).id })).body;
      const before = (await sql(`SELECT count(*)::int AS n FROM outbound_messages WHERE related_type = 'facility_request'`)).rows[0].n;
      await c.post(PROP, `/facility-requests/${f.id}/complete`, { note: 'Card re-programmed' });
      expect((await sql(`SELECT count(*)::int AS n FROM outbound_messages WHERE related_type = 'facility_request'`)).rows[0].n).toBe(before + 1);
      const g = (await c.post(PROP, '/facility-requests', { property: 'Cancel Court', category: 'Other', description: 'Duplicate request' })).body;
      expect((await c.post(PROP, `/facility-requests/${g.id}/cancel`, { reason: 'x' })).status).toBe(400);
      expect((await c.post(PROP, `/facility-requests/${g.id}/cancel`, { reason: 'Logged twice' })).body.status).toBe('cancelled');
      expect((await c.get(PROP, '/facility-requests/summary')).body).toMatchObject({ open: expect.any(Number), unassigned: expect.any(Number) });
    });

    it('keeps companies apart', async () => {
      const co = await c.post(ADMIN, '/admin/companies', { code: 'FMX', name: 'Facility Test Co' });
      const sw = await c.post(ADMIN, '/auth/switch-company', { company_id: co.body.id });
      expect(sw.status).toBe(200);
      const slipId = (await c.get(HR, '/hr/exit-slips')).body.data[0].id;
      expect((await c.http.get(`/hr/exit-slips/${slipId}`).set('authorization', `Bearer ${sw.body.access_token}`)).status).toBe(404);
      expect((await c.http.get('/hr/exit-slips').set('authorization', `Bearer ${sw.body.access_token}`)).body.data).toHaveLength(0);
    });
  });

  // ───────── Tasks and projects ─────────

  describe('tasks: timeline, clearable dates, soft delete', () => {
    it('gives the timeline from the server with the critical path and conflicts', async () => {
      const p = (await c.get(PM, '/projects')).body.data.find((x: any) => x.name === 'Velcrest site works');
      const g = (await c.get(PM, `/projects/${p.id}/gantt`)).body;
      expect(g.tasks.length).toBeGreaterThan(3);
      expect(g.critical_path.length).toBeGreaterThan(0);
      expect(g.tasks.filter((t: any) => t.critical).map((t: any) => t.id).sort()).toEqual([...g.critical_path].sort());
      expect(g.tasks[0]).toHaveProperty('slack_days');
      expect(g.dependencies.length).toBeGreaterThan(0);
      expect(g).toHaveProperty('conflicts');
    });

    it('clears a start or due date, and still checks the dates are in order', async () => {
      const t = (await c.post(PM, '/tasks', { title: 'Dated task', start_date: isoDay(-1), due_at: new Date(Date.now() + 5 * 864e5).toISOString() })).body;
      const cleared = await c.patch(PM, `/tasks/${t.id}`, { start_date: null, due_at: null });
      expect(cleared.status).toBe(200);
      expect(cleared.body).toMatchObject({ start_date: null, due_at: null });
      expect((await c.get(PM, `/tasks/${t.id}`)).body.activity.some((a: any) => a.action === 'updated')).toBe(true);
      expect((await c.patch(PM, `/tasks/${t.id}`, { start_date: '2030-05-10', due_at: '2030-05-01T16:00:00.000Z' })).status).toBe(400);
      expect((await c.patch(PM, `/tasks/${t.id}`, { title: null })).status).toBe(400);
      const again = await c.patch(PM, `/tasks/${t.id}`, { due_at: '2030-05-20T16:00:00.000Z' });
      expect(again.body.due_at).toBe('2030-05-20T16:00:00.000Z');
      expect((await c.patch(PM, `/tasks/${t.id}`, { start_date: '2030-05-25' })).status).toBe(400);              // start after the due date left in place
      const proj = (await c.post(PM, '/projects', { name: 'Clear dates', start_date: '2030-01-01', due_date: '2030-02-01' })).body;
      expect((await c.patch(PM, `/projects/${proj.id}`, { start_date: null, due_date: null })).body).toMatchObject({ start_date: null, due_date: null });
    });

    it('soft deletes a task and its subtasks, hides them everywhere, and restores them', async () => {
      const t = (await c.post(STAFF, '/tasks', { title: 'Soft delete me' })).body;
      const sub = (await c.post(STAFF, '/tasks', { title: 'Its subtask', parent_task_id: t.id })).body;
      await sql(`INSERT INTO time_entries (company_id, user_id, task_id, work_date, minutes) SELECT company_id, created_by, id, current_date, 30 FROM tasks WHERE id = $1`, [t.id]);
      expect((await del(PROP, `/tasks/${t.id}`)).status).toBe(403);                  // can see it, but did not create it
      const r = await del(STAFF, `/tasks/${t.id}`);                                  // the creator may delete, even with time logged
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ deleted: true, subtasks: 1 });
      const row = (await sql(`SELECT deleted_at, deleted_by FROM tasks WHERE id = $1`, [t.id])).rows[0];
      expect(row.deleted_at).not.toBeNull();
      expect(row.deleted_by).not.toBeNull();
      expect((await sql(`SELECT count(*)::int AS n FROM tasks WHERE id IN ($1,$2)`, [t.id, sub.id])).rows[0].n).toBe(2);       // kept
      expect((await c.get(STAFF, `/tasks/${t.id}`)).status).toBe(404);
      for (const path of ['/tasks?include_subtasks=true', '/tasks/my-work', '/tasks/board']) {
        const body = (await c.get(STAFF, path)).body;
        expect(JSON.stringify(body)).not.toContain(t.id);
        expect(JSON.stringify(body)).not.toContain(sub.id);
      }
      expect((await c.get(COO, '/audit?action=task.deleted')).body.data.length).toBeGreaterThan(0);
      expect((await c.http.post(`/tasks/${t.id}/restore`).set('authorization', `Bearer ${await c.as(PROP)}`)).status).toBe(403);
      const back = await c.post(STAFF, `/tasks/${t.id}/restore`, {});
      expect(back.body).toEqual({ restored: true });
      expect((await c.get(STAFF, `/tasks/${t.id}`)).status).toBe(200);
      expect((await c.get(STAFF, `/tasks/${sub.id}`)).status).toBe(200);
      expect((await c.post(STAFF, `/tasks/${t.id}/restore`, {})).status).toBe(404);          // not in the bin any more
    });

    it('only lets the creator or someone allowed to delete tasks delete one', async () => {
      const t = (await c.post(PM, '/tasks', { title: 'Peter\'s task', assignee_id: (await c.get(PM, '/directory')).body.users.find((u: any) => u.email === STAFF).id })).body;
      expect((await del(STAFF, `/tasks/${t.id}`)).status).toBe(403);          // assignee but not creator, no tasks.delete
      expect((await del(PM, `/tasks/${t.id}`)).status).toBe(200);
    });

    it('leaves a task that was deleted out of project counts and the gantt', async () => {
      const proj = (await c.post(PM, '/projects', { name: 'Counts', start_date: isoDay(0), due_date: isoDay(-10) })).body;
      const a = (await c.post(PM, '/tasks', { title: 'Keep', project_id: proj.id, start_date: isoDay(0), due_at: new Date(Date.now() + 3 * 864e5).toISOString() })).body;
      const b = (await c.post(PM, '/tasks', { title: 'Drop', project_id: proj.id })).body;
      expect((await c.get(PM, `/projects/${proj.id}`)).body.progress.total).toBe(2);
      await del(PM, `/tasks/${b.id}`);
      expect((await c.get(PM, `/projects/${proj.id}`)).body.progress.total).toBe(1);
      expect((await c.get(PM, `/projects/${proj.id}/gantt`)).body.tasks.map((x: any) => x.id)).toEqual([a.id]);
      expect((await c.get(PM, `/projects`)).body.data.find((p: any) => p.id === proj.id).tasks).toBe(1);
    });
  });
});
