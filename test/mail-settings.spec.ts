import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', SALES = 'sales1@triconna.demo';

/** The mail server can be entered by an administrator in the console instead of in the server's settings. */
describe('Mail server in the Admin console', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('starts with nothing entered and keeps it from other staff', async () => {
    const r = await c.get(ADMIN, '/admin/messaging/email-settings');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ host: '', has_password: false });
    expect((await c.get(SALES, '/admin/messaging/email-settings')).status).toBe(403);
    expect((await c.put(SALES, '/admin/messaging/email-settings', { host: 'smtp.example.com', port: 587, secure: false })).status).toBe(403);
  });

  it('saves the server, hides the password, keeps it when left blank, and can go back', async () => {
    const r = await c.put(ADMIN, '/admin/messaging/email-settings', { host: 'SMTP.Example.com', port: 465, secure: true, user: 'mailer@triconna.com', pass: 'Sup3r-secret!', from: 'Triconna <hello@triconna.com>' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'admin', host: 'smtp.example.com', port: 465, secure: true, user: 'mailer@triconna.com', has_password: true, from: 'Triconna <hello@triconna.com>' });
    expect(JSON.stringify(r.body)).not.toContain('Sup3r-secret');
    // the password is stored scrambled, and is not in the company screens or the audit trail
    const stored = (await c.db.system(`SELECT settings->'mail_smtp'->>'pass_enc' AS p FROM companies LIMIT 1`)).rows[0].p as string;
    expect(stored).toMatch(/^v1\./); expect(stored).not.toContain('Sup3r');
    expect(JSON.stringify((await c.get(ADMIN, '/admin/company')).body)).not.toMatch(/pass_enc|Sup3r/);
    const audit = (await c.db.system(`SELECT meta::text AS m FROM audit_log WHERE action = 'messaging.mail_settings_changed' ORDER BY id DESC LIMIT 1`)).rows[0].m;
    expect(audit).not.toContain('Sup3r');
    // saving again without a password keeps the one saved
    const r2 = await c.put(ADMIN, '/admin/messaging/email-settings', { host: 'smtp.example.com', port: 587, secure: false, user: 'mailer@triconna.com' });
    expect(r2.body).toMatchObject({ port: 587, secure: false, has_password: true });
    expect((await c.get(ADMIN, '/admin/messaging/status')).body.email).toMatchObject({ driver: 'smtp', configured: true, source: 'admin' });
    // bad server names are refused
    expect((await c.put(ADMIN, '/admin/messaging/email-settings', { host: 'https://smtp.example.com', port: 587, secure: false })).status).toBe(400);
    // removing the password, then the whole entry
    expect((await c.put(ADMIN, '/admin/messaging/email-settings', { host: 'smtp.example.com', port: 587, secure: false, clear_password: true })).body.has_password).toBe(false);
    const gone = await c.http.delete('/admin/messaging/email-settings').set('authorization', `Bearer ${await c.as(ADMIN)}`);
    expect(gone.body).toMatchObject({ host: '', has_password: false });
  });

  it('sends the test message through the server that was entered, and says plainly when it cannot connect', async () => {
    await c.put(ADMIN, '/admin/messaging/email-settings', { host: '127.0.0.1', port: 9, secure: false, user: '', pass: '' });
    const t = await c.post(ADMIN, '/admin/messaging/test', { channel: 'email', to: 'someone@example.com' });
    expect(t.body.sent).toBe(false);
    expect(String(t.body.error)).toMatch(/ECONNREFUSED|connect|timeout|127\.0\.0\.1/i);
  });
});
