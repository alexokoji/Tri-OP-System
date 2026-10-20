import { boot, Ctx } from './helpers';

/* What the web screens for realtors (TARP) need from the API beyond the original endpoints. */
const TARP = 'tarp.admin@triconna.demo', RD = 'rd.manager@triconna.demo';
let seq = 0;
const phone = () => `0907${String(2000000 + ++seq * 11)}`;

describe('Realtors: web screen support', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const del = async (email: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(email)}`);
  const register = async (extra: object = {}) => (await c.post(TARP, '/realtors', { name: 'Web Realtor', phone: phone(), ...extra })).body;

  it('lists realtors with source references, per-item checklist dates and induction state', async () => {
    const r = await register({ walk_in: true, onboarding_batch: 'WEB-1' });
    await c.post(TARP, `/realtors/${r.id}/checklist/form_b`, { done_on: '2026-10-01' });
    const row = (await c.get(TARP, '/realtors?page_size=200')).body.data.find((x: any) => x.id === r.id);
    expect(row.source).toBe('walk_in');
    expect(row.source_staff_id).toBeTruthy();
    expect(row.created_by).toBeTruthy();
    expect(String(row.items.form_b)).toContain('2026-10-01');
    expect(row.items.form_c).toBeNull();
    expect(row).toHaveProperty('induction_requested_at', null);
    expect(row).toHaveProperty('upline_id', null);
  });

  it('gives staff the form key, and the public form info names a referrer', async () => {
    const key = (await c.get(RD, '/realtors/form-key')).body.form_key;
    expect(key).toBe((await c.get('admin@triconna.demo', '/admin/company')).body.settings.web_form_key);
    const info = (await c.http.get('/public/realtor-form-info?full=1&ref=tarp100').set('x-form-key', key)).body;
    expect(info.valid_referral).toBe(true);
    expect(info.referrer_name).toBeTruthy();
    expect((await c.http.get('/public/realtor-form-info?full=1&ref=NOPE').set('x-form-key', key)).body.valid_referral).toBe(false);
  });

  it('records campaign spend and lets the campaign be edited, but not its kind or link', async () => {
    const camp = (await c.post(RD, '/realtors/campaigns', { kind: 'consultant', name: 'Web campaign', consultant_name: 'Web Media', budget_kobo: 100_000_00, spend_kobo: 20_000_00 })).body;
    expect(Number(camp.spend_kobo)).toBe(20_000_00);
    const up = await c.patch(RD, `/realtors/campaigns/${camp.id}`, { spend_kobo: 45_000_00, name: 'Web campaign v2', kind: 'brand', slug: 'hijack' });
    expect(up.status).toBe(200);
    expect(Number(up.body.spend_kobo)).toBe(45_000_00);
    expect(up.body.name).toBe('Web campaign v2');
    expect(up.body.kind).toBe('consultant');
    expect(up.body.slug).toBe(camp.slug);
    expect((await c.patch(TARP, `/realtors/campaigns/${camp.id}`, { name: 'Nope' })).status).toBe(403);
    expect((await c.patch(RD, `/realtors/campaigns/${camp.id}`, { consultant_name: null })).status).toBe(400);
  });

  it('sends invitations and reminders, and deletes an event only before anyone attended', async () => {
    const a = await register(), b = await register();
    const e = (await c.post(TARP, '/realtors/events', { kind: 'cbt', title: 'Web CBT', starts_at: new Date(Date.now() + 3 * 864e5).toISOString() })).body;
    expect((await c.post(TARP, `/realtors/events/${e.id}/invite`, { realtor_ids: [a.id, b.id] })).body.invited).toBe(2);
    const invites = await c.db.system(`SELECT count(*)::int AS n FROM outbound_messages WHERE related_id = $1 AND related_type = 'event_invite'`, [e.id]);
    expect(invites.rows[0].n).toBe(2);
    expect((await c.post(TARP, `/realtors/events/${e.id}/remind`)).body.reminded).toBe(2);
    await c.post(TARP, `/realtors/events/${e.id}/attendance`, { attendance: [{ realtor_id: a.id, attended: true }] });
    expect((await c.post(TARP, `/realtors/events/${e.id}/remind`)).body.reminded).toBe(1);
    expect((await del(TARP, `/realtors/events/${e.id}`)).status).toBe(409);
    const e2 = (await c.post(TARP, '/realtors/events', { kind: 'site_tour', title: 'Web tour', starts_at: new Date(Date.now() + 4 * 864e5).toISOString() })).body;
    await c.post(TARP, `/realtors/events/${e2.id}/invite`, { realtor_ids: [a.id] });
    expect((await del(TARP, `/realtors/events/${e2.id}`)).status).toBe(200);
    expect((await c.get(TARP, `/realtors/events/${e2.id}`)).status).toBe(404);
  });

  it('messages exactly the realtors chosen on screen', async () => {
    const a = await register(), b = await register();
    const r = (await c.post(TARP, '/realtors/messages', { channel: 'sms', body: 'Hello {{name}}, see you soon', realtor_ids: [a.id] })).body;
    expect(r.queued).toBe(1);
    const n = await c.db.system(`SELECT realtor_id FROM outbound_messages WHERE related_type = 'bulk' AND realtor_id = ANY($1::uuid[])`, [[a.id, b.id]]);
    expect(n.rows.map((x: any) => x.realtor_id)).toEqual([a.id]);
  });

  it('lets a walk-in correction name the staff member who received them', async () => {
    const r = await register();
    const staff = (await c.db.system(`SELECT id FROM users WHERE email = $1`, [RD])).rows[0].id;
    const res = await c.post(RD, `/realtors/${r.id}/source-correction`, { walk_in: true, received_by: staff, reason: 'Came to the office with the walk-in sheet' });
    expect(res.status).toBe(201);
    const req = await c.db.system(`SELECT payload FROM approval_requests WHERE id = $1`, [res.body.approval_request_id]);
    expect(req.rows[0].payload.next.source_staff_id).toBe(staff);
  });
});
