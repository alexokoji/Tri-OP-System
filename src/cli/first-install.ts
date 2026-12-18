import { defaultDeptCode } from '../common/util';
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DbService } from '../db/db.service';
import { hashPassword, passwordProblem } from '../platform/auth/password';
import { ProvisioningService } from '../platform/admin/provisioning.service';
import { AuditService } from '../platform/audit/audit.service';

const DEPARTMENTS = ['Sales', 'Finance', 'HR', 'Operations', 'Realtors Development', 'Customer Experience', 'Marketing'];

/** Reads --name value pairs from the command line. */
function flags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? 'true' : argv[++i];
  return out;
}

const USAGE = `First install for a real (non-demo) Tri-OP system.

  node dist/src/cli/first-install.js --company-name "Triconna Real Estate" --company-code TRC \\
       --admin-name "Super Admin" --admin-email admin@triconna.com [--admin-password 'TriOpAdmin2026!']

Creates the company with its roles, pipeline, chart of accounts and approval chains, the standard departments, and one
Super Administrator. Without --admin-password a temporary one is generated and printed once. It refuses to run when a
company already exists. Run it with DEMO_MODE=false (or unset) against the production database.`;

export async function firstInstall(db: DbService, provisioning: ProvisioningService, audit: AuditService, a: { companyName: string; companyCode: string; adminName: string; adminEmail: string; adminPassword?: string }) {
  const existing = (await db.system(`SELECT count(*)::int AS n FROM companies`)).rows[0].n;
  if (existing > 0) throw new Error('This database already has a company. First install only runs on an empty system.');
  const password = a.adminPassword ?? randomBytes(9).toString('base64url') + 'aA1!';
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  if (!/^\S+@\S+\.\S+$/.test(a.adminEmail)) throw new Error('--admin-email must be an email address');

  const co = (await db.system(`INSERT INTO companies (code, name) VALUES ($1,$2) RETURNING id, code, name`, [a.companyCode.toUpperCase(), a.companyName])).rows[0];
  const hash = await hashPassword(password);
  const admin = await db.runInTenant(co.id, undefined, async () => {
    await provisioning.provisionCurrentCompany();
    for (const n of DEPARTMENTS) await db.query(`INSERT INTO departments (company_id, name, code) VALUES ($1,$2,$3)`, [co.id, n, defaultDeptCode(n)]);
    const u = await db.one(`INSERT INTO users (company_id, email, full_name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id, email, full_name`, [co.id, a.adminEmail, a.adminName, hash]);
    const n = await db.query(`INSERT INTO user_roles (user_id, role_id, company_id) SELECT $1, id, $2 FROM roles WHERE key = 'super_admin'`, [u!.id, co.id]);
    if (!n.rowCount) throw new Error('The super_admin role was not created');
    await db.query(`UPDATE users SET is_root_admin = true WHERE id = $1`, [u!.id]);          // the main administrator: cannot be deleted, and the only one who can delete other users for good
    await audit.record({ action: 'system.first_install', entity: 'company', entityId: co.id, after: { company: co.code, admin: u!.email } });
    return u!;
  });
  return { company: co, admin, password, generated: !a.adminPassword };
}

async function main() {
  const f = flags(process.argv.slice(2));
  const need = ['company-name', 'company-code', 'admin-name', 'admin-email'].filter((k) => !f[k] || f[k] === 'true');
  if (f.help || need.length) { console.log(USAGE + (need.length && !f.help ? `\n\nMissing: ${need.map((k) => '--' + k).join(', ')}` : '')); process.exit(f.help ? 0 : 2); }
  if (process.env.DEMO_MODE === 'true') { console.error('DEMO_MODE is on. Turn it off before a real install, otherwise demo data and accounts are created.'); process.exit(2); }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    await app.init(); // runs any pending migrations
    const r = await firstInstall(app.get(DbService), app.get(ProvisioningService), app.get(AuditService), {
      companyName: f['company-name'], companyCode: f['company-code'], adminName: f['admin-name'], adminEmail: f['admin-email'], adminPassword: f['admin-password'],
    });
    console.log(`\nCreated ${r.company.name} (${r.company.code}).\n\n  Sign in at the site address with\n    email:    ${r.admin.email}\n    password: ${r.generated ? r.password + '   (temporary: change it after signing in)' : '(the one you supplied)'}\n\nThe Super Administrator is asked to set up an authenticator app (two-factor) on the first sign-in.\nCreate everyone else under Admin > Users.`);
  } finally { await app.close(); }
}

if (require.main === module) main().catch((e) => { console.error('First install failed: ' + (e.message || e)); process.exit(1); });
