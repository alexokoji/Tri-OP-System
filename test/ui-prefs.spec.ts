import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', SALES = 'sales1@triconna.demo';
// a 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** Each person arranges their own icon bar; the company chooses the picture at the top of each module. */
describe('Menu layout and module banners', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });
  const upload = async (who: string, data: Buffer, name: string) => (await c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', data, name)).body.ref as string;

  it('keeps one person\'s arrangement to themselves', async () => {
    expect((await c.get(SALES, '/ui/settings')).body).toMatchObject({ prefs: {}, banners: {} });
    const r = await c.put(SALES, '/ui/prefs', { rail: ['dashboard', 'crm', 'inventory'], more: ['forms', 'chat'] });
    expect(r.status).toBe(200);
    expect((await c.get(SALES, '/ui/settings')).body.prefs).toMatchObject({ rail: ['dashboard', 'crm', 'inventory'], more: ['forms', 'chat'] });
    expect((await c.get(ADMIN, '/ui/settings')).body.prefs).toEqual({});
    await c.put(SALES, '/ui/prefs', { nav_open: false });
    expect((await c.get(SALES, '/ui/settings')).body.prefs).toMatchObject({ rail: ['dashboard', 'crm', 'inventory'], nav_open: false });   // a later save keeps the rest
  });

  it('refuses a module in both places, and anything that is not a module name', async () => {
    expect((await c.put(SALES, '/ui/prefs', { rail: ['crm'], more: ['crm'] })).status).toBe(400);
    expect((await c.put(SALES, '/ui/prefs', { rail: ['<script>'] })).status).toBe(400);
    expect((await c.put(SALES, '/ui/prefs', { colour: 'red' })).status).toBe(400);
  });

  it('lets an administrator set a module picture that everyone sees, and go back to the standard one', async () => {
    const ref = await upload(ADMIN, PNG, 'hero.png');
    expect((await c.put(SALES, '/ui/banners/inventory', { file_ref: ref })).status).toBe(403);
    const r = await c.put(ADMIN, '/ui/banners/inventory', { file_ref: ref });
    expect(r.status).toBe(200);
    const id = r.body.banners.inventory as string;
    expect(id).toBeTruthy();
    expect((await c.get(SALES, '/ui/settings')).body.banners.inventory).toBe(id);
    const dl = await c.http.get(`/files/${id}/download?inline=1`).set('authorization', `Bearer ${await c.as(SALES)}`);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toMatch(/image\/png/);
    const back = await c.put(ADMIN, '/ui/banners/inventory', { file_ref: null });
    expect(back.body.banners.inventory).toBeUndefined();
  });

  it('only takes pictures for banners', async () => {
    const pdf = await upload(ADMIN, Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n' + Math.random()), 'x.pdf');
    expect((await c.put(ADMIN, '/ui/banners/crm', { file_ref: pdf })).status).toBe(400);
    expect((await c.put(ADMIN, '/ui/banners/NOT-A-MODULE', { file_ref: null })).status).toBe(400);
  });
});
