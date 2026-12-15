import { boot, Ctx } from './helpers';

const SM = 'sales.manager@triconna.demo', SALES = 'sales1@triconna.demo', FIN = 'finance1@triconna.demo';
const F = (id: string, type: string, label: string, extra: any = {}) => ({ id, type, label, ...extra });
const PNG = (n = 0) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, n)]);
const PDF = (n = 0) => Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n'), Buffer.from(String(n))]);

describe('Form builder: links, branding, WhatsApp, pages, scale, file upload, quiz', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const mk = async (title: string, extra: any = {}) => (await c.post(SM, '/forms', { title, module: 'general', fields: [F('who', 'text', 'Your name', { required: true })], ...extra })).body;
  const publish = (id: string) => c.patch(SM, `/forms/${id}`, { status: 'published' });
  const send = (slug: string, answers: any) => c.http.post(`/public/forms/${slug}/submit`).send({ answers });
  const upImage = async (name = 'banner.png', n = 1) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(SM)}`).attach('file', PNG(n), name)).body.ref as string;

  it('gives each form a short readable link that stays put when the title changes and can be edited', async () => {
    const a = await mk('Site Visit Booking!');
    expect(a.slug).toBe('site-visit-booking');
    const b = await mk('Site visit booking');
    expect(b.slug).toBe('site-visit-booking-2');
    expect((await mk('New')).slug).toBe('new-form');                                                             // a reserved word is never a link
    // the title changes, the link does not
    expect((await c.patch(SM, `/forms/${a.id}`, { title: 'Inspection booking' })).body.slug).toBe('site-visit-booking');
    // a person with the right changes it; it must be well formed, free and not reserved
    expect((await c.patch(SALES, `/forms/${a.id}`, { slug: 'x-y-z' })).status).toBe(403);
    expect((await c.patch(SM, `/forms/${a.id}`, { slug: 'Has Space' })).status).toBe(400);
    expect((await c.patch(SM, `/forms/${a.id}`, { slug: 'admin' })).status).toBe(400);
    expect((await c.patch(SM, `/forms/${a.id}`, { slug: 'ab' })).status).toBe(400);
    expect((await c.patch(SM, `/forms/${a.id}`, { slug: b.slug })).status).toBe(409);
    expect((await c.patch(SM, `/forms/${a.id}`, { slug: 'book-a-visit' })).body.slug).toBe('book-a-visit');
    await publish(a.id);
    expect((await c.http.get('/public/forms/site-visit-booking')).status).toBe(404);                              // the old link no longer opens
    expect((await c.http.get('/public/forms/book-a-visit')).status).toBe(200);
    // the short address opens a page for a published form and says so for one that is not
    const page = await c.http.get('/form/book-a-visit');
    expect(page.status).toBe(200); expect(page.text).toContain('data-triop-form="book-a-visit"'); expect(page.text).toContain('Inspection booking');
    expect((await c.http.get('/form/site-visit-booking-2')).status).toBe(404);
    expect((await c.get(SM, '/forms')).body.data.filter((x: any) => x.slug === 'book-a-visit')).toHaveLength(1);
  });

  it('opens WhatsApp from a button or after sending, with the message filled in', async () => {
    expect((await c.post(SM, '/forms', { title: 'Bad number', module: 'general', settings: { whatsapp: { number: '12', show_button: true } } })).status).toBe(400);
    expect((await c.post(SM, '/forms', { title: 'Bad token', module: 'general', fields: [F('who', 'text', 'Name')], settings: { whatsapp: { number: '08031234567', message: 'Hi {nobody}' } } })).status).toBe(400);
    const f = await mk('WhatsApp enquiry', { settings: { whatsapp: { number: '0803 123 4567', message: 'Hello, I am {who}. I filled in {form}.', show_button: true, button_label: 'Talk to us', redirect: true, delay: 2 } } });
    await publish(f.id);
    const info = (await c.http.get(`/public/forms/${f.slug}`)).body;
    expect(info.whatsapp.label).toBe('Talk to us');
    expect(info.whatsapp.url).toBe('https://wa.me/2348031234567?text=' + encodeURIComponent('Hello, I am . I filled in WhatsApp enquiry.'));
    const r = await send(f.slug, { who: 'Ngozi Eze' });
    expect(r.status).toBe(201);
    expect(r.body.whatsapp_url).toBe('https://wa.me/2348031234567?text=' + encodeURIComponent('Hello, I am Ngozi Eze. I filled in WhatsApp enquiry.'));
    expect(r.body.redirect).toEqual({ url: r.body.whatsapp_url, delay: 2 });
    // without the redirect switched on, the visitor stays but still gets the link
    await c.patch(SM, `/forms/${f.id}`, { settings: { whatsapp: { number: '0803 123 4567', message: 'Hi', show_button: false, redirect: false } } });
    const r2 = await send(f.slug, { who: 'Ada' });
    expect(r2.body.redirect).toBeNull(); expect(r2.body.whatsapp_url).toContain('https://wa.me/2348031234567');
    expect((await c.http.get(`/public/forms/${f.slug}`)).body.whatsapp).toBeUndefined();
  });

  it('keeps branding with the form: colours, fonts, a banner and a logo that the public can see', async () => {
    const f = await mk('Branded form');
    expect((await c.patch(SM, `/forms/${f.id}`, { settings: { theme: { page_bg: 'green' } } })).status).toBe(400);
    expect((await c.patch(SM, `/forms/${f.id}`, { settings: { theme: { font: 'comic' } } })).status).toBe(400);
    expect((await c.patch(SM, `/forms/${f.id}`, { settings: { theme: { header_height: 5000 } } })).status).toBe(400);
    const ref = await upImage('banner.png', 1), logoRef = await upImage('logo.png', 2);
    const g = (await c.patch(SM, `/forms/${f.id}`, { settings: { theme: { header_image: { file_ref: ref }, logo: { file_ref: logoRef }, logo_size: 64, header_height: 180, header_fit: 'cover', header_position: 'top', button_bg: '#0B5D2A', page_bg: '#F4F8F5', font: 'georgia', title_size: 32 } } })).body;
    const banner = g.settings.theme.header_image.file_id;
    expect(banner).toMatch(/^[0-9a-f-]{36}$/); expect(g.settings.theme.header_image.file_ref).toBeUndefined();
    await publish(f.id);
    const info = (await c.http.get(`/public/forms/${f.slug}`)).body;
    expect(info.theme).toMatchObject({ button_bg: '#0B5D2A', font_family: expect.stringContaining('Georgia'), header_image: `/public/forms/${f.slug}/asset/${banner}`, logo_size: 64 });
    const img = await c.http.get(info.theme.header_image);
    expect(img.status).toBe(200); expect(img.headers['content-type']).toBe('image/png');
    expect((await c.http.get(`/public/forms/${f.slug}/asset/${g.settings.theme.logo.file_id}`)).status).toBe(200);
    expect((await c.http.get(`/public/forms/${f.slug}/asset/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
    // a form cannot show another form's picture
    const other = await mk('Other form'); await publish(other.id);
    expect((await c.http.get(`/public/forms/${other.slug}/asset/${banner}`)).status).toBe(404);
    // a PDF is not a banner
    const pdf = (await c.http.post('/files').set('authorization', `Bearer ${await c.as(SM)}`).attach('file', PDF(3), 'x.pdf')).body.ref;
    expect((await c.patch(SM, `/forms/${f.id}`, { settings: { theme: { logo: { file_ref: pdf } } } })).status).toBe(400);
    // replacing the banner deletes the old one
    const ref2 = await upImage('banner2.png', 5);
    const h = (await c.patch(SM, `/forms/${f.id}`, { settings: { theme: { ...g.settings.theme, header_image: { file_ref: ref2 } } } })).body;
    expect(h.settings.theme.header_image.file_id).not.toBe(banner);
    expect((await c.http.get(`/public/forms/${f.slug}/asset/${banner}`)).status).toBe(404);
    // a copy of the form keeps the colours but not the pictures
    const copy = (await c.post(SM, `/forms/${f.id}/duplicate`)).body;
    expect(copy.settings.theme.button_bg).toBe('#0B5D2A'); expect(copy.settings.theme.header_image).toBeNull();
  });

  it('has pages and sections, a rating scale and answers are checked on the server', async () => {
    const f = await mk('Survey with pages', { fields: [F('intro', 'section', 'About you', { help: 'Two quick questions' }), F('who', 'text', 'Name', { required: true }), F('p2', 'page_break', 'Your visit', { help: 'How was it?' }),
      F('rating', 'linear_scale', 'How was your visit?', { required: true, scale: { min: 1, max: 5, min_label: 'Poor', max_label: 'Great' } }), F('p3', 'page_break', 'Last bit'), F('why', 'textarea', 'Anything else?')] });
    expect((await c.patch(SM, `/forms/${f.id}`, { fields: [F('s', 'linear_scale', 'Bad scale', { scale: { min: 1, max: 20 } })] })).status).toBe(400);
    expect((await c.patch(SM, `/forms/${f.id}`, { fields: [F('s', 'linear_scale', 'No scale')] })).status).toBe(400);
    await publish(f.id);
    const info = (await c.http.get(`/public/forms/${f.slug}`)).body;
    expect(info.fields.map((x: any) => x.type)).toEqual(['section', 'text', 'page_break', 'linear_scale', 'page_break', 'textarea']);
    expect(info.fields[3].scale).toMatchObject({ min: 1, max: 5, min_label: 'Poor' });
    expect((await send(f.slug, { who: 'A' })).status).toBe(400);                                                  // the rating is required
    expect((await send(f.slug, { who: 'A', rating: 6 })).status).toBe(400);
    expect((await send(f.slug, { who: 'A', rating: 2.5 })).status).toBe(400);
    expect((await send(f.slug, { who: 'A', rating: 4, why: 'Fine' })).status).toBe(201);
    const subs = (await c.get(SM, `/forms/${f.id}/submissions`)).body.data;
    expect(subs[0].data.find((d: any) => d.id === 'rating').value).toBe(4);
    expect(subs[0].data.map((d: any) => d.id)).not.toContain('intro');
  });

  it('takes uploaded files: right kind and size only, kept private to the form, opened by those who read responses', async () => {
    const f = await mk('Application', { fields: [F('who', 'text', 'Name', { required: true }), F('photo', 'file_upload', 'Passport photo', { required: true, file: { kinds: 'image', max_mb: 1 } }), F('cv', 'file_upload', 'CV', { file: { kinds: 'document' } })] });
    const up = (slug: string, field: string, buf: Buffer, name: string) => c.http.post(`/public/forms/${slug}/upload/${field}`).attach('file', buf, name);
    expect((await up(f.slug, 'photo', PNG(), 'me.png')).status).toBe(404);                                       // a draft takes nothing
    await publish(f.id);
    expect((await up(f.slug, 'nope', PNG(), 'me.png')).status).toBe(404);
    expect((await up(f.slug, 'photo', PDF(), 'me.pdf')).status).toBe(400);                                        // a picture is asked for
    expect((await up(f.slug, 'cv', PNG(), 'me.png')).status).toBe(400);                                           // a document is asked for
    expect((await up(f.slug, 'photo', Buffer.concat([PNG(), Buffer.alloc(1.2 * 1048576)]), 'big.png')).status).toBe(400);
    expect((await up(f.slug, 'photo', Buffer.from('<html><script>1</script>'), 'x.html')).status).toBe(415);
    const ok = await up(f.slug, 'photo', PNG(7), 'me.png');
    expect(ok.status).toBe(201); expect(ok.body).toMatchObject({ name: 'me.png' }); const id = ok.body.upload_id;
    expect((await send(f.slug, { who: 'Ada' })).status).toBe(400);                                                // the photo is required
    expect((await send(f.slug, { who: 'Ada', photo: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);  // not an upload of this form
    // another form cannot claim this upload
    const g = await mk('Other application', { fields: [F('photo', 'file_upload', 'Photo')] }); await publish(g.id);
    expect((await send(g.slug, { photo: id })).status).toBe(400);
    const r = await send(f.slug, { who: 'Ada', photo: id });
    expect(r.status).toBe(201);
    expect((await send(f.slug, { who: 'Again', photo: id })).status).toBe(400);                                   // an upload is used once
    const subs = (await c.get(SM, `/forms/${f.id}/submissions`)).body.data;
    expect(subs[0].data.find((d: any) => d.id === 'photo').value).toMatchObject({ file_id: id, name: 'me.png' });
    expect((await c.http.get(`/files/${id}/download`).set('authorization', `Bearer ${await c.as(SM)}`)).status).toBe(200);
    expect((await c.http.get(`/files/${id}/download`).set('authorization', `Bearer ${await c.as(FIN)}`)).status).toBe(200);   // finance may read forms
    expect((await c.http.get(`/files/${id}/download`)).status).toBe(401);
    expect((await c.get(SM, `/forms/${f.id}/submissions.csv`)).text).toContain('me.png');
  });

  it('runs a quiz: marks the answers, shows the score the form allows and keeps each result', async () => {
    const fields = [F('who', 'text', 'Name', { required: true }), F('q1', 'radio', 'Capital of Nigeria?', { options: ['Lagos', 'Abuja'], correct: ['Abuja'], points: 2, required: true }),
      F('q2', 'checkboxes', 'Pick the primes', { options: ['2', '3', '4', '5'], correct: ['2', '3', '5'], points: 3 }), F('q3', 'linear_scale', 'Pick 4', { scale: { min: 1, max: 5 }, correct: ['4'], points: 1 }),
      F('q4', 'text', 'Colour of a plot sign?', { correct: ['green', 'Green plot'], points: 2 })];
    expect((await c.post(SM, '/forms', { title: 'Q bad', module: 'general', fields: [F('a', 'radio', 'A', { options: ['x'], correct: ['y'], points: 1 })] })).status).toBe(400);
    expect((await c.post(SM, '/forms', { title: 'Q nopoints', module: 'general', fields: [F('a', 'radio', 'A', { options: ['x'], correct: ['x'] })] })).status).toBe(400);
    expect((await c.post(SM, '/forms', { title: 'Q on date', module: 'general', fields: [F('a', 'date', 'A', { correct: ['x'], points: 1 })] })).status).toBe(400);
    const f = await mk('Product knowledge quiz', { fields, settings: { quiz: { enabled: true, show_result: 'score_answers', pass_percent: 60 } } });
    const noKey = await mk('Quiz without key', { fields: [F('a', 'text', 'A')], settings: { quiz: { enabled: true } } });
    expect((await publish(noKey.id)).status).toBe(400);
    expect((await publish(f.id)).status).toBe(200);
    const info = (await c.http.get(`/public/forms/${f.slug}`)).body;
    expect(JSON.stringify(info)).not.toContain('"correct"'); expect(info.fields.find((x: any) => x.id === 'q1').points).toBe(2); expect(info.quiz).toEqual({ show_result: 'score_answers' });
    const r = await send(f.slug, { who: 'Ngozi', q1: 'Abuja', q2: ['2', '3'], q3: 4, q4: ' GREEN ' });
    expect(r.status).toBe(201);
    expect(r.body.quiz).toMatchObject({ score: 5, max: 8, percent: 63, passed: true });                          // q1 2 + q3 1 + q4 2; q2 incomplete
    expect(r.body.quiz.review.find((x: any) => x.label === 'Pick the primes')).toMatchObject({ correct: false, awarded: 0, points: 3, right_answer: ['2', '3', '5'] });
    const r2 = await send(f.slug, { who: 'Ada', q1: 'Lagos' });                                                   // q2..q4 left empty still count out of the total
    expect(r2.body.quiz).toMatchObject({ score: 0, max: 8, percent: 0, passed: false });
    const subs = (await c.get(SM, `/forms/${f.id}/submissions`)).body.data;
    expect(subs.map((s: any) => [Number(s.score), Number(s.max_score)]).sort()).toEqual([[0, 8], [5, 8]]);
    const best = subs.find((s: any) => Number(s.score) === 5);
    expect(best.data.find((d: any) => d.id === 'q2')).toMatchObject({ correct: false, awarded: 0, points: 3 });
    expect(best.data.find((d: any) => d.id === 'q1')).toMatchObject({ correct: true, awarded: 2 });
    const csv = (await c.get(SM, `/forms/${f.id}/submissions.csv`)).text.split('\n');
    expect(csv[0]).toContain('Score,Out of,Percent'); expect(csv.some((l) => l.includes(',5,8,63,'))).toBe(true);
    // the form can keep the score to itself
    await c.patch(SM, `/forms/${f.id}`, { settings: { quiz: { enabled: true, show_result: 'none' } } });
    const r3 = await send(f.slug, { who: 'Eze', q1: 'Abuja' });
    expect(r3.body.quiz).toBeUndefined();
    expect(Number((await c.get(SM, `/forms/${f.id}/submissions`)).body.data[0].score)).toBe(2);                   // but it is still kept for the team
  });

  it('a question that was not shown does not count in the quiz', async () => {
    const f = await mk('Conditional quiz', { fields: [F('type', 'radio', 'Type', { options: ['A', 'B'], required: true }), F('qa', 'text', 'A question', { correct: ['x'], points: 5, show_if: { match: 'all', rules: [{ field: 'type', op: 'is', value: 'A' }] } })], settings: { quiz: { enabled: true } } });
    await publish(f.id);
    expect((await send(f.slug, { type: 'B', qa: 'x' })).body.quiz).toMatchObject({ score: 0, max: 0 });
    expect((await send(f.slug, { type: 'A', qa: 'x' })).body.quiz).toMatchObject({ score: 5, max: 5 });
  });
});
