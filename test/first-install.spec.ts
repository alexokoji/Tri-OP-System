import 'reflect-metadata';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { DbService } from '../src/db/db.service';
import { firstInstall } from '../src/cli/first-install';
import { ProvisioningService } from '../src/platform/admin/provisioning.service';
import { AuditService } from '../src/platform/audit/audit.service';
import { boot } from './helpers';

describe('First install of a real (non-demo) system', () => {
  let app: Awaited<ReturnType<typeof createApp>>; let db: DbService;
  beforeAll(async () => {
    Object.assign(process.env, { DEMO_MODE: 'false', MFA_ENFORCE: 'false', JWT_SECRET: 'test-secret-test-secret-test-secret-123456', STORAGE_DRIVER: 'memory', EMAIL_DRIVER: 'memory', SMS_DRIVER: 'memory' });
    delete process.env.DATABASE_URL;
    app = await createApp({ logger: false, seed: true });
    await app.listen(0, '127.0.0.1'); db = app.get(DbService);
  });
  afterAll(async () => { await app.close(); });
  const run = (extra: object = {}) => firstInstall(db, app.get(ProvisioningService), app.get(AuditService), { companyName: 'Acme Homes', companyCode: 'acm', adminName: 'Ada Admin', adminEmail: 'ada@acme.test', ...extra });

  it('starts empty: no demo data is created when demo mode is off', async () => {
    expect((await db.system(`SELECT count(*)::int AS n FROM companies`)).rows[0].n).toBe(0);
  });

  it('creates the company, departments and one Super Administrator who can sign in', async () => {
    const r = await run();
    expect(r.generated).toBe(true);
    expect(r.company.code).toBe('ACM');
    const http = request(app.getHttpServer());
    const login = await http.post('/auth/login').send({ email: 'ada@acme.test', password: r.password });
    expect(login.status).toBe(200);
    const auth = { authorization: `Bearer ${login.body.access_token}` };
    const me = (await http.get('/me').set(auth)).body;
    expect(me.roles).toEqual(['super_admin']);
    const users = (await http.get('/admin/users').set(auth)).body.data;
    expect(users).toHaveLength(1);
    const dir = (await http.get('/directory').set(auth)).body;
    expect(dir.departments.map((d: any) => d.name)).toEqual(expect.arrayContaining(['Sales', 'Finance', 'HR']));
    expect(dir.roles.length).toBeGreaterThan(10);
    expect((await db.system(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'system.first_install'`)).rows[0].n).toBe(1);
  });

  it('lists no demo accounts and refuses to run a second time', async () => {
    const http = request(app.getHttpServer());
    expect((await http.get('/public/demo-accounts')).body.accounts).toEqual([]);
    await expect(run({ adminEmail: 'x@acme.test' })).rejects.toThrow(/already has a company/);
  });
});

describe('Hiding the demo accounts on a demo server', () => {
  it('keeps the demo data but stops listing the accounts on the sign-in screen', async () => {
    const c = await boot();
    try {
      expect((await c.http.get('/public/demo-accounts')).body.accounts.length).toBeGreaterThan(10);
      expect((await c.http.get('/preview')).text).toContain('admin@triconna.demo');
      process.env.HIDE_DEMO_ACCOUNTS = 'true';
      expect((await c.http.get('/public/demo-accounts')).body.accounts).toEqual([]);
      expect((await c.http.get('/preview')).text).not.toContain('admin@triconna.demo');
      expect((await c.get('md@triconna.demo', '/me')).status).toBe(200);
    } finally { delete process.env.HIDE_DEMO_ACCOUNTS; await c.app.close(); }
  });
});
