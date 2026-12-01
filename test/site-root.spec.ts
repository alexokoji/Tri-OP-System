import { boot, Ctx } from './helpers';

/** The site address opens the app itself; the old /app address and anything made with it still work. */
describe('The app is served at the site address', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('opens the interface at /, with its files beside it, and the API is untouched', async () => {
    const home = await c.http.get('/');
    expect(home.status).toBe(200); expect(String(home.headers['content-type'])).toContain('text/html'); expect(home.text).toContain('id="preloader"');
    expect(home.text).not.toContain('Tri-OP backend preview');
    expect((await c.http.get('/assets/css/app.css')).status).toBe(200);
    const sw = await c.http.get('/sw.js'); expect(sw.status).toBe(200); expect(sw.text).toContain('triop-shell');
    expect((await c.http.get('/manifest.webmanifest')).status).toBe(200);
    expect((await c.http.get('/health')).body.status).toBe('ok');
    expect((await c.http.get('/clients')).status).toBe(401);                                      // the API still answers, and still wants a sign-in
    expect((await c.http.get('/preview')).text).toContain('Tri-OP backend preview');
  });

  it('sends the old /app address, and links made with it, to the site address', async () => {
    const a = await c.http.get('/app/').redirects(0); expect(a.status).toBe(302); expect(a.headers.location).toBe('/');
    const b = await c.http.get('/app').redirects(0); expect(b.status).toBe(302); expect(b.headers.location).toBe('/');
    const q = await c.http.get('/app/?a=7').redirects(0); expect(q.headers.location).toBe('/?a=7');
    const f = await c.http.get('/app/assets/css/app.css').redirects(0); expect(f.headers.location).toBe('/assets/css/app.css');
    const evil = await c.http.get('/app//example.org').redirects(0); expect(evil.headers.location).toBe('/example.org');   // never to another site
  });

  it('retires the old offline copy, and keeps developer notes out of the site', async () => {
    const old = await c.http.get('/app/sw.js'); expect(old.status).toBe(200); expect(old.text).toContain('unregister');
    expect((await c.http.get('/README.md')).status).toBe(404);
    expect((await c.http.get('/STATUS.md')).status).toBe(404);
  });
});
