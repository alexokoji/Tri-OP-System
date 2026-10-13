import { JobsService } from '../src/platform/jobs/jobs.service';
import { LearningService } from '../src/modules/learning/learning.service';
import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', COO = 'coo@triconna.demo', HOD = 'hod.sales@triconna.demo', ADMIN = 'admin@triconna.demo', AUD = 'auditor@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', FIN = 'finance1@triconna.demo', MGR = 'sales.manager@triconna.demo';
const quarter = `${new Date().getUTCFullYear()}-Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const HOUR = 3600e3, DAY = 24 * HOUR;

describe('Learning and development', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  let seq = 0, main: string;
  const tenant = async <T>(fn: () => Promise<T>) => c.db.runInTenant(await c.companyId(), undefined, fn);
  const mkProgramme = async (extra: object = {}, activate = true) => {
    const p = await c.post(HR, '/learning/programmes', { title: `Programme ${++seq}`, quarter, ...extra });
    if (activate) await c.post(HR, `/learning/programmes/${p.body.id}/activate`);
    return p.body;
  };
  const mkBank = async (n = 3, extra: object[] = []) => {
    const b = (await c.post(HR, '/learning/banks', { title: `Bank ${++seq}` })).body;
    const questions = Array.from({ length: n }, (_, i) => ({ kind: 'mcq', prompt: `Question ${i + 1}?`, options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', text: 'C' }], correct: [['a', 'b', 'c'][i % 3]], points: 2 }));
    await c.post(HR, `/learning/banks/${b.id}/questions`, { questions: [...questions, ...extra] });
    return b;
  };
  const key = async (attemptId: string) => (await raw(`SELECT questions FROM lnd_attempts WHERE id = $1`, [attemptId]))[0].questions as any[];
  const perfect = (qs: any[]) => Object.fromEntries(qs.map((q) => [q.id, q.kind === 'mcq' ? q.correct[0] : q.correct]));

  beforeAll(async () => {
    c = await boot();
    main = (await c.get(HR, '/learning/programmes')).body.data.find((p: any) => p.title === 'Client Excellence').id;
  });
  afterAll(async () => { await c.app.close(); });

  describe('Programmes (LND-01)', () => {
    it('is run by HR; everyone else can only see live programmes meant for them', async () => {
      expect((await c.post(S1, '/learning/programmes', { title: 'Sneaky programme', quarter })).status).toBe(403);
      expect((await c.post(HOD, '/learning/programmes', { title: 'Sneaky programme', quarter })).status).toBe(403);
      expect((await c.post(ADMIN, '/learning/programmes', { title: 'IT programme', quarter })).status).toBe(201);   // IT can configure but not read people's results
      const draft = await mkProgramme({ title: 'Hidden draft' }, false);
      expect((await c.get(S1, '/learning/programmes')).body.data.map((p: any) => p.title)).not.toContain('Hidden draft');
      expect((await c.get(S1, `/learning/programmes/${draft.id}`)).status).toBe(404);
      expect((await c.get(HR, '/learning/programmes')).body.data.map((p: any) => p.title)).toContain('Hidden draft');
      expect((await c.get(S1, `/learning/programmes/${main}`)).body).toMatchObject({ title: 'Client Excellence', status: 'active' });
    });

    it('checks the continuous assessment weights add up to 100', async () => {
      const bad = await c.post(HR, '/learning/programmes', { title: 'Bad weights', quarter, weights: { attendance: 10, assignments: 10, assessments: 10, reading: 10 } });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toMatch(/add up to 40/);
      const p = await mkProgramme({}, false);
      expect((await c.patch(HR, `/learning/programmes/${p.id}`, { weights: { attendance: 20, assignments: 20, assessments: 50, reading: 10 } })).body.weights.assessments).toBe(50);
      expect((await c.patch(HR, `/learning/programmes/${p.id}`, { weights: { attendance: 50, assignments: 20, assessments: 50, reading: 10 } })).status).toBe(400);
      expect((await c.post(HR, '/learning/programmes', { title: 'Bad quarter', quarter: '2026-Q5' })).status).toBe(400);
      expect((await c.post(HR, '/learning/programmes', { title: 'Empty cohort', quarter, audience: { type: 'roles', keys: [] } })).status).toBe(400);
    });

    it('invites a cohort only: the rest cannot see the programme', async () => {
      const s1 = await uid(S1);
      const p = await mkProgramme({ title: 'Sales-only skills', audience: { type: 'users', ids: [s1] } });
      expect((await c.get(S1, `/learning/programmes/${p.id}`)).status).toBe(200);
      expect((await c.get(S2, `/learning/programmes/${p.id}`)).status).toBe(404);
      expect((await c.get(S2, '/learning/programmes')).body.data.map((x: any) => x.title)).not.toContain('Sales-only skills');
      expect((await notes(S1, 'lnd.programme_open')).some((n: any) => n.title.includes('Sales-only skills'))).toBe(true);
      expect((await notes(S2, 'lnd.programme_open')).some((n: any) => n.title.includes('Sales-only skills'))).toBe(false);
    });

    it('moves draft → active → closed, once each, and locks a closed programme', async () => {
      const p = await mkProgramme({}, false);
      expect((await c.post(HR, `/learning/programmes/${p.id}/close`)).status).toBe(409);
      expect((await c.post(HR, `/learning/programmes/${p.id}/activate`)).body.status).toBe('active');
      expect((await c.post(HR, `/learning/programmes/${p.id}/activate`)).status).toBe(409);
      expect((await c.post(HR, `/learning/programmes/${p.id}/close`)).body.status).toBe('closed');
      expect((await c.patch(HR, `/learning/programmes/${p.id}`, { title: 'Renamed too late' })).status).toBe(409);
      expect((await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Too late session', starts_at: at(DAY), ends_at: at(DAY + HOUR) })).status).toBe(409);
    });
  });

  describe('Sessions and attendance (LND-02)', () => {
    it('puts upcoming sessions on each invited person\'s calendar', async () => {
      const mine = (await c.get(S1, '/learning/sessions')).body.data;
      expect(mine.map((s: any) => s.title)).toEqual(expect.arrayContaining(['Client communication workshop', 'Handling difficult conversations']));
      const up = mine.find((s: any) => s.title === 'Handling difficult conversations');
      expect(up).toMatchObject({ rsvp: 'pending', facilitator: 'External trainer (invited)', status: 'scheduled' });
      expect(up.invited).toBeGreaterThanOrEqual(15);
      expect((await c.get(S1, `/learning/sessions?from=${encodeURIComponent(at(DAY))}`)).body.data.map((s: any) => s.title)).toEqual(['Handling difficult conversations']);
      expect((await notes(S1, 'lnd.session_invite')).length).toBeGreaterThanOrEqual(2);
    });

    it('lets invitees reply, and keeps uninvited people out', async () => {
      const up = (await c.get(S1, '/learning/sessions')).body.data.find((s: any) => s.title === 'Handling difficult conversations');
      expect((await c.post(S1, `/learning/sessions/${up.id}/rsvp`, { response: 'yes' })).body.rsvp).toBe('yes');
      expect((await c.get(S1, `/learning/sessions/${up.id}`)).body.my.rsvp).toBe('yes');
      expect((await c.get(S1, `/learning/sessions/${up.id}`)).body.participants).toBeUndefined();
      const s1 = await uid(S1);
      const p = await mkProgramme({ title: 'Private cohort', audience: { type: 'users', ids: [s1] } });
      const s = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Private session', starts_at: at(3 * DAY), ends_at: at(3 * DAY + HOUR) })).body;
      expect(s.invited).toBe(1);
      expect((await c.get(S2, `/learning/sessions/${s.id}`)).status).toBe(404);
      expect((await c.post(S2, `/learning/sessions/${s.id}/rsvp`, { response: 'yes' })).status).toBe(404);
      expect((await c.post(HR, `/learning/sessions/${s.id}/invite`, { user_ids: [await uid(S2)] })).body.invited).toBe(1);
      expect((await c.get(S2, `/learning/sessions/${s.id}`)).status).toBe(200);
    });

    it('tells everyone when a session moves or is cancelled', async () => {
      const p = await mkProgramme();
      const s = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Moveable session', starts_at: at(4 * DAY), ends_at: at(4 * DAY + HOUR), location: 'Room A' })).body;
      expect((await c.patch(HR, `/learning/sessions/${s.id}`, { ends_at: at(4 * DAY - HOUR) })).status).toBe(400);
      expect((await c.patch(HR, `/learning/sessions/${s.id}`, { location: 'Room B' })).body.location).toBe('Room B');
      expect((await notes(S2, 'lnd.session_changed')).some((n: any) => n.title === 'Rescheduled: Moveable session' && n.critical)).toBe(true);
      expect((await c.patch(S1, `/learning/sessions/${s.id}`, { location: 'Room C' })).status).toBe(403);
      await c.patch(HR, `/learning/sessions/${s.id}`, { status: 'cancelled' });
      expect((await notes(S2, 'lnd.session_changed')).some((n: any) => n.title === 'Cancelled: Moveable session')).toBe(true);
      expect((await c.patch(HR, `/learning/sessions/${s.id}`, { location: 'Room D' })).status).toBe(409);
      expect((await c.post(S2, `/learning/sessions/${s.id}/rsvp`, { response: 'yes' })).status).toBe(409);
    });

    it('records attendance only for invitees, only once the session has started, and only by the facilitator or the learning team', async () => {
      const s1 = await uid(S1), s2 = await uid(S2);
      const p = await mkProgramme({ audience: { type: 'users', ids: [s1, s2] } });
      const fac = await uid(MGR);
      const future = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Future workshop', starts_at: at(DAY), ends_at: at(DAY + HOUR), facilitator_id: fac })).body;
      expect((await c.put(HR, `/learning/sessions/${future.id}/attendance`, { marks: [{ user_id: s1, status: 'present' }] })).status).toBe(409);
      const now = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Running workshop', starts_at: at(-10 * 60e3), ends_at: at(HOUR), facilitator_id: fac })).body;
      expect((await c.put(S1, `/learning/sessions/${now.id}/attendance`, { marks: [{ user_id: s1, status: 'present' }] })).status).toBe(403);
      expect((await c.put(MGR, `/learning/sessions/${now.id}/attendance`, { marks: [{ user_id: await uid(FIN), status: 'present' }] })).status).toBe(400);
      const ok = await c.put(MGR, `/learning/sessions/${now.id}/attendance`, { marks: [{ user_id: s1, status: 'present' }, { user_id: s2, status: 'late', note: 'Traffic' }] });
      expect(ok.body).toMatchObject({ marked: 2, summary: { present: 1, late: 1 } });
      const detail = (await c.get(MGR, `/learning/sessions/${now.id}`)).body;
      expect(detail).toMatchObject({ status: 'held', can_mark: true });
      expect(detail.participants.find((x: any) => x.user_id === s2)).toMatchObject({ attendance: 'late', note: 'Traffic' });
      expect((await c.put(HR, `/learning/sessions/${now.id}/attendance`, { marks: [{ user_id: s2, status: 'present' }] })).status).toBe(200);
      expect((await c.get(S1, '/learning/sessions')).body.data.find((x: any) => x.id === now.id).attendance).toBe('present');
    });
  });

  describe('Materials and the reading list (LND-03, LND-08)', () => {
    it('lists materials with what the person has finished, and keeps required reading in one list', async () => {
      const m = (await c.get(S1, `/learning/programmes/${main}/materials`)).body.data;
      expect(m.map((x: any) => x.title)).toEqual(expect.arrayContaining(['Handbook: the Triconna client journey', 'Video: active listening']));
      expect(m.find((x: any) => x.required)).toMatchObject({ completed: true });
      const list = (await c.get(S2, '/learning/reading-list')).body.data;
      expect(list.map((x: any) => x.title)).toEqual(['Handbook: the Triconna client journey']);
      expect(list[0].completed).toBe(false);
      expect((await c.get(S1, '/learning/reading-list')).body.data[0].completed).toBe(true);
    });

    it('lets a person tick things off and undo it, and only HR add or remove materials', async () => {
      const req = (await c.get(S2, `/learning/programmes/${main}/materials`)).body.data.find((x: any) => x.required);
      expect((await c.http.put(`/learning/materials/${req.id}/progress`).set('authorization', `Bearer ${await c.as(S2)}`).send({ done: true })).body.completed).toBe(true);
      expect((await c.get(S2, '/learning/reading-list')).body.data[0].completed).toBe(true);
      await c.http.put(`/learning/materials/${req.id}/progress`).set('authorization', `Bearer ${await c.as(S2)}`).send({ done: false });
      expect((await c.get(S2, '/learning/reading-list')).body.data[0].completed).toBe(false);
      expect((await c.post(S1, `/learning/programmes/${main}/materials`, { title: 'Sneaky', url: 'https://example.invalid/x' })).status).toBe(403);
      expect((await c.post(HR, `/learning/programmes/${main}/materials`, { title: 'Bad link', url: 'not a url' })).status).toBe(400);
      const added = await c.post(HR, `/learning/programmes/${main}/materials`, { title: 'Extra reading', url: 'https://example.invalid/extra', required: true });
      expect(added.status).toBe(201);
      expect((await c.http.delete(`/learning/materials/${added.body.id}`).set('authorization', `Bearer ${await c.as(HR)}`)).body.removed).toBe(true);
    });
  });

  describe('Assignments (LND-06)', () => {
    it('shows work set, what is overdue and what has been marked', async () => {
      const mine = (await c.get(S1, `/learning/assignments?programme_id=${main}`)).body.data;
      const reflection = mine.find((a: any) => a.title === 'Role-play reflection');
      expect(reflection).toMatchObject({ submission_status: 'graded', score: 85, max_score: 100, weight: 2 });
      expect(reflection.feedback).toContain('Thoughtful');
      const other = (await c.get(S2, `/learning/assignments?programme_id=${main}`)).body.data.find((a: any) => a.title === 'Role-play reflection');
      expect(other).toMatchObject({ submission_status: 'submitted', late: true, score: null });
      const open = mine.find((a: any) => a.title.startsWith('Write up a client'));
      expect(open).toMatchObject({ overdue: false, submission_id: null });
    });

    it('takes work (resubmittable until marked), flagging late work, and refuses it when late work is barred', async () => {
      const a = (await c.get(S1, `/learning/assignments?programme_id=${main}`)).body.data.find((x: any) => x.title.startsWith('Write up a client'));
      expect((await c.post(S1, `/learning/assignments/${a.id}/submit`, {})).status).toBe(400);
      const first = await c.post(S1, `/learning/assignments/${a.id}/submit`, { content: 'First draft' });
      expect(first.body).toMatchObject({ status: 'submitted', late: false });
      expect((await c.post(S1, `/learning/assignments/${a.id}/submit`, { content: 'Better draft', url: 'https://example.invalid/doc' })).body.content).toBe('Better draft');
      expect((await raw(`SELECT count(*)::int AS n FROM lnd_submissions WHERE assignment_id = $1`, [a.id]))[0].n).toBe(1);
      const strict = (await c.post(HR, `/learning/programmes/${main}/assignments`, { title: 'Strict deadline task', due_at: at(-HOUR), allow_late: false })).body;
      expect((await c.post(S1, `/learning/assignments/${strict.id}/submit`, { content: 'Too late' })).status).toBe(409);
    });

    it('is marked by the learning team within the score limit, and never by the author', async () => {
      const a = (await c.get(HR, `/learning/assignments?programme_id=${main}`)).body.data.find((x: any) => x.title.startsWith('Write up a client'));
      const detail = (await c.get(HR, `/learning/assignments/${a.id}`)).body;
      const sub = detail.submissions.find((s: any) => s.person.startsWith('Sade'));
      expect(detail.not_submitted.length).toBeGreaterThan(5);
      expect((await c.get(S1, `/learning/assignments/${a.id}`)).body.submissions).toBeUndefined();
      expect((await c.put(S1, `/learning/submissions/${sub.id}/grade`, { score: 100 })).status).toBe(403);
      expect((await c.put(HR, `/learning/submissions/${sub.id}/grade`, { score: 101 })).status).toBe(400);
      expect((await c.put(HR, `/learning/submissions/${sub.id}/grade`, { score: 72.5, feedback: 'Good detail.' })).body).toMatchObject({ status: 'graded', score: 72.5 });
      expect((await notes(S1, 'lnd.assignment_graded')).length).toBeGreaterThanOrEqual(2);
      expect((await c.post(S1, `/learning/assignments/${a.id}/submit`, { content: 'Change after marking' })).status).toBe(409);
    });
  });

  describe('Question banks (LND-04)', () => {
    it('is the learning team\'s, and refuses badly formed questions', async () => {
      expect((await c.post(S1, '/learning/banks', { title: 'Sneaky bank' })).status).toBe(403);
      const b = (await c.post(HR, '/learning/banks', { title: `Validation bank ${++seq}` })).body;
      const add = (q: object) => c.post(HR, `/learning/banks/${b.id}/questions`, { questions: [q] });
      const opts = [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }];
      expect((await add({ kind: 'mcq', prompt: 'One option?', options: [{ key: 'a', text: 'A' }], correct: ['a'] })).status).toBe(422);
      expect((await add({ kind: 'mcq', prompt: 'No answer?', options: opts })).status).toBe(422);
      expect((await add({ kind: 'mcq', prompt: 'Bad answer?', options: opts, correct: ['z'] })).status).toBe(422);
      expect((await add({ kind: 'mcq', prompt: 'Two answers?', options: opts, correct: ['a', 'b'] })).status).toBe(422);
      expect((await add({ kind: 'multi', prompt: 'One answer?', options: opts, correct: ['a'] })).status).toBe(422);
      expect((await add({ kind: 'mcq', prompt: 'Duplicate keys?', options: [{ key: 'a', text: 'A' }, { key: 'a', text: 'B' }], correct: ['a'] })).status).toBe(422);
      expect((await add({ kind: 'short', prompt: 'Short with key', options: opts, correct: ['a'] })).status).toBe(422);
      expect((await add({ kind: 'short', prompt: 'Explain it in your own words.', points: 4 })).status).toBe(201);
      expect((await c.get(HR, `/learning/banks/${b.id}`)).body.questions).toHaveLength(1);
      expect((await c.get(S1, `/learning/banks/${b.id}`)).status).toBe(403);
    });
  });

  describe('Assessments (LND-04, LND-05)', () => {
    let asm: string;
    beforeAll(async () => {
      const bank = await mkBank(6);
      const p = await mkProgramme({ title: 'Assessment tests' });
      const a = await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Randomised quiz', question_count: 3, duration_minutes: 10, max_attempts: 2, closes_at: at(5 * DAY) });
      asm = a.body.id;
      await c.post(HR, `/learning/assessments/${asm}/publish`);
    });

    it('needs enough questions in the bank, and cannot be taken until published', async () => {
      const bank = await mkBank(2);
      const p = await mkProgramme();
      expect((await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Too big', question_count: 5, duration_minutes: 10 })).status).toBe(422);
      const draft = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Draft only', question_count: 2, duration_minutes: 10 })).body;
      expect((await c.post(S1, `/learning/assessments/${draft.id}/start`)).status).toBe(404);
      expect((await c.get(S1, `/learning/assessments?programme_id=${p.id}`)).body.data).toHaveLength(0);
      expect((await c.post(S1, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Sneaky', question_count: 1, duration_minutes: 5 })).status).toBe(403);
    });

    it('hands out a random draw without the answer key, on a clock the server keeps', async () => {
      const start = await c.post(S2, `/learning/assessments/${asm}/start`);
      expect(start.status).toBe(201);
      expect(start.body.questions).toHaveLength(3);
      expect(JSON.stringify(start.body)).not.toContain('"correct"');
      expect(start.body.seconds_remaining).toBeGreaterThan(590);
      expect(start.body.seconds_remaining).toBeLessThanOrEqual(600);
      const again = await c.post(S2, `/learning/assessments/${asm}/start`);
      expect(again.body.id).toBe(start.body.id);                        // resumes; no new attempt is burnt
      expect(again.body.questions.map((q: any) => q.id)).toEqual(start.body.questions.map((q: any) => q.id));
      const other = await c.post(S1, `/learning/assessments/${asm}/start`);
      expect(other.body.questions.map((q: any) => q.id).join()).not.toBe('');
      expect((await c.get(S2, `/learning/attempts/${other.body.id}`)).status).toBe(404);          // another person's attempt
    });

    it('saves answers as the person goes and refuses ones for questions that were not drawn', async () => {
      const att = (await c.post(S2, `/learning/assessments/${asm}/start`)).body;
      const q = att.questions[0];
      expect((await c.put(S2, `/learning/attempts/${att.id}/answers`, { answers: { [q.id]: 'a' } })).body.saved).toBe(1);
      expect((await c.get(S2, `/learning/attempts/${att.id}`)).body.answers[q.id]).toBe('a');
      expect((await c.put(S2, `/learning/attempts/${att.id}/answers`, { answers: { '00000000-0000-0000-0000-000000000000': 'a' } })).status).toBe(400);
      expect((await c.put(S1, `/learning/attempts/${att.id}/answers`, { answers: { [q.id]: 'b' } })).status).toBe(404);
    });

    it('marks single- and multiple-choice questions automatically and shows the review', async () => {
      const bank = await mkBank(3, [{ kind: 'multi', prompt: 'Pick both right ones', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', text: 'C' }], correct: ['a', 'c'], points: 4, explanation: 'A and C' }]);
      const p = await mkProgramme();
      const a = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Auto-marked', question_count: 4, duration_minutes: 10, max_attempts: 2, pass_mark: 70 })).body;
      await c.post(HR, `/learning/assessments/${a.id}/publish`);
      const first = (await c.post(S1, `/learning/assessments/${a.id}/start`)).body;
      const qs = await key(first.id);
      const wrong = Object.fromEntries(qs.map((q) => [q.id, q.kind === 'mcq' ? q.options.find((o: any) => !q.correct.includes(o.key)).key : ['a']]));
      const bad = await c.post(S1, `/learning/attempts/${first.id}/submit`, { answers: wrong });
      expect(bad.body).toMatchObject({ status: 'graded', score: 0, max_score: 10, passed: false, percent: 0 });
      expect(bad.body.review.find((r: any) => r.kind === 'multi')).toMatchObject({ correct: ['a', 'c'], awarded: 0, explanation: 'A and C' });
      const second = (await c.post(S1, `/learning/assessments/${a.id}/start`)).body;
      expect(second.attempt_no).toBe(2);
      const good = await c.post(S1, `/learning/attempts/${second.id}/submit`, { answers: perfect(await key(second.id)) });
      expect(good.body).toMatchObject({ status: 'graded', score: 10, percent: 100, passed: true });
      expect((await c.post(S1, `/learning/assessments/${a.id}/start`)).status).toBe(409);       // both attempts used
      expect((await c.post(S1, `/learning/attempts/${second.id}/submit`, {})).status).toBe(409);
      const listed = (await c.get(S1, `/learning/assessments?programme_id=${p.id}`)).body.data[0];
      expect(listed).toMatchObject({ attempts_used: 2, attempts_left: 0 });
      expect(listed.my_attempts.map((x: any) => x.percent)).toEqual([0, 100]);
      expect((await notes(S1, 'lnd.assessment_graded')).some((n: any) => n.title.includes('Auto-marked: passed'))).toBe(true);
    });

    it('follows the server\'s clock: late saves are refused and a late submit keeps only what was saved in time', async () => {
      const bank = await mkBank(3);
      const p = await mkProgramme();
      const a = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Timed', question_count: 3, duration_minutes: 5 })).body;
      await c.post(HR, `/learning/assessments/${a.id}/publish`);
      const att = (await c.post(S1, `/learning/assessments/${a.id}/start`)).body;
      const qs = await key(att.id);
      await c.put(S1, `/learning/attempts/${att.id}/answers`, { answers: { [qs[0].id]: qs[0].correct[0] } });
      await raw(`UPDATE lnd_attempts SET deadline_at = now() - interval '2 minutes' WHERE id = $1`, [att.id]);
      expect((await c.put(S1, `/learning/attempts/${att.id}/answers`, { answers: { [qs[1].id]: qs[1].correct[0] } })).status).toBe(409);
      const done = await c.post(S1, `/learning/attempts/${att.id}/submit`, { answers: perfect(qs) });
      expect(done.body).toMatchObject({ status: 'graded', timed_out: true, score: 2, max_score: 6 });
    });

    it('closes the clock on abandoned attempts and finishes them from what was saved', async () => {
      const bank = await mkBank(3);
      const p = await mkProgramme();
      const a = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'Abandoned', question_count: 3, duration_minutes: 5 })).body;
      await c.post(HR, `/learning/assessments/${a.id}/publish`);
      const att = (await c.post(S2, `/learning/assessments/${a.id}/start`)).body;
      await raw(`UPDATE lnd_attempts SET deadline_at = now() - interval '5 minutes' WHERE id = $1`, [att.id]);
      const out = await tenant(() => c.app.get(LearningService).runJobs());
      expect(out.assessments.expired).toBeGreaterThanOrEqual(1);
      expect((await raw(`SELECT status, timed_out, score FROM lnd_attempts WHERE id = $1`, [att.id]))[0]).toMatchObject({ status: 'graded', timed_out: true });
    });

    it('respects the opening and closing window', async () => {
      const bank = await mkBank(3);
      const p = await mkProgramme();
      const mk = async (opens_at?: string, closes_at?: string) => { const a = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: `Window ${++seq}`, question_count: 3, duration_minutes: 5, opens_at, closes_at })).body; await c.post(HR, `/learning/assessments/${a.id}/publish`); return a.id; };
      expect((await c.post(S1, `/learning/assessments/${await mk(at(DAY))}/start`)).status).toBe(409);
      const closing = await mk(undefined, at(30 * 60e3));
      const att = (await c.post(S1, `/learning/assessments/${closing}/start`)).body;
      expect(att.seconds_remaining).toBeLessThanOrEqual(30 * 60);                 // the clock cannot run past closing time
      await raw(`UPDATE lnd_assessments SET closes_at = now() - interval '1 hour' WHERE id = $1`, [closing]);
      await raw(`UPDATE lnd_attempts SET status = 'graded', submitted_at = now(), score = 0 WHERE id = $1`, [att.id]);
      expect((await c.post(S2, `/learning/assessments/${closing}/start`)).status).toBe(409);
    });

    it('hides results as the assessment says', async () => {
      const bank = await mkBank(3);
      const p = await mkProgramme();
      const mk = async (show: string) => { const a = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: `Show ${show}`, question_count: 3, duration_minutes: 5, show_results: show })).body; await c.post(HR, `/learning/assessments/${a.id}/publish`); return a.id; };
      const later = await mk('after_close'), never = await mk('never');
      const t1 = (await c.post(S1, `/learning/assessments/${later}/start`)).body;
      const r1 = await c.post(S1, `/learning/attempts/${t1.id}/submit`, { answers: perfect(await key(t1.id)) });
      expect(r1.body.score).toBeUndefined();
      expect(r1.body.message).toMatch(/closes/);
      const t2 = (await c.post(S1, `/learning/assessments/${never}/start`)).body;
      const r2 = await c.post(S1, `/learning/attempts/${t2.id}/submit`, { answers: perfect(await key(t2.id)) });
      expect(r2.body.score).toBeUndefined();
      expect((await c.get(HR, `/learning/attempts/${t2.id}`)).body.score).toBe(6);           // markers always see it
      await c.post(HR, `/learning/assessments/${later}/close`);
      expect((await c.get(S1, `/learning/attempts/${t1.id}`)).body).toMatchObject({ score: 6, passed: true });
    });

    it('sends short answers to a marker and finishes the attempt when all are marked (LND-05)', async () => {
      const queue = (await c.get(HR, '/learning/grading-queue')).body.data;
      const waiting = queue.find((q: any) => q.person.startsWith('Segun'));
      expect(waiting.to_mark[0]).toMatchObject({ points: 5 });
      expect(waiting.to_mark[0].answer).toBeTruthy();
      expect(queue.find((q: any) => q.person.startsWith('Sade'))).toBeUndefined();          // already marked in the seed
      const seed = (await raw(`SELECT t.status, t.score, t.passed FROM lnd_attempts t JOIN users u ON u.id = t.user_id WHERE u.email = $1 AND t.assessment_id = (SELECT id FROM lnd_assessments WHERE title = 'Client service check')`, [S1]))[0];
      expect(seed.status).toBe('graded');
      expect((await c.get(S1, '/learning/grading-queue')).status).toBe(403);
      const qid = waiting.to_mark[0].question_id;
      expect((await c.put(HR, `/learning/attempts/${waiting.id}/grade`, { marks: { [qid]: 6 } })).status).toBe(400);
      expect((await c.put(HR, `/learning/attempts/${waiting.id}/grade`, { marks: { nope: 1 } })).status).toBe(400);
      const done = await c.put(HR, `/learning/attempts/${waiting.id}/grade`, { marks: { [qid]: 3 } });
      expect(done.body).toMatchObject({ status: 'graded', still_to_mark: [] });
      expect((await c.put(HR, `/learning/attempts/${waiting.id}/grade`, { marks: { [qid]: 4 } })).status).toBe(409);
      expect((await notes(S2, 'lnd.assessment_graded')).length).toBeGreaterThan(0);
    });

    it('stops people marking their own assessment', async () => {
      const bank = await mkBank(0, [{ kind: 'short', prompt: 'Tell us what you think.', points: 5 }]);
      const p = await mkProgramme();
      const a = (await c.post(HR, `/learning/programmes/${p.id}/assessments`, { bank_id: bank.id, title: 'HR own essay', question_count: 1, duration_minutes: 10 })).body;
      await c.post(HR, `/learning/assessments/${a.id}/publish`);
      const att = (await c.post(HR, `/learning/assessments/${a.id}/start`)).body;
      const qid = att.questions[0].id;
      expect((await c.post(HR, `/learning/attempts/${att.id}/submit`, { answers: { [qid]: 'A thoughtful answer' } })).body.status).toBe('submitted');
      expect((await c.put(HR, `/learning/attempts/${att.id}/grade`, { marks: { [qid]: 5 } })).status).toBe(403);
    });
  });

  describe('Continuous assessment and the training record (LND-07, LND-10)', () => {
    it('combines attendance, assignments, assessments and reading by the programme\'s weights', async () => {
      const r = (await c.get(HR, `/learning/programmes/${main}/results`)).body;
      expect(r.programme.weights).toEqual({ attendance: 10, assignments: 30, assessments: 50, reading: 10 });
      const s1 = r.data.find((x: any) => x.name.startsWith('Sade'));
      // reflection 85 (weight 2), client write-up 72.5 (weight 1), strict-deadline task missed = 0 (weight 1)
      expect(s1).toMatchObject({ attendance: 100, assignments: 60.6, reading: 100 });
      expect(s1.assessments).toBeGreaterThan(0);
      const expected = (10 * 100 + 30 * s1.assignments + 50 * s1.assessments + 10 * 100) / 100;
      expect(Math.abs(s1.score - expected)).toBeLessThan(0.15);
      const s2 = r.data.find((x: any) => x.name.startsWith('Segun'));
      expect(s2).toMatchObject({ attendance: 50, reading: 0 });
      expect(r.summary.people).toBeGreaterThanOrEqual(15);
      expect(r.data[0].score).toBeGreaterThanOrEqual(r.data[r.data.length - 1].score ?? -1);
    });

    it('counts work not handed in by its deadline as zero, but not work that is not yet due', async () => {
      const staff = (await c.get(HR, `/learning/programmes/${main}/results`)).body.data.find((x: any) => x.name.startsWith('Sola'));
      expect(staff.assignments).toBe(0);                      // the overdue reflection was never handed in; the other is not due yet
      expect(staff.attendance).toBe(0);                       // absent from the one held session
    });

    it('leaves a component out when it has nothing to measure and re-weights the rest', async () => {
      const s1 = await uid(S1);
      const p = await mkProgramme({ title: 'Reading only', audience: { type: 'users', ids: [s1] } });
      const r0 = (await c.get(HR, `/learning/programmes/${p.id}/results`)).body.data[0];
      expect(r0).toMatchObject({ attendance: null, assignments: null, assessments: null, reading: null, score: null });
      const m = (await c.post(HR, `/learning/programmes/${p.id}/materials`, { title: 'Must read', url: 'https://example.invalid/r', required: true })).body;
      await c.http.put(`/learning/materials/${m.id}/progress`).set('authorization', `Bearer ${await c.as(S1)}`).send({ done: true });
      expect((await c.get(HR, `/learning/programmes/${p.id}/results`)).body.data[0]).toMatchObject({ reading: 100, score: 100, passed: true });
    });

    it('shows results only within a viewer\'s scope', async () => {
      expect((await c.get(S1, `/learning/programmes/${main}/results`)).status).toBe(403);
      expect((await c.get(ADMIN, `/learning/programmes/${main}/results`)).status).toBe(403);
      const hod = (await c.get(HOD, `/learning/programmes/${main}/results`)).body.data;
      const all = (await c.get(COO, `/learning/programmes/${main}/results`)).body.data;
      expect(hod.length).toBeLessThan(all.length);
      expect(hod.map((x: any) => x.department)).toEqual(expect.arrayContaining(['Sales']));
      expect(new Set(hod.map((x: any) => x.department))).toEqual(new Set(['Sales']));
    });

    it('gives each person a training record, visible to them and their managers only', async () => {
      const s1 = await uid(S1);
      const own = (await c.get(S1, `/learning/people/${s1}`)).body;
      expect(own.programmes.find((p: any) => p.title === 'Client Excellence')).toMatchObject({ attendance: 100 });
      expect(own.sessions_attended.map((s: any) => s.title)).toContain('Client communication workshop');
      expect((await c.get(HOD, `/learning/people/${s1}`)).status).toBe(200);
      expect((await c.get(HR, `/learning/people/${s1}`)).status).toBe(200);
      expect((await c.get(S2, `/learning/people/${s1}`)).status).toBe(403);
      expect((await c.get(FIN, `/learning/people/${s1}`)).status).toBe(403);
      expect((await c.get(AUD, `/learning/people/${s1}`)).status).toBe(403);
    });

    it('averages a person\'s programmes for the quarter', async () => {
      const q = (await c.get(COO, `/learning/results?quarter=${quarter}`)).body;
      const s1 = q.data.find((x: any) => x.name.startsWith('Sade'));
      expect(s1.programmes.length).toBeGreaterThanOrEqual(1);
      expect(typeof s1.score).toBe('number');
    });

    it('summarises what is on a person\'s plate', async () => {
      const me = (await c.get(S2, '/learning/me')).body;
      expect(me.programmes.find((p: any) => p.title === 'Client Excellence')).toBeTruthy();
      expect(me.upcoming_sessions.map((s: any) => s.title)).toContain('Handling difficult conversations');
      expect(me.assignments_due.map((a: any) => a.title)).toContain('Write up a client complaint you resolved');
      expect(me.reading.map((r: any) => r.title)).toContain('Handbook: the Triconna client journey');
      expect(me.assessments_open.map((a: any) => a.title)).toContain('Client service check');           // one of two attempts used, one left
    });
  });

  describe('Certificates (LND-09)', () => {
    it('are issued once, after the programme closes, to those who reached the pass mark', async () => {
      const s1 = await uid(S1), s2 = await uid(S2);
      const p = await mkProgramme({ title: 'Certified course', audience: { type: 'users', ids: [s1, s2] }, weights: { attendance: 100, assignments: 0, assessments: 0, reading: 0 }, pass_mark: 60 });
      const s = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Certified session', starts_at: at(-30 * 60e3), ends_at: at(HOUR) })).body;
      await c.put(HR, `/learning/sessions/${s.id}/attendance`, { marks: [{ user_id: s1, status: 'present' }, { user_id: s2, status: 'absent' }] });
      expect((await c.post(HR, `/learning/programmes/${p.id}/certificates`)).status).toBe(409);
      await c.post(HR, `/learning/programmes/${p.id}/close`);
      expect((await c.post(S1, `/learning/programmes/${p.id}/certificates`)).status).toBe(403);
      expect((await c.post(HR, `/learning/programmes/${p.id}/certificates`)).body).toEqual({ issued: 1, cohort: 2 });
      expect((await c.post(HR, `/learning/programmes/${p.id}/certificates`)).body.issued).toBe(0);
      const mine = (await c.get(S1, '/learning/certificates')).body.data;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ programme: 'Certified course', number: expect.stringMatching(/^CERT-20\d\d-\d{5}$/) });
      expect(Number(mine[0].score)).toBe(100);
      expect((await c.get(S2, '/learning/certificates')).body.data).toHaveLength(0);
      expect((await notes(S1, 'lnd.certificate')).length).toBe(1);
    });
  });

  describe('Feeds the scorecards (LND-10)', () => {
    it('turns attendance and marks into KPIs on the performance scorecard', async () => {
      const s1 = await uid(S1);
      const p = await mkProgramme({ title: 'KPI feed', audience: { type: 'users', ids: [s1] } });
      const s = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'KPI session', starts_at: at(-2 * 60e3), ends_at: at(HOUR) })).body;
      await c.put(HR, `/learning/sessions/${s.id}/attendance`, { marks: [{ user_id: s1, status: 'present' }] });
      const month = new Date().toISOString().slice(0, 7);
      const card = (await c.get(S1, `/performance/scorecard?period=${month}`)).body;
      const att = card.items.find((i: any) => i.key === 'training_attendance');
      expect(att).toMatchObject({ manual: false, target: 80 });
      expect(att.actual).toBeGreaterThan(0);
      expect(card.items.find((i: any) => i.key === 'training_score').actual).toBeGreaterThan(0);
      expect(card.items.find((i: any) => i.key === 'training_completion').manual).toBe(true);
    });
  });

  describe('Reminders and the scheduler', () => {
    it('reminds invitees the day before a session and when work is due, once', async () => {
      const p = await mkProgramme({ title: 'Reminder course' });
      const s = (await c.post(HR, `/learning/programmes/${p.id}/sessions`, { title: 'Tomorrow session', starts_at: at(12 * HOUR), ends_at: at(13 * HOUR) })).body;
      const a = (await c.post(HR, `/learning/programmes/${p.id}/assignments`, { title: 'Due tomorrow work', due_at: at(10 * HOUR) })).body;
      await c.post(S1, `/learning/assignments/${a.id}/submit`, { content: 'Done early' });
      await c.post(S2, `/learning/sessions/${s.id}/rsvp`, { response: 'no' });
      const first = await tenant(() => c.app.get(LearningService).runJobs());
      expect(first.session_reminders).toBeGreaterThanOrEqual(1);
      expect(first.assignment_reminders).toBeGreaterThanOrEqual(1);
      expect((await notes(S1, 'lnd.session_reminder')).some((n: any) => n.title === 'Tomorrow: Tomorrow session')).toBe(true);
      expect((await notes(S2, 'lnd.session_reminder')).some((n: any) => n.title === 'Tomorrow: Tomorrow session')).toBe(false);        // declined
      expect((await notes(S1, 'lnd.assignment_due')).some((n: any) => n.title.includes('Due tomorrow work'))).toBe(false);              // already handed in
      expect((await notes(S2, 'lnd.assignment_due')).some((n: any) => n.title.includes('Due tomorrow work'))).toBe(true);
      const second = await tenant(() => c.app.get(LearningService).runJobs());
      expect(second.session_reminders + second.assignment_reminders).toBe(0);
    });

    it('runs from the scheduler', async () => {
      expect(JSON.stringify(await c.app.get(JobsService).tick())).toContain('learning');
    });
  });
});
