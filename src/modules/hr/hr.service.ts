import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { decryptJson, encryptJson } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { ensureChain } from '../finance/finance.support';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { fileIdOf } from '../../platform/files/sniff';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { EmploymentService } from './employment.service';
import { LoansService } from './loans.service';

export interface EmployeeInput {
  full_name: string; personal_email?: string; phone?: string; date_of_birth?: string; gender?: string; address?: string; job_title?: string; grade?: string;
  employment_type?: string; department_id?: string | null; line_manager_id?: string | null; work_location?: string; start_date: string; user_id?: string | null;
  emergency_contact?: { name?: string; phone?: string; relationship?: string }; profile?: EmployeeProfile;
  employment_status?: 'probationary' | 'confirmed' | 'intern'; probation_months?: number | null;
}
/** The parts of an employee's profile that HR keeps adding to. Lists are replaced as a whole by what is sent; each item keeps an id. */
export type EmployeeProfile = Record<string, any>;
export interface Sensitive { salary_kobo?: number; id_type?: string; id_number?: string; bank_name?: string; account_number?: string; account_name?: string; tax_id?: string; pension_pin?: string; medical?: Record<string, string> }

/** The short code for each employment type inside a staff ID (TR-SLS-FSTA-012). */
export const STAFF_TYPE_CODES: Record<string, string> = { full_time: 'FSTA', hybrid: 'HSTA', consultant: 'CONST', contract: 'CONST', intern: 'INTN', remote: 'RMTE', part_time: 'PSTA' };

@Injectable()
export class HrService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private policy: PolicyService, private files: FilesService, private approvals: ApprovalsService, private employment: EmploymentService, private loans: LoansService) {}

  onModuleInit() {
    this.approvals.register('employee_removal', { onApproved: (req) => this.applyRemoval(req), onRejected: (req, c) => this.removalDeclined(req, c), onReturned: (req, c) => this.removalDeclined(req, c) });
    // Employees open their own documents; HR opens everyone's
    // Everybody in the company sees colleagues' photos (the directory and the org chart show them)
    this.files.registerOwner('employee_photo', async () => true);
    this.files.registerOwner('employee_document', async (user, employeeId) => {
      if (this.policy.can(user, 'hr', 'documents')) return true;
      return !!(await this.db.one(`SELECT 1 FROM employees WHERE id = $1 AND user_id = $2`, [employeeId, user.id]));
    });
  }

  async employeeOfUser(userId: string) {
    return this.db.one(`SELECT * FROM employees WHERE user_id = $1`, [userId]);
  }

  async requireEmployee(userId: string) {
    const e = await this.employeeOfUser(userId);
    if (!e) throw new NotFoundException('There is no employee record linked to your login. Ask HR to link it.');
    return e;
  }

  // ───────── Staff added by other routes; removal by approval ─────────

  /** Active logins with no employee record: people added by an administrator or any other route. HR attaches a record to each. */
  async unlinkedUsers() {
    return this.db.rows(
      `SELECT u.id, u.full_name, u.email, u.phone, u.department_id, d.name AS department, u.created_at,
              coalesce((SELECT json_agg(r.name ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '[]'::json) AS roles
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.status = 'active' AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id) ORDER BY u.created_at DESC`);
  }

  /** Asks for a staff member to be removed. Nothing changes until the approval chain approves; then the record is archived (kept) and the login switched off. */
  async requestRemoval(employeeId: string, reason: string, user: AuthUser) {
    const e: any = await this.db.one(`SELECT id, full_name, user_id, removed_at FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    if (e.removed_at) throw new ConflictException('This person has already been removed');
    if (e.user_id && e.user_id === user.id) throw new ForbiddenException('You cannot request your own removal');
    const open = await this.db.one(`SELECT id FROM approval_requests WHERE doc_type = 'employee_removal' AND doc_id = $1 AND status = 'pending'`, [employeeId]);
    if (open) throw new ConflictException('A removal request for this person is already waiting for approval');
    await ensureChain(this.db, 'employee_removal', [{ name: 'Operations Director approval', role: 'operations_director' }, { name: 'Executive approval', role: 'company_executive' }]);
    const req = await this.approvals.submit({ docType: 'employee_removal', docId: employeeId, title: `Remove staff member: ${e.full_name}`, amountKobo: 0, payload: { employee_id: employeeId, reason } }, user);
    await this.audit.record({ action: 'employee.removal_requested', entity: 'employee', entityId: employeeId, meta: { reason, request_id: req.id } });
    return { employee_id: employeeId, approval_request_id: req.id, status: 'pending' };
  }

  private async applyRemoval(req: ApprovalRequest) {
    const id = req.doc_id; const reason = req.payload?.reason ?? null;
    const e: any = await this.db.one(`SELECT id, full_name, user_id, removed_at FROM employees WHERE id = $1 FOR UPDATE`, [id]);
    if (!e || e.removed_at) return;
    await this.db.query(`UPDATE employees SET status = 'exited', end_date = coalesce(end_date, current_date), removed_at = now(), removed_by = $2, removal_reason = $3 WHERE id = $1`, [id, req.requested_by, reason]);
    if (e.user_id) await this.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [e.user_id]);
    await this.audit.record({ action: 'employee.removed', entity: 'employee', entityId: id, meta: { reason, request_id: req.id, login_disabled: !!e.user_id } });
  }

  private async removalDeclined(req: ApprovalRequest, comment?: string) {
    await this.audit.record({ action: 'employee.removal_declined', entity: 'employee', entityId: req.doc_id, meta: { request_id: req.id, comment } });
  }

  // ───────── Employee records (HR-01) ─────────

  /** Keeps the login's department and line manager (used by data scopes and approvals) in step with the HR record. */
  private async syncLogin(employeeId: string) {
    const e = await this.db.one(
      `SELECT e.id, e.user_id, e.department_id, m.user_id AS manager_user_id FROM employees e LEFT JOIN employees m ON m.id = e.line_manager_id WHERE e.id = $1`, [employeeId]);
    if (!e) return;
    if (e.user_id) await this.db.query(`UPDATE users SET department_id = $2, line_manager_id = $3 WHERE id = $1`, [e.user_id, e.department_id, e.manager_user_id]);
    await this.db.query(`UPDATE users u SET line_manager_id = $2 FROM employees r WHERE r.line_manager_id = $1 AND r.user_id = u.id`, [employeeId, e.user_id]);
  }

  private async assertNoCycle(employeeId: string | null, managerId: string | null) {
    if (!managerId) return;
    if (employeeId && managerId === employeeId) throw new BadRequestException('An employee cannot be their own line manager');
    const m = await this.db.one(`SELECT id FROM employees WHERE id = $1`, [managerId]);
    if (!m) throw new BadRequestException('Line manager does not exist');
    if (employeeId) {
      const loop = await this.db.one(
        `WITH RECURSIVE up AS (SELECT id, line_manager_id FROM employees WHERE id = $1
           UNION SELECT e.id, e.line_manager_id FROM employees e JOIN up ON e.id = up.line_manager_id)
         SELECT 1 FROM up WHERE id = $2`, [managerId, employeeId]);
      if (loop) throw new BadRequestException('That would create a reporting loop');
    }
  }

  private async linkUser(userId: string | null | undefined, employeeId: string | null) {
    if (!userId) return;
    const u = await this.db.one(`SELECT id FROM users WHERE id = $1`, [userId]);
    if (!u) throw new BadRequestException('User does not exist in this company');
    const taken = await this.db.one(`SELECT id FROM employees WHERE user_id = $1 AND ($2::uuid IS NULL OR id <> $2)`, [userId, employeeId]);
    if (taken) throw new ConflictException('That login is already linked to another employee');
  }

  /** Staff IDs read TR-SLS-FSTA-012: company, department, employment type, staff number. */
  private async staffPrefix(departmentId: string | null, type: string) {
    const co: any = await this.db.one(`SELECT name, settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const company = String(co?.settings?.staff_id_company_code || 'TR').toUpperCase();
    const d: any = departmentId ? await this.db.one(`SELECT name, code FROM departments WHERE id = $1`, [departmentId]) : null;
    const dept = (d?.code || (d?.name ? String(d.name).replace(/[^A-Za-z]/g, '').slice(0, 3) : 'GEN')).toUpperCase();
    return `${company}-${dept}-${STAFF_TYPE_CODES[type] ?? 'STA'}`;
  }

  private async nextStaffId(departmentId: string | null, type: string) {
    const prefix = await this.staffPrefix(departmentId, type);
    for (;;) {
      const n = await this.numbering.nextCount('staff_no');
      const no = `${prefix}-${String(n).padStart(3, '0')}`;
      if (!(await this.db.one(`SELECT 1 FROM employees WHERE employee_no = $1`, [no]))) return no;   // skip a number HR already typed in by hand
    }
  }

  async staffIdSuggestion(id: string) {
    const e: any = await this.db.one(`SELECT employee_no, department_id, employment_type FROM employees WHERE id = $1`, [id]);
    if (!e) throw new NotFoundException('Employee not found');
    const prefix = await this.staffPrefix(e.department_id, e.employment_type);
    const tail = /-(\d+)$/.exec(e.employee_no)?.[1];
    const number = tail ? tail.padStart(3, '0') : String(await this.numbering.nextCount('staff_no')).padStart(3, '0');
    return { current: e.employee_no, suggested: `${prefix}-${number}` };
  }

  async createEmployee(input: EmployeeInput, actorId: string | null) {
    await this.assertNoCycle(null, input.line_manager_id ?? null);
    await this.linkUser(input.user_id, null);
    const no = await this.nextStaffId(input.department_id ?? null, input.employment_type ?? 'full_time');
    // New staff start on probation (interns as interns) unless HR records someone who is already confirmed
    const status = input.employment_status ?? (input.employment_type === 'intern' ? 'intern' : 'probationary');
    const probEnd = status === 'probationary' ? await this.employment.probationEnd(input.start_date, input.probation_months) : null;
    const e: any = await this.db.one(
      `INSERT INTO employees (company_id, employee_no, user_id, full_name, personal_email, phone, date_of_birth, gender, address, job_title, grade, employment_type,
                              department_id, line_manager_id, work_location, start_date, emergency_contact, created_by, employment_status, probation_months, probation_end)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [this.db.companyId, no, input.user_id ?? null, input.full_name, input.personal_email ?? null, input.phone ?? null, input.date_of_birth ?? null, input.gender ?? null,
        input.address ?? null, input.job_title ?? null, input.grade ?? null, input.employment_type ?? 'full_time', input.department_id ?? null, input.line_manager_id ?? null,
        input.work_location ?? null, input.start_date, JSON.stringify(input.emergency_contact ?? {}), actorId, status, input.probation_months ?? null, probEnd]);
    if (input.profile && Object.keys(input.profile).length) await this.setProfile(e.id, input.profile, { id: actorId ?? '' });
    await this.syncLogin(e.id);
    await this.audit.record({ action: 'employee.created', entity: 'employee', entityId: e.id, after: { employee_no: no, full_name: e.full_name, department_id: e.department_id, employment_status: status, probation_end: probEnd } });
    return e;
  }

  async updateEmployee(id: string, patch: Partial<EmployeeInput>, actorId: string) {
    const before = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Employee not found');
    if (patch.line_manager_id !== undefined) await this.assertNoCycle(id, patch.line_manager_id);
    if (patch.user_id) await this.linkUser(patch.user_id, id);
    const { profile, ...columns } = patch as any;
    if (profile && Object.keys(profile).length) await this.setProfile(id, profile, { id: actorId });
    patch = columns;
    if ((patch as any).employee_no !== undefined) {
      const no = String((patch as any).employee_no).trim();
      (patch as any).employee_no = no;
      if (no !== (before as any).employee_no && await this.db.one(`SELECT 1 FROM employees WHERE employee_no = $1 AND id <> $2`, [no, id])) throw new ConflictException(`Another staff member already has the ID ${no}`);
    }
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      p.push(k === 'emergency_contact' ? JSON.stringify(v) : v);
      sets.push(`${k} = $${p.length}`);
    }
    if (!sets.length) return profile ? await this.db.one(`SELECT * FROM employees WHERE id = $1`, [id]) : before;
    let after = await this.db.one(`UPDATE employees SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    if ((patch as any).start_date !== undefined || (patch as any).probation_months !== undefined) { await this.employment.refreshProbationEnd(id); after = await this.db.one(`SELECT * FROM employees WHERE id = $1`, [id]); }
    await this.syncLogin(id);
    const changed = Object.keys(patch).filter((k) => JSON.stringify((before as any)[k]) !== JSON.stringify((after as any)[k]));
    await this.audit.record({ action: 'employee.updated', entity: 'employee', entityId: id,
      before: Object.fromEntries(changed.map((k) => [k, (before as any)[k]])), after: Object.fromEntries(changed.map((k) => [k, (after as any)[k]])), meta: { by: actorId } });
    return after;
  }

  // ───────── Profile: biodata, education, certifications, work history, extra information ─────────

  private cleanScalar(prev: Record<string, any>, k: string, v: any) { if (v === '' || v == null) delete prev[k]; else prev[k] = v; }

  /**
   * Saves the parts of the profile that were sent: single values replace what was there (empty clears), next of kin is merged field by field, and lists
   * (education, certifications, work history, referees, skills, languages, extra information) are replaced by the list that was sent. A certification can
   * carry `file_ref`, a file the person uploaded; it is attached to the employee's documents (same access rules and audit as the document vault).
   */
  async setProfile(employeeId: string, sent: EmployeeProfile, actor: { id: string }) {
    const e: any = await this.db.one(`SELECT id, profile FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    const out: Record<string, any> = { ...(e.profile ?? {}) };
    const LISTS = ['education', 'certifications', 'work_history', 'referees', 'custom'];
    const prevCertFiles = new Set<string>(((e.profile?.certifications ?? []) as any[]).map((c) => c.file_id).filter(Boolean));
    for (const [k, v] of Object.entries(sent)) {
      if (v === undefined) continue;
      if (k === 'next_of_kin') { const nok: Record<string, any> = { ...(out.next_of_kin ?? {}) }; for (const [nk, nv] of Object.entries(v as Record<string, any>)) this.cleanScalar(nok, nk, nv); if (Object.keys(nok).length) out.next_of_kin = nok; else delete out.next_of_kin; continue; }
      if (k === 'skills' || k === 'languages') { const list = Array.from(new Set((v as string[]).map((x) => x.trim()).filter(Boolean))); if (list.length) out[k] = list; else delete out[k]; continue; }
      if (LISTS.includes(k)) {
        const items: any[] = [];
        for (const raw of v as any[]) {
          const it: Record<string, any> = { ...raw, id: raw.id || randomUUID() };
          for (const f of Object.keys(it)) if (it[f] === '' || it[f] == null) delete it[f];
          if (k === 'certifications') {
            if (it.file_ref) { const f = await this.files.attach(it.file_ref, 'employee_document', employeeId, actor); it.file_id = f.id; it.file_name = f.name; it.file_type = f.content_type; }
            else if (it.file_id && !prevCertFiles.has(it.file_id)) { delete it.file_id; delete it.file_name; delete it.file_type; }
            delete it.file_ref;
          }
          items.push(it);
        }
        if (items.length) out[k] = items; else delete out[k];
        continue;
      }
      this.cleanScalar(out, k, v);
    }
    await this.db.query(`UPDATE employees SET profile = $2 WHERE id = $1`, [employeeId, JSON.stringify(out)]);
    await this.audit.record({ action: 'employee.profile_updated', entity: 'employee', entityId: employeeId, meta: { fields: Object.keys(sent), by: actor.id } });
    return out;
  }

  /** The employee's photograph: an image the person uploaded. Everyone in the company can see it; only HR can change it. */
  async setPhoto(employeeId: string, ref: string, actor: AuthUser) {
    const e: any = await this.db.one(`SELECT id, profile FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    const f = await this.files.assertUsable(ref, actor);
    if (!/^image\/(png|jpeg|gif|webp)$/.test(f.content_type)) throw new BadRequestException('The photo must be a PNG, JPG, GIF or WebP picture');
    await this.files.attach(ref, 'employee_photo', employeeId, actor);
    await this.db.query(`UPDATE employees SET profile = $2 WHERE id = $1`, [employeeId, JSON.stringify({ ...(e.profile ?? {}), photo_file_id: f.id })]);
    await this.audit.record({ action: 'employee.photo_set', entity: 'employee', entityId: employeeId, meta: { by: actor.email } });
    return { photo_file_id: f.id };
  }

  async removePhoto(employeeId: string, actor: AuthUser) {
    const e: any = await this.db.one(`SELECT id, profile FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    const { photo_file_id, ...rest } = e.profile ?? {};
    await this.db.query(`UPDATE employees SET profile = $2 WHERE id = $1`, [employeeId, JSON.stringify(rest)]);
    await this.audit.record({ action: 'employee.photo_removed', entity: 'employee', entityId: employeeId, meta: { by: actor.email } });
    return { removed: !!photo_file_id };
  }

  // ───────── Self-service: the signed-in employee's own profile, picture and payout account ─────────

  /** The details staff may change themselves. Anything that affects pay, role or reporting stays with HR. */
  async updateMyDetails(userId: string, patch: { phone?: string; alt_phone?: string; personal_email?: string; address?: string; marital_status?: string; about?: string; emergency_contact?: { name?: string; phone?: string; relationship?: string } }) {
    const e: any = await this.requireEmployee(userId);
    const { alt_phone, marital_status, about, ...cols } = patch;
    const extra: Record<string, any> = {};
    if (alt_phone !== undefined) extra.alt_phone = alt_phone;
    if (marital_status !== undefined) extra.marital_status = marital_status;
    if (about !== undefined) extra.about = about;
    const sets: string[] = []; const p: any[] = [e.id];
    for (const [k, v] of Object.entries(cols)) {
      if (v === undefined) continue;
      p.push(k === 'emergency_contact' ? JSON.stringify(v) : (v === '' ? null : v));
      sets.push(`${k} = $${p.length}`);
    }
    if (Object.keys(extra).length) { p.push(JSON.stringify({ ...(e.profile ?? {}), ...extra })); sets.push(`profile = $${p.length}`); }
    if (!sets.length) throw new BadRequestException('Nothing to update');
    const after: any = await this.db.one(`UPDATE employees SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    if (patch.phone !== undefined) await this.db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [userId, patch.phone || null]);
    await this.audit.record({ action: 'employee.self_updated', entity: 'employee', entityId: e.id, meta: { fields: [...Object.keys(cols), ...Object.keys(extra)], by: userId } });
    return after;
  }

  async setMyPhoto(actor: AuthUser, ref: string) { const e: any = await this.requireEmployee(actor.id); return this.setPhoto(e.id, ref, actor); }
  async removeMyPhoto(actor: AuthUser) { const e: any = await this.requireEmployee(actor.id); return this.removePhoto(e.id, actor); }

  /** The bank account a person gave for loan payouts and salary. Only the bank fields of the protected record are ever returned here. */
  async payoutAccount(employeeId: string, actor?: AuthUser, viewer: 'self' | 'staff' = 'self') {
    const row = await this.db.one(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [employeeId]);
    const s = row ? decryptJson<Sensitive>(row.ciphertext) : {};
    if (viewer === 'staff' && actor) await this.audit.record({ action: 'employee.bank_viewed', entity: 'employee', entityId: employeeId, meta: { by: actor.email } });
    return { employee_id: employeeId, bank_name: s.bank_name ?? '', account_number: s.account_number ?? '', account_name: s.account_name ?? '' };
  }

  async setMyAccount(actor: AuthUser, d: { bank_name: string; account_number: string; account_name: string }) {
    const e: any = await this.requireEmployee(actor.id);
    await this.setSensitive(e.id, { bank_name: d.bank_name, account_number: d.account_number, account_name: d.account_name }, actor);
    return this.payoutAccount(e.id);
  }

  // ───────── Protected data: salary, ID, bank (encrypted; HR and executives only) ─────────

  async getSensitive(employeeId: string, actor: AuthUser): Promise<Sensitive & { employee_id: string }> {
    const row = await this.db.one(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [employeeId]);
    await this.audit.record({ action: 'employee.sensitive_viewed', entity: 'employee', entityId: employeeId, meta: { by: actor.email } });
    return { employee_id: employeeId, ...(row ? decryptJson<Sensitive>(row.ciphertext) : {}) };
  }

  async setSensitive(employeeId: string, data: Sensitive, actor: AuthUser) {
    const e = await this.db.one(`SELECT id FROM employees WHERE id = $1`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    const row = await this.db.one(`SELECT ciphertext FROM employee_sensitive WHERE employee_id = $1`, [employeeId]);
    const merged = { ...(row ? decryptJson<Sensitive>(row.ciphertext) : {}), ...data };
    await this.db.query(
      `INSERT INTO employee_sensitive (employee_id, company_id, ciphertext, updated_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (employee_id) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [employeeId, this.db.companyId, encryptJson(merged), actor.id]);
    // The audit entry records which fields changed, never the values.
    await this.audit.record({ action: 'employee.sensitive_updated', entity: 'employee', entityId: employeeId, meta: { fields: Object.keys(data), by: actor.email } });
    return { employee_id: employeeId, updated_fields: Object.keys(data) };
  }

  async addDisciplinary(employeeId: string, d: { kind: string; occurred_on: string; summary: string }, actorId: string) {
    const r = await this.db.one(`INSERT INTO disciplinary_records (company_id, employee_id, kind, occurred_on, summary, issued_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, employeeId, d.kind, d.occurred_on, d.summary, actorId]);
    await this.audit.record({ action: 'disciplinary.recorded', entity: 'employee', entityId: employeeId, meta: { kind: d.kind } });
    return r;
  }

  // ───────── Document vault (HR-02) ─────────

  async addDocument(employeeId: string, d: { doc_type: string; title: string; file_ref: string; file_name?: string; mime_type?: string; issued_on?: string; expires_on?: string }, actor: Pick<AuthUser, 'id'>) {
    const actorId = actor.id;
    const e = await this.db.one(`SELECT id FROM employees WHERE id = $1`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    if (fileIdOf(d.file_ref)) {
      const f = await this.files.attach(d.file_ref, 'employee_document', employeeId, actor);
      d = { ...d, file_name: d.file_name ?? f.name, mime_type: f.content_type };
    }
    const row = await this.db.one(
      `INSERT INTO employee_documents (company_id, employee_id, doc_type, title, file_ref, file_name, mime_type, issued_on, expires_on, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, employeeId, d.doc_type, d.title, d.file_ref, d.file_name ?? null, d.mime_type ?? null, d.issued_on ?? null, d.expires_on ?? null, actorId]);
    await this.audit.record({ action: 'employee_document.added', entity: 'employee', entityId: employeeId, meta: { doc_type: d.doc_type, title: d.title } });
    return row;
  }

  /** Employees see their own documents; HR sees everyone's. Every read is audited. */
  async listDocuments(employeeId: string, user: AuthUser) {
    const e = await this.db.one(`SELECT id, user_id FROM employees WHERE id = $1`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    if (e.user_id !== user.id && !this.policy.can(user, 'hr', 'documents')) throw new ForbiddenException('Restricted to the employee and HR');
    const rows = await this.db.rows(`SELECT id, doc_type, title, file_ref, file_name, mime_type, issued_on, expires_on, created_at FROM employee_documents WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC`, [employeeId]).then((r) => r.map((d: any) => ({ ...d, download_url: this.files.link(d.file_ref) })));
    await this.audit.record({ action: 'employee_document.accessed', entity: 'employee', entityId: employeeId, meta: { count: rows.length, by: user.email } });
    return rows;
  }

  async allDocuments(user: AuthUser) {
    const rows = await this.db.rows(
      `SELECT d.id, d.employee_id, e.full_name, d.doc_type, d.title, d.file_ref, d.file_name, d.mime_type, d.issued_on, d.expires_on, d.created_at
         FROM employee_documents d JOIN employees e ON e.id = d.employee_id WHERE d.deleted_at IS NULL ORDER BY d.created_at DESC`).then((r) => r.map((d: any) => ({ ...d, download_url: this.files.link(d.file_ref) })));
    await this.audit.record({ action: 'employee_document.accessed', entity: 'employee_document', entityId: 'all', meta: { count: rows.length, by: user.email } });
    return rows;
  }

  /** Takes a document out of the vault. It is hidden, not erased: the record and its file stay for the audit trail. */
  async removeDocument(id: string, user: AuthUser) {
    const d: any = await this.db.one(`SELECT d.id, d.title, d.employee_id FROM employee_documents d WHERE d.id = $1 AND d.deleted_at IS NULL FOR UPDATE`, [id]);
    if (!d) throw new NotFoundException('Document not found');
    await this.db.query(`UPDATE employee_documents SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, user.id]);
    await this.audit.record({ action: 'employee_document.deleted', entity: 'employee', entityId: d.employee_id, meta: { document: d.title, by: user.email } });
    return { id, deleted: true };
  }

  async expiringDocuments(days: number) {
    return this.db.rows(
      `SELECT d.id, d.doc_type, d.title, d.expires_on, (d.expires_on - current_date) AS days_left, e.id AS employee_id, e.full_name
         FROM employee_documents d JOIN employees e ON e.id = d.employee_id
        WHERE d.deleted_at IS NULL AND d.expires_on IS NOT NULL AND d.expires_on <= current_date + $1::int AND e.status <> 'exited' ORDER BY d.expires_on`, [days]);
  }

  // ───────── Org chart (HR-04) ─────────

  async orgChart() {
    const rows = await this.db.rows(
      `SELECT e.id, e.user_id, e.full_name, e.job_title, e.line_manager_id, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id
        WHERE e.status <> 'exited' ORDER BY e.full_name`);
    const byId = new Map<string, any>(rows.map((r: any) => [r.id, { ...r, reports: [] as any[] }]));
    const roots: any[] = [];
    for (const n of byId.values()) {
      const parent = n.line_manager_id ? byId.get(n.line_manager_id) : null;
      (parent ? parent.reports : roots).push(n);
    }
    const strip = (n: any): any => ({ id: n.id, user_id: n.user_id, name: n.full_name, title: n.job_title, department: n.department, reports: n.reports.map(strip) });
    return { headcount: rows.length, roots: roots.map(strip) };
  }

  // ───────── Onboarding and offboarding (HR-05) ─────────

  private async pickAssignee(owner: string, employee: any): Promise<string | null> {
    if (owner === 'line_manager') {
      const m = employee.line_manager_id ? await this.db.one(`SELECT user_id FROM employees WHERE id = $1`, [employee.line_manager_id]) : null;
      if (m?.user_id) return m.user_id;
      const head = employee.department_id ? await this.db.one(`SELECT head_user_id FROM departments WHERE id = $1`, [employee.department_id]) : null;
      if (head?.head_user_id) return head.head_user_id;
      owner = 'hr';
    }
    const role = ({ hr: 'hr_officer', it: 'super_admin', finance: 'finance_officer' } as Record<string, string>)[owner] ?? 'hr_officer';
    const r = await this.db.one<{ id: string }>(
      `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key = $1 AND u.status = 'active'
        ORDER BY (SELECT count(*) FROM tasks t WHERE t.assignee_id = u.id AND t.deleted_at IS NULL AND t.status IN ('open','in_progress')), u.id LIMIT 1`, [role]);
    return r?.id ?? null;
  }

  async startChecklist(employeeId: string, kind: 'onboarding' | 'offboarding', actorId: string) {
    const e = await this.db.one(`SELECT * FROM employees WHERE id = $1`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    const prefix = kind === 'onboarding' ? '[Onboarding]' : '[Offboarding]';
    const started = await this.db.one(`SELECT 1 FROM tasks WHERE deleted_at IS NULL AND linked_type = 'employee' AND linked_id = $1 AND title LIKE $2`, [employeeId, `${prefix}%`]);
    if (started) throw new ConflictException(`The ${kind} checklist has already been started for this employee`);
    const tpl = await this.db.one(`SELECT items FROM hr_checklist_templates WHERE kind = $1`, [kind]);
    if (!tpl) throw new BadRequestException(`No ${kind} template is configured`);
    const base = kind === 'onboarding' && e.start_date > today() ? new Date(e.start_date + 'T00:00:00Z') : new Date();
    for (const item of tpl.items as { title: string; owner: string; due_days: number }[]) {
      const assignee = await this.pickAssignee(item.owner, e);
      await this.db.query(
        `INSERT INTO tasks (company_id, title, description, assignee_id, created_by, due_at, priority, linked_type, linked_id) VALUES ($1,$2,$3,$4,$5,$6,'normal','employee',$7)`,
        [this.db.companyId, `${prefix} ${item.title}: ${e.full_name}`, `Owner: ${item.owner.replace('_', ' ')}`, assignee, actorId, new Date(base.getTime() + item.due_days * 864e5).toISOString(), employeeId]);
      await this.notifications.notify([assignee], { type: 'hr.checklist_task', title: `${prefix} ${item.title}: ${e.full_name}`, link: { employee_id: employeeId } });
    }
    await this.audit.record({ action: `employee.${kind}_started`, entity: 'employee', entityId: employeeId });
    return this.checklistProgress(employeeId);
  }

  async checklistProgress(employeeId: string) {
    const tasks = await this.db.rows(
      `SELECT t.id, t.title, t.status, t.due_at, u.full_name AS assignee FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.deleted_at IS NULL AND t.linked_type = 'employee' AND t.linked_id = $1 AND (t.title LIKE '[Onboarding]%' OR t.title LIKE '[Offboarding]%') ORDER BY t.due_at, t.title`, [employeeId]);
    const of = (p: string) => { const l = tasks.filter((t: any) => t.title.startsWith(p)); return { total: l.length, done: l.filter((t: any) => t.status === 'done').length, tasks: l }; };
    return { onboarding: of('[Onboarding]'), offboarding: of('[Offboarding]') };
  }

  /** Records the exit date, starts offboarding, and the login is switched off on the last day (see runJobs). */
  async startExit(employeeId: string, lastDay: string, reason: string, actorId: string) {
    const e = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
    if (!e) throw new NotFoundException('Employee not found');
    if (e.status !== 'active') throw new ConflictException(`Employee is already ${e.status}`);
    if (lastDay < e.start_date) throw new BadRequestException('Last day cannot be before the start date');
    await this.db.query(`UPDATE employees SET status = 'exiting', end_date = $2 WHERE id = $1`, [employeeId, lastDay]);
    await this.audit.record({ action: 'employee.exit_started', entity: 'employee', entityId: employeeId, meta: { last_day: lastDay, reason } });
    return { employee_id: employeeId, last_day: lastDay, checklist: await this.startChecklist(employeeId, 'offboarding', actorId) };
  }

  // ───────── Payroll inputs (HR-07): exported to the payroll provider; Tri-OP does not run payroll ─────────

  async addAdjustment(a: { employee_id: string; month: string; kind: 'allowance' | 'deduction'; label: string; amount_kobo: number }, actorId: string) {
    const row = await this.db.one(`INSERT INTO payroll_adjustments (company_id, employee_id, month, kind, label, amount_kobo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, a.employee_id, a.month, a.kind, a.label, a.amount_kobo, actorId]);
    await this.audit.record({ action: 'payroll.adjustment_added', entity: 'employee', entityId: a.employee_id, meta: { month: a.month, kind: a.kind, label: a.label } });
    return row;
  }

  /** Goes to everyone, to one department, or (recipient_ids) only to the named people. */
  async publishAnnouncement(a: { title: string; body: string; department_id?: string; recipient_ids?: string[]; requires_ack?: boolean; expires_at?: string }, actorId: string) {
    let recipients: string[] | null = null;
    if (a.recipient_ids?.length) {
      const ok = await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [Array.from(new Set(a.recipient_ids))]);
      if (!ok.length) throw new BadRequestException('None of the chosen people can receive messages (they need an active login)');
      recipients = ok.map((x) => x.id);
    }
    const row = await this.db.one(
      `INSERT INTO announcements (company_id, title, body, department_id, recipient_ids, requires_ack, published_by, expires_at) VALUES ($1,$2,$3,$4,$5::uuid[],$6,$7,$8) RETURNING *`,
      [this.db.companyId, a.title, a.body, recipients ? null : a.department_id ?? null, recipients, a.requires_ack ?? false, actorId, a.expires_at ?? null]);
    const audience = recipients ? recipients.map((id) => ({ id })) : await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND ($1::uuid IS NULL OR department_id = $1)`, [a.department_id ?? null]);
    await this.notifications.notify(audience.map((u) => u.id), { type: 'announcement', title: a.title, body: a.requires_ack ? 'Please read and acknowledge.' : undefined, link: { announcement_id: row.id } });
    await this.audit.record({ action: 'announcement.published', entity: 'announcement', entityId: row.id, meta: { audience: audience.length, private: !!recipients, requires_ack: row.requires_ack } });
    return { ...row, audience: audience.length };
  }

  // ───────── Scheduled work ─────────

  /** Document expiry alerts (once each) and switching off the logins of people whose last day has passed. */
  async runJobs(): Promise<{ expiry_alerts: number; exits_finalised: number; probation_notices: number; probation_overdue: number; loans_overdue: number }> {
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const days = Number(co?.settings?.doc_expiry_alert_days ?? 30);
    const due = await this.db.rows(
      `SELECT d.id, d.title, d.expires_on, e.full_name, e.user_id FROM employee_documents d JOIN employees e ON e.id = d.employee_id
        WHERE d.deleted_at IS NULL AND d.expires_on IS NOT NULL AND d.expires_on <= current_date + $1::int AND d.expiry_alerted_at IS NULL AND e.status <> 'exited' FOR UPDATE OF d`, [days]);
    for (const d of due) {
      const n = { type: 'hr.document_expiring', title: `Document expiring: ${d.title} (${d.full_name})`, body: `Expires ${d.expires_on}`, critical: true };
      await this.notifications.notifyRole('hr_officer', n);
      await this.notifications.notify([d.user_id], n);
      await this.db.query(`UPDATE employee_documents SET expiry_alerted_at = now() WHERE id = $1`, [d.id]);
    }
    const leavers = await this.db.rows(`SELECT id, user_id, full_name FROM employees WHERE status = 'exiting' AND end_date < current_date FOR UPDATE`);
    for (const l of leavers) {
      await this.db.query(`UPDATE employees SET status = 'exited' WHERE id = $1`, [l.id]);
      if (l.user_id) await this.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [l.user_id]);
      await this.audit.record({ action: 'employee.exited', entity: 'employee', entityId: l.id, meta: { login_disabled: !!l.user_id } });
    }
    return { expiry_alerts: due.length, exits_finalised: leavers.length, ...(await this.employment.runJobs()), ...(await this.loans.runJobs()) };
  }
}
