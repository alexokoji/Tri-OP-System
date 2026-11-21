import { CxRelationshipService } from '../src/modules/cx/relationship.service';
import { boot, Ctx, freshPlot } from './helpers';

const CX = 'cx@triconna.demo', LEAD = 'cxlead@triconna.demo', SALES = 'sales1@triconna.demo', STAFF = 'staff@triconna.demo', PROP = 'property@triconna.demo', ADMIN = 'admin@triconna.demo';
let seq = 0;
const phone = () => `0907${String(3000000 + ++seq * 17)}`;
const future = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const past = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('Customer experience: the relationship side', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const svc = () => c.app.get(CxRelationshipService);
  const inTenant = async <T,>(fn: () => Promise<T>) => { const co = (await raw(`SELECT id FROM companies LIMIT 1`))[0]; return c.db.runInTenant(co.id, undefined, fn); };
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  async function newSale(plotIdx: number) {
    const lead = (await c.post(SALES, '/leads', { name: `Buyer ${++seq}`, phone: phone(), email: `rel${seq}@example.invalid` })).body;
    const plot = await freshPlot(c, plotIdx);
    const conv = (await c.post(SALES, `/leads/${lead.id}/convert`, { plot_id: plot.id })).body;
    return { ...conv.sale, client_id: conv.client.id, plot_id: plot.id, plot_number: plot.plot_number } as any;
  }
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  describe('The service desk (3, 4, 5)', () => {
    it('takes WhatsApp as a ticket channel, and reports by channel', async () => {
      const t = await c.post(CX, '/cx/tickets', { channel: 'whatsapp', subject: 'Asked on WhatsApp about my plot' });
      expect(t.status).toBe(201); expect(t.body.channel).toBe('whatsapp');
      expect((await c.get(CX, '/cx/tickets?channel=whatsapp')).body.data.map((x: any) => x.id)).toContain(t.body.id);
    });

    it('separates an enquiry from a complaint, and says what the complaint is about', async () => {
      expect((await c.get(CX, '/cx/settings')).body.complaint_types.map((x: any) => x.key)).toEqual(['flooding', 'repossession', 'payment_discrepancy', 'change_not_communicated', 'other']);
      expect((await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Water in my plot', kind: 'complaint' })).status).toBe(400);               // a complaint must say what it is about
      expect((await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Water in my plot', kind: 'complaint', complaint_type: 'sinking' })).status).toBe(400);
      expect((await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Question about phases', kind: 'enquiry', complaint_type: 'flooding' })).status).toBe(400);
      const ok = await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Water in my plot', kind: 'complaint', complaint_type: 'flooding' });
      expect(ok.status).toBe(201); expect(ok.body).toMatchObject({ kind: 'complaint', complaint_type: 'flooding' });
      expect((await c.get(CX, '/cx/tickets?kind=complaint&complaint_type=flooding')).body.data.map((x: any) => x.id)).toContain(ok.body.id);
      // a ticket can be reclassified
      const e = (await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Is this a complaint?' })).body;
      expect(e.kind).toBe('enquiry');
      expect((await c.patch(CX, `/cx/tickets/${e.id}`, { kind: 'complaint', complaint_type: 'payment_discrepancy' })).body).toMatchObject({ kind: 'complaint', complaint_type: 'payment_discrepancy' });
    });

    it('will not resolve a ticket without a note on what was done', async () => {
      const t = (await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Needs a resolution note' })).body;
      expect((await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved' })).status).toBe(400);
      expect((await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: '   ' })).status).toBe(400);
      const r = await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: 'Receipt re-issued and emailed' });
      expect([200, 201]).toContain(r.status); expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.resolution).toBe('Receipt re-issued and emailed');
    });
  });

  describe('The client list (1, 2)', () => {
    const csv = (rows: string[]) => ['name,phone,email,payment_status,plan,next_due_date,balance,plot,birthday,hni,residency,last_contact,product_interest', ...rows].join('\n');

    it('shows what an upload would do before anything is saved, with the problems row by row', async () => {
      const body = csv([
        `Ada Completed,${phone()},ada@mail.example,completed,,,0,,1980-03-14,yes,diaspora,2026-01-05,`,
        `Bola Installment,${phone()},,active installment,12 months,2027-02-01,1500000,Plot A1,14/07/1975,no,local,,wellness`,
        `Chike Default,${phone()},,defaulting,6 months,2026-10-01,900000,,,no,,,`,
        `,${phone()},,completed,,,,,,,,,`,
        `Bad Phone,12,,completed,,,,,,,,,`,
        `Bad Status,${phone()},,maybe,,,,,,,,,`,
      ]);
      const preview = await c.post(CX, '/cx/clients/import', { csv: body });
      expect(preview.status).toBe(200);
      expect(preview.body).toMatchObject({ committed: false, created: 3, updated: 0, skipped: 3, by_status: { completed: 1, active_installment: 1, defaulting: 1 } });
      expect(preview.body.errors.map((e: any) => e.message).join(' | ')).toMatch(/No name.*phone number is not valid.*Payment status "maybe"/);
      expect((await raw(`SELECT count(*)::int AS n FROM clients WHERE name = 'Ada Completed'`))[0].n).toBe(0);
      expect((await c.post(STAFF, '/cx/clients/import', { csv: body })).status).toBe(403);
    });

    it('saves the list, keeps completed clients, updates a phone number it already knows, and filters by payment status', async () => {
      const p1 = phone(), p2 = phone();
      const first = await c.post(CX, '/cx/clients/import', { csv: csv([`Dami Completed,${p1},dami@mail.example,paid,,,0,,1990-12-25,yes,diaspora,2026-02-02,`, `Efe Active,${p2},,active,12 months,2027-03-01,1200000,Plot B2,,no,local,,`]), commit: true });
      expect(first.body).toMatchObject({ committed: true, created: 2, updated: 0 });
      const all = (await c.get(CX, '/clients')).body.data;
      const dami = all.find((x: any) => x.name === 'Dami Completed'); const efe = all.find((x: any) => x.name === 'Efe Active');
      expect(dami).toMatchObject({ payment_status: 'completed', hni: true, residency: 'diaspora' }); expect(dami.profile.date_of_birth).toBe('1990-12-25');
      expect(efe).toMatchObject({ payment_status: 'active_installment', residency: 'local', hni: false });
      // the same phone number again updates the client, it does not add a second
      const again = await c.post(CX, '/cx/clients/import', { csv: csv([`Dami Completed,${p1},,completed,,,0,,,yes,diaspora,2026-06-01,`]), commit: true });
      expect(again.body).toMatchObject({ created: 0, updated: 1 });
      expect((await raw(`SELECT count(*)::int AS n FROM clients WHERE phone_norm = $1`, [`+234${p1.slice(1)}`]))[0].n).toBe(1);
      expect((await raw(`SELECT last_contact_at::date::text AS d FROM clients WHERE phone_norm = $1`, [`+234${p1.slice(1)}`]))[0].d).toBe('2026-06-01');
    });

    it('checks the plan and due dates against Tri-Pay, on a sample or on everyone', async () => {
      const s = await newSale(60);
      await c.webhook('plan.published', { sale_ref: s.sale_no, installments: [{ due_date: '2027-04-01', amount_kobo: Math.round(s.price_kobo / 2) }, { due_date: '2027-05-01', amount_kobo: s.price_kobo - Math.round(s.price_kobo / 2) }] });
      const client = (await c.get(CX, `/clients/${s.client_id}`)).body;
      const sale = (await raw(`SELECT plan_name FROM sales WHERE id = $1`, [s.id]))[0];
      const bal = Math.round(s.price_kobo / 100);
      // the list agrees with Tri-Pay
      await c.post(CX, '/cx/clients/import', { commit: true, csv: csv([`${client.name},${client.phone},,active installment,${sale.plan_name ?? ''},2027-04-01,${bal},,,,,,`]) });
      let r = (await c.get(CX, '/cx/clients/reconcile')).body;
      expect(r.items.find((i: any) => i.client_id === s.client_id)).toMatchObject({ result: 'matches', sale_no: s.sale_no });
      // the list has a different due date and balance
      await c.post(CX, '/cx/clients/import', { commit: true, csv: csv([`${client.name},${client.phone},,active installment,Some Other Plan,2027-04-15,${bal + 5000},,,,,,`]) });
      r = (await c.get(CX, '/cx/clients/reconcile')).body;
      const bad = r.items.find((i: any) => i.client_id === s.client_id);
      expect(bad.result).toBe('differs'); expect(bad.differences.join(' ')).toMatch(/Next due: list says 2027-04-15, Tri-Pay says 2027-04-01/); expect(bad.differences.join(' ')).toMatch(/Balance/);
      expect(r.items[0].result).not.toBe('matches');                                        // differences are listed first
      // a client on the list with no purchase in Tri-Pay
      await c.post(CX, '/cx/clients/import', { commit: true, csv: csv([`Ghost Client,${phone()},,active,12 months,2027-01-01,100000,,,,,,`]) });
      r = (await c.get(CX, '/cx/clients/reconcile')).body;
      expect(r.items.find((i: any) => i.name === 'Ghost Client')).toMatchObject({ result: 'not_in_tripay' });
      const sampled = (await c.get(CX, '/cx/clients/reconcile?sample=2')).body;
      expect(sampled).toMatchObject({ checked: 2, sampled: true });
    });
  });

  describe('Scores with a reason (6, 15)', () => {
    let client: any;
    beforeAll(async () => { client = (await newSale(61)); });

    it('will not save a CSAT or NPS without the client\'s reason and a theme from the list', async () => {
      const base = { kind: 'csat', client_id: client.client_id, score: 4, collected_via: 'whatsapp', why: 'They called me back the same day', theme: 'speed' };
      expect((await c.post(CX, '/cx/feedback', { ...base, why: '' })).status).toBe(400);
      expect((await c.post(CX, '/cx/feedback', { ...base, why: undefined })).status).toBe(400);
      expect((await c.post(CX, '/cx/feedback', { ...base, theme: undefined })).status).toBe(400);
      expect((await c.post(CX, '/cx/feedback', { ...base, theme: 'vibes' })).status).toBe(400);
      expect((await c.post(CX, '/cx/feedback', { ...base, collected_via: 'telepathy' })).status).toBe(400);
      expect((await c.post(CX, '/cx/feedback', { ...base, score: 9 })).status).toBe(400);
      const ok = await c.post(CX, '/cx/feedback', base);
      expect(ok.status).toBe(201); expect(ok.body.kind).toBe('csat');
      const nps = await c.post(CX, '/cx/feedback', { kind: 'nps', client_id: client.client_id, score: 9, collected_via: 'in_person', why: 'Trust: they kept every promise', theme: 'trust', milestone: 'allocated' });
      expect([nps.status, JSON.stringify(nps.body)]).toEqual([201, expect.anything()]);
      const list = (await c.get(CX, `/cx/feedback?client_id=${client.client_id}`)).body.data;
      expect(list.map((x: any) => [x.kind, x.score, x.theme, x.collected_via])).toEqual(expect.arrayContaining([['csat', 4, 'speed', 'whatsapp'], ['nps', 9, 'trust', 'in_person']]));
      expect((await c.get(CX, '/cx/themes')).body.data.find((t: any) => t.key === 'trust').feedback).toBeGreaterThanOrEqual(1);
      // the person was spoken to, so the last contact date moved
      expect((await raw(`SELECT last_contact_at FROM clients WHERE id = $1`, [client.client_id]))[0].last_contact_at).not.toBeNull();
    });

    it('asks for the same on the older routes (CSAT on a ticket, NPS at a milestone)', async () => {
      const t = (await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Resolved ticket for csat', client_id: client.client_id })).body;
      await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: 'Fixed it' });
      expect((await c.post(CX, `/cx/tickets/${t.id}/csat`, { score: 5 })).status).toBe(400);
      expect((await c.post(CX, `/cx/tickets/${t.id}/csat`, { score: 5, why: 'Quick', theme: 'speed' })).status).toBe(400);            // and how it was collected
      const ok = await c.post(CX, `/cx/tickets/${t.id}/csat`, { score: 5, why: 'Quick and kind', theme: 'personal_touch', collected_via: 'call' });
      expect([200, 201]).toContain(ok.status);
      expect((await c.post(CX, '/cx/surveys/nps', { client_id: client.client_id, milestone: 'documented', score: 7 })).status).toBe(400);
    });

    it('lets the company choose its own themes', async () => {
      expect((await c.put(CX, '/cx/settings', { themes: [{ key: 'x', name: 'X' }] })).status).toBe(403);
      const r = await c.put(LEAD, '/cx/settings', { themes: [{ key: 'trust', name: 'Trust' }, { key: 'value', name: 'Value for money' }] });
      expect(r.status).toBe(200); expect(r.body.themes.map((t: any) => t.key)).toEqual(['trust', 'value']);
      expect((await c.post(CX, '/cx/feedback', { kind: 'csat', client_id: client.client_id, score: 3, collected_via: 'call', why: 'Fine', theme: 'speed' })).status).toBe(400);
      await c.put(LEAD, '/cx/settings', { themes: [['trust', 'Trust'], ['communication', 'Communication'], ['speed', 'Speed'], ['documents', 'Documents'], ['payment', 'Payment'], ['personal_touch', 'Personal touch']].map(([key, name]) => ({ key, name })) });
    });
  });

  describe('The interaction log and client fields (11, 12, 13)', () => {
    let s: any;
    beforeAll(async () => { s = await newSale(62); });
    it('logs a conversation, and the last contact date updates itself', async () => {
      expect((await raw(`SELECT last_contact_at FROM clients WHERE id = $1`, [s.client_id]))[0].last_contact_at).toBeNull();
      const r = await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'whatsapp', summary: 'Asked about the survey plan', outcome: 'Sent the plan', themes: ['documents'] });
      expect(r.status).toBe(201); expect(r.body.themes).toEqual(['documents']);
      expect((await raw(`SELECT last_contact_at FROM clients WHERE id = $1`, [s.client_id]))[0].last_contact_at).not.toBeNull();
      // a note, or a booked wellness visit, is not contact
      const before = (await raw(`SELECT last_contact_at FROM clients WHERE id = $1`, [s.client_id]))[0].last_contact_at;
      await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'note', summary: 'Prefers calls after 5pm', at: new Date(Date.now() + 1000).toISOString() });
      await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'wellness_visit', wellness_status: 'booked', summary: 'Booked for Saturday', at: new Date(Date.now() + 2000).toISOString() });
      expect(String((await raw(`SELECT last_contact_at FROM clients WHERE id = $1`, [s.client_id]))[0].last_contact_at)).toBe(String(before));
      // the existing route counts too
      const log = (await c.get(CX, `/cx/clients/${s.client_id}/interactions`)).body.data; expect(log).toHaveLength(3);
    });
    it('records wellness visits with their outcome and an optional product interest', async () => {
      expect((await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'wellness_visit', summary: 'Visit' })).status).toBe(400);
      expect((await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'x1', wellness_status: 'completed' })).status).toBe(400);
      const r = await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'wellness_visit', wellness_status: 'completed', product_interest: 'Skin clinic', summary: 'Came with her husband' });
      expect(r.status).toBe(201);
      const p = (await c.get(CX, `/cx/clients/${s.client_id}/profile`)).body;
      expect(p.wellness.map((w: any) => [w.wellness_status, w.product_interest])).toContainEqual(['completed', 'Skin clinic']); expect(p.product_interest).toContain('Skin clinic');
    });
    it('keeps promise dates for payments only, and follow-ups open with their age until the client follows through', async () => {
      expect((await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'Pick up your documents', promise_date: future(5), follow_up_kind: 'pickup' })).status).toBe(400);
      expect((await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'Promised to pay', promise_date: past(2), follow_up_kind: 'payment' })).status).toBe(400);
      const pay = (await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'Promised to pay on the 20th', promise_date: future(5), follow_up_kind: 'payment' })).body;
      const pick = (await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'Told her the documents are ready', follow_up_kind: 'pickup' })).body;
      expect(pay.follow_up_status).toBe('notified'); expect(pick.promise_date).toBeNull();
      let open = (await c.get(CX, '/cx/follow-ups')).body.data.filter((x: any) => x.client_id === s.client_id);
      expect(open.map((x: any) => x.follow_up_kind).sort()).toEqual(['payment', 'pickup']); expect(open[0].days_open).toBe(0);
      await raw(`UPDATE interactions SET at = now() - interval '9 days' WHERE id = $1`, [pick.id]);
      open = (await c.get(CX, '/cx/follow-ups')).body.data.filter((x: any) => x.client_id === s.client_id);
      expect(open.find((x: any) => x.id === pick.id).days_open).toBe(9);
      expect((await c.post(CX, `/cx/interactions/${pick.id}/resolve`)).body.follow_up_status).toBe('resolved');
      expect((await c.post(CX, `/cx/interactions/${pick.id}/resolve`)).status).toBe(409);
      expect((await c.get(CX, '/cx/follow-ups')).body.data.filter((x: any) => x.client_id === s.client_id)).toHaveLength(1);
    });
    it('sets the HNI flag and diaspora or local tag, and a company can filter by them', async () => {
      const r = await c.patch(CX, `/cx/clients/${s.client_id}/fields`, { hni: true, residency: 'diaspora', payment_status: 'active_installment' });
      expect(r.body).toMatchObject({ hni: true, residency: 'diaspora', payment_status: 'active_installment' });
      expect((await c.patch(CX, `/cx/clients/${s.client_id}/fields`, { residency: 'moon' })).status).toBe(400);
      expect((await c.get(CX, '/clients')).body.data.find((x: any) => x.id === s.client_id)).toMatchObject({ hni: true, residency: 'diaspora' });
    });
    it('reminds CX when a client has gone quiet (sooner for HNI clients), once, and on birthdays', async () => {
      const a = await newSale(63), b = await newSale(64), d = await newSale(65);
      await raw(`UPDATE clients SET last_contact_at = now() - interval '5 months', hni = false WHERE id = $1`, [a.client_id]);
      await raw(`UPDATE clients SET last_contact_at = now() - interval '5 months', hni = true WHERE id = $1`, [b.client_id]);
      await raw(`UPDATE clients SET last_contact_at = now() - interval '7 months', hni = false WHERE id = $1`, [d.client_id]);
      const md = new Date().toISOString().slice(5, 10);
      await raw(`UPDATE clients SET profile = profile || jsonb_build_object('date_of_birth', $2::text) WHERE id = $1`, [a.client_id, `1985-${md}`]);
      const before = (await notes(CX, 'cx.checkin_due')).length;
      const r1: any = await inTenant(() => svc().runJobs());
      const titles = (await notes(CX, 'cx.checkin_due')).map((n: any) => n.title);
      expect(titles.length).toBeGreaterThan(before);
      const names = async (id: string) => (await raw(`SELECT name FROM clients WHERE id = $1`, [id]))[0].name;
      expect(titles).toContain(`Check in with ${await names(b.client_id)}`);          // HNI: 5 months is past 3
      expect(titles).toContain(`Check in with ${await names(d.client_id)}`);          // 7 months is past 6
      expect(titles).not.toContain(`Check in with ${await names(a.client_id)}`);      // 5 months is within 6
      expect(r1.birthdays).toBeGreaterThanOrEqual(1);
      expect((await notes(CX, 'cx.birthday')).map((n: any) => n.title)).toContain(`Birthday today: ${await names(a.client_id)}`);
      const r2: any = await inTenant(() => svc().runJobs());
      expect(r2.checkins).toBe(0); expect(r2.birthdays).toBe(0);                      // each is sent once
    });
  });

  describe('Reviews (14)', () => {
    it('records whether a client left a review, of what kind, and reports the conversion against the target', async () => {
      const a = await newSale(66), b = await newSale(67);
      expect((await c.post(CX, '/cx/reviews', { client_id: a.client_id, left_review: 'yes' })).status).toBe(400);                        // a review needs its type
      expect((await c.post(CX, '/cx/reviews', { client_id: a.client_id, left_review: 'yes', review_type: 'google', review_date: future(2) })).status).toBe(400);
      const y = await c.post(CX, '/cx/reviews', { client_id: a.client_id, left_review: 'yes', review_type: 'video', note: 'Said we kept our word' });
      expect(y.status).toBe(201); expect(y.body.review_date).toBeTruthy();
      expect((await c.post(CX, '/cx/reviews', { client_id: b.client_id, left_review: 'declined', note: 'Prefers privacy' })).status).toBe(201);
      const stats = (await c.get(CX, '/cx/reviews/stats')).body;
      expect(stats.left_yes).toBeGreaterThanOrEqual(1); expect(stats.declined).toBeGreaterThanOrEqual(1); expect(stats.target_pct).toBe(30); expect(typeof stats.conversion_pct).toBe('number');
      expect((await c.get(CX, `/cx/reviews?client_id=${a.client_id}`)).body.data[0]).toMatchObject({ left_review: 'yes', review_type: 'video' });
    });
  });

  describe('Property changes and the documentation tracker (7, 9, 10)', () => {
    let s: any;
    beforeAll(async () => { s = await newSale(68); });

    it('tells CX the first time a client pays and when the final payment clears, and opens the documentation clock', async () => {
      await c.webhook('plan.published', { sale_ref: s.sale_no, installments: [{ due_date: '2031-01-01', amount_kobo: Math.round(s.price_kobo / 2) }, { due_date: '2031-06-01', amount_kobo: s.price_kobo - Math.round(s.price_kobo / 2) }] });
      await c.webhook('payment.confirmed', { payment_id: `REL-${++seq}`, sale_ref: s.sale_no, amount_kobo: Math.round(s.price_kobo / 2) });
      expect((await notes(CX, 'cx.first_payment')).some((n: any) => n.title.includes('First payment received'))).toBe(true);
      expect((await raw(`SELECT count(*)::int AS n FROM documentation_cases WHERE sale_id = $1`, [s.id]))[0].n).toBe(0);
      await c.webhook('payment.confirmed', { payment_id: `REL-${++seq}`, sale_ref: s.sale_no, amount_kobo: s.price_kobo - Math.round(s.price_kobo / 2) });
      expect((await notes(CX, 'cx.final_payment')).some((n: any) => n.title.includes('Final payment cleared'))).toBe(true);
      expect((await notes(CX, 'cx.documentation_due')).length).toBeGreaterThanOrEqual(1);
      expect((await notes(ADMIN, 'documentation.due')).length).toBeGreaterThanOrEqual(1);       // Admin is asked to begin
      const cases = (await c.get(CX, `/cx/documentation?client_id=${s.client_id}`)).body.data;
      expect(cases).toHaveLength(1); expect(cases[0]).toMatchObject({ status: 'pending', untold_changes: 0 });
      expect(cases[0].days_left).toBeGreaterThanOrEqual(13); expect(cases[0].days_left).toBeLessThanOrEqual(14);
      expect((await raw(`SELECT payment_status FROM clients WHERE id = $1`, [s.client_id]))[0].payment_status).toBe('completed');
    });

    it('alerts CX when a plot changes, logs it against the client, and blocks "ready" until the client has been told', async () => {
      const edit = await c.patch(PROP, `/plots/${s.plot_id}`, { plot_number: `${s.plot_number}-R` });
      expect(edit.status).toBe(200);
      const open = (await c.get(CX, `/cx/changes?client_id=${s.client_id}&open=true`)).body.data;
      expect(open).toHaveLength(1); expect(open[0]).toMatchObject({ source: 'plot', informed_at: null }); expect(open[0].what).toContain('plot number changed');
      expect((await notes(CX, 'cx.property_changed')).length).toBeGreaterThanOrEqual(1); expect((await notes(LEAD, 'cx.property_changed')).length).toBeGreaterThanOrEqual(1);
      const dc = (await c.get(CX, `/cx/documentation?client_id=${s.client_id}`)).body.data[0];
      expect(dc.untold_changes).toBe(1);
      const start = await c.post(ADMIN, `/cx/documentation/${dc.id}/start`); expect(start.body.status).toBe('in_progress');
      const blocked = await c.post(ADMIN, `/cx/documentation/${dc.id}/ready`);
      expect(blocked.status).toBe(409); expect(JSON.stringify(blocked.body)).toMatch(/has not been told/);
      // CX tells the client: when, how, and who
      expect((await c.post(CX, `/cx/changes/${open[0].id}/inform`, { channel: 'pigeon' })).status).toBe(400);
      expect((await c.post(CX, `/cx/changes/${open[0].id}/inform`, { channel: 'call', at: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(400);
      const told = await c.post(CX, `/cx/changes/${open[0].id}/inform`, { channel: 'whatsapp', note: 'Sent the revised plan' });
      expect(told.body).toMatchObject({ informed_channel: 'whatsapp' }); expect(told.body.informed_at).toBeTruthy(); expect(told.body.informed_by).toBeTruthy();
      expect((await c.post(CX, `/cx/changes/${open[0].id}/inform`, { channel: 'call' })).status).toBe(409);
      expect((await raw(`SELECT summary FROM interactions WHERE client_id = $1 AND type = 'whatsapp'`, [s.client_id])).some((i: any) => i.summary.startsWith('Told the client about a change'))).toBe(true);
      expect((await c.post(ADMIN, `/cx/documentation/${dc.id}/ready`)).body.status).toBe('ready');
    });

    it('sends the milestone update, and records pick-up (which resolves the pick-up follow-up)', async () => {
      const dc = (await c.get(CX, `/cx/documentation?client_id=${s.client_id}`)).body.data[0];
      expect((await c.post(CX, `/cx/documentation/${dc.id}/update-client`, { done: 'Survey', remaining: 'Deed' })).status).toBe(409);       // already ready
      await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'Told her the documents are ready', follow_up_kind: 'pickup' });
      expect((await c.post(CX, `/cx/documentation/${dc.id}/collected`)).body.status).toBe('collected');
      expect((await c.get(CX, '/cx/follow-ups')).body.data.filter((x: any) => x.client_id === s.client_id)).toHaveLength(0);
    });

    it('runs the two-week clock: a reminder to CX and Admin at the one-week mark, and again when overdue', async () => {
      const n = await newSale(69);
      await c.webhook('plan.published', { sale_ref: n.sale_no, installments: [{ due_date: '2031-01-01', amount_kobo: n.price_kobo }] });
      await c.webhook('payment.confirmed', { payment_id: `REL-${++seq}`, sale_ref: n.sale_no, amount_kobo: n.price_kobo });
      const dc = (await c.get(CX, `/cx/documentation?client_id=${n.client_id}`)).body.data[0];
      const mine = async () => (await raw(`SELECT week_alert_at, overdue_alert_at FROM documentation_cases WHERE id = $1`, [dc.id]))[0];
      await inTenant(() => svc().runJobs(new Date(Date.now() + 3 * 86_400_000)));
      expect((await mine()).week_alert_at).toBeNull();                                      // day 3: nothing yet
      await inTenant(() => svc().runJobs(new Date(Date.now() + 8 * 86_400_000)));
      expect((await mine()).week_alert_at).not.toBeNull();                                  // past the one-week mark
      expect((await notes(CX, 'cx.documentation_week')).length).toBeGreaterThanOrEqual(1); expect((await notes(ADMIN, 'documentation.week')).length).toBeGreaterThanOrEqual(1);
      const stamp = String((await mine()).week_alert_at);
      await inTenant(() => svc().runJobs(new Date(Date.now() + 9 * 86_400_000)));
      expect(String((await mine()).week_alert_at)).toBe(stamp);                              // sent once
      const up = await c.post(CX, `/cx/documentation/${dc.id}/update-client`, { done: 'Survey plan', remaining: 'Deed of assignment' });
      expect(up.body.sms || up.body.email).toBeTruthy();
      expect((await raw(`SELECT count(*)::int AS n FROM outbound_messages WHERE related_type = 'documentation' AND related_id = $1`, [dc.id]))[0].n).toBeGreaterThanOrEqual(1);
      await inTenant(() => svc().runJobs(new Date(Date.now() + 15 * 86_400_000)));
      expect((await mine()).overdue_alert_at).not.toBeNull(); expect((await notes(CX, 'cx.documentation_overdue')).length).toBeGreaterThanOrEqual(1);
    });

    it('tells CX when a client falls behind on an installment, once', async () => {
      const n = await newSale(70);
      await c.webhook('plan.published', { sale_ref: n.sale_no, installments: [{ due_date: past(3), amount_kobo: Math.round(n.price_kobo / 2) }, { due_date: '2031-01-01', amount_kobo: n.price_kobo - Math.round(n.price_kobo / 2) }] });
      const r1: any = await inTenant(() => svc().runJobs());
      expect(r1.behind).toBeGreaterThanOrEqual(1);
      const name = (await raw(`SELECT name FROM clients WHERE id = $1`, [n.client_id]))[0].name;
      expect((await notes(CX, 'cx.behind_on_payment')).map((x: any) => x.title)).toContain(`Behind on payment: ${name}`);
      expect(((await inTenant(() => svc().runJobs())) as any).behind).toBe(0);
    });

    it('also logs a change when someone outside CX edits the client record, but not when CX does', async () => {
      const n = await newSale(71);
      const before = (await c.get(CX, `/cx/changes?client_id=${n.client_id}`)).body.data.length;
      await c.patch(CX, `/clients/${n.client_id}`, { email: `cx-edit${seq}@example.invalid` });
      expect((await c.get(CX, `/cx/changes?client_id=${n.client_id}`)).body.data.length).toBe(before);
      await c.patch(SALES, `/clients/${n.client_id}`, { address: '12 New Street, Lekki' });
      const after = (await c.get(CX, `/cx/changes?client_id=${n.client_id}`)).body.data;
      expect(after).toHaveLength(before + 1); expect(after[0]).toMatchObject({ source: 'client' }); expect(after[0].what).toContain('address');
    });
  });

  describe('One client profile and the monthly report (8, 19)', () => {
    it('gives everything about a client in one response, and hides identity from roles that do not need it', async () => {
      const s = await newSale(72);
      await c.post(CX, `/cx/clients/${s.client_id}/interactions`, { type: 'call', summary: 'Welcome call' });
      await c.post(CX, '/cx/feedback', { kind: 'csat', client_id: s.client_id, score: 5, collected_via: 'call', why: 'Warm welcome', theme: 'personal_touch' });
      await c.post(CX, '/cx/tickets', { channel: 'whatsapp', subject: 'Why is my plot number different', client_id: s.client_id, kind: 'complaint', complaint_type: 'change_not_communicated' });
      const p = (await c.get(CX, `/cx/clients/${s.client_id}/profile`)).body;
      expect(p).toMatchObject({ id: s.client_id, can_see_identity: true, residency: null });
      expect(p.sales).toHaveLength(1); expect(p.balance_kobo).toBe(s.price_kobo); expect(p.interactions).toHaveLength(1);
      expect(p.feedback[0]).toMatchObject({ score: 5, theme: 'personal_touch' }); expect(p.tickets[0]).toMatchObject({ kind: 'complaint', complaint_type: 'change_not_communicated' });
      expect(p).toHaveProperty('changes'); expect(p).toHaveProperty('documentation'); expect(p).toHaveProperty('reviews'); expect(p).toHaveProperty('wellness'); expect(p.has_nin).toBe(false);
      expect((await c.get(STAFF, `/cx/clients/${s.client_id}/profile`)).status).toBe(403);
      expect(JSON.stringify(p)).not.toContain('nin_enc');
    });

    it('reports a month with trends, complaints by type, repeat complainants, and a download', async () => {
      const month = new Date().toISOString().slice(0, 7);
      const r = (await c.get(CX, `/cx/reports/monthly?month=${month}`)).body;
      expect(r.trend).toHaveLength(4); expect(r.trend[3].month).toBe(month);
      expect(r.trend[3].tickets).toBeGreaterThan(0); expect(r.trend[3].whatsapp).toBeGreaterThan(0); expect(r.trend[3].complaints).toBeGreaterThan(0);
      expect(r.complaint_types.map((x: any) => x.type)).toContain('flooding'); expect(r.channels.map((x: any) => x.channel)).toContain('whatsapp');
      expect(r.themes.length).toBeGreaterThan(0); expect(r.reviews).toHaveProperty('conversion_pct');
      expect((await c.get(CX, '/cx/reports/monthly?month=2026-13')).status).toBe(400);
      const csv = await c.get(CX, `/cx/reports/monthly.csv?month=${month}`);
      expect(csv.status).toBe(200); expect(csv.headers['content-type']).toContain('text/csv'); expect(csv.text).toContain('Complaints'); expect(csv.text).toContain(month);
    });
  });
});
