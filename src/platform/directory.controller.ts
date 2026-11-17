import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { cfg } from '../config';
import { DbService } from '../db/db.service';
import { DEMO_PASSWORD, DEMO_USERS } from '../seed/demo.seed';
import { AuthUser } from './auth/auth.types';
import { CurrentUser, NoTx, Public } from './auth/decorators';

/** What every signed-in person needs to show names and pick colleagues: the staff list, departments, roles and companies. */
@ApiTags('Directory') @Controller()
export class DirectoryController {
  constructor(private db: DbService) {}

  // Runs its own tenant transaction: the company list for group-wide roles is a system query, which must not run inside one.
  @ApiBearerAuth() @NoTx() @Get('directory')
  async directory(@CurrentUser() u: AuthUser) {
    const companies = u.groupWide
      ? (await this.db.system(`SELECT id, code, name FROM companies ORDER BY name`)).rows
      : (await this.db.system(`SELECT id, code, name FROM companies WHERE id = $1`, [u.homeCompanyId])).rows;
    return this.db.runInTenant(u.companyId, u.id, async () => {
      const users = await this.db.rows(
        `SELECT u.id, u.email, u.full_name, u.phone, u.status, u.department_id, d.name AS department, u.line_manager_id, u.expires_at,
                e.job_title, e.id AS employee_id, e.profile->>'photo_file_id' AS photo_file_id, e.work_location, e.start_date,
                coalesce(array_agg(r.key ORDER BY r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
           FROM users u LEFT JOIN departments d ON d.id = u.department_id
           LEFT JOIN employees e ON e.user_id = u.id
           LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
          WHERE NOT u.is_service GROUP BY u.id, d.name, e.job_title, e.id, e.profile, e.work_location, e.start_date ORDER BY u.full_name`);
      const departments = await this.db.rows(`SELECT id, name, parent_id, head_user_id FROM departments ORDER BY name`);
      const roles = await this.db.rows(`SELECT key, name, description, requires_mfa, group_wide FROM roles ORDER BY name`);
      return { users, departments, roles, companies, company_id: u.companyId };
    });
  }

  /** Demo sign-in cards for the login screen; empty unless the server runs in demo mode. */
  @Public() @Get('public/demo-accounts')
  demoAccounts() {
    return cfg.demoMode && !cfg.hideDemoAccounts ? { password: DEMO_PASSWORD, accounts: DEMO_USERS } : { password: null, accounts: [] };
  }
}
