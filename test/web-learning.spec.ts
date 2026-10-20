import { boot, Ctx } from './helpers';

const HR = 'hr@triconna.demo', S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', STAFF = 'staff@triconna.demo', HOD = 'hod.sales@triconna.demo';

/** What the web screens need from the learning API beyond the module's own spec: list counts, scoped attempts and certificates. */
describe('Learning API for the web screens', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('lists programmes with their weights and description', async () => {
    const p = (await c.get(S1, '/learning/programmes')).body.data.find((x: any) => x.title === 'Client Excellence');
    expect(p.weights).toMatchObject({ attendance: 10, assignments: 30, assessments: 50, reading: 10 });
    expect(p.description).toMatch(/learning programme/);
  });

  it('lists sessions with how many attended', async () => {
    const held = (await c.get(HR, '/learning/sessions?scope=all')).body.data.find((s: any) => s.title === 'Client communication workshop');
    expect(held.attended).toBeGreaterThan(0);
    expect(held.attended).toBeLessThan(held.invited);      // staff was marked absent
  });

  it('gives the learning team submission counts on assignments, and nobody else', async () => {
    const hr = (await c.get(HR, '/learning/assignments')).body.data.find((a: any) => a.title === 'Role-play reflection');
    expect(hr).toMatchObject({ submitted_count: 2, to_grade: 1 });
    expect(hr.cohort).toBeGreaterThan(2);
    const s1 = (await c.get(S1, '/learning/assignments')).body.data.find((a: any) => a.title === 'Role-play reflection');
    expect(s1.submitted_count).toBeUndefined();
    expect(s1.cohort).toBeUndefined();
  });

  it('gives managers bank size and how many have sat each assessment', async () => {
    const hr = (await c.get(HR, '/learning/assessments')).body.data.find((a: any) => a.title === 'Client service check');
    expect(hr).toMatchObject({ bank_questions: 6, taken: 2 });
    const s1 = (await c.get(S1, '/learning/assessments')).body.data.find((a: any) => a.title === 'Client service check');
    expect(s1.taken).toBeUndefined();
    expect(s1.my_attempts[0].submitted_at).toBeTruthy();
  });

  it('lists finished attempts within the caller\'s results scope', async () => {
    const all = (await c.get(HR, '/learning/attempts')).body.data;
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(all.find((t: any) => t.status === 'graded').percent).not.toBeNull();
    expect(all.find((t: any) => t.status === 'submitted')?.percent ?? null).toBeNull();     // waiting for a marker: no score yet
    expect((await c.get(S1, '/learning/attempts')).status).toBe(403);
    const hod = (await c.get(HOD, '/learning/attempts')).status;
    expect(hod).toBe(200);
    const me = (await c.get(S2, '/me')).body.id;
    expect((await c.get(HR, `/learning/attempts?user_id=${me}`)).body.data.every((t: any) => t.user_id === me)).toBe(true);
  });

  it('lists everyone\'s certificates for those who see results, and only one\'s own otherwise', async () => {
    const quarter = `${new Date().getUTCFullYear()}-Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`;
    const p = (await c.post(HR, '/learning/programmes', { title: 'Certificate check', quarter, audience: { type: 'users', ids: [(await c.get(S1, '/me')).body.id, (await c.get(STAFF, '/me')).body.id] }, weights: { attendance: 0, assignments: 100, assessments: 0, reading: 0 } })).body;
    await c.post(HR, `/learning/programmes/${p.id}/activate`);
    const a = (await c.post(HR, `/learning/programmes/${p.id}/assignments`, { title: 'Short task', due_at: new Date(Date.now() + 864e5).toISOString() })).body;
    const sub = (await c.post(S1, `/learning/assignments/${a.id}/submit`, { content: 'Done' })).body;
    await c.put(HR, `/learning/submissions/${sub.id}/grade`, { score: 90 });
    await c.post(HR, `/learning/programmes/${p.id}/close`);
    expect((await c.post(HR, `/learning/programmes/${p.id}/certificates`)).body.issued).toBe(1);
    const all = (await c.get(HR, '/learning/certificates?scope=all')).body.data;
    expect(all.find((x: any) => x.programme_id === p.id)).toMatchObject({ person: expect.any(String), user_id: expect.any(String) });
    expect((await c.get(S1, '/learning/certificates')).body.data[0].programme_id).toBe(p.id);
    expect((await c.get(STAFF, '/learning/certificates?scope=all')).status).toBe(403);
  });
});
