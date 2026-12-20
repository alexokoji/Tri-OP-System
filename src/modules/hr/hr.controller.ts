import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { pageOf, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { AttendanceService } from './attendance.service';
import { HrService } from './hr.service';
import { LeaveService } from './leave.service';
import { EmploymentService } from './employment.service';
import { PayrollService } from './payroll.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const txt = (n = 200) => z.string().max(n).optional().or(z.literal(''));
const optDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional().or(z.literal(''));
const item = <T extends z.ZodRawShape>(shape: T) => z.object({ id: z.string().max(60).optional(), ...shape });
/** The profile HR keeps adding to. Lists are sent whole; each item gets an id. */
const profileShape = z.object({
  title: txt(20), marital_status: txt(30), nationality: txt(60), state_of_origin: txt(60), lga: txt(80), home_town: txt(80), religion: txt(40), alternate_phone: txt(30), about: txt(3000),
  next_of_kin: z.object({ name: txt(120), relationship: txt(60), phone: txt(30), email: z.string().email().optional().or(z.literal('')), address: txt(300) }).partial().optional(),
  languages: z.array(z.string().max(60)).max(30), skills: z.array(z.string().max(80)).max(60),
  education: z.array(item({ institution: z.string().min(1).max(160), qualification: txt(120), field: txt(120), from_year: txt(4), to_year: txt(4), grade: txt(60) })).max(30),
  certifications: z.array(item({ name: z.string().min(1).max(160), issuer: txt(160), credential_no: txt(80), issued_on: optDate, expires_on: optDate, file_ref: z.string().max(100).optional(), file_id: z.string().max(60).optional(), file_name: txt(200), file_type: txt(80) })).max(50),
  work_history: z.array(item({ employer: z.string().min(1).max(160), role: txt(120), from: optDate, to: optDate, reason_left: txt(200), notes: txt(500) })).max(30),
  referees: z.array(item({ name: z.string().min(1).max(120), company: txt(160), relationship: txt(60), phone: txt(30), email: z.string().email().optional().or(z.literal('')) })).max(10),
  custom: z.array(item({ label: z.string().min(1).max(80), value: txt(1000) })).max(60),
}).partial();
class ProfileDto extends createZodDto(profileShape) {}
class PhotoDto extends createZodDto(z.object({ file_ref: z.string().min(3).max(100) })) {}
const medicalShape = z.object({
  blood_group: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', '']).optional(), genotype: z.enum(['AA', 'AS', 'AC', 'SS', 'SC', '']).optional(),
  allergies: txt(500), conditions: txt(800), medications: txt(500), disability: txt(300), hmo_provider: txt(120), hmo_number: txt(60), doctor_name: txt(120), doctor_phone: txt(30), last_checkup: optDate, notes: txt(1000),
}).partial();
const employeeShape = {
  full_name: z.string().min(2), personal_email: z.string().email().optional(), phone: z.string().optional(), date_of_birth: date.optional(), gender: z.string().optional(),
  address: z.string().optional(), job_title: z.string().optional(), grade: z.string().optional(), employment_type: z.enum(['full_time', 'part_time', 'contract', 'intern', 'hybrid', 'consultant', 'remote']).optional(),
  department_id: z.string().uuid().nullable().optional(), line_manager_id: z.string().uuid().nullable().optional(), work_location: z.string().optional(),
  profile: profileShape.optional(), probation_months: z.number().int().min(1).max(24).nullable().optional(),
  user_id: z.string().uuid().nullable().optional(), emergency_contact: z.object({ name: z.string().optional(), phone: z.string().optional(), relationship: z.string().optional() }).optional(),
};
class EmployeeDto extends createZodDto(z.object({ ...employeeShape, start_date: date, employment_status: z.enum(['probationary', 'confirmed', 'intern']).optional() })) {}
class EmployeePatchDto extends createZodDto(z.object({ ...employeeShape, start_date: date, employee_no: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9\-\/ ]*$/, 'Letters, numbers, dashes and slashes only') }).partial()) {}
class SensitiveDto extends createZodDto(z.object({
  salary_kobo: z.number().int().min(0).optional(), id_type: z.string().optional(), id_number: z.string().optional(), bank_name: z.string().optional(),
  account_number: z.string().optional(), account_name: z.string().optional(), tax_id: z.string().optional(), pension_pin: z.string().optional(), medical: medicalShape.optional(),
}).refine((o) => Object.keys(o).length > 0, 'Nothing to update')) {}
const txtOpt = (n: number) => z.string().trim().max(n).optional();
class SelfDetailsDto extends createZodDto(z.object({
  phone: z.string().trim().regex(/^[0-9+()\-\s]{6,30}$/, 'Enter a valid phone number').optional().or(z.literal('')), alt_phone: txtOpt(30), personal_email: z.string().trim().email().optional().or(z.literal('')),
  address: txtOpt(300), marital_status: txtOpt(30), about: txtOpt(600),
  emergency_contact: z.object({ name: txtOpt(120), phone: txtOpt(30), relationship: txtOpt(60) }).optional(),
}).refine((o) => Object.keys(o).length > 0, 'Nothing to update')) {}
class SelfAccountDto extends createZodDto(z.object({
  bank_name: z.string().trim().min(2).max(120), account_number: z.string().trim().regex(/^\d{10}$/, 'The account number must be 10 digits'), account_name: z.string().trim().min(2).max(160),
})) {}
class RemovalDto extends createZodDto(z.object({ reason: z.string().trim().min(5).max(500) })) {}
class DisciplinaryDto extends createZodDto(z.object({ kind: z.enum(['query', 'warning', 'final_warning', 'suspension', 'other']), occurred_on: date, summary: z.string().min(5) })) {}
class DocumentDto extends createZodDto(z.object({
  doc_type: z.enum(['contract', 'id', 'certificate', 'guarantor_form', 'offer_letter', 'other']), title: z.string().min(2), file_ref: z.string().min(3),
  file_name: z.string().optional(), mime_type: z.string().optional(), issued_on: date.optional(), expires_on: date.optional(),
})) {}
class ExitDto extends createZodDto(z.object({ last_day: date, reason: z.string().min(3) })) {}
class LeaveRequestDto extends createZodDto(z.object({ leave_type: z.string().min(1), start_date: date, end_date: date, half_day: z.boolean().optional(), reason: z.string().max(500).optional() })) {}
const LEAVE_STATUSES = z.array(z.enum(['probationary', 'confirmed', 'intern'])).min(1);
const leaveTypeShape = {
  name: z.string().trim().min(2).max(60), description: z.string().max(300).nullable().optional(), days_per_year: z.number().min(0).max(365).nullable(), paid: z.boolean(),
  day_basis: z.enum(['working', 'calendar']), eligible_statuses: LEAVE_STATUSES, min_service_months: z.number().int().min(0).max(120), min_notice_days: z.number().int().min(0).max(365),
  max_days_per_request: z.number().positive().max(365).nullable(), approval_mode: z.enum(['standard', 'extended', 'none']),
  carry_forward: z.enum(['none', 'limited', 'all']), carry_limit: z.number().positive().max(365).nullable(), carry_expires_months: z.number().int().min(1).max(12).nullable(),
  sort_order: z.number().int().min(0).max(1000),
};
class LeaveTypeDto extends createZodDto(z.object({ ...leaveTypeShape, key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/).optional() }).partial({ description: true, paid: true, day_basis: true, eligible_statuses: true, min_service_months: true, min_notice_days: true, max_days_per_request: true, approval_mode: true, carry_forward: true, carry_limit: true, carry_expires_months: true, sort_order: true })) {}
class LeaveTypePatchDto extends createZodDto(z.object({ ...leaveTypeShape, active: z.boolean(), effective_from: z.enum(['this_year', 'next_year']) }).partial()) {}
class AdjustmentDto extends createZodDto(z.object({ employee_id: z.string().uuid(), leave_type: z.string(), year: z.number().int().min(2020).max(2100), days: z.number().min(-365).max(365), reason: z.string().min(3) })) {}
class HolidayDto extends createZodDto(z.object({ holiday_date: date, name: z.string().min(2) })) {}
class ClockInDto extends createZodDto(z.object({ mode: z.enum(['office', 'remote', 'field']), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(), note: z.string().max(300).optional() })) {}
class ClockOutDto extends createZodDto(z.object({ note: z.string().max(300).optional() })) {}
class CorrectionDto extends createZodDto(z.object({ clock_in: z.string().datetime().optional(), clock_out: z.string().datetime().optional(), reason: z.string().min(5) })) {}
class AnnouncementDto extends createZodDto(z.object({ title: z.string().min(3), body: z.string().min(3), department_id: z.string().uuid().optional(), recipient_ids: z.array(z.string().uuid()).min(1).max(200).optional(), requires_ack: z.boolean().optional(), expires_at: z.string().datetime().optional() })) {}
class TemplateDto extends createZodDto(z.object({ items: z.array(z.object({ title: z.string().min(3), owner: z.enum(['hr', 'it', 'finance', 'line_manager']), due_days: z.number().int().min(0).max(90) })).min(1) })) {}
class ReasonDto extends createZodDto(z.object({ reason: z.string().trim().min(5).max(500) })) {}
class PayrollAdjPatchDto extends createZodDto(z.object({ kind: z.enum(['allowance', 'deduction']), label: z.string().min(2), amount_kobo: z.number().int().positive() }).partial()) {}
class PayrollAdjDto extends createZodDto(z.object({ employee_id: z.string().uuid(), month, kind: z.enum(['allowance', 'deduction']), label: z.string().min(2), amount_kobo: z.number().int().positive() })) {}

/** This year's annual leave per employee (entitlement with adjustments, and days approved), shown in the directory and leave balances. */
const ANNUAL_LEAVE_SQL = `(SELECT coalesce((SELECT a2.days FROM leave_type_allocations a2 WHERE a2.leave_type_id = t.id AND a2.from_year <= extract(year FROM current_date) ORDER BY a2.from_year DESC LIMIT 1), t.days_per_year) + coalesce((SELECT sum(a.days) FROM leave_adjustments a WHERE a.employee_id = e.id AND a.leave_type_id = t.id AND a.year = extract(year FROM current_date)), 0)
      FROM leave_types t WHERE t.key = 'annual') AS annual_entitlement,
    (SELECT coalesce(sum(r.days), 0) FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
      WHERE r.employee_id = e.id AND t.key = 'annual' AND r.status = 'approved' AND extract(year FROM r.start_date) = extract(year FROM current_date)) AS annual_used`;
/** Onboarding / offboarding checklist progress (tasks linked to the employee). */
const CHECKLIST_SQL = `(SELECT json_build_object('onboarding_total', count(*) FILTER (WHERE t.title LIKE '[Onboarding]%'), 'onboarding_done', count(*) FILTER (WHERE t.title LIKE '[Onboarding]%' AND t.status = 'done'),
      'offboarding_total', count(*) FILTER (WHERE t.title LIKE '[Offboarding]%'), 'offboarding_done', count(*) FILTER (WHERE t.title LIKE '[Offboarding]%' AND t.status = 'done'), 'first_due', min(t.due_at))
      FROM tasks t WHERE t.deleted_at IS NULL AND t.linked_type = 'employee' AND t.linked_id = e.id::text AND (t.title LIKE '[Onboarding]%' OR t.title LIKE '[Offboarding]%')) AS checklist`;

@ApiTags('HR') @ApiBearerAuth() @Controller('hr')
export class HrController {
  constructor(private db: DbService, private hr: HrService, private leave: LeaveService, private attendance: AttendanceService, private payroll: PayrollService, private policy: PolicyService, private audit: AuditService, private employment: EmploymentService) {}

  // ── Employee records (HR-01) ──
  @Post('employees') @Can('hr', 'create')
  createEmployee(@Body() dto: EmployeeDto, @CurrentUser() u: AuthUser) { return this.hr.createEmployee(dto, u.id); }

  @Get('employees') @Can('hr', 'view')
  async employees(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    const sc = this.policy.scopeSql(u, this.policy.scope(u, 'hr', 'view')!, 'e.user_id', 1);
    const p = [...sc.params]; const w = [sc.sql];
    if (q.department_id) { p.push(q.department_id); w.push(`e.department_id = $${p.length}`); }
    if (q.status) { p.push(q.status); w.push(`e.status = $${p.length}`); }
    // Removed staff are archived, not deleted: hidden unless asked for (removed=include or removed=only)
    if (q.removed === 'only') w.push('e.removed_at IS NOT NULL'); else if (q.removed !== 'include') w.push('e.removed_at IS NULL');
    if (q.q) { p.push(`%${q.q}%`); w.push(`(e.full_name ILIKE $${p.length} OR e.employee_no ILIKE $${p.length} OR e.job_title ILIKE $${p.length})`); }
    const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
    return { data: await this.db.rows(
      `SELECT e.id, e.employee_no, e.full_name, e.job_title, e.grade, e.employment_type, e.status, e.start_date, e.end_date, e.department_id, d.name AS department, e.line_manager_id, m.full_name AS line_manager, e.user_id,
              e.phone, e.personal_email, e.profile->>'photo_file_id' AS photo_file_id, e.removed_at, e.removal_reason, e.employment_status, e.probation_end, e.probation_months, e.confirmed_on,
              (SELECT r.id FROM approval_requests r WHERE r.doc_type = 'employee_removal' AND r.doc_id = e.id::text AND r.status = 'pending' LIMIT 1) AS removal_request_id, ${ANNUAL_LEAVE_SQL}, ${CHECKLIST_SQL}
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.line_manager_id
        WHERE ${w.join(' AND ')} ORDER BY e.full_name LIMIT ${limit} OFFSET ${offset}`, p) };
  }

  /** Logins that exist but have no employee record yet (added by an administrator or any other route). */
  @Get('unlinked-users') @Can('hr', 'create')
  async unlinked() { return { data: await this.hr.unlinkedUsers() }; }

  /** Ask for a staff member to be removed. It goes through approval; their record is kept. */
  @Post('employees/:id/removal') @Can('hr', 'edit')
  requestRemoval(@Param('id') id: string, @Body() dto: RemovalDto, @CurrentUser() u: AuthUser) { return this.hr.requestRemoval(id, dto.reason, u); }

  @Get('me')
  async me(@CurrentUser() u: AuthUser) {
    const e = await this.hr.requireEmployee(u.id);
    const year = new Date().getUTCFullYear();
    return { ...e, leave_balance: await this.leave.balance(e.id, year), documents: (await this.db.rows(`SELECT id, doc_type, title, expires_on FROM employee_documents WHERE deleted_at IS NULL AND employee_id = $1`, [e.id])) };
  }

  /** Staff change their own non-critical details: phone, personal email, address, next of kin. */
  @Patch('me')
  async updateMe(@Body() dto: SelfDetailsDto, @CurrentUser() u: AuthUser) { return this.hr.updateMyDetails(u.id, dto as any); }

  @Put('me/photo')
  setMyPhoto(@Body() dto: PhotoDto, @CurrentUser() u: AuthUser) { return this.hr.setMyPhoto(u, dto.file_ref); }

  @Delete('me/photo')
  removeMyPhoto(@CurrentUser() u: AuthUser) { return this.hr.removeMyPhoto(u); }

  /** The staff member's own payout account (for loans and salary). */
  @Get('me/account')
  async myAccount(@CurrentUser() u: AuthUser) { const e = await this.hr.requireEmployee(u.id); return this.hr.payoutAccount(e.id); }

  @Put('me/account')
  setMyAccount(@Body() dto: SelfAccountDto, @CurrentUser() u: AuthUser) { return this.hr.setMyAccount(u, dto as any); }

  /** HR and Finance read a person's payout account when they need to pay them. */
  @Get('employees/:id/payout-account')
  async payout(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    if (!(this.policy.can(u, 'hr', 'view_sensitive') || this.policy.can(u, 'hr', 'edit') || this.policy.can(u, 'finance', 'confirm'))) throw new ForbiddenException('You cannot view payout accounts');
    return this.hr.payoutAccount(id, u, 'staff');
  }

  @Get('org-chart')
  orgChart() { return this.hr.orgChart(); }

  @Get('employees/:id') @Can('hr', 'view')
  async employee(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const sc = this.policy.scopeSql(u, this.policy.scope(u, 'hr', 'view')!, 'e.user_id', 2);
    const e = await this.db.one(
      `SELECT e.*, d.name AS department, m.full_name AS line_manager FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.line_manager_id
        WHERE e.id = $1 AND (${sc.sql})`, [id, ...sc.params]);
    if (!e) throw new NotFoundException('Employee not found');
    const [reports, checklists] = await Promise.all([
      this.db.rows(`SELECT id, full_name, job_title FROM employees WHERE line_manager_id = $1 AND status <> 'exited' ORDER BY full_name`, [id]),
      this.hr.checklistProgress(id),
    ]);
    return { ...e, direct_reports: reports, checklists };
  }

  /** Saves parts of the profile (personal details, next of kin, education, certifications, work history, referees, skills, extra information). */
  @Put('employees/:id/profile') @Can('hr', 'edit')
  async setProfile(@Param('id') id: string, @Body() dto: ProfileDto, @CurrentUser() u: AuthUser) { return { profile: await this.hr.setProfile(id, dto as any, u) }; }

  /** The photograph: upload the picture with POST /files, then send its reference here. */
  @Put('employees/:id/photo') @Can('hr', 'edit')
  setPhoto(@Param('id') id: string, @Body() dto: PhotoDto, @CurrentUser() u: AuthUser) { return this.hr.setPhoto(id, dto.file_ref, u); }

  @Delete('employees/:id/photo') @Can('hr', 'edit')
  removePhoto(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.hr.removePhoto(id, u); }

  @Patch('employees/:id') @Can('hr', 'edit')
  updateEmployee(@Param('id') id: string, @Body() dto: EmployeePatchDto, @CurrentUser() u: AuthUser) { return this.hr.updateEmployee(id, dto, u.id); }

  /** What the staff ID would be for this person's current department and employment type, keeping their staff number. */
  @Get('employees/:id/staff-id-suggestion') @Can('hr', 'edit')
  staffIdSuggestion(@Param('id') id: string) { return this.hr.staffIdSuggestion(id); }

  // ── Protected data: HR and executives only ──
  @Get('employees/:id/sensitive') @Can('hr', 'view_sensitive')
  sensitive(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.hr.getSensitive(id, u); }

  @Put('employees/:id/sensitive') @Can('hr', 'edit')
  setSensitive(@Param('id') id: string, @Body() dto: SensitiveDto, @CurrentUser() u: AuthUser) {
    this.policy.require(u, 'hr', 'view_sensitive');
    return this.hr.setSensitive(id, dto, u);
  }

  @Get('employees/:id/disciplinary') @Can('hr', 'view_sensitive')
  async disciplinary(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    await this.audit.record({ action: 'disciplinary.viewed', entity: 'employee', entityId: id, meta: { by: u.email } });
    return { data: await this.db.rows(`SELECT d.*, u.full_name AS issued_by_name FROM disciplinary_records d LEFT JOIN users u ON u.id = d.issued_by WHERE employee_id = $1 ORDER BY occurred_on DESC`, [id]) };
  }

  @Post('employees/:id/disciplinary') @Can('hr', 'view_sensitive')
  addDisciplinary(@Param('id') id: string, @Body() dto: DisciplinaryDto, @CurrentUser() u: AuthUser) { return this.hr.addDisciplinary(id, dto, u.id); }

  // ── Document vault (HR-02) ──
  @Post('employees/:id/documents') @Can('hr', 'documents')
  addDocument(@Param('id') id: string, @Body() dto: DocumentDto, @CurrentUser() u: AuthUser) { return this.hr.addDocument(id, dto, u); }

  @Get('employees/:id/documents')
  async documents(@Param('id') id: string, @CurrentUser() u: AuthUser) { return { data: await this.hr.listDocuments(id, u) }; }

  /** The whole vault (HR only). Reads are audited. */
  @Get('documents') @Can('hr', 'documents')
  async allDocuments(@CurrentUser() u: AuthUser) { return { data: await this.hr.allDocuments(u) }; }

  @Delete('documents/:id') @Can('hr', 'documents')
  removeDocument(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.hr.removeDocument(id, u); }

  @Get('documents/expiring') @Can('hr', 'documents')
  async expiring(@Query('days') days = '60') { return { data: await this.hr.expiringDocuments(Math.min(Math.max(Number(days) || 60, 1), 365)) }; }

  // ── Onboarding, offboarding (HR-05) ──
  @Get('checklist-templates') @Can('hr', 'view')
  async templates() { return { data: await this.db.rows(`SELECT kind, items FROM hr_checklist_templates ORDER BY kind`) }; }

  @Put('checklist-templates/:kind') @Can('hr', 'edit')
  async setTemplate(@Param('kind') kind: string, @Body() dto: TemplateDto) {
    if (!['onboarding', 'offboarding'].includes(kind)) throw new NotFoundException('Unknown checklist kind');
    await this.db.query(`INSERT INTO hr_checklist_templates (company_id, kind, items) VALUES ($1,$2,$3) ON CONFLICT (company_id, kind) DO UPDATE SET items = EXCLUDED.items`, [this.db.companyId, kind, JSON.stringify(dto.items)]);
    await this.audit.record({ action: 'hr_checklist.updated', entity: 'hr_checklist_template', entityId: kind, after: dto.items });
    return { kind, items: dto.items.length };
  }

  @Post('employees/:id/onboarding') @Can('hr', 'edit')
  onboarding(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.hr.startChecklist(id, 'onboarding', u.id); }

  @Post('employees/:id/offboarding') @Can('hr', 'edit')
  offboarding(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.hr.startChecklist(id, 'offboarding', u.id); }

  @Post('employees/:id/exit') @Can('hr', 'edit')
  exit(@Param('id') id: string, @Body() dto: ExitDto, @CurrentUser() u: AuthUser) { return this.hr.startExit(id, dto.last_day, dto.reason, u.id); }

  // ── Leave (HR-03) ──
  /** Active types for everyone; HR and administrators can also ask for inactive ones (all=true). */
  @Get('leave/types') @Can('leave', 'apply')
  async leaveTypes(@CurrentUser() u: AuthUser, @Query('all') all?: string) {
    return { data: await this.leave.types(all === 'true' && this.canManageLeave(u)) };
  }

  private canManageLeave(u: AuthUser) { return this.policy.can(u, 'hr', 'manage_leave') || this.policy.can(u, 'admin', 'manage_settings'); }
  private requireManageLeave(u: AuthUser) { if (!this.canManageLeave(u)) throw new ForbiddenException('Only HR or an administrator can manage leave types'); }

  @Post('leave/types') @Can('leave', 'apply')
  addLeaveType(@Body() dto: LeaveTypeDto, @CurrentUser() u: AuthUser) {
    this.requireManageLeave(u);
    if (dto.days_per_year === undefined) throw new BadRequestException('Say how many days this leave gives each year, or leave it unlimited');
    return this.leave.createType(dto, u);
  }

  @Patch('leave/types/:id') @Can('leave', 'apply')
  updateLeaveType(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LeaveTypePatchDto, @CurrentUser() u: AuthUser) { this.requireManageLeave(u); return this.leave.updateType(id, dto, u); }

  @Get('leave/balance') @Can('leave', 'apply')
  async balance(@CurrentUser() u: AuthUser, @Query('employee_id') employeeId?: string, @Query('year') year?: string) {
    let id = (await this.hr.requireEmployee(u.id)).id;
    if (employeeId && employeeId !== id) {
      const target = await this.db.one(`SELECT user_id FROM employees WHERE id = $1`, [employeeId]);
      const sc = this.policy.scopeSql(u, this.policy.scope(u, 'leave', 'view') ?? 'own', 'x.user_id', 1);
      const ok = target && (await this.db.one(`SELECT 1 FROM (SELECT $${sc.params.length + 1}::uuid AS user_id) x WHERE ${sc.sql}`, [...sc.params, target.user_id]));
      if (!ok) throw new ForbiddenException('You cannot see that person\'s leave balance');
      id = employeeId;
    }
    return { employee_id: id, year: Number(year) || new Date().getUTCFullYear(), balances: await this.leave.balance(id, Number(year) || new Date().getUTCFullYear()) };
  }

  @Post('leave/requests') @Can('leave', 'apply')
  requestLeave(@Body() dto: LeaveRequestDto, @CurrentUser() u: AuthUser) { return this.leave.request(u, dto); }

  @Get('leave/requests') @Can('leave', 'apply')
  async leaveRequests(@CurrentUser() u: AuthUser, @Query('status') status?: string, @Query('mine') mine?: string) {
    const scope = mine === 'true' ? 'own' : this.policy.scope(u, 'leave', 'view') ?? 'own';
    const sc = this.policy.scopeSql(u, scope, 'e.user_id', 1);
    const p = [...sc.params]; const w = [sc.sql];
    if (status) { p.push(status); w.push(`r.status = $${p.length}`); }
    return { data: await this.db.rows(
      `SELECT r.*, t.name AS leave_type, t.key AS leave_type_key, e.full_name, e.user_id FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id JOIN employees e ON e.id = r.employee_id
        WHERE ${w.join(' AND ')} ORDER BY r.start_date DESC LIMIT 200`, p) };
  }

  @Post('leave/requests/:id/cancel') @Can('leave', 'apply')
  cancelLeave(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.leave.cancel(id, u); }

  @Get('leave/calendar') @Can('leave', 'apply')
  async calendar(@CurrentUser() u: AuthUser, @Query('from') from = today(), @Query('to') to = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)) {
    return { from, to, data: await this.leave.calendar(u, from, to) };
  }

  @Post('leave/adjustments') @Can('hr', 'manage_leave')
  async adjust(@Body() dto: AdjustmentDto, @CurrentUser() u: AuthUser) {
    const t = await this.db.one(`SELECT id FROM leave_types WHERE key = $1 OR id::text = $1`, [dto.leave_type]);
    if (!t) throw new NotFoundException('Unknown leave type');
    const row = await this.db.one(`INSERT INTO leave_adjustments (company_id, employee_id, leave_type_id, year, days, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, dto.employee_id, t.id, dto.year, dto.days, dto.reason, u.id]);
    await this.audit.record({ action: 'leave.adjusted', entity: 'employee', entityId: dto.employee_id, after: { leave_type: dto.leave_type, year: dto.year, days: dto.days, reason: dto.reason } });
    return row;
  }

  @Get('holidays') @Can('leave', 'apply')
  async holidays(@Query('year') year = String(new Date().getUTCFullYear())) { return { data: await this.db.rows(`SELECT * FROM holidays WHERE extract(year FROM holiday_date) = $1 ORDER BY holiday_date`, [Number(year)]) }; }

  @Post('holidays') @Can('hr', 'manage_leave')
  async addHoliday(@Body() dto: HolidayDto) {
    const h = await this.db.one(`INSERT INTO holidays (company_id, holiday_date, name) VALUES ($1,$2,$3) RETURNING *`, [this.db.companyId, dto.holiday_date, dto.name]);
    await this.audit.record({ action: 'holiday.added', entity: 'holiday', entityId: h.id, after: h });
    return h;
  }

  // ── Attendance (HR-06) ──
  @Post('attendance/clock-in') @Can('attendance', 'clock')
  clockIn(@Body() dto: ClockInDto, @CurrentUser() u: AuthUser, @Req() req: any) { return this.attendance.clockIn(u, dto, req.ip); }

  @Post('attendance/clock-out') @Can('attendance', 'clock')
  clockOut(@Body() dto: ClockOutDto, @CurrentUser() u: AuthUser) { return this.attendance.clockOut(u, dto.note); }

  @Get('attendance/today') @Can('attendance', 'clock')
  attendanceToday(@CurrentUser() u: AuthUser) { return this.attendance.today(u); }

  @Get('attendance') @Can('attendance', 'view')
  async attendanceList(@CurrentUser() u: AuthUser, @Query() q: { from?: string; to?: string; employee_id?: string }) { return { data: await this.attendance.list(u, q) }; }

  @Get('attendance/report/daily') @Can('attendance', 'view')
  daily(@CurrentUser() u: AuthUser, @Query('date') d = today(), @Query('department_id') dept?: string) { return this.attendance.dailyReport(u, d, dept); }

  @Get('attendance/report/monthly') @Can('attendance', 'view')
  monthly(@CurrentUser() u: AuthUser, @Query('month') m = today().slice(0, 7), @Query('department_id') dept?: string) { return this.attendance.monthlyReport(u, m, dept); }

  @Post('attendance/:id/corrections') @Can('attendance', 'clock')
  correct(@Param('id') id: string, @Body() dto: CorrectionDto, @CurrentUser() u: AuthUser) { return this.attendance.requestCorrection(id, dto, u); }

  // ── Announcements and policy acknowledgement (HR-10) ──
  @Post('announcements') @Can('hr', 'announce')
  publish(@Body() dto: AnnouncementDto, @CurrentUser() u: AuthUser) { return this.hr.publishAnnouncement(dto, u.id); }

  @Get('announcements')
  async announcements(@CurrentUser() u: AuthUser) {
    return { data: await this.db.rows(
      `SELECT a.id, a.title, a.body, a.requires_ack, a.published_at, a.expires_at, p.full_name AS published_by, a.published_by AS published_by_id, r.read_at, r.acknowledged_at,
              (a.recipient_ids IS NOT NULL) AS is_private,
              CASE WHEN a.recipient_ids IS NOT NULL AND a.published_by = $1 THEN (SELECT json_agg(x.full_name ORDER BY x.full_name) FROM users x WHERE x.id = ANY(a.recipient_ids)) END AS recipient_names,
              (SELECT count(*)::int FROM announcement_reads x WHERE x.announcement_id = a.id AND x.acknowledged_at IS NOT NULL) AS ack_count,
              CASE WHEN a.recipient_ids IS NOT NULL THEN (SELECT count(*)::int FROM users x WHERE x.status = 'active' AND x.id = ANY(a.recipient_ids))
                   ELSE (SELECT count(*)::int FROM users x WHERE x.status = 'active' AND (a.department_id IS NULL OR x.department_id = a.department_id)) END AS audience
         FROM announcements a LEFT JOIN users p ON p.id = a.published_by LEFT JOIN announcement_reads r ON r.announcement_id = a.id AND r.user_id = $1
        WHERE a.deleted_at IS NULL AND (CASE WHEN a.recipient_ids IS NOT NULL THEN ($1 = ANY(a.recipient_ids) OR a.published_by = $1) ELSE (a.department_id IS NULL OR a.department_id IS NOT DISTINCT FROM $2::uuid) END) AND (a.expires_at IS NULL OR a.expires_at > now()) ORDER BY a.published_at DESC LIMIT 100`, [u.id, u.departmentId]) };
  }

  /** Removes an announcement or private message for everyone. The record is kept; only its publisher or someone who may announce can do it. */
  @Delete('announcements/:id') @Can('hr', 'announce')
  async removeAnnouncement(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    const a: any = await this.db.one(`SELECT id, title, published_by, recipient_ids FROM announcements WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!a || (a.recipient_ids && a.published_by !== u.id)) throw new NotFoundException('Announcement not found');
    await this.db.query(`UPDATE announcements SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, u.id]);
    await this.audit.record({ action: 'announcement.deleted', entity: 'announcement', entityId: id, meta: { title: a.title, private: !!a.recipient_ids, by: u.email } });
    return { id, deleted: true };
  }

  @Delete('holidays/:id') @Can('hr', 'manage_leave')
  async removeHoliday(@Param('id', ParseUUIDPipe) id: string) {
    const h = await this.db.one(`DELETE FROM holidays WHERE id = $1 RETURNING holiday_date, name`, [id]);
    if (!h) throw new NotFoundException('Holiday not found');
    await this.audit.record({ action: 'holiday.deleted', entity: 'holiday', entityId: id, meta: h });
    return { id, deleted: true };
  }

  @Post('announcements/:id/read')
  async read(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    await this.assertAddressedTo(id, u);
    await this.db.query(`INSERT INTO announcement_reads (announcement_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, u.id, this.db.companyId]);
    return { ok: true };
  }

  @Post('announcements/:id/acknowledge')
  async acknowledge(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const a = await this.db.one(`SELECT requires_ack FROM announcements WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!a) throw new NotFoundException('Announcement not found');
    await this.assertAddressedTo(id, u);
    await this.db.query(
      `INSERT INTO announcement_reads (announcement_id, user_id, company_id, acknowledged_at) VALUES ($1,$2,$3, now())
       ON CONFLICT (announcement_id, user_id) DO UPDATE SET acknowledged_at = coalesce(announcement_reads.acknowledged_at, now())`, [id, u.id, this.db.companyId]);
    await this.audit.record({ action: 'announcement.acknowledged', entity: 'announcement', entityId: id });
    return { ok: true };
  }

  /** A private announcement can only be read or acknowledged by the people it was sent to. */
  private async assertAddressedTo(id: string, u: AuthUser) {
    const a = await this.db.one(`SELECT recipient_ids FROM announcements WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!a) throw new NotFoundException('Announcement not found');
    if (a.recipient_ids && !a.recipient_ids.includes(u.id)) throw new NotFoundException('Announcement not found');
  }

  /** Read receipts: who has read and acknowledged, and who is still outstanding. */
  @Get('announcements/:id/receipts') @Can('hr', 'announce')
  async receipts(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const a = await this.db.one(`SELECT * FROM announcements WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!a || (a.recipient_ids && a.published_by !== u.id)) throw new NotFoundException('Announcement not found');
    const rows = await this.db.rows(
      `SELECT u.id, u.full_name, r.read_at, r.acknowledged_at FROM users u LEFT JOIN announcement_reads r ON r.announcement_id = $1 AND r.user_id = u.id
        WHERE u.status = 'active' AND (CASE WHEN $3::uuid[] IS NOT NULL THEN u.id = ANY($3::uuid[]) ELSE ($2::uuid IS NULL OR u.department_id = $2) END) ORDER BY u.full_name`, [id, a.department_id, a.recipient_ids ?? null]);
    return {
      announcement: { id: a.id, title: a.title, requires_ack: a.requires_ack }, audience: rows.length,
      read: rows.filter((r: any) => r.read_at).length, acknowledged: rows.filter((r: any) => r.acknowledged_at).length,
      acknowledged_by: rows.filter((r: any) => r.acknowledged_at).map((r: any) => ({ id: r.id, name: r.full_name, acknowledged_at: r.acknowledged_at })),
      outstanding: rows.filter((r: any) => (a.requires_ack ? !r.acknowledged_at : !r.read_at)).map((r: any) => ({ id: r.id, name: r.full_name })),
    };
  }

  // ── Payroll (HR-07): edit while a draft, send for approval, export only when approved ──
  @Post('payroll/adjustments') @Can('hr', 'payroll')
  addAdjustment(@Body() dto: PayrollAdjDto, @CurrentUser() u: AuthUser) { return this.payroll.addAdjustment(dto, u.id); }

  @Get('payroll/adjustments') @Can('hr', 'payroll')
  async adjustments(@Query('month') m = today().slice(0, 7)) { return { data: await this.payroll.adjustments(m) }; }

  @Patch('payroll/adjustments/:id') @Can('hr', 'payroll')
  updateAdjustment(@Param('id') id: string, @Body() dto: PayrollAdjPatchDto, @CurrentUser() u: AuthUser) { return this.payroll.updateAdjustment(id, dto, u.id); }

  @Delete('payroll/adjustments/:id') @Can('hr', 'payroll')
  removeAdjustment(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.payroll.removeAdjustment(id, u.id); }

  /** The month's payroll: live figures while a draft, the frozen figures once sent for approval, with its status. */
  @Get('payroll/inputs') @Can('hr', 'payroll')
  async payrollInputs(@Query('month') m = today().slice(0, 7)) { return this.payroll.inputs(m); }

  @Post('payroll/:month/submit') @Can('hr', 'payroll')
  submitPayroll(@Param('month') m: string, @CurrentUser() u: AuthUser) { return this.payroll.submit(m, u); }

  @Post('payroll/:month/withdraw') @Can('hr', 'payroll')
  withdrawPayroll(@Param('month') m: string, @CurrentUser() u: AuthUser) { return this.payroll.withdraw(m, u); }

  @Post('payroll/:month/reopen') @Can('hr', 'payroll')
  reopenPayroll(@Param('month') m: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthUser) { return this.payroll.reopen(m, dto.reason, u); }

  /** Only an approved payroll can be exported (409 otherwise). */
  @Get('payroll/inputs.csv') @Can('hr', 'payroll') @Header('content-type', 'text/csv; charset=utf-8')
  async payrollCsv(@Query('month') m = today().slice(0, 7), @CurrentUser() u: AuthUser) { return this.payroll.exportApproved(m, u); }
}
