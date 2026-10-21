import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { GrowthSeed } from '../../seed/growth.seed';

export type AppraisalStatus = 'pending' | 'self_submitted' | 'manager_done' | 'calibrated';
export type CycleAudience = { type: 'all' } | { type: 'departments'; ids: string[] } | { type: 'users'; ids: string[] };

export interface CycleInput {
  name: string; description?: string; period_start: string; period_end: string; self_due?: string; manager_due?: string; calibration_due?: string; audience?: CycleAudience;
}

const LABEL: Record<AppraisalStatus, string> = { pending: 'Pending', self_submitted: 'Self-review submitted', manager_done: 'Manager review done', calibrated: 'Calibrated' };
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Appraisal cycles (PRF-03): a cycle names a period and its participants; each participant writes a self-review, their manager
 * reviews and rates, and HR or an executive calibrates the final rating. A calibrated appraisal is final and stays on the person's history.
 *
 * Who sees what: people see their own appraisal and those of the people they manage; HR, executives and the auditor (appraisals.view with
 * company scope) see every one. The manager's rating and comments are shown to the person only once the appraisal is calibrated.
 */
@Injectable()
export class AppraisalsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private seed: GrowthSeed) {}

  private wide = (u: AuthUser) => this.policy.scope(u, 'appraisals', 'view') === 'company';
  private canManage = (u: AuthUser) => this.policy.can(u, 'appraisals', 'manage');
  private canCalibrate = (u: AuthUser) => this.policy.can(u, 'appraisals', 'calibrate');

  // ───────── Cycles ─────────

  private async participants(a: CycleAudience): Promise<{ id: string; full_name: string; manager_id: string | null }[]> {
    const rows = await this.db.rows<any>(
      `SELECT u.id, u.full_name, u.department_id, u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.status = 'active' AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.key = 'auditor') ORDER BY u.full_name`);
    const keep = rows.filter((r) => a.type === 'all' || (a.type === 'departments' ? !!r.department_id && a.ids.includes(r.department_id) : a.ids.includes(r.id)));
    return keep.map((r) => ({ id: r.id, full_name: r.full_name, manager_id: r.line_manager_id ?? (r.head_user_id && r.head_user_id !== r.id ? r.head_user_id : null) }));
  }

  async createCycle(i: CycleInput, user: AuthUser) {
    if (i.period_end < i.period_start) throw new BadRequestException('The period must end after it starts');
    for (const [k, v] of [['self_due', i.self_due], ['manager_due', i.manager_due], ['calibration_due', i.calibration_due]] as const) if (v && v < i.period_start) throw new BadRequestException(`${k.replace('_', ' ')} cannot be before the period starts`);
    if (i.self_due && i.manager_due && i.manager_due < i.self_due) throw new BadRequestException('Managers\' deadline cannot be before the self-review deadline');
    const audience = i.audience ?? { type: 'all' };
    if (audience.type !== 'all' && !audience.ids?.length) throw new BadRequestException('Choose at least one department or person, or include everyone');
    if (await this.db.one(`SELECT 1 FROM appraisal_cycles WHERE lower(name) = lower($1)`, [i.name.trim()])) throw new ConflictException(`There is already an appraisal cycle called ${i.name.trim()}`);
    const people = await this.participants(audience);
    if (!people.length) throw new BadRequestException('Nobody matches those participants');
    const c = await this.db.one(
      `INSERT INTO appraisal_cycles (company_id, name, description, period_start, period_end, self_due, manager_due, calibration_due, audience, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, i.name.trim(), i.description ?? null, i.period_start, i.period_end, i.self_due ?? null, i.manager_due ?? null, i.calibration_due ?? null, JSON.stringify(audience), user.id]);
    for (const p of people) await this.db.query(`INSERT INTO appraisals (company_id, cycle_id, user_id, manager_id) VALUES ($1,$2,$3,$4)`, [this.db.companyId, c.id, p.id, p.manager_id]);
    await this.audit.record({ action: 'appraisal.cycle_started', entity: 'appraisal_cycle', entityId: c.id, after: { name: c.name, participants: people.length } });
    await this.notifications.notify(people.map((p) => p.id), { type: 'appraisal.cycle_started', title: `Appraisal cycle started: ${c.name}`, body: i.self_due ? `Complete your self-review by ${i.self_due}.` : 'Complete your self-review.', link: { appraisal_cycle_id: c.id } });
    return { ...c, participants: people.length };
  }

  /** Cycles the person can see: all for HR and executives; otherwise those where they or someone they manage is a participant. */
  async listCycles(user: AuthUser) {
    await this.seed.ensure();
    const wide = this.wide(user);
    return this.db.rows(
      `SELECT c.*, (SELECT count(*)::int FROM appraisals a WHERE a.cycle_id = c.id) AS participants,
              (SELECT count(*)::int FROM appraisals a WHERE a.cycle_id = c.id AND a.status = 'pending') AS pending,
              (SELECT count(*)::int FROM appraisals a WHERE a.cycle_id = c.id AND a.status = 'self_submitted') AS self_submitted,
              (SELECT count(*)::int FROM appraisals a WHERE a.cycle_id = c.id AND a.status = 'manager_done') AS manager_done,
              (SELECT count(*)::int FROM appraisals a WHERE a.cycle_id = c.id AND a.status = 'calibrated') AS calibrated
         FROM appraisal_cycles c
        WHERE $1::boolean OR EXISTS (SELECT 1 FROM appraisals a WHERE a.cycle_id = c.id AND (a.user_id = $2 OR a.manager_id = $2 OR EXISTS (SELECT 1 FROM users x WHERE x.id = a.user_id AND x.line_manager_id = $2)))
        ORDER BY c.period_start DESC, c.name`, [wide, user.id]);
  }

  private async cycle(id: string) {
    const c = await this.db.one(`SELECT * FROM appraisal_cycles WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('Appraisal cycle not found');
    return c;
  }

  async closeCycle(id: string, user: AuthUser) {
    const c = await this.cycle(id);
    if (c.status === 'closed') throw new ConflictException('This cycle is already closed');
    const open = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM appraisals WHERE cycle_id = $1 AND status <> 'calibrated'`, [id]))!.n;
    const row = await this.db.one(`UPDATE appraisal_cycles SET status = 'closed', closed_at = now(), closed_by = $2 WHERE id = $1 RETURNING *`, [id, user.id]);
    await this.audit.record({ action: 'appraisal.cycle_closed', entity: 'appraisal_cycle', entityId: id, after: { name: c.name, not_completed: open } });
    return { ...row, not_completed: open };
  }

  async addParticipants(id: string, userIds: string[], user: AuthUser) {
    const c = await this.cycle(id);
    if (c.status === 'closed') throw new ConflictException('This cycle is closed');
    const people = (await this.participants({ type: 'users', ids: userIds }));
    if (people.length !== new Set(userIds).size) throw new BadRequestException('One or more people were not found or cannot be appraised');
    let added = 0; const fresh: string[] = [];
    for (const p of people) {
      const r = await this.db.query(`INSERT INTO appraisals (company_id, cycle_id, user_id, manager_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [this.db.companyId, id, p.id, p.manager_id]);
      if (r.rowCount) { added++; fresh.push(p.id); }
    }
    if (fresh.length) await this.notifications.notify(fresh, { type: 'appraisal.cycle_started', title: `Appraisal cycle started: ${c.name}`, body: 'Complete your self-review.', link: { appraisal_cycle_id: id } });
    await this.audit.record({ action: 'appraisal.participants_added', entity: 'appraisal_cycle', entityId: id, meta: { added, by: user.id } });
    return { added };
  }

  // ───────── Appraisals ─────────

  private readonly baseSql = `SELECT a.id, a.cycle_id, c.name AS cycle, c.period_start, c.period_end, c.status AS cycle_status, c.self_due, c.manager_due, c.calibration_due,
        a.user_id, u.full_name AS person, d.name AS department, a.manager_id, m.full_name AS manager, u.line_manager_id AS current_manager_id, a.status,
        a.self_review, a.self_rating, a.self_submitted_at, a.manager_review, a.manager_rating, a.manager_submitted_at, a.final_rating, a.calibration_note, a.calibrated_at, cb.full_name AS calibrated_by_name
      FROM appraisals a JOIN appraisal_cycles c ON c.id = a.cycle_id JOIN users u ON u.id = a.user_id LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN users m ON m.id = a.manager_id LEFT JOIN users cb ON cb.id = a.calibrated_by`;

  private isManagerOf(user: AuthUser, a: any) { return a.manager_id === user.id || a.current_manager_id === user.id; }
  private canSee(user: AuthUser, a: any) { return a.user_id === user.id || this.isManagerOf(user, a) || this.wide(user); }

  /** The manager's view is hidden from the appraised person until calibration closes the loop. */
  private shape(user: AuthUser, a: any, withText: boolean) {
    const self = a.user_id === user.id && !this.isManagerOf(user, a) && !this.wide(user);
    const hide = self && a.status !== 'calibrated';
    const out: any = {
      id: a.id, cycle_id: a.cycle_id, cycle: a.cycle, cycle_status: a.cycle_status, period_start: a.period_start, period_end: a.period_end, self_due: a.self_due, manager_due: a.manager_due, calibration_due: a.calibration_due,
      user_id: a.user_id, person: a.person, department: a.department, manager_id: a.manager_id, manager: a.manager, status: a.status, status_label: LABEL[a.status as AppraisalStatus],
      self_rating: a.self_rating, self_submitted_at: a.self_submitted_at, manager_rating: hide ? null : a.manager_rating, manager_submitted_at: hide ? null : a.manager_submitted_at,
      final_rating: a.status === 'calibrated' ? a.final_rating : null, calibrated_at: a.calibrated_at,
      overdue: a.cycle_status === 'open' && ((a.status === 'pending' && a.self_due && a.self_due < today()) || (a.status === 'self_submitted' && a.manager_due && a.manager_due < today()) || (a.status === 'manager_done' && a.calibration_due && a.calibration_due < today())),
    };
    if (withText) Object.assign(out, { self_review: a.self_review, manager_review: hide ? null : a.manager_review, calibration_note: a.status === 'calibrated' ? a.calibration_note : (self ? null : a.calibration_note), calibrated_by: a.calibrated_by_name });
    return out;
  }

  async list(user: AuthUser, q: { cycle_id?: string; user_id?: string; status?: string }) {
    const p: any[] = []; const w: string[] = [];
    if (!this.wide(user)) { p.push(user.id); w.push(`(a.user_id = $${p.length} OR a.manager_id = $${p.length} OR u.line_manager_id = $${p.length})`); }
    if (q.cycle_id) { p.push(q.cycle_id); w.push(`a.cycle_id = $${p.length}::uuid`); }
    if (q.user_id) { p.push(q.user_id); w.push(`a.user_id = $${p.length}::uuid`); }
    if (q.status) { p.push(q.status); w.push(`a.status = $${p.length}`); }
    const rows = await this.db.rows<any>(`${this.baseSql} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.period_start DESC, u.full_name LIMIT 2000`, p);
    return rows.map((a) => this.shape(user, a, false));
  }

  private async load(id: string) {
    const a = await this.db.one(`${this.baseSql} WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('Appraisal not found');
    return a;
  }

  async get(user: AuthUser, id: string) {
    const a = await this.load(id);
    if (!this.canSee(user, a)) throw new NotFoundException('Appraisal not found');
    const mine = a.user_id === user.id, mgr = this.isManagerOf(user, a);
    const manager_unassigned = !a.manager_id && !a.current_manager_id;
    const open = a.cycle_status === 'open';
    return {
      ...this.shape(user, a, true),
      can_self_review: open && mine && a.status === 'pending',
      can_manager_review: open && a.status === 'self_submitted' && !mine && (mgr || (manager_unassigned && this.canManage(user))),
      can_calibrate: open && a.status === 'manager_done' && !mine && this.canCalibrate(user),
    };
  }

  private async open(id: string) {
    const a = await this.load(id);
    if (a.cycle_status !== 'open') throw new ConflictException('This appraisal cycle is closed');
    return a;
  }

  async selfReview(user: AuthUser, id: string, i: { text: string; rating?: number }) {
    const a = await this.open(id);
    if (a.user_id !== user.id) throw new NotFoundException('Appraisal not found');
    if (a.status !== 'pending') throw new ConflictException('You have already submitted your self-review');
    await this.db.query(`UPDATE appraisals SET self_review = $2, self_rating = $3, self_submitted_at = now(), status = 'self_submitted', reminded_at = NULL WHERE id = $1`, [id, i.text.trim(), i.rating ?? null]);
    await this.audit.record({ action: 'appraisal.self_review', entity: 'appraisal', entityId: id, meta: { cycle: a.cycle, user_id: a.user_id } });
    const boss = a.manager_id ?? a.current_manager_id;
    if (boss) await this.notifications.notify([boss], { type: 'appraisal.review_due', title: `Appraisal ready for your review: ${a.person}`, body: a.cycle, link: { appraisal_id: id } });
    else await this.notifications.notifyRole('hr_officer', { type: 'appraisal.review_due', title: `Appraisal needs a reviewer: ${a.person}`, body: `${a.cycle}. No line manager is set.`, link: { appraisal_id: id } });
    return this.get(user, id);
  }

  async managerReview(user: AuthUser, id: string, i: { text: string; rating: number }) {
    const a = await this.open(id);
    if (!this.canSee(user, a)) throw new NotFoundException('Appraisal not found');
    if (a.user_id === user.id) throw new ForbiddenException('You cannot review your own appraisal');
    const unassigned = !a.manager_id && !a.current_manager_id;
    if (!this.isManagerOf(user, a) && !(unassigned && this.canManage(user))) throw new ForbiddenException('Only the line manager reviews this appraisal');
    if (a.status !== 'self_submitted') throw new ConflictException(a.status === 'pending' ? 'The self-review has not been submitted yet' : 'The manager review is already done');
    await this.db.query(`UPDATE appraisals SET manager_review = $2, manager_rating = $3, manager_by = $4, manager_submitted_at = now(), status = 'manager_done', reminded_at = NULL WHERE id = $1`, [id, i.text.trim(), i.rating, user.id]);
    await this.audit.record({ action: 'appraisal.manager_review', entity: 'appraisal', entityId: id, meta: { cycle: a.cycle, user_id: a.user_id, rating: i.rating } });
    await this.notifications.notifyRole('hr_officer', { type: 'appraisal.calibration_due', title: `Appraisal ready for calibration: ${a.person}`, body: `${a.cycle}. Manager rating ${i.rating} of 5.`, link: { appraisal_id: id } });
    return this.get(user, id);
  }

  /** The final rating. Changing the manager's rating needs a reason, and nobody calibrates their own appraisal. */
  async calibrate(user: AuthUser, id: string, i: { final_rating: number; note?: string }) {
    const a = await this.open(id);
    if (a.user_id === user.id) throw new ForbiddenException('You cannot calibrate your own appraisal');
    if (a.status !== 'manager_done') throw new ConflictException(a.status === 'calibrated' ? 'This appraisal is already calibrated' : 'The manager review is not done yet');
    if (i.final_rating !== a.manager_rating && (i.note ?? '').trim().length < 5) throw new BadRequestException('Give a reason when the final rating differs from the manager\'s rating');
    await this.db.query(`UPDATE appraisals SET final_rating = $2, calibration_note = $3, calibrated_by = $4, calibrated_at = now(), status = 'calibrated' WHERE id = $1`, [id, i.final_rating, i.note?.trim() || null, user.id]);
    await this.audit.record({ action: 'appraisal.calibrated', entity: 'appraisal', entityId: id, before: { manager_rating: a.manager_rating }, after: { final_rating: i.final_rating }, meta: { cycle: a.cycle, user_id: a.user_id } });
    await this.notifications.notify([a.user_id], { type: 'appraisal.complete', title: 'Your appraisal is complete', body: `${a.cycle}. Final rating ${i.final_rating} of 5.`, link: { appraisal_id: id } });
    return this.get(user, id);
  }

  // ───────── Scheduled work ─────────

  /** Reminds people whose step is past its deadline, once each. */
  async runJobs(): Promise<{ reminded: number }> {
    const rows = await this.db.rows<any>(`${this.baseSql} WHERE c.status = 'open' AND a.reminded_at IS NULL AND a.status <> 'calibrated'`);
    let reminded = 0;
    for (const a of rows) {
      const late = a.status === 'pending' ? a.self_due : a.status === 'self_submitted' ? a.manager_due : a.calibration_due;
      if (!late || late >= today()) continue;
      const who = a.status === 'pending' ? [a.user_id] : a.status === 'self_submitted' ? [a.manager_id ?? a.current_manager_id] : [];
      const what = a.status === 'pending' ? `Your self-review for ${a.cycle} is overdue.` : a.status === 'self_submitted' ? `The review of ${a.person} for ${a.cycle} is overdue.` : `The calibration of ${a.person} for ${a.cycle} is overdue.`;
      if (a.status === 'manager_done') await this.notifications.notifyRole('hr_officer', { type: 'appraisal.overdue', title: what, link: { appraisal_id: a.id } });
      else await this.notifications.notify(who, { type: 'appraisal.overdue', title: what, link: { appraisal_id: a.id }, critical: true });
      await this.db.query(`UPDATE appraisals SET reminded_at = now() WHERE id = $1`, [a.id]); reminded++;
    }
    return { reminded };
  }
}
