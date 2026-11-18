import { boot, Ctx } from './helpers';
import { ProvisioningService } from '../src/platform/admin/provisioning.service';

const HR = 'hr@triconna.demo', STAFF = 'finance1@triconna.demo';

describe('A database set up before Documents and Forms existed', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  it('gains those modules for the roles that should have them, on start', async () => {
    // make the database look as it did before the two modules were added
    await c.db.system(`DELETE FROM role_permissions WHERE module IN ('library','forms')`);
    await c.db.system(`DELETE FROM sessions`).catch(() => undefined);
    const before = (await c.get(HR, '/me')).body;
    expect(JSON.stringify(before.permissions ?? before)).not.toContain('"library"');
    const co = (await c.db.system(`SELECT id FROM companies LIMIT 1`)).rows[0];
    const prov = c.app.get(ProvisioningService);
    const added = await c.db.runInTenant(co.id, undefined, () => prov.grantNewModules());
    expect(added.sort()).toEqual(['forms', 'library']);
    const after = (await c.get(HR, '/me')).body;
    const perms = after.permissions ?? after.perms;
    expect(JSON.stringify(perms)).toContain('library');
    expect(JSON.stringify(perms)).toContain('forms');
    // running it again changes nothing
    expect(await c.db.runInTenant(co.id, undefined, () => prov.grantNewModules())).toEqual([]);
    // and the Documents list opens
    expect((await c.get(HR, '/library')).status).toBe(200);
    expect((await c.get(STAFF, '/library')).status).toBe(200);
  });
});
