import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { normalizePhone } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';

export const FACILITY_CATEGORIES = ['Plumbing', 'Electrical', 'Cleaning', 'Security', 'Landscaping', 'Structural', 'Other'];
const OPEN = ['new', 'assigned', 'in_progress'];
/** Link type used on tasks created from a facility request (the Tasks screens show it as "facility"). */
export const FACILITY_LINK = 'facility';

/**
 * OPS-15 Facility management requests for properties Triconna manages (owners and residents): logged with a category, property and priority,
 * assigned, tracked to completion with their cost and a thread of notes, and linked to tasks.
 */
@Injectable()
export class FacilityService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private policy: PolicyService, private messaging: MessagingService) {}

  // ───────── Access ─────────

  /** Everyone with facility.view sees what their data scope covers, plus requests they logged or are assigned. */
  private visibility(user: AuthUser, alias: string, startIdx: number) {
    const sc = this.policy.scopeSql(user, this.policy.scope(user, 'facility', 'view') ?? 'own', `${alias}.assignee_id`, startIdx);
    const u = `$${startIdx + sc.params.length}`;
    return { sql: `(${sc.sql} OR ${alias}.created_by = ${u} OR ${alias}.assignee_id = ${u})`, params: [...sc.params, user.id] };
  }

  private static SELECT = `f.*, c.name AS client_name, c.phone AS client_phone, a.full_name AS assignee_name, cr.full_name AS created_by_name, es.name AS estate_name,
      (SELECT count(*)::int FROM tasks t WHERE t.deleted_at IS NULL AND t.linked_type = '${FACILITY_LINK}' AND t.linked_id = f.id::text) AS tasks,
      (SELECT count(*)::int FROM tasks t WHERE t.deleted_at IS NULL AND t.linked_type = '${FACILITY_LINK}' AND t.linked_id = f.id::text AND t.status IN ('open','in_progress','in_review','blocked')) AS open_tasks`;
  private static FROM = `FROM facility_requests f LEFT JOIN clients c ON c.id = f.client_id LEFT JOIN users a ON a.id = f.assignee_id LEFT JOIN users cr ON cr.id = f.created_by LEFT JOIN estates es ON es.id = f.estate_id`;

  async require(user: AuthUser, id: string) {
    const v = this.visibility(user, 'f', 2);
    const f = await this.db.one(`SELECT ${FacilityService.SELECT} ${FacilityService.FROM} WHERE f.id = $1 AND ${v.sql}`, [id, ...v.params]);
    if (!f) throw new NotFoundException('Facility request not found');
    return f;
  }

  /** Who may change a request: facility.edit, or the person it is assigned to. */
  private canWork(user: AuthUser, f: { assignee_id: string | null }) { return this.policy.can(user, 'facility', 'edit') || f.assignee_id === user.id; }
  private requireWork(user: AuthUser, f: { assignee_id: string | null }) { if (!this.canWork(user, f)) throw new ForbiddenException('Only the person it is assigned to, or a facility manager, can change this request'); }

  async list(user: AuthUser, q: Record<string, string>) {
    const v = this.visibility(user, 'f', 1);
    const p = [...v.params]; const w = [v.sql];
    const add = (sql: string, val: unknown) => { p.push(val); w.push(sql.replace(/\?/g, `$${p.length}`)); };
    if (q.status) add(`f.status = ANY(string_to_array(?, ','))`, q.status);
    if (q.category) add('f.category = ?', q.category);
    if (q.priority) add('f.priority = ?', q.priority);
    if (q.assignee_id) add('f.assignee_id = ?', q.assignee_id);
    if (q.client_id) add('f.client_id = ?', q.client_id);
    if (q.open === 'true') w.push(`f.status IN ('new','assigned','in_progress')`);
    if (q.q) add(`(f.request_no ILIKE ? OR f.property ILIKE ? OR f.description ILIKE ?)`, `%${q.q}%`);
    return this.db.rows(`SELECT ${FacilityService.SELECT} ${FacilityService.FROM} WHERE ${w.join(' AND ')} ORDER BY (f.status IN ('completed','cancelled')), f.created_at DESC LIMIT 500`, p);
  }

  async detail(user: AuthUser, id: string) {
    const f = await this.require(user, id);
    const [notes, tasks] = await Promise.all([
      this.db.rows(`SELECT n.id, n.kind, n.body, n.created_at, n.author_id, u.full_name AS author FROM facility_request_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.request_id = $1 ORDER BY n.created_at, n.id`, [id]),
      this.db.rows(`SELECT t.id, t.title, t.status, t.due_at, u.full_name AS assignee FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id WHERE t.deleted_at IS NULL AND t.linked_type = '${FACILITY_LINK}' AND t.linked_id = $1 ORDER BY t.created_at`, [id]),
    ]);
    return { ...f, notes, linked_tasks: tasks, can_work: this.canWork(user, f) };
  }

  private async note(id: string, kind: string, body: string, userId: string | null) {
    await this.db.query(`INSERT INTO facility_request_notes (company_id, request_id, author_id, kind, body) VALUES ($1,$2,$3,$4,$5)`, [this.db.companyId, id, userId, kind, body]);
  }

  private link(id: string): any { return `#/work/facility?f=${id}`; }      // the notification bell turns a link string into a route

  // ───────── Logging and assigning ─────────

  async create(i: { property: string; client_id?: string; estate_id?: string; category: string; priority?: string; description: string; assignee_id?: string; due_date?: string }, user: AuthUser) {
    if (i.client_id && !(await this.db.one(`SELECT 1 FROM clients WHERE id = $1`, [i.client_id]))) throw new BadRequestException('Client not found');
    if (i.estate_id && !(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [i.estate_id]))) throw new BadRequestException('Estate not found');
    if (i.assignee_id) await this.requireAssignable(i.assignee_id, user);
    const no = await this.numbering.next('facility', 'FM', { pad: 4 });
    const f = await this.db.one(
      `INSERT INTO facility_requests (company_id, request_no, property, client_id, estate_id, category, priority, description, status, assignee_id, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, no, i.property.trim(), i.client_id ?? null, i.estate_id ?? null, i.category, i.priority ?? 'normal', i.description.trim(), i.assignee_id ? 'assigned' : 'new', i.assignee_id ?? null, i.due_date ?? null, user.id]);
    await this.note(f.id, 'status', i.assignee_id ? 'Logged and assigned' : 'Logged', user.id);
    await this.audit.record({ action: 'facility_request.created', entity: 'facility_request', entityId: f.id, after: { request_no: no, property: f.property, category: f.category, priority: f.priority } });
    if (i.assignee_id) await this.notifyAssigned(f, i.assignee_id, user);
    else await this.notifyManagers(f, user);
    return f;
  }

  private async requireAssignable(assigneeId: string, user: AuthUser) {
    if (assigneeId !== user.id) this.policy.require(user, 'facility', 'assign');
    if (!(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [assigneeId]))) throw new BadRequestException('That person cannot be assigned: not an active user');
  }

  private async notifyAssigned(f: any, assigneeId: string, by: AuthUser) {
    await this.notifications.notify([assigneeId].filter((x) => x !== by.id), { type: 'facility.assigned', critical: f.priority === 'urgent', title: `Facility request assigned to you: ${f.request_no}`, body: `${f.property} · ${f.category}`, link: this.link(f.id) });
  }

  /** A request nobody has picked up goes to whoever manages facilities (people allowed to assign them). */
  private async notifyManagers(f: any, by: AuthUser) {
    const rows = await this.db.rows<{ user_id: string }>(
      `SELECT DISTINCT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id WHERE r.key IN ('property_manager') AND u.status = 'active'`);
    await this.notifications.notify(rows.map((r) => r.user_id).filter((x) => x !== by.id), { type: 'facility.logged', critical: f.priority === 'urgent', title: `New facility request ${f.request_no}: ${f.property}`, body: `${f.category} · ${f.priority}`, link: this.link(f.id) });
  }

  async update(id: string, patch: { property?: string; category?: string; priority?: string; description?: string; due_date?: string | null; client_id?: string | null; estate_id?: string | null }, user: AuthUser) {
    const f = await this.require(user, id);
    if (!this.policy.can(user, 'facility', 'edit') && f.created_by !== user.id) throw new ForbiddenException('Only the person who logged this request, or a facility manager, can change its details');
    if (OPEN.indexOf(f.status) < 0) throw new ConflictException(`This request is ${f.status}`);
    const sets: string[] = []; const p: any[] = [id];
    for (const k of ['property', 'category', 'priority', 'description', 'due_date', 'client_id', 'estate_id'] as const) if (patch[k] !== undefined) { p.push(typeof patch[k] === 'string' ? (patch[k] as string).trim() : patch[k]); sets.push(`${k} = $${p.length}`); }
    if (!sets.length) return f;
    const after = await this.db.one(`UPDATE facility_requests SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'facility_request.updated', entity: 'facility_request', entityId: id, before: Object.fromEntries(sets.map((s) => [s.split(' ')[0], f[s.split(' ')[0]]])), after: Object.fromEntries(sets.map((s) => [s.split(' ')[0], after[s.split(' ')[0]]])) });
    return after;
  }

  async assign(id: string, assigneeId: string, user: AuthUser) {
    const f = await this.require(user, id);
    this.policy.require(user, 'facility', 'assign');
    if (!OPEN.includes(f.status)) throw new ConflictException(`This request is ${f.status}`);
    await this.requireAssignable(assigneeId, user);
    await this.db.query(`UPDATE facility_requests SET assignee_id = $2, status = CASE WHEN status = 'new' THEN 'assigned' ELSE status END WHERE id = $1`, [id, assigneeId]);
    const who = await this.db.one(`SELECT full_name FROM users WHERE id = $1`, [assigneeId]);
    await this.note(id, 'assignment', `Assigned to ${who!.full_name}`, user.id);
    await this.audit.record({ action: 'facility_request.assigned', entity: 'facility_request', entityId: id, before: { assignee_id: f.assignee_id }, after: { assignee_id: assigneeId } });
    await this.notifyAssigned(f, assigneeId, user);
    return this.detail(user, id);
  }

  async setStatus(id: string, status: 'new' | 'assigned' | 'in_progress', user: AuthUser) {
    const f = await this.require(user, id);
    this.requireWork(user, f);
    if (!OPEN.includes(f.status)) throw new ConflictException(`This request is ${f.status}`);
    if (status !== 'new' && !f.assignee_id) throw new ConflictException('Assign the request to someone first');
    if (status === f.status) return this.detail(user, id);
    await this.db.query(`UPDATE facility_requests SET status = $2 WHERE id = $1`, [id, status]);
    await this.note(id, 'status', `Status changed to ${status.replace('_', ' ')}`, user.id);
    await this.audit.record({ action: 'facility_request.status_changed', entity: 'facility_request', entityId: id, before: { status: f.status }, after: { status } });
    return this.detail(user, id);
  }

  async addNote(id: string, body: string, user: AuthUser) {
    const f = await this.require(user, id);
    await this.note(id, 'note', body.trim(), user.id);
    await this.notifications.notify([f.assignee_id, f.created_by].filter((x) => x && x !== user.id), { type: 'facility.note', title: `Note on ${f.request_no}: ${f.property}`, body: body.slice(0, 140), link: this.link(id) });
    return this.detail(user, id);
  }

  async setCost(id: string, costKobo: number, note: string | undefined, user: AuthUser) {
    const f = await this.require(user, id);
    this.requireWork(user, f);
    if (['cancelled'].includes(f.status)) throw new ConflictException('This request was cancelled');
    await this.db.query(`UPDATE facility_requests SET cost_kobo = $2 WHERE id = $1`, [id, costKobo]);
    await this.note(id, 'cost', `Cost recorded: ₦${(costKobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}${note ? ` (${note})` : ''}`, user.id);
    await this.audit.record({ action: 'facility_request.cost_recorded', entity: 'facility_request', entityId: id, before: { cost_kobo: f.cost_kobo }, after: { cost_kobo: costKobo } });
    return this.detail(user, id);
  }

  /** Completing needs a note on what was done. Linked tasks that are still open stop it unless `force` is set. The client is told by SMS. */
  async complete(id: string, i: { note: string; cost_kobo?: number; force?: boolean }, user: AuthUser) {
    const f = await this.require(user, id);
    this.requireWork(user, f);
    if (!OPEN.includes(f.status)) throw new ConflictException(`This request is ${f.status}`);
    if (f.open_tasks > 0 && !i.force) throw new ConflictException({ statusCode: 409, message: `${f.open_tasks} linked task(s) are still open. Finish them, or complete the request anyway.`, open_tasks: f.open_tasks });
    await this.db.query(`UPDATE facility_requests SET status = 'completed', completed_at = now(), completed_by = $2, completion_note = $3, cost_kobo = coalesce($4::bigint, cost_kobo) WHERE id = $1`, [id, user.id, i.note.trim(), i.cost_kobo ?? null]);
    await this.note(id, 'completion', `Completed: ${i.note.trim()}`, user.id);
    await this.audit.record({ action: 'facility_request.completed', entity: 'facility_request', entityId: id, before: { status: f.status }, after: { status: 'completed', cost_kobo: i.cost_kobo ?? f.cost_kobo }, meta: { forced: !!i.force } });
    await this.notifications.notify([f.created_by, f.assignee_id].filter((x) => x && x !== user.id), { type: 'facility.completed', title: `Facility request completed: ${f.request_no}`, body: f.property, link: this.link(id) });
    const phone = normalizePhone(f.client_phone);
    if (phone) await this.messaging.queue({ channel: 'sms', to: phone, body: `Triconna Facilities: request ${f.request_no} (${f.property}) is complete.`, clientId: f.client_id, relatedType: 'facility_request', relatedId: id });
    return this.detail(user, id);
  }

  async cancel(id: string, reason: string, user: AuthUser) {
    const f = await this.require(user, id);
    if (!this.policy.can(user, 'facility', 'edit') && f.created_by !== user.id) throw new ForbiddenException('Only the person who logged this request, or a facility manager, can cancel it');
    if (!OPEN.includes(f.status)) throw new ConflictException(`This request is ${f.status}`);
    await this.db.query(`UPDATE facility_requests SET status = 'cancelled' WHERE id = $1`, [id]);
    await this.note(id, 'status', `Cancelled: ${reason}`, user.id);
    await this.audit.record({ action: 'facility_request.cancelled', entity: 'facility_request', entityId: id, meta: { reason } });
    return this.detail(user, id);
  }

  async reopen(id: string, user: AuthUser) {
    const f = await this.require(user, id);
    this.policy.require(user, 'facility', 'edit');
    if (!['completed', 'cancelled'].includes(f.status)) throw new ConflictException('Only a completed or cancelled request can be reopened');
    await this.db.query(`UPDATE facility_requests SET status = $2, completed_at = NULL, completed_by = NULL WHERE id = $1`, [id, f.assignee_id ? 'assigned' : 'new']);
    await this.note(id, 'status', 'Reopened', user.id);
    await this.audit.record({ action: 'facility_request.reopened', entity: 'facility_request', entityId: id, before: { status: f.status } });
    return this.detail(user, id);
  }

  /** Request numbers and counts for the Facility tab header. */
  async summary(user: AuthUser) {
    const v = this.visibility(user, 'f', 1);
    const r = await this.db.one(
      `SELECT count(*) FILTER (WHERE f.status IN ('new','assigned','in_progress'))::int AS open, count(*) FILTER (WHERE f.status = 'new')::int AS unassigned,
              count(*) FILTER (WHERE f.status = 'completed' AND f.completed_at >= date_trunc('month', now()))::int AS completed_this_month,
              coalesce(sum(f.cost_kobo) FILTER (WHERE f.status = 'completed' AND f.completed_at >= date_trunc('month', now())), 0)::bigint AS cost_this_month_kobo
         FROM facility_requests f WHERE ${v.sql}`, v.params);
    return r;
  }
}
