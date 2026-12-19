import { defaultDeptCode } from '../../common/util';
import { BadRequestException, Body, ConflictException, ForbiddenException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { createZodDto } from 'nestjs-zod';
import { DEFAULT_STANDARD_PLOT } from '../../modules/inventory/plot-size';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { AuthUser } from '../auth/auth.types';
import { hashPassword, passwordProblem } from '../auth/password';
import { Can, CurrentUser, NoTx } from '../auth/decorators';
import { MODULES } from '../rbac/catalog';
import { JobsService } from '../jobs/jobs.service';
import { ProvisioningService } from './provisioning.service';

class UserDto extends createZodDto(z.object({
  email: z.string().email(), full_name: z.string().min(2), phone: z.string().optional(), password: z.string().optional(),
  role_keys: z.array(z.string()).min(1), department_id: z.string().uuid().optional(), line_manager_id: z.string().uuid().optional(),
  expires_at: z.string().datetime().optional(),
})) {}
class UserPatchDto extends createZodDto(z.object({
  full_name: z.string().min(2), phone: z.string(), status: z.enum(['active', 'disabled']), role_keys: z.array(z.string()).min(1),
  department_id: z.string().uuid().nullable(), line_manager_id: z.string().uuid().nullable(), expires_at: z.string().datetime().nullable(),
}).partial()) {}
class UserPasswordDto extends createZodDto(z.object({ password: z.string().max(256) })) {}
const permission = z.object({ module: z.string(), action: z.string(), scope: z.enum(['own', 'team', 'department', 'company']).default('company') });
class RoleDto extends createZodDto(z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/), name: z.string().min(2), description: z.string().optional(),
  requires_mfa: z.boolean().default(false), permissions: z.array(permission).default([]),
})) {}
class RolePatchDto extends createZodDto(z.object({ name: z.string().min(2).max(80), description: z.string().max(300).nullable(), requires_mfa: z.boolean() }).partial()) {}
class PermissionsDto extends createZodDto(z.object({ permissions: z.array(permission) })) {}
const deptCode = z.string().trim().min(2).max(6).regex(/^[A-Za-z]+$/, 'Letters only').transform((v) => v.toUpperCase());
class DeptDto extends createZodDto(z.object({ name: z.string().min(2), code: deptCode.optional(), parent_id: z.string().uuid().optional(), head_user_id: z.string().uuid().optional() })) {}
class DeptPatchDto extends createZodDto(z.object({ name: z.string().min(2), code: deptCode.nullable(), parent_id: z.string().uuid().nullable(), head_user_id: z.string().uuid().nullable() }).partial()) {}
class SettingsDto extends createZodDto(z.object({
  reservation_days: z.number().int().min(1).max(90), assignment_mode: z.enum(['round_robin', 'manual']), stale_lead_hours: z.number().int().min(1),
  realtor_protection_days: z.number().int().min(0), realtor_stall_days: z.number().int().min(1),
  work_start: z.string().regex(/^\d{2}:\d{2}$/), late_grace_minutes: z.number().int().min(0).max(120), utc_offset_minutes: z.number().int().min(-720).max(840),
  doc_expiry_alert_days: z.number().int().min(1).max(365), ops_escalate_manager_hours: z.number().int().min(1).max(720), ops_escalate_hod_hours: z.number().int().min(1).max(2160), cx_auto_close_days: z.number().int().min(1).max(30), public_base_url: z.string().url(),
  cx_hours: z.object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) }), office_networks: z.array(z.string().regex(/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/)),
  office_geofence: z.object({ lat: z.number(), lng: z.number(), radius_m: z.number().positive() }).nullable(),
  // PLT-05: settings that used to be fixed in the screens. Money in kobo, rates in percent.
  second_approval_amount_kobo: z.number().int().min(0).max(100_000_000_000), followup_hours: z.number().int().min(1).max(720),
  collections_manager_days: z.number().int().min(1).max(365), collections_hod_days: z.number().int().min(1).max(365), collections_default_days: z.number().int().min(1).max(730),
  vat_rate: z.number().min(0).max(100), wht_rate: z.number().min(0).max(100),
  /** Realtor commission by level (Level 1, 2 and 3), and the referral commission. */
  commission_rates: z.object({ level_1: z.number().min(0).max(100), level_2: z.number().min(0).max(100), level_3: z.number().min(0).max(100), referral: z.number().min(0).max(100).optional() }),
  company_address: z.string().max(300), company_phone: z.string().max(60), company_email: z.string().max(120),
  verify_base_url: z.string().url().or(z.literal('')),
  // Plots between these sizes (inclusive, sqm) are standard; smaller are mini, larger are premium.
  standard_plot_min_sqm: z.number().positive().max(1e6), standard_plot_max_sqm: z.number().positive().max(1e6),
  // Tri-Pay purchases made with an inspection code need a completed inspection unless this is switched off.
  require_inspection_for_purchase: z.boolean(),
  // Probation: standard length in months, and how many days before the end HR is told
  probation_months: z.number().int().min(1).max(24), probation_alert_days: z.number().int().min(1).max(120),
}).partial()) {}
class CompanyDto extends createZodDto(z.object({ code: z.string().regex(/^[A-Z0-9-]{2,12}$/), name: z.string().min(2) })) {}

@ApiTags('Admin') @ApiBearerAuth() @Controller('admin')
export class AdminController {
  constructor(private db: DbService, private audit: AuditService, private auth: AuthService, private prov: ProvisioningService, private jobs: JobsService) {}

  private validatePerms(perms: { module: string; action: string }[]) {
    for (const p of perms) if (!MODULES[p.module]?.includes(p.action)) throw new BadRequestException(`Unknown permission ${p.module}.${p.action}`);
  }

  @Get('permissions/catalog') @Can('admin', 'manage_roles')
  catalog() { return MODULES; }

  // Users
  @Get('users') @Can('admin', 'manage_users')
  async users() {
    return { data: await this.db.rows(
      `SELECT u.id, u.email, u.full_name, u.phone, u.status, u.department_id, u.line_manager_id, u.totp_enabled, u.expires_at, u.created_at, u.is_root_admin,
              coalesce(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
         FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id WHERE NOT u.is_service GROUP BY u.id ORDER BY u.full_name`) };
  }

  @Post('users') @Can('admin', 'manage_users')
  async createUser(@Body() dto: UserDto) {
    const password = dto.password ?? randomBytes(9).toString('base64url') + 'aA1!';
    const problem = passwordProblem(password);
    if (problem) throw new BadRequestException(problem);
    const roles = await this.db.rows(`SELECT id, key FROM roles WHERE key = ANY($1::text[])`, [dto.role_keys]);
    if (roles.length !== new Set(dto.role_keys).size) throw new BadRequestException('One or more roles do not exist');
    const u = await this.db.one(
      `INSERT INTO users (company_id, email, full_name, phone, password_hash, department_id, line_manager_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, email, full_name, status`,
      [this.db.companyId, dto.email, dto.full_name, dto.phone ?? null, await hashPassword(password), dto.department_id ?? null, dto.line_manager_id ?? null, dto.expires_at ?? null]);
    for (const r of roles) await this.db.query(`INSERT INTO user_roles (user_id, role_id, company_id) VALUES ($1,$2,$3)`, [u.id, r.id, this.db.companyId]);
    await this.audit.record({ action: 'user.created', entity: 'user', entityId: u.id, after: { email: u.email, roles: dto.role_keys } });
    return { ...u, roles: dto.role_keys, ...(dto.password ? {} : { temporary_password: password }) };
  }

  @Patch('users/:id') @Can('admin', 'manage_users')
  async patchUser(@Param('id') id: string, @Body() dto: UserPatchDto) {
    const before = await this.db.one(`SELECT id, email, full_name, status, department_id, line_manager_id, is_root_admin FROM users WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('User not found');
    if (before.is_root_admin && id !== this.db.userId && (dto.status === 'disabled' || (dto.role_keys && !dto.role_keys.includes('super_admin')))) throw new ConflictException('The main administrator cannot be disabled or lose the Super Admin role');
    const { role_keys, ...cols } = dto;
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(cols)) { if (v !== undefined) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    if (sets.length) await this.db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, p);
    if (role_keys) {
      const roles = await this.db.rows(`SELECT id FROM roles WHERE key = ANY($1::text[])`, [role_keys]);
      if (roles.length !== new Set(role_keys).size) throw new BadRequestException('One or more roles do not exist');
      await this.db.query(`DELETE FROM user_roles WHERE user_id = $1`, [id]);
      for (const r of roles) await this.db.query(`INSERT INTO user_roles (user_id, role_id, company_id) VALUES ($1,$2,$3)`, [id, r.id, this.db.companyId]);
    }
    await this.audit.record({ action: 'user.updated', entity: 'user', entityId: id, before, after: dto });
    return { id, updated: true };
  }

  @Patch('users/:id/password') @Can('admin', 'manage_users') @NoTx()
  async resetUserPassword(@Param('id') id: string, @Body() dto: UserPasswordDto, @CurrentUser() actor: AuthUser) {
    if (id === actor.id) throw new ConflictException('Use your personal password settings to change your own password');
    const user = (await this.db.system(`SELECT id, email, is_service, is_root_admin FROM users WHERE id = $1 AND company_id = $2`, [id, actor.companyId])).rows[0];
    if (!user || user.is_service) throw new NotFoundException('User not found');
    if (user.is_root_admin) throw new ForbiddenException('The main administrator\'s password can only be changed by that person, in their own settings');
    const problem = passwordProblem(dto.password);
    if (problem) throw new BadRequestException(problem);
    await this.db.system(`UPDATE users SET password_hash = $3, failed_logins = 0, locked_until = NULL WHERE id = $1 AND company_id = $2`, [id, actor.companyId, await hashPassword(dto.password)]);
    await this.auth.revokeAllSessions(id);
    await this.db.runInTenant(actor.companyId, actor.id, () => this.audit.record({ action: 'user.password_reset', entity: 'user', entityId: id, meta: { email: user.email } }));
    return { id, password_reset: true };
  }

  @Delete('users/:id') @Can('admin', 'manage_users')
  async deleteUser(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    if (id === actor.id) throw new ConflictException('You cannot delete your own account');
    const user = await this.db.one(`SELECT id, email, full_name, is_service, is_root_admin FROM users WHERE id = $1`, [id]);
    if (!user || user.is_service) throw new NotFoundException('User not found');
    if (user.is_root_admin) throw new ConflictException('This is the main administrator account and can never be deleted');
    await this.db.query(`UPDATE users SET line_manager_id = NULL WHERE line_manager_id = $1`, [id]);
    await this.db.query(`UPDATE departments SET head_user_id = NULL WHERE head_user_id = $1`, [id]);
    const removed = await this.db.attempt(() => this.db.query(`DELETE FROM users WHERE id = $1`, [id]));
    if (!removed.ok) {
      if (removed.error?.code === '23503') throw new ConflictException('This user is referenced by retained records and cannot be deleted. Disable the account instead to preserve history.');
      throw removed.error;
    }
    await this.audit.record({ action: 'user.deleted', entity: 'user', entityId: id, before: { email: user.email, full_name: user.full_name } });
    return { id, deleted: true };
  }

  // Roles and permissions (data, not code)
  @Get('roles') @Can('admin', 'manage_roles')
  async roles() {
    const roles = await this.db.rows(`SELECT r.*, (SELECT count(*)::int FROM user_roles ur WHERE ur.role_id = r.id) AS users FROM roles r ORDER BY r.name`);
    const perms = await this.db.rows(`SELECT role_id, module, action, scope FROM role_permissions ORDER BY module, action`);
    return { data: roles.map((r: any) => ({ ...r, permissions: perms.filter((p: any) => p.role_id === r.id).map(({ role_id, ...x }: any) => x) })) };
  }

  @Post('roles') @Can('admin', 'manage_roles')
  async createRole(@Body() dto: RoleDto) {
    this.validatePerms(dto.permissions);
    const r = await this.db.one(`INSERT INTO roles (company_id, key, name, description, requires_mfa) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [this.db.companyId, dto.key, dto.name, dto.description ?? null, dto.requires_mfa]);
    for (const p of dto.permissions) await this.db.query(`INSERT INTO role_permissions (role_id, company_id, module, action, scope) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [r.id, this.db.companyId, p.module, p.action, p.scope]);
    await this.audit.record({ action: 'role.created', entity: 'role', entityId: r.id, after: { key: dto.key, permissions: dto.permissions } });
    return r;
  }

  /** Renames a company's own role, changes its description or its two-factor rule. System roles keep their names. */
  @Patch('roles/:id') @Can('admin', 'manage_roles')
  async patchRole(@Param('id') id: string, @Body() dto: RolePatchDto) {
    const before = await this.db.one(`SELECT id, key, name, description, requires_mfa, is_system FROM roles WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Role not found');
    if (before.is_system) throw new ConflictException('System roles cannot be renamed or changed here. Edit their permissions instead.');
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) { if (v !== undefined) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    const after = sets.length ? await this.db.one(`UPDATE roles SET ${sets.join(', ')} WHERE id = $1 RETURNING id, key, name, description, requires_mfa`, p) : before;
    await this.audit.record({ action: 'role.updated', entity: 'role', entityId: id, before, after });
    return after;
  }

  @Put('roles/:id/permissions') @Can('admin', 'manage_roles')
  async setPermissions(@Param('id') id: string, @Body() dto: PermissionsDto, @CurrentUser() u: AuthUser) {
    this.validatePerms(dto.permissions);
    const role = await this.db.one(`SELECT * FROM roles WHERE id = $1`, [id]);
    if (!role) throw new NotFoundException('Role not found');
    if (role.key === 'super_admin' && dto.permissions.some((p) => (p.module === 'finance' && p.action === 'confirm') || (p.module === 'suppliers' && p.action === 'approve'))) throw new ConflictException('Super Admin cannot hold business approval permissions');
    const before = await this.db.rows(`SELECT module, action, scope FROM role_permissions WHERE role_id = $1 ORDER BY module, action`, [id]);
    await this.db.query(`DELETE FROM role_permissions WHERE role_id = $1`, [id]);
    for (const p of dto.permissions) await this.db.query(`INSERT INTO role_permissions (role_id, company_id, module, action, scope) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [id, this.db.companyId, p.module, p.action, p.scope]);
    await this.audit.record({ action: 'role.permissions_changed', entity: 'role', entityId: id, before, after: dto.permissions, meta: { by: u.email } });
    return { id, permissions: dto.permissions.length };
  }

  @Delete('roles/:id') @Can('admin', 'manage_roles')
  async deleteRole(@Param('id') id: string) {
    const role = await this.db.one(`SELECT r.*, (SELECT count(*)::int FROM user_roles WHERE role_id = r.id) AS users FROM roles r WHERE r.id = $1`, [id]);
    if (!role) throw new NotFoundException('Role not found');
    if (role.is_system) throw new ConflictException('System roles cannot be deleted');
    if (role.users > 0) throw new ConflictException(`Reassign the ${role.users} user(s) holding this role first`);
    await this.db.query(`DELETE FROM roles WHERE id = $1`, [id]);
    await this.audit.record({ action: 'role.deleted', entity: 'role', entityId: id, before: { key: role.key } });
    return { id, deleted: true };
  }

  // Departments, settings, companies
  @Get('departments') @Can('admin', 'manage_users')
  async departments() { return { data: await this.db.rows(`SELECT * FROM departments ORDER BY name`) }; }

  @Post('departments') @Can('admin', 'manage_users')
  async addDepartment(@Body() dto: DeptDto) {
    const d = await this.db.one(`INSERT INTO departments (company_id, name, parent_id, head_user_id, code) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, dto.name, dto.parent_id ?? null, dto.head_user_id ?? null, dto.code ?? defaultDeptCode(dto.name) ?? null]);
    await this.audit.record({ action: 'department.created', entity: 'department', entityId: d.id, after: d });
    return d;
  }

  /** Removes a department that nothing depends on: no people, no sub-departments, no staff records. */
  @Delete('departments/:id') @Can('admin', 'manage_users')
  async removeDepartment(@Param('id') id: string) {
    const d: any = await this.db.one(`SELECT id, name FROM departments WHERE id = $1 FOR UPDATE`, [id]);
    if (!d) throw new NotFoundException('Department not found');
    const used = await this.db.one(`SELECT (SELECT count(*)::int FROM users WHERE department_id = $1) AS users, (SELECT count(*)::int FROM employees WHERE department_id = $1) AS employees, (SELECT count(*)::int FROM departments WHERE parent_id = $1) AS children`, [id]);
    if (used!.users || used!.employees || used!.children) throw new ConflictException(`"${d.name}" still has ${used!.users} login(s), ${used!.employees} staff record(s) and ${used!.children} sub-department(s). Move them first.`);
    const r = await this.db.attempt(async () => this.db.query(`DELETE FROM departments WHERE id = $1`, [id]));
    if (!r.ok) throw new ConflictException(`"${d.name}" is used by other records (targets, tickets, forms ...) and cannot be deleted.`);
    await this.audit.record({ action: 'department.deleted', entity: 'department', entityId: id, meta: { name: d.name } });
    return { id, deleted: true };
  }

  @Patch('departments/:id') @Can('admin', 'manage_users')
  async patchDepartment(@Param('id') id: string, @Body() dto: DeptPatchDto) {
    const before = await this.db.one(`SELECT * FROM departments WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Department not found');
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) { if (v !== undefined) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    const d = sets.length ? await this.db.one(`UPDATE departments SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p) : before;
    await this.audit.record({ action: 'department.updated', entity: 'department', entityId: id, before, after: d });
    return d;
  }

  @Get('company') @Can('admin', 'manage_settings')
  async company() {
    const co: any = await this.db.one(`SELECT id, code, name, base_currency, fy_start_month, settings FROM companies WHERE id = $1`, [this.db.companyId]);
    if (co?.settings?.mail_smtp) co.settings = { ...co.settings, mail_smtp: { ...co.settings.mail_smtp, pass_enc: undefined } };   // the mail password never leaves the server
    return co;
  }

  @Patch('company/settings') @Can('admin', 'manage_settings')
  async settings(@Body() dto: SettingsDto) {
    const before = (await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))!.settings;
    if (dto.standard_plot_min_sqm !== undefined || dto.standard_plot_max_sqm !== undefined) {
      const lo = dto.standard_plot_min_sqm ?? before.standard_plot_min_sqm ?? DEFAULT_STANDARD_PLOT.min, hi = dto.standard_plot_max_sqm ?? before.standard_plot_max_sqm ?? DEFAULT_STANDARD_PLOT.max;
      if (Number(hi) < Number(lo)) throw new BadRequestException('The largest standard plot size cannot be smaller than the smallest');
    }
    const after = (await this.db.one(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1 RETURNING settings`, [this.db.companyId, JSON.stringify(dto)]))!.settings;
    const hide = (x: any) => (x?.mail_smtp ? { ...x, mail_smtp: { ...x.mail_smtp, pass_enc: undefined } } : x);
    await this.audit.record({ action: 'company.settings_changed', entity: 'company', entityId: this.db.companyId, before: hide(before), after: hide(after) });
    return hide(after);
  }

  @Get('companies') @Can('admin', 'manage_companies') @NoTx()
  async companies(@CurrentUser() u: AuthUser) {
    return { data: (await this.db.system(`SELECT id, code, name, base_currency, created_at FROM companies ORDER BY name`)).rows };
  }

  /** Adds another Triconna Group company: roles, chart of accounts, pipeline and chains are provisioned automatically. */
  @Post('companies') @Can('admin', 'manage_companies') @NoTx()
  async createCompany(@Body() dto: CompanyDto, @CurrentUser() u: AuthUser) {
    const c = (await this.db.system(`INSERT INTO companies (code, name) VALUES ($1,$2) RETURNING id, code, name`, [dto.code, dto.name])).rows[0];
    await this.db.runInTenant(c.id, u.id, async () => {
      await this.prov.provisionCurrentCompany();
      await this.audit.record({ action: 'company.created', entity: 'company', entityId: c.id, after: c });
    });
    return c;
  }

  /** After an upgrade adds roles, permissions or chains, this adds the missing defaults without touching anything customised. */
  @Post('company/sync-defaults') @Can('admin', 'manage_roles')
  async syncDefaults() {
    await this.prov.provisionCurrentCompany();
    await this.audit.record({ action: 'company.defaults_synced', entity: 'company', entityId: this.db.companyId });
    return { ok: true };
  }

  @Post('jobs/run') @Can('admin', 'run_jobs') @NoTx()
  runJobs() { return this.jobs.tick(); }
}
