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
    expect(f.slug).toBe('site-visit-booking');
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

  describe('conditional logic, redirects and the Meta Pixel', () => {
    // Each submission comes from its own visitor address, so the public form's limit of 20 a minute per address is not what these tests measure.
    let visitor = 0;
    const send = (slug: string, answers: any, extra: any = {}) => c.http.post(`/public/forms/${slug}/submit`).set('X-Forwarded-For', `10.77.${Math.floor(visitor / 250)}.${(visitor++ % 250) + 1}`).send({ answers, ...extra });
    const publish = async (title: string, fields: any[], settings: any = {}) => {
      const f = (await c.post(SM, '/forms', { title, module: 'general', fields, settings })).body;
      expect((await c.patch(SM, `/forms/${f.id}`, { status: 'published' })).status).toBe(200);
      return f;
    };
    const walkIn = [F('walkin', 'radio', 'Are you a walk-in client?', { options: ['Yes', 'No'], required: true }),
      F('who', 'text', 'Who received you?', { required: true, show_if: { rules: [{ field: 'walkin', op: 'is', value: 'Yes' }] } }),
      F('ref', 'text', 'Referral code', { required: true, show_if: { rules: [{ field: 'walkin', op: 'is', value: 'No' }] } })];

    it('asks only the questions whose conditions hold, and ignores answers to the others', async () => {
      const f = await publish('Walk-in or not', walkIn);
      expect((await pub(f.slug)).body.fields.find((x: any) => x.id === 'who').show_if.rules[0]).toMatchObject({ field: 'walkin', op: 'is', value: 'Yes' });
      expect((await send(f.slug, { walkin: 'Yes' })).status).toBe(400);                                       // "Who received you?" is now required
      expect((await send(f.slug, { walkin: 'Yes', who: 'Tola' })).status).toBe(201);                         // the referral code is not asked
      expect((await send(f.slug, { walkin: 'No' })).status).toBe(400);
      expect((await send(f.slug, { walkin: 'No', ref: 'TRC1', who: 'ignored' })).status).toBe(201);
      const subs = (await c.get(SM, `/forms/${f.id}/submissions`)).body.data;
      const mine = subs.find((x: any) => x.data.some((d: any) => d.id === 'ref'));
      expect(mine.data.map((d: any) => d.id).sort()).toEqual(['ref', 'walkin']);                              // the hidden answer was dropped
    });

    it('supports several rules, "any" or "all", and a question that depends on a hidden one', async () => {
      const f = await publish('Chained', [F('a', 'select', 'Plan', { options: ['Cash', 'Instalment'], required: true }), F('n', 'number', 'Months', { show_if: { rules: [{ field: 'a', op: 'is', value: 'Instalment' }] }, required: true }),
        F('big', 'text', 'Why so long?', { required: true, show_if: { match: 'all', rules: [{ field: 'a', op: 'is', value: 'Instalment' }, { field: 'n', op: 'gt', value: '12' }] } }),
        F('any', 'text', 'Either', { required: true, show_if: { match: 'any', rules: [{ field: 'a', op: 'is', value: 'Cash' }, { field: 'n', op: 'lt', value: '3' }] } })]);
      expect((await send(f.slug, { a: 'Cash' })).status).toBe(400);                                           // "Either" shows for Cash
      expect((await send(f.slug, { a: 'Cash', any: 'x' })).status).toBe(201);
      expect((await send(f.slug, { a: 'Instalment', n: 6 })).status).toBe(201);                              // 6 months: neither "big" nor "any"
      expect((await send(f.slug, { a: 'Instalment', n: 24 })).status).toBe(400);                             // 24 months: "big" is required
      expect((await send(f.slug, { a: 'Instalment', n: 24, big: 'plot size' })).status).toBe(201);
    });

    it('refuses conditions that point at a question below, at one that does not exist, or with no value', async () => {
      const mk = (fields: any[]) => c.post(SM, '/forms', { title: 'Bad logic', module: 'general', fields });
      expect((await mk([F('b', 'text', 'B', { show_if: { rules: [{ field: 'a', op: 'is', value: 'x' }] } }), F('a', 'text', 'A')])).status).toBe(400);
      expect((await mk([F('b', 'text', 'B', { show_if: { rules: [{ field: 'nope', op: 'is', value: 'x' }] } })])).status).toBe(400);
      expect((await mk([F('a', 'text', 'A'), F('b', 'text', 'B', { show_if: { rules: [{ field: 'a', op: 'is' }] } })])).status).toBe(400);
      expect((await mk([F('a', 'text', 'A'), F('b', 'text', 'B', { show_if: { rules: [{ field: 'a', op: 'not_empty' }] } })])).status).toBe(201);
    });

    it('sends people to a link after they submit, by answer where rules say so, and refuses unsafe links', async () => {
      expect((await c.post(SM, '/forms', { title: 'Bad link', module: 'general', fields: walkIn, settings: { redirect: { type: 'url', url: 'javascript:alert(1)' } } })).status).toBe(400);
      expect((await c.post(SM, '/forms', { title: 'Bad link', module: 'general', fields: walkIn, settings: { redirect: { type: 'url', url: 'not a link' } } })).status).toBe(400);
      expect((await c.post(SM, '/forms', { title: 'Bad rule', module: 'general', fields: walkIn, settings: { redirect_rules: [{ when: { field: 'gone', op: 'is', value: 'x' }, to: { type: 'url', url: 'https://example.org' } }] } })).status).toBe(400);
      const f = await publish('Join the group', walkIn.slice(0, 1), { redirect: { type: 'url', url: 'https://chat.whatsapp.com/ABC123', delay: 5 },
        redirect_rules: [{ when: { field: 'walkin', op: 'is', value: 'No' }, to: { type: 'url', url: 'https://example.org/online-buyers' } }] });
      expect(JSON.stringify((await pub(f.slug)).body)).not.toContain('whatsapp');                              // targets are not shown before submitting
      const yes = await send(f.slug, { walkin: 'Yes' }); expect(yes.body.redirect).toEqual({ url: 'https://chat.whatsapp.com/ABC123', delay: 5 });
      const no = await send(f.slug, { walkin: 'No' }); expect(no.body.redirect.url).toBe('https://example.org/online-buyers');
      const plain = await publish('No redirect', walkIn.slice(0, 1)); expect((await send(plain.slug, { walkin: 'Yes' })).body.redirect).toBeNull();
    });

    it('sends people to a file kept with the form, and only that form\'s own file', async () => {
      const token = await c.as(SM);
      const up = await c.http.post('/files').set('authorization', `Bearer ${token}`).attach('file', Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'), { filename: 'brochure.pdf', contentType: 'application/pdf' });
      expect(up.status).toBe(201);
      const f = await publish('Get the brochure', walkIn.slice(0, 1), { redirect: { type: 'file', file_ref: up.body.ref } });
      const saved = (await c.get(SM, `/forms/${f.id}`)).body.settings.redirect;
      expect(saved).toMatchObject({ type: 'file', file_name: 'brochure.pdf' }); expect(saved.file_id).toBeTruthy(); expect(saved.file_ref).toBeUndefined();
      const r = (await send(f.slug, { walkin: 'Yes' })).body.redirect; expect(r.url).toBe(`/public/forms/${f.slug}/file/${saved.file_id}`);
      const file = await c.http.get(r.url); expect(file.status).toBe(200); expect(String(file.headers['content-type'])).toContain('application/pdf'); expect(String(file.headers['content-disposition'])).toContain('brochure.pdf');
      const other = await publish('Other form', walkIn.slice(0, 1));
      expect((await c.http.get(`/public/forms/${other.slug}/file/${saved.file_id}`)).status).toBe(404);          // another form cannot hand out this file
      expect((await c.http.get(`/public/forms/${f.slug}/file/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`)).status).toBe(404);
      expect((await c.patch(SM, `/forms/${f.id}`, { settings: { redirect: { type: 'file', file_id: '11111111-1111-4111-8111-111111111111' } } })).status).toBe(400);   // not this form's file
      const dup = (await c.post(SM, `/forms/${f.id}/duplicate`)).body; expect((await c.get(SM, `/forms/${dup.id}`)).body.settings.redirect).toBeNull();           // the copy must choose its own
    });

    it('carries the Meta Pixel to the public page only when it is set, and checks it', async () => {
      expect((await c.post(SM, '/forms', { title: 'Bad pixel', module: 'general', fields: walkIn.slice(0, 1), settings: { meta_pixel: { pixel_id: 'abc"><script>' } } })).status).toBe(400);
      expect((await c.post(SM, '/forms', { title: 'Bad event', module: 'general', fields: walkIn.slice(0, 1), settings: { meta_pixel: { pixel_id: '123456789012345', event: 'Purchase' } } })).status).toBe(400);
      const f = await publish('Tracked', walkIn.slice(0, 1), { meta_pixel: { pixel_id: '123456789012345', event: 'CompleteRegistration' } });
      expect((await pub(f.slug)).body.meta_pixel).toEqual({ pixel_id: '123456789012345', event: 'CompleteRegistration' });
      const plain = await publish('Untracked', walkIn.slice(0, 1)); expect((await pub(plain.slug)).body.meta_pixel).toBeNull();
      const off = await publish('Pixel off', walkIn.slice(0, 1), { meta_pixel: { pixel_id: '' } }); expect((await pub(off.slug)).body.meta_pixel).toBeNull();
    });
  });
});
