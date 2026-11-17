import { boot, Ctx } from './helpers';

const SM = 'sales.manager@triconna.demo', CXL = 'cxlead@triconna.demo', SALES = 'sales1@triconna.demo', FIN = 'finance1@triconna.demo', COO = 'coo@triconna.demo';

const F = (id: string, type: string, label: string, extra: any = {}) => ({ id, type, label, ...extra });

describe('Form builder', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const pub = (slug: string) => c.http.get(`/public/forms/${slug}`);
  const send = (slug: string, answers: any, extra: any = {}) => c.http.post(`/public/forms/${slug}/submit`).send({ answers, ...extra });

  it('builds a form for a module, keeps it private until published, and refuses a bad design', async () => {
    expect((await c.post(SALES, '/forms', { title: 'Nope', module: 'crm' })).status).toBe(403);
    expect((await c.post(SM, '/forms', { title: 'Bad', module: 'nowhere' })).status).toBe(400);
    expect((await c.post(SM, '/forms', { title: 'Dup ids', module: 'crm', fields: [F('a', 'text', 'A'), F('a', 'text', 'B')] })).status).toBe(400);
    expect((await c.post(SM, '/forms', { title: 'Empty choice', module: 'crm', fields: [F('a', 'select', 'A')] })).status).toBe(400);
    expect((await c.post(SM, '/forms', { title: 'Wrong map', module: 'crm', settings: { action: 'none' }, fields: [F('a', 'text', 'A', { map: 'name' })] })).status).toBe(400);
    const f = (await c.post(SM, '/forms', { title: 'Site visit booking', module: 'crm', fields: [F('who', 'text', 'Your name', { required: true })] })).body;
    expect(f).toMatchObject({ title: 'Site visit booking', module: 'crm', status: 'draft', submission_count: 0 });
    expect(f.slug).toMatch(/^[0-9a-f]{12}$/);
    expect((await pub(f.slug)).status).toBe(404);                                                          // a draft has no public page
    expect((await send(f.slug, { who: 'x' })).status).toBe(404);
    expect((await c.get(SM, '/forms?module=crm')).body.data.map((x: any) => x.id)).toContain(f.id);
    expect((await c.get(SM, '/forms?module=hr')).body.data.map((x: any) => x.id)).not.toContain(f.id);
    expect((await c.get(FIN, `/forms/${f.id}`)).status).toBe(200);                                         // view only for finance
    expect((await c.patch(FIN, `/forms/${f.id}`, { title: 'Hijack' })).status).toBe(403);
    // an empty form cannot be published
    const empty = (await c.post(SM, '/forms', { title: 'Empty', module: 'crm' })).body;
    expect((await c.patch(SM, `/forms/${empty.id}`, { status: 'published' })).status).toBe(400);
  });

  it('shows a published form publicly, validates answers, keeps submissions and notifies', async () => {
    const fields = [F('h1', 'heading', 'Tell us about you'), F('name', 'text', 'Full name', { required: true }), F('email', 'email', 'Email'), F('phone', 'phone', 'Phone'),
      F('age', 'number', 'Age'), F('when', 'date', 'Preferred date'), F('type', 'select', 'Plot type', { options: ['Residential', 'Commercial'], required: true }),
      F('extras', 'checkboxes', 'Extras', { options: ['Photos', 'Pickup', 'Lunch'] }), F('agree', 'checkbox', 'I agree', { required: true })];
    const f = (await c.post(SM, '/forms', { title: 'Visit booking', module: 'crm', fields, settings: { submit_label: 'Book it', success_message: 'Booked!' } })).body;
    expect((await c.patch(SM, `/forms/${f.id}`, { status: 'published' })).body.status).toBe('published');
    const page = (await pub(f.slug)).body;
    expect(page).toMatchObject({ title: 'Visit booking', closed: false, submit_label: 'Book it' });
    expect(page.fields.map((x: any) => x.id)).toContain('extras');
    expect(JSON.stringify(page)).not.toContain('"map"');
    const ok = { name: 'Ngozi Eze', email: 'ngozi@mail.example', phone: '08031112222', age: '34', when: '2027-03-01', type: 'Commercial', extras: ['Photos', 'Lunch'], agree: true };
    for (const [k, v] of [['name', ''], ['email', 'not-an-email'], ['phone', '123'], ['age', 'abc'], ['when', 'tomorrow'], ['type', 'Industrial'], ['extras', ['Boat']], ['agree', false]] as any) {
      expect((await send(f.slug, { ...ok, [k]: v })).status).toBe(400);
    }
    const r = await send(f.slug, { ...ok, ignored: 'x' });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ received: true, message: 'Booked!' });
    expect((await send(f.slug, ok, { website: 'http://spam' })).status).toBe(201);                       // a bot: thanked, nothing kept
    const subs = (await c.get(SM, `/forms/${f.id}/submissions`)).body.data;
    expect(subs).toHaveLength(1);
    expect(subs[0].data.find((d: any) => d.id === 'extras').value).toEqual(['Photos', 'Lunch']);
    expect(subs[0].data.find((d: any) => d.id === 'age').value).toBe(34);
    expect(subs[0].data.find((d: any) => d.id === 'ignored')).toBeUndefined();
    expect((await c.get(SM, `/forms/${f.id}`)).body.submission_count).toBe(1);
    expect((await c.get(SM, '/notifications')).body.data.some((n: any) => n.type === 'form.submitted' && n.link.form_id === f.id)).toBe(true);
    // review, export, remove
    expect((await c.patch(SM, `/forms/${f.id}/submissions/${subs[0].id}`, { status: 'reviewed' })).body.status).toBe('reviewed');
    const csv = await c.get(SM, `/forms/${f.id}/submissions.csv`);
    expect(csv.text.split('\n')[0]).toBe('Submitted,Status,Full name,Email,Phone,Age,Preferred date,Plot type,Extras,I agree');
    expect(csv.text).toContain('Ngozi Eze'); expect(csv.text).toContain('Photos; Lunch');
    expect((await c.delete(FIN, `/forms/${f.id}/submissions/${subs[0].id}`)).status).toBe(403);
    expect((await c.delete(SM, `/forms/${f.id}/submissions/${subs[0].id}`)).status).toBe(200);
    // close, then delete
    await c.patch(SM, `/forms/${f.id}`, { status: 'closed', settings: { closed_message: 'Bookings are closed.' } });
    expect((await pub(f.slug)).body).toMatchObject({ closed: true, message: 'Bookings are closed.' });
    expect((await send(f.slug, ok)).status).toBe(404);
    const dup = (await c.post(SM, `/forms/${f.id}/duplicate`)).body;
    expect(dup.title).toBe('Visit booking (copy)'); expect(dup.status).toBe('draft'); expect(dup.slug).not.toBe(f.slug);
    expect((await c.delete(SM, `/forms/${f.id}`)).status).toBe(200);
    expect((await pub(f.slug)).status).toBe(404);
    expect((await c.get(SM, `/forms/${f.id}`)).status).toBe(404);
    expect((await c.get(COO, '/audit?action=form.deleted')).body.data.length).toBe(1);
  });

  it('can create a CRM lead or a CX ticket from a submission', async () => {
    const lead = (await c.post(SM, '/forms', { title: 'Plot enquiry', module: 'crm', settings: { action: 'crm_lead' }, fields: [
      F('n', 'text', 'Name', { required: true, map: 'name' }), F('p', 'phone', 'Phone', { map: 'phone' }), F('l', 'text', 'Where do you live', { map: 'location' }),
      F('r', 'radio', 'Ready for inspection now?', { options: ['Yes', 'No'], map: 'ready' }), F('b', 'number', 'Budget (₦)', { map: 'budget' }), F('note', 'textarea', 'Anything else') ] })).body;
    // linking is checked before publishing
    const half = (await c.post(SM, '/forms', { title: 'No name', module: 'crm', settings: { action: 'crm_lead' }, fields: [F('p', 'phone', 'Phone', { map: 'phone' })] })).body;
    expect((await c.patch(SM, `/forms/${half.id}`, { status: 'published' })).status).toBe(400);
    await c.patch(SM, `/forms/${lead.id}`, { status: 'published' });
    expect((await send(lead.slug, { n: 'Form Lead', p: '08034445555', l: 'Ikeja', r: 'Yes', b: '5000000', note: 'Call after 5' })).status).toBe(201);
    const created = (await c.get(SM, '/leads?q=Form%20Lead')).body.data[0];
    expect(created).toMatchObject({ name: 'Form Lead', location: 'Ikeja', ready_for_inspection: true, campaign: 'Plot enquiry', source: 'website', budget_kobo: 500_000_000 });
    const sub = (await c.get(SM, `/forms/${lead.id}/submissions`)).body.data[0];
    expect(sub.result.lead_id).toBe(created.id);
    // a failing action is kept with the submission instead of being lost
    expect((await send(lead.slug, { n: 'No Contact Lead' })).status).toBe(201);
    const failed = (await c.get(SM, `/forms/${lead.id}/submissions`)).body.data.find((s: any) => s.data.some((d: any) => d.value === 'No Contact Lead'));
    expect(failed.result.error).toBeTruthy();

    const tk = (await c.post(CXL, '/forms', { title: 'Report a problem', module: 'cx', settings: { action: 'cx_ticket' }, fields: [
      F('s', 'text', 'What is wrong', { required: true, map: 'subject' }), F('d', 'textarea', 'Details', { map: 'description' }), F('nm', 'text', 'Your name', { map: 'client_name' }), F('ph', 'phone', 'Your phone', { map: 'client_phone' }), F('pl', 'text', 'Plot number') ] })).body;
    expect((await c.patch(CXL, `/forms/${tk.id}`, { status: 'published' })).status).toBe(200);
    expect((await send(tk.slug, { s: 'Allocation letter missing', d: 'Paid in full in March', nm: 'Tunde Bello', ph: '08036667777', pl: 'B12' })).status).toBe(201);
    const t = (await c.get(CXL, '/cx/tickets?q=Allocation%20letter')).body.data[0];
    expect(t).toMatchObject({ subject: 'Allocation letter missing', channel: 'web', requester_name: 'Tunde Bello' });
    expect(String(t.description ?? '')).toContain('Plot number: B12');
  });
});
