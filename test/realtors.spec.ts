import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx, freshPlot } from './helpers';

const ITEMS = ['physical_onboarding', 'form_b', 'cbt_1', 'cbt_2', 'cbt_3', 'site_tour', 'documents_verification', 'form_c'];
const TARP = 'tarp.admin@triconna.demo', RD = 'rd.manager@triconna.demo', OPS = 'opsdirector@triconna.demo';
let seq = 0;
const phone = () => `0905${String(1000000 + ++seq * 7)}`;

describe('Realtor network (TARP)', () => {
  let c: Ctx;
  let formKey: string, consultantSlug: string, consultantId: string, brandSlug: string;
  beforeAll(async () => {
    c = await boot();
    formKey = (await c.get('admin@triconna.demo', '/admin/company')).body.settings.web_form_key;
    const consultant = (await c.post(RD, '/realtors/campaigns', { kind: 'consultant', name: 'TikTok drive (Kemi Consulting)', consultant_name: 'Kemi Consulting', consultant_contact: 'kemi@example.invalid', platform: 'TikTok', budget_kobo: 200_000_00 })).body;
    consultantSlug = consultant.slug; consultantId = consultant.id;
    brandSlug = (await c.post(RD, '/realtors/campaigns', { kind: 'brand', name: 'Billboard Lekki', budget_kobo: 100_000_00 })).body.slug;
  });
  afterAll(async () => { await c.app.close(); });

  const signup = (body: object) => c.http.post('/public/realtor-signup').set('x-form-key', formKey).send(body);
  const register = async (extra: object = {}) => (await c.post(TARP, '/realtors', { name: 'Test Realtor', phone: phone(), ...extra })).body;
  const complete = async (id: string, skip: string[] = []) => { for (const k of ITEMS.filter((x) => !skip.includes(x))) await c.post(TARP, `/realtors/${id}/checklist/${k}`, {}); };
  const makeAssociate = async (extra: object = {}) => {
    const r = await register(extra);
    await complete(r.id);
    const ind = await c.post(TARP, `/realtors/${r.id}/induct`);      // created in Tri-OP: inducted at once, with a referral code made here
    expect(ind.body).toMatchObject({ inducted: true, referral_code: expect.stringMatching(/^[A-Z]{2}\d{6}$/) });
    const ref = `TP-R-${++seq}`, code = ind.body.referral_code as string;
    await c.webhook('associate.created', { realtor_ref: r.id, tripay_realtor_ref: ref, referral_code: code });     // Tri-Pay records the same code and its own ID
    return { id: r.id, ref, code };
  };

  describe('Form A and source attribution (RLT-01)', () => {
    it('only accepts sign-ups with the company form key', async () => {
      expect((await c.http.post('/public/realtor-signup').send({ name: 'No Key', phone: phone() })).status).toBe(401);
      expect((await c.http.post('/public/realtor-signup').set('x-form-key', 'nope').send({ name: 'Bad Key', phone: phone() })).status).toBe(401);
    });

    it('general link is organic; the Consultant link earns the Consultant; Triconna ads earn nobody', async () => {
      const p1 = phone(), p2 = phone(), p3 = phone();
      expect((await signup({ name: 'Organic One', phone: p1 })).status).toBe(201);
      expect((await signup({ name: 'Campaign One', phone: p2, c: consultantSlug })).status).toBe(201);
      expect((await signup({ name: 'Brand One', phone: p3, c: brandSlug })).status).toBe(201);
      const list = (await c.get(TARP, '/realtors?page_size=200')).body.data;
      const by = (n: string) => list.find((r: any) => r.name === n);
      expect(by('Organic One').source).toBe('organic');
      expect(by('Campaign One').source).toBe('consultant_campaign');
      expect(by('Brand One').source).toBe('triconna_ads');
      const d1 = (await c.get(TARP, `/realtors/${by('Campaign One').id}`)).body;
      expect(d1).toMatchObject({ referral_earner_type: 'consultant', source_locked: true, campaign_name: 'TikTok drive (Kemi Consulting)' });
      const d2 = (await c.get(TARP, `/realtors/${by('Brand One').id}`)).body;
      expect(d2.referral_earner_type).toBe('none');
    });

    it('a valid referral code beats a campaign link; an invalid code is ignored; "how did you hear" never overrides', async () => {
      const a = await makeAssociate();
      const r1 = (await c.post(TARP, '/realtors', { name: 'Referred One', phone: phone(), referral_code: a.code, campaign_slug: consultantSlug, how_heard: 'Instagram' })).body;
      expect(r1.source).toBe('referral');
      expect(r1.referral_earner_type).toBe('associate');
      expect(r1.upline_id).toBe(a.id);
      expect(r1.how_heard).toBe('Instagram');
      const r2 = (await c.post(TARP, '/realtors', { name: 'Bad Code', phone: phone(), referral_code: 'NOSUCHCODE', campaign_slug: consultantSlug })).body;
      expect(r2.source).toBe('consultant_campaign');
      expect(r2.ignored_inputs).toEqual(['referral_code']);
      // A code that exists but belongs to someone not yet inducted is not valid either
      const pending = await register();
      expect((await c.post(TARP, '/realtors', { name: 'Early Code', phone: phone(), referral_code: pending.referral_code ?? 'X' })).body.source).toBe('organic');
    });

    it('walk-ins record the staff member who received them; duplicates by phone are refused', async () => {
      const w = (await c.post(TARP, '/realtors', { name: 'Walk In', phone: phone(), walk_in: true })).body;
      expect(w.source).toBe('walk_in');
      expect(w.source_staff_id).toBe((await c.get(TARP, '/me')).body.id);
      expect(w.referral_earner_type).toBe('none');
      const dup = await c.post(TARP, '/realtors', { name: 'Walk In Again', phone: w.phone.replace(/^0/, '+234 ') });
      expect(dup.status).toBe(409);
      expect(dup.body.existing_id).toBe(w.id);
      // The public form never reveals who is registered
      const pub = await signup({ name: 'Walk In Again', phone: w.phone });
      expect(pub.status).toBe(201);
      expect(pub.body).toEqual({ received: true, already_registered: true });
    });

    it('the form-info endpoint tells the form whether a campaign link is valid', async () => {
      const ok = await c.http.get(`/public/realtor-form-info?c=${consultantSlug}`).set('x-form-key', formKey);
      expect(ok.body).toEqual({ valid_campaign: true, campaign_name: 'TikTok drive (Kemi Consulting)' });
      expect((await c.http.get('/public/realtor-form-info?c=zzz').set('x-form-key', formKey)).body.valid_campaign).toBe(false);
    });
  });

  describe('The source is locked once saved', () => {
    it('cannot be changed by an edit or directly in the database', async () => {
      const r = await register({ campaign_slug: consultantSlug });
      const patched = await c.patch(TARP, `/realtors/${r.id}`, { name: 'Renamed', source: 'organic', referral_earner_type: 'none' });
      expect(patched.status).toBe(200);
      const after = (await c.get(TARP, `/realtors/${r.id}`)).body;
      expect(after.name).toBe('Renamed');
      expect(after.source).toBe('consultant_campaign');
      const cid = await c.companyId();
      await expect(c.db.runInTenant(cid, undefined, () => c.db.query(`UPDATE realtors SET source = 'organic' WHERE id = $1`, [r.id]))).rejects.toThrow(/locked/);
    });

    it('is corrected only with Operations Director approval, a reason, a log entry and a notice to the Consultant', async () => {
      const r = await register({ campaign_slug: brandSlug });          // wrongly recorded as Triconna ads
      expect((await c.post(TARP, `/realtors/${r.id}/source-correction`, { campaign_slug: consultantSlug, reason: 'Signed up on the Consultant link' })).status).toBe(403);
      expect((await c.post(RD, `/realtors/${r.id}/source-correction`, { campaign_slug: consultantSlug, reason: 'short' })).status).toBe(400);
      const req = await c.post(RD, `/realtors/${r.id}/source-correction`, { campaign_slug: consultantSlug, reason: 'Screenshot shows the TikTok link was used' });
      expect(req.status).toBe(201);
      expect((await c.get(TARP, `/realtors/${r.id}`)).body.source).toBe('triconna_ads');   // unchanged until approved
      expect((await c.post(RD, `/approvals/${req.body.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post(OPS, `/approvals/${req.body.approval_request_id}/approve`, {})).status).toBe(201);
      const after = (await c.get(TARP, `/realtors/${r.id}`)).body;
      expect(after).toMatchObject({ source: 'consultant_campaign', referral_earner_type: 'consultant' });
      expect(after.source_corrections).toHaveLength(1);
      expect(after.source_corrections[0].reason).toMatch(/TikTok/);
      expect(after.messages.some((m: any) => m.related_type === 'source_correction' && m.channel === 'email')).toBe(true);
      expect((await c.get('coo@triconna.demo', '/audit?action=realtor.source_corrected')).body.data.length).toBeGreaterThan(0);
      // Asking for the source it already has is refused
      expect((await c.post(RD, `/realtors/${r.id}/source-correction`, { campaign_slug: consultantSlug, reason: 'Already correct, trying again' })).status).toBe(400);
    });
  });

  describe('Onboarding checklist and induction (RLT-03, RLT-05)', () => {
    it('moves the stage with the checklist and dates every item', async () => {
      const r = await register();
      expect(r.stage).toBe('entry_registered');
      const first = await c.post(TARP, `/realtors/${r.id}/checklist/form_b`, { done_on: '2026-10-01' });
      expect(first.body.stage).toBe('onboarding');
      expect(first.body.items.find((i: any) => i.key === 'form_b')).toMatchObject({ done: true, done_on: '2026-10-01' });
      await complete(r.id);
      expect((await c.get(TARP, `/realtors/${r.id}`)).body.stage).toBe('ready_for_induction');
      const back = await c.post(TARP, `/realtors/${r.id}/checklist/documents_verification`, { done: false });
      expect(back.body.stage).toBe('onboarding');
      expect((await c.post(TARP, `/realtors/${r.id}/checklist/not_an_item`, {})).status).toBe(400);
    });

    it('cannot be inducted until the checklist is complete; induction goes to Tri-Pay once', async () => {
      const r = await register();
      expect((await c.post(TARP, `/realtors/${r.id}/induct`)).status).toBe(422);
      await complete(r.id);
      expect((await c.post(RD, `/realtors/${r.id}/induct`)).status).toBe(403);   // only TARP Admin approves Form C
      expect((await c.post(TARP, `/realtors/${r.id}/induct`)).status).toBe(201);
      expect((await c.post(TARP, `/realtors/${r.id}/induct`)).status).toBe(409);
      expect((await c.post(TARP, `/realtors/${r.id}/checklist/form_b`, { done: false })).status).toBe(409);
      const outbox = (await c.get('coo@triconna.demo', '/integrations/outbox')).body.data;
      expect(outbox.filter((o: any) => o.topic === 'realtor.inducted' && o.payload.realtor_ref === r.id)).toHaveLength(1);
    });

    it('becomes an Associate when Tri-Pay creates the account; the new referral code works', async () => {
      const a = await makeAssociate();
      const detail = (await c.get(TARP, `/realtors/${a.id}`)).body;
      expect(detail).toMatchObject({ stage: 'inducted', tripay_realtor_ref: a.ref, referral_code: a.code.toUpperCase() });
      // Re-delivery under a new event id changes nothing
      expect((await c.webhook('associate.created', { realtor_ref: a.id, tripay_realtor_ref: a.ref, referral_code: a.code })).status).toBe(200);
      const down = await c.post(TARP, '/realtors', { name: 'Downline One', phone: phone(), referral_code: a.code.toLowerCase() });
      expect(down.body.source).toBe('referral');
      expect((await c.get(TARP, `/realtors/${a.id}`)).body.direct_recruits.map((x: any) => x.name)).toContain('Downline One');
    });

    it('a realtor created in Tri-OP is inducted at once; one who signed up in Tri-Pay still waits for Tri-Pay to create the Associate account', async () => {
      const own = await register(); await complete(own.id);
      const ind = await c.post(TARP, `/realtors/${own.id}/induct`);
      expect(ind.body).toMatchObject({ inducted: true });
      expect((await c.get(TARP, `/realtors/${own.id}`)).body).toMatchObject({ stage: 'inducted', referral_code: ind.body.referral_code });
      expect((await c.post(TARP, '/realtors', { name: 'Code Works', phone: phone(), referral_code: ind.body.referral_code })).body.source).toBe('referral');     // the code is valid on forms straight away
      // signed up in Tri-Pay
      const ph = phone();
      expect((await c.webhook('realtor.registered', { tripay_realtor_ref: `TP-SIGN-${++seq}`, name: 'Tri-Pay Signup', phone: ph, email: 'tp@example.com' })).status).toBe(200);
      const tp = (await c.get(TARP, '/realtors?page_size=200')).body.data.find((x: any) => x.phone === ph || x.phone_norm === ph || String(x.phone).endsWith(ph.slice(-9)));
      expect(tp).toBeTruthy(); await complete(tp.id);
      const wait = await c.post(TARP, `/realtors/${tp.id}/induct`);
      expect(wait.body).toMatchObject({ induction_requested: true }); expect(wait.body.inducted).toBeUndefined();
      expect((await c.get(TARP, `/realtors/${tp.id}`)).body.stage).not.toBe('inducted');
    });

    it('follows level changes made in Tri-Pay, and filters by tab', async () => {
      const a = await makeAssociate();
      expect((await c.get(TARP, '/realtors?tab=associates&page_size=200')).body.data.some((r: any) => r.id === a.id)).toBe(true);
      expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: a.ref, stage: 'maverick' })).status).toBe(200);
      expect((await c.get(TARP, '/realtors?tab=mavericks&page_size=200')).body.data.some((r: any) => r.id === a.id)).toBe(true);
      expect((await c.get(TARP, '/realtors?tab=associates&page_size=200')).body.data.some((r: any) => r.id === a.id)).toBe(false);
      expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: a.ref, stage: 'bogus' })).status).toBe(400);
    });

    it('records the performance level (1 to 3) Tri-Pay sends, with or without a stage change', async () => {
      const a = await makeAssociate();
      expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: a.ref, level: 2 })).status).toBe(200);
      expect((await c.get(TARP, `/realtors/${a.id}`)).body).toMatchObject({ stage: 'inducted', tripay_level: 2 });
      expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: a.ref, stage: 'maverick', level: 3 })).status).toBe(200);
      expect((await c.get(TARP, `/realtors/${a.id}`)).body).toMatchObject({ stage: 'maverick', tripay_level: 3 });
      expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: a.ref, level: 4 })).status).toBe(400);
      expect((await c.webhook('realtor.stage_changed', { tripay_realtor_ref: a.ref })).status).toBe(400);
    });

    it('inactive and exited are side states, and reactivation restores the previous stage', async () => {
      const r = await register();
      await c.post(TARP, `/realtors/${r.id}/checklist/form_b`, {});
      expect((await c.post(TARP, `/realtors/${r.id}/state`, { state: 'inactive' })).status).toBe(400);
      expect((await c.post(TARP, `/realtors/${r.id}/state`, { state: 'inactive', reason: 'Not responding' })).body.stage).toBe('inactive');
      expect((await c.post(TARP, `/realtors/${r.id}/state`, { state: 'reactivate', reason: 'Back in touch' })).body.stage).toBe('onboarding');
      expect((await c.post(TARP, `/realtors/${r.id}/state`, { state: 'exited', reason: 'Left TARP' })).body.stage).toBe('exited');
      expect((await c.post(TARP, `/realtors/${r.id}/state`, { state: 'inactive', reason: 'Again' })).status).toBe(409);
    });
  });

  describe('Events, attendance and reminders (RLT-04)', () => {
    it('invites a batch, and attendance ticks the matching checklist item with the event date', async () => {
      const batch = `B-${++seq}`;
      const r1 = await register({ onboarding_batch: batch }), r2 = await register({ onboarding_batch: batch });
      const startsAt = new Date(Date.now() + 3 * 864e5).toISOString();
      const ev = (await c.post(TARP, '/realtors/events', { kind: 'onboarding_session', title: 'Onboarding session', starts_at: startsAt, batch })).body;
      const detail = (await c.get(TARP, `/realtors/events/${ev.id}`)).body;
      expect(detail.invitees.map((i: any) => i.id).sort()).toEqual([r1.id, r2.id].sort());
      const att = await c.post(TARP, `/realtors/events/${ev.id}/attendance`, { attendance: [{ realtor_id: r1.id, attended: true }, { realtor_id: r2.id, attended: false }] });
      expect(att.body).toMatchObject({ recorded: 2, checklist_items_ticked: 1 });
      const d1 = (await c.get(TARP, `/realtors/${r1.id}`)).body;
      expect(d1.stage).toBe('onboarding');
      expect(d1.checklist.find((i: any) => i.key === 'physical_onboarding').done_on).toBe(startsAt.slice(0, 10));
      expect((await c.get(TARP, `/realtors/${r2.id}`)).body.checklist.every((i: any) => !i.done)).toBe(true);
      const stranger = await register();
      expect((await c.post(TARP, `/realtors/events/${ev.id}/attendance`, { attendance: [{ realtor_id: stranger.id, attended: true }] })).status).toBe(400);
      expect((await c.get(TARP, '/realtors/events')).body.data.find((e: any) => e.id === ev.id)).toMatchObject({ invited: 2, attended: 1 });
    });

    it('sends each reminder once, logged on the realtor', async () => {
      const r = await register({ onboarding_batch: `R-${++seq}` });
      const ev = (await c.post(TARP, '/realtors/events', { kind: 'cbt', title: 'CBT tomorrow', starts_at: new Date(Date.now() + 5 * 3600e3).toISOString(), batch: r.onboarding_batch, location: 'Training room' })).body;
      await c.app.get(JobsService).tick();
      await c.app.get(JobsService).tick();
      const msgs = (await c.get(TARP, `/realtors/${r.id}`)).body.messages.filter((m: any) => m.related_type === 'event_reminder');
      expect(msgs).toHaveLength(1);
      expect(msgs[0]).toMatchObject({ channel: 'sms' });
      expect(['queued', 'sent']).toContain(msgs[0].status);          // the same tick may already have sent it, depending on how long the queue is
      expect(msgs[0].body).toMatch(/CBT tomorrow/);
      void ev;
    });
  });

  describe('Follow-up and communication (RLT-06, RLT-07)', () => {
    it('creates one follow-up task for a realtor stalled at a stage, for Realtors Development', async () => {
      const r = await register({ name: 'Stalled Sam' });
      await c.db.system(`UPDATE realtors SET last_activity_at = now() - interval '20 days' WHERE id = $1`, [r.id]);
      await c.app.get(JobsService).tick();
      await c.app.get(JobsService).tick();
      const tasks = (await c.get(RD, `/tasks?linked_type=realtor&linked_id=${r.id}`)).body.data;
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toMatch(/Stalled Sam/);
      expect(tasks[0].assignee_name).toBe('Rasheed Realtors Development Manager');
    });

    it('sends a templated message to a batch and logs it on each record', async () => {
      const batch = `M-${++seq}`;
      const a = await register({ name: 'Ada Lovelace', onboarding_batch: batch }), b = await register({ name: 'Bola Tinubu', onboarding_batch: batch, email: 'bola@example.invalid' });
      const res = await c.post(RD, '/realtors/messages', { channel: 'sms', body: 'Hi {{name}}, onboarding starts Monday.', batch });
      expect(res.body).toEqual({ queued: 2, skipped: 0 });
      expect((await c.get(TARP, `/realtors/${a.id}`)).body.messages[0].body).toBe('Hi Ada, onboarding starts Monday.');
      const email = await c.post(RD, '/realtors/messages', { channel: 'email', subject: 'Welcome', body: 'Welcome {{name}}', batch });
      expect(email.body).toEqual({ queued: 1, skipped: 1 });          // only one has an email address
      void b;
      expect((await c.post(TARP, '/realtors/messages', { channel: 'sms', body: 'x', batch })).status).toBe(400);   // too short
    });
  });

  describe('Reports (RLT-10, RLT-11)', () => {
    it('reports recruitment by source and campaign with cost per recruit and conversion', async () => {
      const to = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);          // events set a few hours ahead can fall on the next UTC day
      const rep = (await c.get(RD, `/realtors/reports/recruitment?to=${to}`)).body;
      const camp = rep.by_campaign.find((x: any) => x.id === consultantId);
      expect(camp.recruits).toBeGreaterThan(0);
      expect(camp.cost_per_recruit_kobo).toBe(Math.round(200_000_00 / camp.recruits));
      expect(rep.by_source.map((s: any) => s.source)).toEqual(expect.arrayContaining(['organic', 'consultant_campaign', 'triconna_ads', 'referral', 'walk_in']));
      const total = rep.by_source.reduce((n: number, s: any) => n + s.recruits, 0);
      expect(total).toBeGreaterThan(20);
      expect(rep.by_source.find((s: any) => s.source === 'referral').associates).toBeGreaterThanOrEqual(0);
      expect(rep.avg_days_per_stage.length).toBeGreaterThan(0);
      expect(rep.attendance.invited).toBeGreaterThan(0);
      expect(rep.realtors.active).toBeGreaterThan(0);
    });

    it('produces the monthly Consultant statement with recruits and their sales', async () => {
      const a = await makeAssociate({ campaign_slug: consultantSlug });
      const lead = (await c.post('sales1@triconna.demo', '/leads', { name: 'Statement Buyer', phone: phone() })).body;
      const plot = await freshPlot(c, 30);
      const conv = await c.post('sales1@triconna.demo', `/leads/${lead.id}/convert`, { plot_id: plot.id, realtor_ref: a.ref });
      expect(conv.status).toBe(201);
      const month = new Date().toISOString().slice(0, 7);
      const st = (await c.get(RD, `/realtors/reports/consultant-statement?campaign_id=${consultantId}&month=${month}`)).body;
      expect(st.campaign.consultant).toBe('Kemi Consulting');
      expect(st.total_recruits).toBeGreaterThan(0);
      expect(st.sales_in_month).toBe(1);
      expect(st.sales_value_in_month_kobo).toBe(plot.price_kobo);
      expect(st.recruits.find((r: any) => r.id === a.id)).toMatchObject({ sales_in_month: 1, stage: 'inducted' });
      expect((await c.get(RD, '/realtors/reports/consultant-statement?month=2026-10')).status).toBe(400);
      expect((await c.get(RD, `/realtors/reports/consultant-statement?campaign_id=${consultantId}&month=oct`)).status).toBe(400);
    });

    it('shows the pipeline board and feeds the executive dashboard', async () => {
      const b = (await c.get(TARP, '/realtors/board')).body;
      expect(b.stages.map((s: any) => s.stage)).toEqual(['entry_registered', 'onboarding', 'ready_for_induction', 'inducted', 'maverick', 'inactive', 'exited']);
      expect(b.stalled).toBeGreaterThanOrEqual(1);
      const d = (await c.get('coo@triconna.demo', '/dashboards/executive')).body;
      expect(d.realtors.by_stage.inducted).toBeGreaterThan(0);
    });
  });

  describe('Access', () => {
    it('keeps realtor data away from people without the permission; executives and auditors can read', async () => {
      expect((await c.get('staff@triconna.demo', '/realtors')).status).toBe(403);
      expect((await c.get('sales1@triconna.demo', '/realtors/board')).status).toBe(403);
      expect((await c.get('coo@triconna.demo', '/realtors')).status).toBe(200);
      expect((await c.get('auditor@triconna.demo', '/realtors')).status).toBe(200);
      expect((await c.post('auditor@triconna.demo', '/realtors', { name: 'Nope Nope', phone: phone() })).status).toBe(403);
      expect((await c.post('coo@triconna.demo', '/realtors/campaigns', { kind: 'brand', name: 'x' })).status).toBe(403);
    });

    it('does not expose the normalised phone column and never lists realtors from another company', async () => {
      const r = (await c.get(TARP, '/realtors?page_size=1')).body.data[0];
      expect(r.phone_norm).toBeUndefined();
      const created = await c.post('admin@triconna.demo', '/admin/companies', { code: 'TRX', name: 'Other Co' });
      const sw = await c.post('admin@triconna.demo', '/auth/switch-company', { company_id: created.body.id });
      const other = await c.http.get('/realtors').set('authorization', `Bearer ${sw.body.access_token}`);
      expect(other.body.data).toEqual([]);
    });
  });
});
