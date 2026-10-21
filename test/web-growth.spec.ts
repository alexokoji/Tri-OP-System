import { deflateRawSync } from 'node:zlib';
import { dndActive } from '../src/modules/chat/text';
import { openSlackExport, slackText } from '../src/modules/chat/slack';
import { readZip } from '../src/modules/chat/zip';
import { readCsv, toDate, toQuarter } from '../src/modules/learning/lnd-import';
import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', COO = 'coo@triconna.demo', MD = 'md@triconna.demo', OPS = 'opsdirector@triconna.demo', AUD = 'auditor@triconna.demo', ADMIN = 'admin@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', MGR = 'sales.manager@triconna.demo', HOD = 'hod.sales@triconna.demo', STAFF = 'staff@triconna.demo', CX = 'cx@triconna.demo', FIN = 'finance1@triconna.demo', TARP = 'tarp.admin@triconna.demo';
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** A zip with every entry stored or deflated, written by hand so the test needs nothing extra. */
function zip(files: Record<string, string>, deflate = false): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflate ? deflateRawSync(raw) : raw, nm = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, data); central.push(ch, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

describe('Growth: pure helpers', () => {
  it('reads CSV columns whatever they are called, and dates and quarters as written in Nigeria', () => {
    const r = readCsv('Staff Email,Assessment,Marks,Max,Date sat\nsales1@triconna.demo,CAVE Q3,68,100,26/09/2025\n', 'results');
    expect(r.rows[0]).toMatchObject({ email: 'sales1@triconna.demo', exam: 'CAVE Q3', score: '68', max_score: '100', date: '26/09/2025', row: 2 });
    expect(toDate('26/09/2025')).toBe('2025-09-26'); expect(toDate('31/02/2025')).toBeNull(); expect(toDate('2025-9-6')).toBe('2025-09-06');
    expect(toQuarter('Q3 2025')).toBe('2025-Q3'); expect(toQuarter('', '2025-11-02')).toBe('2025-Q4'); expect(toQuarter('third')).toBeNull();
    expect(() => readCsv('Name\nA\n', 'results')).toThrow(/Exam/);
    expect(() => readCsv('Exam,Score\nCAVE,50\n', 'results')).toThrow(/who each row is for/);
  });

  it('works out when do-not-disturb is in force, including a quiet window that crosses midnight', () => {
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 0, 5, h, m));      // company time is UTC+1
    expect(dndActive(null)).toBe(false);
    expect(dndActive({ enabled: true, until: null, quiet_from: null, quiet_to: null })).toBe(true);
    expect(dndActive({ enabled: true, until: new Date(Date.now() - 1000), quiet_from: null, quiet_to: null })).toBe(false);
    const q = { enabled: false, until: null, quiet_from: '22:00', quiet_to: '07:00' };
    expect(dndActive(q, at(22, 30), 60)).toBe(true);        // 23:30 local
    expect(dndActive(q, at(12), 60)).toBe(false);
    expect(dndActive(q, at(5), 60)).toBe(true);             // 06:00 local
    expect(dndActive(q, at(6, 30), 60)).toBe(false);        // 07:30 local
  });

  it('opens a Slack export (stored or deflated) and turns Slack markup into plain text', () => {
    const files = {
      'Export/users.json': JSON.stringify([{ id: 'U1', real_name: 'Sade Sales Executive', profile: { email: 'sales1@triconna.demo' } }]),
      'Export/channels.json': JSON.stringify([{ id: 'C1', name: 'sales-floor', topic: { value: 'Daily sales' } }]),
      'Export/sales-floor/2026-01-05.json': JSON.stringify([{ type: 'message', user: 'U1', text: 'Hi <@U1> see <https://x.test|the site> &amp; <#C1|sales-floor>', ts: '1767600000.000100' }, { type: 'message', subtype: 'channel_join', user: 'U1', text: 'joined', ts: '1767600001.000100' }]),
    };
    for (const deflate of [false, true]) {
      const ex = openSlackExport(readZip(zip(files, deflate)));
      expect(ex.channels).toHaveLength(1);
      expect(ex.channels[0]).toMatchObject({ name: 'sales-floor', messages: 1 });
      expect(ex.messagesOf(ex.channels[0])[0].text).toBe('Hi @Sade Sales Executive see the site (https://x.test) & #sales-floor');
    }
    expect(() => readZip(Buffer.from('not a zip file at all, really'))).toThrow(/not a zip/);
    expect(() => openSlackExport(readZip(zip({ 'a.txt': 'x' })))).toThrow(/Slack export/);
    expect(slackText('<!here> <mailto:a@b.c|a@b.c>', new Map())).toBe('@here a@b.c');
  });
});

describe('Growth: appraisals, digest, learning, chat and realtors', () => {
  let c: Ctx;
  const id = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  // ───────────────────────── PRF-03 ─────────────────────────
  describe('Appraisal cycles (PRF-03)', () => {
    let cycle: any; let s1Appraisal: any; let mgrAppraisal: any;
    it('is started by HR for chosen people, who are told, and refused to anyone else', async () => {
      const body = { name: 'Test cycle 2026', period_start: '2026-01-01', period_end: '2026-06-30', self_due: day(5), manager_due: day(10), calibration_due: day(15), audience: { type: 'users', ids: [await id(S1), await id(MGR), await id(S2)] } };
      for (const who of [S1, COO, STAFF, AUD]) expect((await c.post(who, '/performance/appraisal-cycles', body)).status).toBe(403);
      expect((await c.post(HR, '/performance/appraisal-cycles', { ...body, period_end: '2025-12-31' })).status).toBe(400);
      expect((await c.post(HR, '/performance/appraisal-cycles', { ...body, name: 'x' })).status).toBe(400);
      const r = await c.post(HR, '/performance/appraisal-cycles', body);
      expect(r.status).toBe(201); cycle = r.body;
      expect(cycle).toMatchObject({ participants: 3, status: 'open' });
      expect((await c.post(HR, '/performance/appraisal-cycles', body)).status).toBe(409);
      expect((await notes(S1, 'appraisal.cycle_started')).length).toBeGreaterThan(0);
      expect((await notes(STAFF, 'appraisal.cycle_started')).length).toBe(0);
    });

    it('shows each person their own appraisal, the manager their reports\', and HR, executives and the auditor everyone\'s', async () => {
      const mine = (await c.get(S1, '/performance/appraisals?cycle_id=' + cycle.id)).body.data;
      expect(mine.map((a: any) => a.person)).toEqual(['Sade Sales Executive']);
      s1Appraisal = mine[0];
      const team = (await c.get(MGR, '/performance/appraisals?cycle_id=' + cycle.id)).body.data.map((a: any) => a.person).sort();
      expect(team).toEqual(['Sade Sales Executive', 'Samuel Sales Manager', 'Segun Sales Executive']);
      mgrAppraisal = (await c.get(MGR, '/performance/appraisals?cycle_id=' + cycle.id)).body.data.find((a: any) => a.person === 'Samuel Sales Manager');
      for (const who of [HR, COO, AUD, MD]) expect((await c.get(who, '/performance/appraisals?cycle_id=' + cycle.id)).body.data).toHaveLength(3);
      expect((await c.get(STAFF, '/performance/appraisals?cycle_id=' + cycle.id)).body.data).toHaveLength(0);
      expect((await c.get(STAFF, `/performance/appraisals/${s1Appraisal.id}`)).status).toBe(404);
      expect((await c.get(S2, `/performance/appraisals/${s1Appraisal.id}`)).status).toBe(404);
      const cycles = (await c.get(S1, '/performance/appraisal-cycles')).body.data;
      expect(cycles.find((x: any) => x.id === cycle.id)).toMatchObject({ participants: 3, pending: 3 });
    });

    it('takes the self-review only from the person, once, with enough written', async () => {
      const url = `/performance/appraisals/${s1Appraisal.id}/self-review`;
      expect((await c.post(S2, url, { text: 'I am writing for someone else.' })).status).toBe(404);
      expect((await c.post(MGR, url, { text: 'I am the manager, not the person.' })).status).toBe(404);
      expect((await c.post(S1, url, { text: 'too short' })).status).toBe(400);
      expect((await c.post(S1, url, { text: 'Hit my targets and improved follow-ups.', rating: 6 })).status).toBe(400);
      // the manager cannot review before the self-review is in
      expect((await c.post(MGR, `/performance/appraisals/${s1Appraisal.id}/manager-review`, { text: 'Doing well this period.', rating: 4 })).status).toBe(409);
      const ok = await c.post(S1, url, { text: 'Hit my targets and improved follow-ups.', rating: 4 });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ status: 'self_submitted', can_self_review: false });
      expect((await c.post(S1, url, { text: 'Trying to change my mind later.' })).status).toBe(409);
      expect((await notes(MGR, 'appraisal.review_due')).length).toBeGreaterThan(0);
    });

    it('lets only the line manager review, never the person themself, and hides the review from the person until calibration', async () => {
      const url = `/performance/appraisals/${s1Appraisal.id}/manager-review`;
      for (const who of [S1, S2, STAFF, COO]) expect([403, 404]).toContain((await c.post(who, url, { text: 'Not my place to review.', rating: 3 })).status);
      expect((await c.post(MGR, url, { text: 'Fine', rating: 4 })).status).toBe(400);
      expect((await c.post(MGR, url, { text: 'Doing well this period.', rating: 0 })).status).toBe(400);
      const ok = await c.post(MGR, url, { text: 'Reliable, strong follow-up, plan the week better.', rating: 4 });
      expect(ok.status).toBe(201); expect(ok.body.status).toBe('manager_done');
      const seen = (await c.get(S1, `/performance/appraisals/${s1Appraisal.id}`)).body;
      expect(seen).toMatchObject({ status: 'manager_done', manager_rating: null, manager_review: null, final_rating: null });
      expect(seen.self_review).toContain('Hit my targets');
      expect((await c.get(HR, `/performance/appraisals/${s1Appraisal.id}`)).body).toMatchObject({ manager_rating: 4, can_calibrate: true });
      expect((await c.post(MGR, url, { text: 'Reviewing it again please.', rating: 5 })).status).toBe(409);
      expect((await notes(HR, 'appraisal.calibration_due')).length).toBeGreaterThan(0);
    });

    it('calibrates the final rating (HR or an executive), explains any change, and never for the person themself', async () => {
      const url = `/performance/appraisals/${s1Appraisal.id}/calibrate`;
      for (const who of [S1, MGR, STAFF, AUD]) expect((await c.post(who, url, { final_rating: 4 })).status).toBe(403);
      expect((await c.post(HR, url, { final_rating: 5 })).status).toBe(400);               // changed without a reason
      expect((await c.post(HR, url, { final_rating: 7 })).status).toBe(400);
      const ok = await c.post(HR, url, { final_rating: 5, note: 'Exceeded the team target after calibration.' });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ status: 'calibrated', final_rating: 5, can_calibrate: false });
      expect((await c.post(HR, url, { final_rating: 4, note: 'Changing a final rating again' })).status).toBe(409);
      const seen = (await c.get(S1, `/performance/appraisals/${s1Appraisal.id}`)).body;
      expect(seen).toMatchObject({ manager_rating: 4, final_rating: 5, status_label: 'Calibrated' });
      expect((await notes(S1, 'appraisal.complete')).length).toBe(1);
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'appraisal.calibrated'`))[0].n).toBeGreaterThan(0);
    });

    it('does not let a calibrated appraisal be changed in the database either', async () => {
      await expect(raw(`UPDATE appraisals SET final_rating = 1 WHERE id = $1`, [s1Appraisal.id])).rejects.toThrow(/final/);
    });

    it('stops a manager reviewing, or an executive calibrating, their own appraisal', async () => {
      // Samuel (manager) has Hauwa as manager; Samuel cannot review himself, and Hauwa reviews Samuel
      const self = await c.post(MGR, `/performance/appraisals/${mgrAppraisal.id}/self-review`, { text: 'A good half-year, with the team targets met.', rating: 4 });
      expect(self.status).toBe(201);
      expect((await c.post(MGR, `/performance/appraisals/${mgrAppraisal.id}/manager-review`, { text: 'Reviewing myself is not allowed.', rating: 5 })).status).toBe(403);
      expect((await c.post(HOD, `/performance/appraisals/${mgrAppraisal.id}/manager-review`, { text: 'Leads the team well, delegate more.', rating: 4 })).status).toBe(201);
      expect((await c.post(MGR, `/performance/appraisals/${mgrAppraisal.id}/calibrate`, { final_rating: 4 })).status).toBe(403);
    });

    it('adds late joiners, closes the cycle and then refuses further work in it', async () => {
      expect((await c.post(S1, `/performance/appraisal-cycles/${cycle.id}/participants`, { user_ids: [await id(STAFF)] })).status).toBe(403);
      expect((await c.post(HR, `/performance/appraisal-cycles/${cycle.id}/participants`, { user_ids: [await id(STAFF)] })).body.added).toBe(1);
      expect((await c.post(HR, `/performance/appraisal-cycles/${cycle.id}/participants`, { user_ids: [await id(STAFF)] })).body.added).toBe(0);
      expect((await c.post(COO, `/performance/appraisal-cycles/${cycle.id}/close`)).status).toBe(403);
      const closed = await c.post(HR, `/performance/appraisal-cycles/${cycle.id}/close`);
      expect(closed.status).toBe(201); expect(closed.body.not_completed).toBe(3);
      expect((await c.post(HR, `/performance/appraisal-cycles/${cycle.id}/close`)).status).toBe(409);
      const s2 = (await c.get(S2, '/performance/appraisals?cycle_id=' + cycle.id)).body.data[0];
      expect((await c.post(S2, `/performance/appraisals/${s2.id}/self-review`, { text: 'Trying after the cycle has closed.' })).status).toBe(409);
    });

    it('keeps the history on the person\'s profile: HR reads every cycle of an employee, and the demo data is there', async () => {
      const hist = (await c.get(HR, `/performance/appraisals?user_id=${await id(S1)}`)).body.data;
      expect(hist.map((a: any) => a.cycle)).toEqual(expect.arrayContaining(['Test cycle 2026', expect.stringMatching(/^H[12] \d{4}$/)]));
      expect(hist.some((a: any) => a.final_rating !== null)).toBe(true);
      expect((await c.get(COO, '/performance/appraisal-cycles')).body.data.length).toBeGreaterThanOrEqual(3);
    });
  });

  // ───────────────────────── RPT-04 and figure rows ─────────────────────────
  describe('Executive weekly digest (RPT-04) and extra figure rows', () => {
    let mine: any;
    it('stores extra figure rows with a report, checks them, and carries them to submission', async () => {
      mine = (await c.get(HOD, '/reports/mine')).body.data.find((r: any) => r.template_key === 'weekly_department' && ['due', 'draft'].includes(r.status));
      expect(mine).toBeTruthy();
      const bad = await c.put(HOD, `/reports/submissions/${mine.id}`, { content: { figures: { _extra: [{ label: '', value: 3 }] } } });
      expect(bad.status).toBe(422);
      expect((await c.put(HOD, `/reports/submissions/${mine.id}`, { content: { figures: { _extra: [{ label: 'Site visits made', value: -2 }] } } })).status).toBe(422);
      expect((await c.put(HOD, `/reports/submissions/${mine.id}`, { content: { figures: { nonsense: { value: 1 } } } })).status).toBe(422);
      const ok = await c.put(HOD, `/reports/submissions/${mine.id}`, { content: { achievements: 'Closed the open issues with the site team.', next_week: 'Phase two.', declaration: true, figures: { meetings_held: { value: 4 }, _extra: [{ label: 'Site visits made', value: 12 }, { label: 'Spend on materials', value: 250000000, unit: 'kobo', note: 'Cement' }] } } });
      expect(ok.status).toBe(200);
      expect((await c.get(HOD, `/reports/submissions/${mine.id}`)).body.content.figures._extra).toHaveLength(2);
      const sub = await c.post(HOD, `/reports/submissions/${mine.id}/submit`, {});
      expect(sub.status).toBe(201);
      expect(sub.body.content.figures._extra[0]).toMatchObject({ label: 'Site visits made', value: 12 });
    });

    it('compiles the week from the submissions for executives, and not for ordinary staff', async () => {
      const week = (await c.get(HR, `/reports/submissions/${mine.id}`)).body.period_start.toString().slice(0, 10);
      for (const who of [STAFF, S1, HOD, FIN, CX]) expect((await c.get(who, '/reports/digest')).status).toBe(403);
      const d = (await c.get(COO, `/reports/digest?week=${week}`)).body;
      expect(d.week_start).toBe(week);
      expect(d.summary.expected).toBeGreaterThan(1);
      expect(d.summary.submitted).toBeGreaterThanOrEqual(1);
      const sales = d.departments.find((x: any) => x.report_id === mine.id);
      expect(sales).toMatchObject({ submitted: true, department: 'Sales' });
      expect(sales.text.map((t: any) => t.text).join(' ')).toContain('Closed the open issues');
      expect(sales.figures.find((f: any) => f.label === 'Site visits made')).toMatchObject({ value: 12, extra: true });
      expect(sales.figures.find((f: any) => f.label === 'Spend on materials')).toMatchObject({ unit: 'kobo', value: 250000000 });
      expect(d.missing.length).toBe(d.summary.outstanding);
      for (const who of [MD, OPS, AUD, HR]) expect((await c.get(who, `/reports/digest?week=${week}`)).status).toBe(200);
    });

    it('compiles again on request (executives only), keeps a register of weeks, and works for any date in a week', async () => {
      const week = (await c.get(HR, `/reports/submissions/${mine.id}`)).body.period_start.toString().slice(0, 10);
      expect((await c.post(AUD, '/reports/digest/regenerate', { week })).status).toBe(403);
      expect((await c.post(HR, '/reports/digest/regenerate', { week })).status).toBe(403);
      const r = await c.post(COO, '/reports/digest/regenerate', { week });
      expect(r.status).toBe(201); expect(r.body.compiled_times).toBeGreaterThanOrEqual(2);
      const mid = new Date(new Date(week + 'T00:00:00Z').getTime() + 3 * 864e5).toISOString().slice(0, 10);
      expect((await c.get(COO, `/reports/digest?week=${mid}`)).body.week_start).toBe(week);
      expect((await c.get(COO, '/reports/digest/weeks')).body.data.map((w: any) => w.week_start.toString().slice(0, 10))).toContain(week);
    });

    it('emails the digest to the executives, or to chosen people, and records it', async () => {
      const week = (await c.get(HR, `/reports/submissions/${mine.id}`)).body.period_start.toString().slice(0, 10);
      expect((await c.put(HR, '/reports/digest/settings', { enabled: true })).status).toBe(403);
      const set = await c.put(COO, '/reports/digest/settings', { enabled: true, send_day: 1, send_hour: 8 });
      expect(set.body).toMatchObject({ enabled: true, send_day: 1, send_hour: 8 });
      expect(set.body.recipients.map((r: any) => r.name)).toEqual(expect.arrayContaining(['Mide Managing Director', 'Chidi Chief Operating Officer']));
      expect((await c.put(COO, '/reports/digest/settings', { send_hour: 30 })).status).toBe(400);
      expect((await c.put(COO, '/reports/digest/settings', { recipient_ids: ['11111111-1111-1111-1111-111111111111'] })).status).toBe(400);
      expect((await c.post(AUD, '/reports/digest/send', { week })).status).toBe(403);
      const sent = await c.post(COO, '/reports/digest/send', { week });
      expect(sent.status).toBe(201); expect(sent.body.emailed).toBe(2);
      const queued = await raw(`SELECT to_address, subject, body FROM outbound_messages WHERE related_type = 'weekly_digest' ORDER BY created_at DESC LIMIT 2`);
      expect(queued).toHaveLength(2);
      expect(queued[0].subject).toContain(week); expect(queued[0].body).toContain('Site visits made');
      const only = await c.put(COO, '/reports/digest/settings', { recipient_ids: [await id(OPS)] });
      expect(only.body.recipients).toHaveLength(1);
      expect((await c.post(COO, '/reports/digest/send', { week })).body.emailed).toBe(1);
      expect((await c.get(COO, `/reports/digest?week=${week}`)).body.emailed_at).toBeTruthy();
      await c.put(COO, '/reports/digest/settings', { recipient_ids: [] });
    });
  });

  // ───────────────────────── Learning ─────────────────────────
  describe('Learning (LND-02, 04, 07, 10) and super admin visibility', () => {
    let programme: any; let paper: any;
    it('lets the super admin (IT, who manages learning) open learning, without reading individual results', async () => {
      expect((await c.get(ADMIN, '/learning/programmes')).status).toBe(200);
      expect((await c.get(ADMIN, '/learning/me')).status).toBe(200);
      expect((await c.get(ADMIN, '/learning/reading-assignments')).status).toBe(200);
      expect((await c.get(ADMIN, `/learning/people/${await id(S1)}`)).status).toBe(403);       // people's individual results stay with HR, managers and executives
      expect((await c.post(AUD, '/learning/programmes', { title: 'Auditor programme', quarter: '2026-Q4' })).status).toBe(403);
      programme = (await c.post(HR, '/learning/programmes', { title: 'Paper programme', quarter: '2026-Q4', audience: { type: 'users', ids: [await id(S1), await id(S2), await id(STAFF)] } })).body;
      expect(programme.id).toBeTruthy();
      expect((await c.post(ADMIN, '/learning/programmes', { title: 'IT programme', quarter: '2026-Q4' })).status).toBe(201);
    });

    it('creates a paper exam and enters scores for a person and assessment (LND-04), counted like any marked test', async () => {
      for (const who of [S1, MGR, AUD]) expect((await c.post(who, `/learning/programmes/${programme.id}/paper-exams`, { title: 'Paper CAVE', max_score: 100 })).status).toBe(403);
      expect((await c.post(HR, `/learning/programmes/${programme.id}/paper-exams`, { title: 'Paper CAVE', max_score: 0 })).status).toBe(400);
      const r = await c.post(HR, `/learning/programmes/${programme.id}/paper-exams`, { title: 'Paper CAVE', max_score: 50, pass_mark: 60, held_on: day(-2) });
      expect(r.status).toBe(201); paper = r.body;
      expect((await c.post(HR, `/learning/programmes/${programme.id}/paper-exams`, { title: 'paper cave', max_score: 50 })).status).toBe(409);
      const scores = [{ user_id: await id(S1), score: 40 }, { user_id: await id(S2), score: 20, note: 'Left early' }];
      for (const who of [S1, STAFF, AUD]) expect((await c.put(who, `/learning/assessments/${paper.id}/paper-scores`, { scores })).status).toBe(403);
      expect((await c.put(HR, `/learning/assessments/${paper.id}/paper-scores`, { scores: [{ user_id: await id(S1), score: 51 }] })).status).toBe(400);
      expect((await c.put(HR, `/learning/assessments/${paper.id}/paper-scores`, { scores: [{ user_id: await id(HR), score: 50 }] })).status).toBe(403);   // not their own
      expect((await c.put(HR, `/learning/assessments/${paper.id}/paper-scores`, { scores: [scores[0], scores[0]] })).status).toBe(400);
      const ok = await c.put(HR, `/learning/assessments/${paper.id}/paper-scores`, { scores });
      expect(ok.body).toMatchObject({ entered: 2, corrected: 0, max_score: 50 });
      const fix = await c.put(HR, `/learning/assessments/${paper.id}/paper-scores`, { scores: [{ user_id: await id(S2), score: 35 }] });
      expect(fix.body).toMatchObject({ entered: 0, corrected: 1 });
      const list = (await c.get(HR, `/learning/assessments/${paper.id}/paper-scores`)).body;
      expect(list.data.map((x: any) => [x.person, x.percent, x.passed])).toEqual([['Sade Sales Executive', 80, true], ['Segun Sales Executive', 70, true]]);
      expect((await notes(S1, 'lnd.assessment_graded')).length).toBeGreaterThan(0);
      const att = (await c.get(HR, `/learning/attempts?user_id=${await id(S1)}`)).body.data.find((a: any) => a.assessment_id === paper.id);
      expect(att).toMatchObject({ source: 'paper', percent: 80, passed: true });
      const res = (await c.get(HR, `/learning/programmes/${programme.id}/results`)).body.data.find((r: any) => r.name === 'Sade Sales Executive');
      expect(res.assessments).toBe(80);
      expect((await c.post(S1, `/learning/assessments/${paper.id}/start`)).status).toBe(409);       // a paper exam cannot be sat online
      const online = (await c.get(S1, '/learning/assessments')).body.data.find((a: any) => a.id === paper.id);
      expect(online).toMatchObject({ kind: 'paper', open: false, attempts_left: 0 });
      expect((await del(HR, `/learning/assessments/${paper.id}/paper-scores/${await id(S2)}`)).status).toBe(200);
      expect((await del(HR, `/learning/assessments/${paper.id}/paper-scores/${await id(S2)}`)).status).toBe(404);
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('lnd.paper_scores_entered', 'lnd.paper_score_removed')`))[0].n).toBe(3);
    });

    it('refuses to change a paper score once the programme is closed (the scores are final)', async () => {
      await c.post(HR, `/learning/programmes/${programme.id}/activate`);
      await c.post(HR, `/learning/programmes/${programme.id}/close`);
      expect((await c.put(HR, `/learning/assessments/${paper.id}/paper-scores`, { scores: [{ user_id: await id(S1), score: 10 }] })).status).toBe(409);
    });

    it('assigns a book to people with a target date; they check in and finish with a summary (LND-07)', async () => {
      const body = { book: 'Rich Dad Poor Dad', author: 'Robert Kiyosaki', user_ids: [await id(S1), await id(S2)], target_date: day(20) };
      for (const who of [S1, STAFF, AUD]) expect((await c.post(who, '/learning/reading-assignments', body)).status).toBe(403);
      expect((await c.post(HR, '/learning/reading-assignments', { ...body, target_date: day(-1) })).status).toBe(400);
      const r = await c.post(HR, '/learning/reading-assignments', body);
      expect(r.body).toMatchObject({ assigned: 2, skipped: 0 });
      expect((await c.post(HR, '/learning/reading-assignments', body)).status).toBe(409);
      expect((await notes(S1, 'lnd.reading_assigned')).length).toBe(1);
      const mine = (await c.get(S1, '/learning/reading-assignments')).body.data.find((x: any) => x.book === 'Rich Dad Poor Dad');
      expect(mine).toMatchObject({ person: 'Sade Sales Executive', progress: 0, status: 'assigned', overdue: false });
      expect((await c.get(S1, '/learning/reading-assignments')).body.data.every((x: any) => x.person === 'Sade Sales Executive')).toBe(true);
      expect((await c.get(HR, '/learning/reading-assignments')).body.data.filter((x: any) => x.book === 'Rich Dad Poor Dad')).toHaveLength(2);
      const url = `/learning/reading-assignments/${mine.id}/check-in`;
      expect((await c.post(S2, url, { progress: 10 })).status).toBe(404);                  // somebody else's book
      expect((await c.post(S1, url, { progress: 50, note: 'Halfway' })).body).toMatchObject({ progress: 50, status: 'reading' });
      expect((await c.post(S1, url, { progress: 30 })).status).toBe(400);                 // cannot go back
      expect((await c.post(S1, url, { progress: 100 })).status).toBe(400);                // needs a summary
      expect((await c.post(S1, url, { progress: 100, summary: 'Too short.' })).status).toBe(400);
      const done = await c.post(S1, url, { progress: 100, summary: 'Assets put money in your pocket and liabilities take it out; build assets first.' });
      expect(done.body).toMatchObject({ status: 'completed', progress: 100 });
      expect((await c.post(S1, url, { progress: 100, summary: 'Writing the summary a second time here.' })).status).toBe(409);
      const detail = (await c.get(HR, `/learning/reading-assignments/${mine.id}`)).body;
      expect(detail.checkins.map((x: any) => x.progress)).toEqual([50, 100]);
      expect(detail.summary).toContain('Assets put money');
      expect((await c.get(STAFF, `/learning/reading-assignments/${mine.id}`)).status).toBe(404);
      expect((await notes(HR, 'lnd.reading_finished')).length).toBe(1);
      expect((await del(HR, `/learning/reading-assignments/${mine.id}`)).status).toBe(409);
      const other = (await c.get(HR, '/learning/reading-assignments')).body.data.find((x: any) => x.book === 'Rich Dad Poor Dad' && x.person === 'Segun Sales Executive');
      expect((await del(S1, `/learning/reading-assignments/${other.id}`)).status).toBe(403);
      expect((await del(HR, `/learning/reading-assignments/${other.id}`)).status).toBe(200);
    });

    it('sends session reminders by hand to people who have not declined, not twice within the hour (LND-02)', async () => {
      await c.post(HR, `/learning/programmes/${(await c.post(HR, '/learning/programmes', { title: 'Reminders', quarter: '2026-Q4' })).body.id}/activate`);
      const p = (await c.get(HR, '/learning/programmes')).body.data.find((x: any) => x.title === 'Reminders');
      const s = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Reminder session', starts_at: new Date(Date.now() + 5 * 864e5).toISOString(), ends_at: new Date(Date.now() + 5 * 864e5 + 7200e3).toISOString() })).body;
      expect(s.invited).toBeGreaterThan(3);
      await c.post(S2, `/learning/sessions/${s.id}/rsvp`, { response: 'no' });
      await c.post(S1, `/learning/sessions/${s.id}/rsvp`, { response: 'yes' });
      for (const who of [S1, MGR, AUD]) expect((await c.post(who, `/learning/sessions/${s.id}/remind`, {})).status).toBe(403);
      const r = await c.post(HR, `/learning/sessions/${s.id}/remind`, {});
      expect(r.status).toBe(201); expect(r.body.reminded).toBe(s.invited - 1);
      expect((await notes(S1, 'lnd.session_reminder')).some((n: any) => n.title.startsWith('Reminder:'))).toBe(true);
      expect((await notes(S2, 'lnd.session_reminder')).length).toBe(0);
      expect((await c.post(HR, `/learning/sessions/${s.id}/remind`, {})).status).toBe(409);
      expect((await c.post(HR, `/learning/sessions/${s.id}/remind`, { only_unanswered: true })).status).toBe(409);
    });

    const CSV = (rows: string[]) => ['Email,Exam,Quarter,Score,Max score,Date', ...rows].join('\n');
    it('checks a CSV of past CAVE results without saving it (dry run) and reports each problem by row (LND-10)', async () => {
      const csv = CSV(['sales1@triconna.demo,CAVE Q1,2025-Q1,68,100,2025-03-27', 'nobody@nowhere.test,CAVE Q1,2025-Q1,50,100,2025-03-27', 'staff@triconna.demo,CAVE Q1,2025-Q1,abc,100,2025-03-27', 'sales2@triconna.demo,CAVE Q1,Q1 2025,45,100,27/03/2025', 'cx@triconna.demo,CAVE Q1,2025-Q1,120,100,2025-03-27']);
      for (const who of [S1, MGR, AUD]) expect((await c.post(who, '/learning/import', { kind: 'results', csv })).status).toBe(403);
      const r = await c.post(HR, '/learning/import', { kind: 'results', csv, dry_run: true });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ dry_run: true, rows: 5, valid: 2, imported: 0 });
      expect(r.body.errors.map((e: any) => e.row)).toEqual([3, 4, 6]);
      expect(r.body.errors[0].message).toContain('nobody@nowhere.test');
      expect(r.body.created).toEqual({ programmes: 1, exams: 1 });
      expect((await raw(`SELECT count(*)::int AS n FROM lnd_programmes WHERE title = 'CAVE 2025 Q1'`))[0].n).toBe(0);
      expect((await c.post(HR, '/learning/import', { kind: 'results', csv: 'Email\na@b.c\n', dry_run: true })).status).toBe(400);
    });

    it('imports past results into a closed programme, protects against doing it twice, and shows them on the profile', async () => {
      const csv = CSV(['sales1@triconna.demo,CAVE Q1,2025-Q1,68,100,2025-03-27', 'sales2@triconna.demo,CAVE Q1,Q1 2025,45,100,27/03/2025']);
      const r = await c.post(HR, '/learning/import', { kind: 'results', csv, dry_run: false, filename: 'cave-2025.csv' });
      expect(r.body).toMatchObject({ dry_run: false, imported: 2, duplicates: 0, created: { programmes: 1, exams: 1 } });
      const prog = (await c.get(HR, '/learning/programmes')).body.data.find((p: any) => p.title === 'CAVE 2025 Q1');
      expect(prog.status).toBe('closed');
      const again = await c.post(HR, '/learning/import', { kind: 'results', csv, dry_run: false });
      expect(again.body).toMatchObject({ imported: 0, duplicates: 2, created: { programmes: 0, exams: 0 } });
      const res = (await c.get(HR, `/learning/programmes/${prog.id}/results`)).body.data;
      expect(res.map((x: any) => [x.name, x.assessments]).sort()).toEqual([['Sade Sales Executive', 68], ['Segun Sales Executive', 45]]);
      expect((await c.get(HR, '/learning/import/history')).body.data.find((b: any) => b.filename === 'cave-2025.csv')).toMatchObject({ kind: 'results', filename: 'cave-2025.csv', imported: 2 });
      expect((await c.get(HR, '/learning/import/template?kind=training')).body.content).toContain('Completed on');
    });

    it('imports past training records, skipping ones already recorded, and shows them on the person\'s record', async () => {
      const csv = 'Email,Training,Quarter,Completed on,Score,Hours,Provider\nsales1@triconna.demo,Negotiation skills,2024-Q4,2024-11-20,77,5,CIDA\nsales1@triconna.demo,Negotiation skills,2024-Q4,20/11/2024,77,5,CIDA\nstaff@triconna.demo,First aid,,2024-12-02,,3,Red Cross\nstaff@triconna.demo,No date,,,,,\n';
      const dry = await c.post(HR, '/learning/import', { kind: 'training', csv, dry_run: true });
      expect(dry.body).toMatchObject({ valid: 2, imported: 0 });
      expect(dry.body.errors.map((e: any) => e.row)).toEqual([3, 5]);
      const r = await c.post(HR, '/learning/import', { kind: 'training', csv, dry_run: false });
      expect(r.body.imported).toBe(2);
      expect((await c.post(HR, '/learning/import', { kind: 'training', csv, dry_run: false })).body).toMatchObject({ imported: 0, duplicates: 2 });
      const profile = (await c.get(HR, `/learning/people/${await id(S1)}`)).body;
      expect(profile.training_records.map((t: any) => t.title)).toEqual(expect.arrayContaining(['Negotiation skills', 'Customer care basics']));
      expect((await c.get(S1, `/learning/people/${await id(S1)}`)).body.training_records.length).toBeGreaterThan(0);
      expect((await c.get(S1, `/learning/people/${await id(S2)}`)).status).toBe(403);
    });
  });

  // ───────────────────────── Chat ─────────────────────────
  describe('Chat: do-not-disturb (CHAT-06), shared clients and sales (CHAT-07), Slack import (CHAT-10)', () => {
    const upload = async (who: string, buf: Buffer, name: string) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', buf, name)).body;
    let dm: any;
    it('keeps do-not-disturb per person and suppresses their chat notifications while it is on', async () => {
      dm = (await c.post(S1, '/chat/conversations', { user_ids: [await id(S2)] })).body;
      expect((await c.get(S2, '/chat/dnd')).body).toMatchObject({ enabled: false, active: false });
      const base = (await notes(S2, 'chat.message')).length, mentions = (await notes(S2, 'chat.mention')).length;
      await c.post(S1, `/chat/channels/${dm.id}/messages`, { body: 'First message, awake' });
      expect((await notes(S2, 'chat.message')).length).toBe(base + 1);
      const on = await c.put(S2, '/chat/dnd', { enabled: true });
      expect(on.body).toMatchObject({ enabled: true, active: true, until: null });
      expect((await c.get(S1, '/chat/dnd')).body.active).toBe(false);
      await c.post(S1, `/chat/channels/${dm.id}/messages`, { body: 'While you sleep @segun.mention', mentions: [await id(S2)] });
      expect((await notes(S2, 'chat.message')).length).toBe(base + 1);
      expect((await notes(S2, 'chat.mention')).length).toBe(mentions);
      const unread = (await c.get(S2, '/chat/channels')).body.data.find((x: any) => x.id === dm.id).unread;
      expect(unread).toBeGreaterThanOrEqual(2);                                                       // the messages are there, only the alerts are held back
      const pres = (await c.get(S1, `/chat/presence?user_ids=${await id(S2)}`)).body.data[0];
      expect(pres.dnd).toBe(true);
      const off = await c.put(S2, '/chat/dnd', { enabled: false });
      expect(off.body.active).toBe(false);
      await c.post(S1, `/chat/channels/${dm.id}/messages`, { body: 'Awake again' });
      expect((await notes(S2, 'chat.message')).length).toBe(base + 2);
    });

    it('lifts a timed pause by itself and supports daily quiet hours, validating what it is given', async () => {
      const t = await c.put(S2, '/chat/dnd', { enabled: true, minutes: 30 });
      expect(new Date(t.body.until).getTime()).toBeGreaterThan(Date.now() + 25 * 60000);
      await raw(`UPDATE chat_dnd SET until = now() - interval '1 minute' WHERE user_id = $1`, [await id(S2)]);
      expect((await c.get(S2, '/chat/dnd')).body.active).toBe(false);
      expect((await c.put(S2, '/chat/dnd', { enabled: true, until: new Date(Date.now() - 60000).toISOString() })).status).toBe(400);
      expect((await c.put(S2, '/chat/dnd', { enabled: false, quiet_from: '22:00' })).status).toBe(400);
      expect((await c.put(S2, '/chat/dnd', { enabled: false, quiet_from: '25:00', quiet_to: '07:00' })).status).toBe(400);
      const q = await c.put(S2, '/chat/dnd', { enabled: false, quiet_from: '00:00', quiet_to: '23:59' });
      expect(q.body).toMatchObject({ quiet_from: '00:00', quiet_to: '23:59', active: true });
      const before = (await notes(S2, 'chat.message')).length;
      await c.post(S1, `/chat/channels/${dm.id}/messages`, { body: 'In quiet hours' });
      expect((await notes(S2, 'chat.message')).length).toBe(before);
      await c.put(S2, '/chat/dnd', { enabled: false, quiet_from: null, quiet_to: null });
      expect((await c.get(S2, '/chat/dnd')).body).toMatchObject({ quiet_from: null, active: false });
    });

    it('shares a client or a sale into a conversation, honouring who may see them', async () => {
      const client = (await c.get(COO, '/clients?page_size=5')).body.data[0];
      const sale = (await c.get(MGR, '/sales')).body.data[0];
      expect(client && sale).toBeTruthy();
      const m1 = await c.post(COO, `/chat/channels/${(await c.post(COO, '/chat/conversations', { user_ids: [await id(HR)] })).body.id}/messages`, { body: 'Please look at this client', link: { entity_type: 'client', entity_id: client.id } });
      expect(m1.status).toBe(201);
      expect(m1.body.links[0]).toMatchObject({ entity_type: 'client', entity_id: client.id, label: client.name });
      const ch = (await c.post(MGR, '/chat/conversations', { user_ids: [await id(HOD)] })).body;
      const m2 = await c.post(MGR, `/chat/channels/${ch.id}/messages`, { body: 'About this sale', link: { entity_type: 'sale', entity_id: sale.id } });
      expect(m2.status).toBe(201);
      expect(m2.body.links[0]).toMatchObject({ entity_type: 'sale', entity_id: sale.id }); expect(m2.body.links[0].label).toContain(sale.sale_no);
      // no CRM access: refused. A sale outside your scope: not found
      const dm2 = (await c.post(STAFF, '/chat/conversations', { user_ids: [await id(HR)] })).body;
      expect((await c.post(STAFF, `/chat/channels/${dm2.id}/messages`, { body: 'x', link: { entity_type: 'client', entity_id: client.id } })).status).toBe(403);
      const dm3 = (await c.post(S2, '/chat/conversations', { user_ids: [await id(HR)] })).body;
      const foreign = (await raw(`SELECT s.id FROM sales s WHERE s.officer_id IS DISTINCT FROM $1 LIMIT 1`, [await id(S2)]))[0];
      expect((await c.post(S2, `/chat/channels/${dm3.id}/messages`, { body: 'x', link: { entity_type: 'sale', entity_id: foreign.id } })).status).toBe(404);
      expect((await c.post(COO, `/chat/channels/${ch.id}/messages`, { body: 'x', link: { entity_type: 'client', entity_id: '11111111-1111-1111-1111-111111111111' } })).status).toBe(404);
      const back = (await c.get(HR, `/chat/channels/${m1.body.channel_id}/messages`)).body.data.at(-1);
      expect(back.links[0].entity_type).toBe('client');
    });

    const slackExport = () => zip({
      'users.json': JSON.stringify([{ id: 'U1', real_name: 'Sade Sales Executive', profile: { email: 'sales1@triconna.demo' } }, { id: 'U2', real_name: 'Old Colleague', profile: { email: 'old@gone.test' } }]),
      'channels.json': JSON.stringify([{ id: 'C1', name: 'Sales Floor', topic: { value: 'Daily sales' }, created: 1767225600 }, { id: 'C2', name: 'random' }]),
      'Sales Floor/2026-01-05.json': JSON.stringify([
        { type: 'message', user: 'U1', text: 'Morning team <@U2>', ts: '1767600000.000100', reply_count: 1, reactions: [{ name: '+1', users: ['U1'], count: 1 }] },
        { type: 'message', user: 'U2', text: 'Morning! &amp; welcome', ts: '1767600100.000200', thread_ts: '1767600000.000100' },
        { type: 'message', subtype: 'channel_join', user: 'U2', text: 'joined', ts: '1767600200.000100' },
      ]),
      'Sales Floor/2026-01-06.json': JSON.stringify([{ type: 'message', user: 'U2', text: 'Follow-up from the old team', ts: '1767686400.000300' }]),
      'random/2026-01-05.json': JSON.stringify([{ type: 'message', user: 'U1', text: 'lunch?', ts: '1767600300.000100' }]),
    });

    it('previews a Slack export: channels with counts, and who matches whom', async () => {
      const f = await upload(HR, slackExport(), 'slack-export.zip');
      for (const who of [S1, COO, AUD]) expect((await c.post(who, '/chat/admin/slack/preview', { file: f.ref })).status).toBe(403);
      const p = await c.post(HR, '/chat/admin/slack/preview', { file: f.ref });
      expect(p.status).toBe(201);
      expect(p.body.channels.map((x: any) => [x.name, x.messages, x.target_name])).toEqual([['Sales Floor', 3, 'sales-floor'], ['random', 1, 'random']]);
      expect(p.body.people).toMatchObject({ total: 2, matched: 1, unmatched: [{ id: 'U2', name: 'Old Colleague' }] });
      expect((await c.post(HR, '/chat/admin/slack/preview', { file: 'file:11111111-1111-1111-1111-111111111111' })).status).toBe(404);
      const notZip = await upload(HR, Buffer.from('a,b\n1,2\n'), 'notes.csv');
      expect((await c.post(HR, '/chat/admin/slack/preview', { file: notZip.ref })).status).toBe(422);
    });

    it('imports the chosen channels with times, threads, authors and reactions, and cannot import them twice', async () => {
      const f = await upload(HR, slackExport(), 'slack-export.zip');
      expect((await c.post(HR, '/chat/admin/slack/import', { file: f.ref, channels: [] })).status).toBe(400);
      expect((await c.post(HR, '/chat/admin/slack/import', { file: f.ref, channels: [{ id: 'C9' }] })).status).toBe(404);
      expect((await c.post(S1, '/chat/admin/slack/import', { file: f.ref, channels: [{ id: 'C1' }] })).status).toBe(403);
      const r = await c.post(HR, '/chat/admin/slack/import', { file: f.ref, channels: [{ id: 'C1', as: 'Imported sales floor' }] });
      expect(r.status).toBe(201);
      expect(r.body.channels[0]).toMatchObject({ channel: 'imported-sales-floor', messages: 2, replies: 1, skipped: 0, unmatched_people: 1 });
      const chId = r.body.channels[0].channel_id;
      const msgs = (await c.get(HR, `/chat/channels/${chId}/messages?limit=50`)).body.data;
      expect(msgs.map((m: any) => m.body)).toEqual(['Morning team @Old Colleague', 'Follow-up from the old team']);
      expect(msgs[0]).toMatchObject({ reply_count: 1, author: { name: 'Sade Sales Executive' } });
      expect(msgs[0].reactions[0]).toMatchObject({ emoji: '👍', count: 1 });
      expect(new Date(msgs[0].created_at).toISOString()).toBe('2026-01-05T08:00:00.000Z');
      expect(msgs[1]).toMatchObject({ author: { name: 'Old Colleague' }, imported: 'slack' });
      const thread = (await c.get(HR, `/chat/channels/${chId}/messages?thread=${msgs[0].id}`)).body.data;
      expect(thread.map((m: any) => m.body)).toEqual(['Morning team @Old Colleague', 'Morning! & welcome']);
      expect((await c.patch(HR, `/chat/messages/${msgs[1].id}`, { body: 'Rewriting history' })).status).toBe(403);
      const ch = (await c.get(HR, '/chat/channels')).body.data.find((x: any) => x.id === chId);
      expect(ch.unread).toBe(0);
      // the export is not kept, and a second import adds nothing
      expect((await c.get(HR, `/files/${f.id}`)).status).toBe(404);
      const f2 = await upload(HR, slackExport(), 'slack-export.zip');
      const again = await c.post(HR, '/chat/admin/slack/import', { file: f2.ref, channels: [{ id: 'C1', as: 'Imported sales floor' }] });
      expect(again.body.channels[0]).toMatchObject({ messages: 0, replies: 0, skipped: 3 });
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'chat.slack_imported'`))[0].n).toBe(2);
    });

    it('refuses a name that belongs to a live channel, before writing anything', async () => {
      const f = await upload(HR, slackExport(), 'slack-export.zip');
      const r = await c.post(HR, '/chat/admin/slack/import', { file: f.ref, channels: [{ id: 'C1', as: 'general' }, { id: 'C2' }] });
      expect(r.status).toBe(409);
      expect((await raw(`SELECT count(*)::int AS n FROM chat_channels WHERE name = 'random'`))[0].n).toBe(0);
      expect((await c.post(HR, '/chat/admin/slack/import', { file: f.ref, channels: [{ id: 'C1', as: 'same' }, { id: 'C2', as: 'same' }] })).status).toBe(400);
    });
  });

  // ───────────────────────── Realtors ─────────────────────────
  describe('Realtors: home address from Form A', () => {
    it('stores the address given on the public Form A and on staff registration, and shows it on the record', async () => {
      const key = (await c.get(TARP, '/realtors/form-key')).body.form_key;
      const r = await c.http.post('/public/realtor-signup').set('x-form-key', key).send({ name: 'Ngozi Address', phone: '08031234501', email: 'ngozi.a@example.invalid', address: '12 Admiralty Way, Lekki, Lagos' });
      expect(r.status).toBe(201);
      const row = (await c.get(TARP, '/realtors?q=Ngozi%20Address')).body.data[0];
      expect(row.home_address).toBe('12 Admiralty Way, Lekki, Lagos');
      expect((await c.get(TARP, `/realtors/${row.id}`)).body.home_address).toBe('12 Admiralty Way, Lekki, Lagos');
      const staff = await c.post(TARP, '/realtors', { name: 'Staff Entered', phone: '08031234502', walk_in: true, address: '  4 Allen Avenue, Ikeja  ' });
      expect(staff.body.home_address).toBe('4 Allen Avenue, Ikeja');
      const upd = await c.patch(TARP, `/realtors/${row.id}`, { home_address: '15 Ozumba Mbadiwe, Victoria Island' });
      expect(upd.body.home_address).toBe('15 Ozumba Mbadiwe, Victoria Island');
      expect((await c.patch(STAFF, `/realtors/${row.id}`, { home_address: 'x' })).status).toBe(403);
      const none = await c.http.post('/public/realtor-signup').set('x-form-key', key).send({ name: 'No Address', phone: '08031234503' });
      expect(none.status).toBe(201);
      expect((await c.get(TARP, '/realtors?q=No%20Address')).body.data[0].home_address).toBeNull();
    });
  });

  // ───────────────────────── Tenancy ─────────────────────────
  describe('Tenancy', () => {
    it('puts row-level security on every new table', async () => {
      const tables = ['appraisal_cycles', 'appraisals', 'report_digests', 'lnd_reading_assignments', 'lnd_reading_checkins', 'lnd_import_batches', 'lnd_training_records', 'chat_dnd', 'chat_imports'];
      const rows = await raw(`SELECT tablename, count(*)::int AS n FROM pg_policies WHERE tablename = ANY($1::text[]) GROUP BY tablename`, [tables]);
      expect(rows.map((r: any) => r.tablename).sort()).toEqual([...tables].sort());
    });
  });
});
