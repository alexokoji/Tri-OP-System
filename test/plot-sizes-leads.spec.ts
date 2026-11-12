import { boot, Ctx } from './helpers';

const PM = 'property@triconna.demo', ADMIN = 'admin@triconna.demo', MGR = 'sales.manager@triconna.demo';

describe('Plot size classes and the lead form', () => {
  let c: Ctx; let estate: string;
  beforeAll(async () => {
    c = await boot();
    estate = (await c.post(PM, '/estates', { code: 'szs', name: 'Size Gardens', location: 'Epe' })).body.id;
    const sizes = [300, 449.9, 450, 457, 465, 465.1, 600];
    await c.post(PM, `/estates/${estate}/plots/bulk`, { plots: sizes.map((s, i) => ({ plot_number: 'S' + (i + 1), size_sqm: s, price_kobo: 100_000_000 })) });
  });
  afterAll(async () => { await c.app.close(); });
  const classes = async () => Object.fromEntries((await c.get(PM, `/plots?estate_id=${estate}`)).body.data.map((p: any) => [Number(p.size_sqm), p.size_class]));

  it('calls plots below 450 mini, 450 to 465 standard and above 465 premium until the range is changed', async () => {
    expect(await classes()).toEqual({ 300: 'mini', 449.9: 'mini', 450: 'standard', 457: 'standard', 465: 'standard', 465.1: 'premium', 600: 'premium' });
    const list = (await c.get(PM, `/plots?estate_id=${estate}`)).body;
    expect(list.standard_plot).toEqual({ min: 450, max: 465 });
    const one = list.data.find((p: any) => Number(p.size_sqm) === 300);
    expect((await c.get(PM, `/plots/${one.id}`)).body.size_class).toBe('mini');
  });

  it('lets an administrator set the standard range, and reclassifies every plot', async () => {
    expect((await c.patch(PM, '/admin/company/settings', { standard_plot_min_sqm: 300, standard_plot_max_sqm: 500 })).status).toBe(403);
    expect((await c.patch(ADMIN, '/admin/company/settings', { standard_plot_min_sqm: 500, standard_plot_max_sqm: 400 })).status).toBe(400);
    expect((await c.patch(ADMIN, '/admin/company/settings', { standard_plot_min_sqm: 300, standard_plot_max_sqm: 500 })).status).toBe(200);
    expect(await classes()).toEqual({ 300: 'standard', 449.9: 'standard', 450: 'standard', 457: 'standard', 465: 'standard', 465.1: 'standard', 600: 'premium' });
    expect((await c.get(PM, `/plots?estate_id=${estate}`)).body.standard_plot).toEqual({ min: 300, max: 500 });
    // moving only one end must still leave a valid range
    expect((await c.patch(ADMIN, '/admin/company/settings', { standard_plot_max_sqm: 200 })).status).toBe(400);
    expect((await c.patch(ADMIN, '/admin/company/settings', { standard_plot_min_sqm: 460, standard_plot_max_sqm: 470 })).status).toBe(200);
    expect((await classes())[457]).toBe('mini');
  });

  it('keeps where the lead is and whether they are ready for an inspection now', async () => {
    const mine = (await c.post(MGR, '/leads', { name: 'Ngozi Located', phone: '08031110001', location: 'Lekki, Lagos', ready_for_inspection: true })).body;
    expect(mine).toMatchObject({ location: 'Lekki, Lagos', ready_for_inspection: true });
    const key = (await c.get(ADMIN, '/admin/company')).body.settings.web_form_key;
    const web = await c.http.post('/public/leads').set('x-form-key', key).send({ name: 'Web Located', phone: '08031110002', location: 'Abuja', ready_for_inspection: false });
    expect(web.status).toBe(201);
    const found = (await c.get(MGR, '/leads?q=Web%20Located')).body.data[0];
    expect(found).toMatchObject({ location: 'Abuja', ready_for_inspection: false });
    const none = (await c.post(MGR, '/leads', { name: 'Not Asked', phone: '08031110003' })).body;
    expect(none.ready_for_inspection).toBeNull();
    expect((await c.patch(MGR, `/leads/${none.id}`, { ready_for_inspection: true, location: 'Ikeja' })).body).toMatchObject({ ready_for_inspection: true, location: 'Ikeja' });
  });
});
