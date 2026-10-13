import { authenticator } from 'otplib';
import { boot, Ctx } from './helpers';

describe('Auth, sessions and two-factor', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('rejects unauthenticated and bad credentials', async () => {
    expect((await c.http.get('/leads')).status).toBe(401);
    expect((await c.http.post('/auth/login').send({ email: 'staff@triconna.demo', password: 'wrong-password' })).status).toBe(401);
    expect((await c.http.post('/auth/login').send({ email: 'nobody@triconna.demo', password: 'whatever-123' })).status).toBe(401);
  });

  it('locks the account after 5 failed attempts', async () => {
    for (let i = 0; i < 5; i++) await c.http.post('/auth/login').send({ email: 'hr@triconna.demo', password: 'wrong-password' });
    const r = await c.http.post('/auth/login').send({ email: 'hr@triconna.demo', password: 'TriOP-Demo-2026!' });
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/locked/i);
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const l = await c.http.post('/auth/login').send({ email: 'cx@triconna.demo', password: 'TriOP-Demo-2026!' });
    const r1 = await c.http.post('/auth/refresh').send({ refresh_token: l.body.refresh_token });
    expect(r1.status).toBe(200);
    const reuse = await c.http.post('/auth/refresh').send({ refresh_token: l.body.refresh_token });
    expect(reuse.status).toBe(401);
    const afterRevoke = await c.http.post('/auth/refresh').send({ refresh_token: r1.body.refresh_token });
    expect(afterRevoke.status).toBe(401);
  });

  it('forces 2FA enrolment for finance roles, and then requires a code', async () => {
    process.env.MFA_ENFORCE = 'true';
    try {
      const l = await c.http.post('/auth/login').send({ email: 'finance1@triconna.demo', password: 'TriOP-Demo-2026!' });
      expect(l.body.status).toBe('mfa_setup_required');
      const limited = l.body.setup_token;
      expect((await c.http.get('/finance/payments').set('authorization', `Bearer ${limited}`)).status).toBe(403);
      const setup = await c.http.post('/auth/2fa/setup').set('authorization', `Bearer ${limited}`);
      expect(setup.status).toBe(200);
      const ver = await c.http.post('/auth/2fa/verify').set('authorization', `Bearer ${limited}`).send({ code: authenticator.generate(setup.body.secret) });
      expect(ver.status).toBe(200);
      expect((await c.http.get('/finance/payments').set('authorization', `Bearer ${ver.body.access_token}`)).status).toBe(200);

      const noCode = await c.http.post('/auth/login').send({ email: 'finance1@triconna.demo', password: 'TriOP-Demo-2026!' });
      expect(noCode.status).toBe(401);
      expect(noCode.body.code).toBe('mfa_required');
      const withCode = await c.http.post('/auth/login').send({ email: 'finance1@triconna.demo', password: 'TriOP-Demo-2026!', totp: authenticator.generate(setup.body.secret) });
      expect(withCode.status).toBe(200);
      expect(withCode.body.access_token).toBeDefined();
    } finally {
      process.env.MFA_ENFORCE = 'false';
    }
  });

  it('exposes the caller profile and permissions', async () => {
    const me = await c.get('sales1@triconna.demo', '/me');
    expect(me.body.roles).toEqual(['sales_executive']);
    expect(me.body.permissions.crm.view).toBe('own');
    expect(me.body.permissions.finance).toBeUndefined();
  });
});
