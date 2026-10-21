import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { fileIdOf } from '../../platform/files/sniff';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { Audience, inAudience } from './audience';
import { AssessmentsService } from './assessments.service';
import { LearningExtrasService } from './lnd-extras.service';
import { GrowthSeed } from '../../seed/growth.seed';
import { attendancePct, combine, Weights, weightedPct, weightsProblem } from './ca';
import { pct } from './marking';

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const DEFAULT_WEIGHTS: Weights = { attendance: 10, assignments: 30, assessments: 50, reading: 10 };

export interface Progress { user_id: string; attendance: number | null; assignments: number | null; assessments: number | null; reading: number | null; score: number | null; passed: boolean | null }

/**
 * Learning & development: quarterly programmes with a cohort, sessions and attendance, materials and the reading list, assignments,
 * continuous assessment per person, certificates, and the training record. Assessments live in AssessmentsService.
 */
@Injectable()
export class LearningService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private policy: PolicyService, private assessments: AssessmentsService, private files: FilesService, private extras: LearningExtrasService, private seed: GrowthSeed) {}

  onModuleInit() {
    this.files.registerOwner('lnd_material', async (user, id) => {
      const m = await this.db.one(`SELECT programme_id FROM lnd_materials WHERE id = $1`, [id]);
      if (!m) return false;
      try { await this.visibleProgramme(user, m.programme_id); return true; } catch { return false; }
    });
    this.files.registerOwner('lnd_submission', async (user, id) => {
      const s = await this.db.one(`SELECT user_id FROM lnd_submissions WHERE id = $1`, [id]);
      return !!s && (s.user_id === user.id || this.policy.can(user, 'learning', 'grade') || this.isManager(user));
    });
  }

  // ───────── Cohorts ─────────

  private async people(ids?: string[]): Promise<{ id: string; full_name: string; department_id: string | null; department: string | null; roles: string[] }[]> {
    return this.db.rows(
      `SELECT u.id, u.full_name, u.department_id, d.name AS department, coalesce(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
         FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'active' AND ($1::uuid[] IS NULL OR u.id = ANY($1::uuid[])) GROUP BY u.id, d.name ORDER BY u.full_name`, [ids ?? null]);
  }

  async cohort(audience: Audience | null) { return (await this.people()).filter((p) => inAudience(audience, p)); }
  private me = (u: AuthUser) => ({ id: u.id, department_id: u.departmentId, roles: u.roles });
  private isManager = (u: AuthUser) => this.policy.can(u, 'learning', 'manage');

  private async programme(id: string) {
    const p = await this.db.one(`SELECT * FROM lnd_programmes WHERE id = $1`, [id]);
    if (!p) throw new NotFoundException('Programme not found');
    return p;
  }

  /** The programme as this person may see it: managers see all, others only live programmes whose cohort they are in. */
  private async visibleProgramme(user: AuthUser, id: string) {
    const p = await this.programme(id);
    if (!this.isManager(user) && (p.status === 'draft' || !inAudience(p.audience, this.me(user)))) throw new NotFoundException('Programme not found');
    return p;
  }

  private checkAudience(a: Audience | undefined) {
    if (a && a.type !== 'all' && !('ids' in a ? a.ids.length : a.keys.length)) throw new BadRequestException('A cohort of departments, roles or people must name at least one');
  }

  // ───────── Programmes (LND-01) ─────────

  async createProgramme(i: { title: string; theme?: string; quarter: string; description?: string; audience?: Audience; weights?: Weights; pass_mark?: number; owner_id?: string }, user: AuthUser) {
    this.checkAudience(i.audience);
    const w = i.weights ?? DEFAULT_WEIGHTS, bad = weightsProblem(w);
    if (bad) throw new BadRequestException(bad);
    const p = await this.db.one(
      `INSERT INTO lnd_programmes (company_id, title, theme, quarter, description, audience, weights, pass_mark, owner_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, i.title, i.theme ?? null, i.quarter, i.description ?? null, JSON.stringify(i.audience ?? { type: 'all' }), JSON.stringify(w), i.pass_mark ?? 50, i.owner_id ?? user.id, user.id]);
    await this.audit.record({ action: 'lnd.programme_created', entity: 'lnd_programme', entityId: p.id, after: { title: p.title, quarter: p.quarter } });
    return p;
  }

  async updateProgramme(id: string, patch: { title?: string; theme?: string; description?: string; audience?: Audience; weights?: Weights; pass_mark?: number; owner_id?: string }) {
    const before = await this.programme(id);
    if (before.status === 'closed') throw new ConflictException('A closed programme cannot be changed');
    this.checkAudience(patch.audience);
    if (patch.weights) { const bad = weightsProblem(patch.weights); if (bad) throw new BadRequestException(bad); }
    const row = await this.db.one(
      `UPDATE lnd_programmes SET title = coalesce($2, title), theme = coalesce($3, theme), description = coalesce($4, description), audience = coalesce($5::jsonb, audience), weights = coalesce($6::jsonb, weights),
              pass_mark = coalesce($7, pass_mark), owner_id = coalesce($8, owner_id) WHERE id = $1 RETURNING *`,
      [id, patch.title ?? null, patch.theme ?? null, patch.description ?? null, patch.audience ? JSON.stringify(patch.audience) : null, patch.weights ? JSON.stringify(patch.weights) : null, patch.pass_mark ?? null, patch.owner_id ?? null]);
    if (patch.audience) await this.syncInvites(id);
    await this.audit.record({ action: 'lnd.programme_updated', entity: 'lnd_programme', entityId: id, before: { weights: before.weights, audience: before.audience }, after: { weights: row.weights, audience: row.audience } });
    return row;
  }

  async setProgrammeStatus(id: string, status: 'active' | 'closed', user: AuthUser) {
    const p = await this.programme(id);
    if (status === 'active' && p.status !== 'draft') throw new ConflictException(`The programme is already ${p.status}`);
    if (status === 'closed' && p.status !== 'active') throw new ConflictException('Only an active programme can be closed');
    const row = await this.db.one(`UPDATE lnd_programmes SET status = $2 WHERE id = $1 RETURNING *`, [id, status]);
    await this.audit.record({ action: `lnd.programme_${status}`, entity: 'lnd_programme', entityId: id });
    if (status === 'active') {
      await this.syncInvites(id);
      await this.notifications.notify((await this.cohort(p.audience)).map((x) => x.id), { type: 'lnd.programme_open', title: `New learning programme: ${p.title}`, body: p.theme ?? undefined, link: { programme_id: id } });
    }
    void user;
    return row;
  }

  async listProgrammes(user: AuthUser, q: { quarter?: string; status?: string }) {
    await this.seed.ensure();
    const manager = this.isManager(user);
    const rows = await this.db.rows<any>(
      `SELECT p.id, p.title, p.theme, p.quarter, p.status, p.audience, p.description, p.weights, p.pass_mark, p.owner_id, o.full_name AS owner, p.created_at,
              (SELECT count(*)::int FROM lnd_sessions s WHERE s.programme_id = p.id AND s.status <> 'cancelled') AS sessions,
              (SELECT count(*)::int FROM lnd_assignments a WHERE a.programme_id = p.id) AS assignments,
              (SELECT count(*)::int FROM lnd_assessments a WHERE a.programme_id = p.id AND a.status <> 'draft') AS assessments
         FROM lnd_programmes p LEFT JOIN users o ON o.id = p.owner_id WHERE ($1::text IS NULL OR p.quarter = $1) AND ($2::text IS NULL OR p.status = $2) AND ($3::boolean OR p.status <> 'draft') ORDER BY p.quarter DESC, p.title`,
      [q.quarter ?? null, q.status ?? null, manager]);
    return rows.filter((p) => manager || inAudience(p.audience, this.me(user)));
  }

  async getProgramme(user: AuthUser, id: string) {
    const p = await this.visibleProgramme(user, id);
    const [sessions, materials, assignments, cohort] = await Promise.all([
      this.db.rows(`SELECT id, title, starts_at, ends_at, location, status, mandatory FROM lnd_sessions WHERE programme_id = $1 ORDER BY starts_at`, [id]),
      this.db.rows(`SELECT id, title, kind, url, required FROM lnd_materials WHERE programme_id = $1 ORDER BY position, title`, [id]),
      this.db.rows(`SELECT id, title, due_at, max_score, weight FROM lnd_assignments WHERE programme_id = $1 ORDER BY due_at`, [id]),
      this.cohort(p.audience),
    ]);
    return { ...p, sessions, materials, assignments, assessments: await this.assessments.list(user, { programme_id: id }), cohort_size: cohort.length };
  }

  // ───────── Sessions and attendance (LND-02) ─────────

  /** Invites everyone in the cohort to every session that has not yet been held (adds only; nobody is removed). */
  private async syncInvites(programmeId: string) {
    const p = await this.programme(programmeId);
    const cohort = await this.cohort(p.audience);
    for (const s of await this.db.rows<{ id: string }>(`SELECT id FROM lnd_sessions WHERE programme_id = $1 AND status = 'scheduled'`, [programmeId])) {
      for (const c of cohort) await this.db.query(`INSERT INTO lnd_participants (session_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.id, c.id, this.db.companyId]);
    }
  }

  async createSession(programmeId: string, i: { title: string; description?: string; starts_at: string; ends_at: string; location?: string; meeting_link?: string; facilitator_id?: string; facilitator_name?: string; mandatory?: boolean; audience?: Audience }, user: AuthUser) {
    const p = await this.programme(programmeId);
    if (p.status === 'closed') throw new ConflictException('That programme is closed');
    if (new Date(i.ends_at) <= new Date(i.starts_at)) throw new BadRequestException('A session must end after it starts');
    this.checkAudience(i.audience);
    if (i.facilitator_id && !(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [i.facilitator_id]))) throw new BadRequestException('Facilitator not found');
    const s = await this.db.one(
      `INSERT INTO lnd_sessions (company_id, programme_id, title, description, starts_at, ends_at, location, meeting_link, facilitator_id, facilitator_name, mandatory) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, programmeId, i.title, i.description ?? null, i.starts_at, i.ends_at, i.location ?? null, i.meeting_link ?? null, i.facilitator_id ?? null, i.facilitator_name ?? null, i.mandatory ?? true]);
    const invited = await this.cohort(i.audience ?? p.audience);
    for (const c of invited) await this.db.query(`INSERT INTO lnd_participants (session_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.id, c.id, this.db.companyId]);
    if (p.status === 'active') {
      await this.notifications.notify(invited.map((c) => c.id), { type: 'lnd.session_invite', title: `Invitation: ${s.title}`, body: `${new Date(s.starts_at).toISOString().slice(0, 16).replace('T', ' ')} UTC${s.location ? `, ${s.location}` : ''}`, link: { session_id: s.id } });
    }
    await this.audit.record({ action: 'lnd.session_created', entity: 'lnd_session', entityId: s.id, after: { title: s.title, invited: invited.length } });
    return { ...s, invited: invited.length };
  }

  async listSessions(user: AuthUser, q: { from?: string; to?: string; programme_id?: string; scope?: string }) {
    const all = q.scope === 'all' && this.isManager(user);
    return this.db.rows(
      `SELECT s.id, s.programme_id, p.title AS programme, s.title, s.description, s.starts_at, s.ends_at, s.location, s.meeting_link, s.mandatory, s.status, coalesce(f.full_name, s.facilitator_name) AS facilitator,
              pt.rsvp, pt.attendance, (SELECT count(*)::int FROM lnd_participants x WHERE x.session_id = s.id) AS invited,
              (SELECT count(*)::int FROM lnd_participants x WHERE x.session_id = s.id AND x.attendance IN ('present', 'late')) AS attended
         FROM lnd_sessions s JOIN lnd_programmes p ON p.id = s.programme_id LEFT JOIN users f ON f.id = s.facilitator_id LEFT JOIN lnd_participants pt ON pt.session_id = s.id AND pt.user_id = $1
        WHERE ($2::boolean OR pt.user_id IS NOT NULL OR s.facilitator_id = $1) AND ($3::timestamptz IS NULL OR s.starts_at >= $3) AND ($4::timestamptz IS NULL OR s.starts_at < $4) AND ($5::uuid IS NULL OR s.programme_id = $5)
          AND ($2::boolean OR p.status <> 'draft') ORDER BY s.starts_at LIMIT 500`,
      [user.id, all, q.from ?? null, q.to ?? null, q.programme_id ?? null]);
  }

  private async sessionFor(user: AuthUser, id: string) {
    const s = await this.db.one(`SELECT s.*, p.title AS programme, p.status AS programme_status FROM lnd_sessions s JOIN lnd_programmes p ON p.id = s.programme_id WHERE s.id = $1`, [id]);
    if (!s) throw new NotFoundException('Session not found');
    const mine = await this.db.one(`SELECT * FROM lnd_participants WHERE session_id = $1 AND user_id = $2`, [id, user.id]);
    if (!mine && s.facilitator_id !== user.id && !this.isManager(user) && !this.policy.can(user, 'learning', 'grade')) throw new NotFoundException('Session not found');
    return { s, mine };
  }

  private canMark(user: AuthUser, s: any) { return s.facilitator_id === user.id || this.policy.can(user, 'learning', 'grade') || this.isManager(user); }

  async getSession(user: AuthUser, id: string) {
    const { s, mine } = await this.sessionFor(user, id);
    const out: any = { ...s, my: mine ? { rsvp: mine.rsvp, attendance: mine.attendance } : null, can_mark: this.canMark(user, s) };
    if (out.can_mark) {
      out.participants = await this.db.rows(`SELECT u.id AS user_id, u.full_name AS name, d.name AS department, p.rsvp, p.attendance, p.note FROM lnd_participants p JOIN users u ON u.id = p.user_id LEFT JOIN departments d ON d.id = u.department_id WHERE p.session_id = $1 ORDER BY u.full_name`, [id]);
      out.materials = await this.db.rows(`SELECT id, title, kind, url, required FROM lnd_materials WHERE session_id = $1`, [id]);
    }
    return out;
  }

  async updateSession(id: string, patch: { title?: string; description?: string; starts_at?: string; ends_at?: string; location?: string; meeting_link?: string; status?: 'cancelled' }, user: AuthUser) {
    const s = await this.db.one(`SELECT * FROM lnd_sessions WHERE id = $1`, [id]);
    if (!s) throw new NotFoundException('Session not found');
    if (s.status !== 'scheduled') throw new ConflictException(`The session is ${s.status} and can no longer be changed`);
    const starts = patch.starts_at ?? s.starts_at, ends = patch.ends_at ?? s.ends_at;
    if (new Date(ends) <= new Date(starts)) throw new BadRequestException('A session must end after it starts');
    const moved = !!(patch.starts_at || patch.ends_at || patch.location);
    const row = await this.db.one(
      `UPDATE lnd_sessions SET title = coalesce($2, title), description = coalesce($3, description), starts_at = $4, ends_at = $5, location = coalesce($6, location), meeting_link = coalesce($7, meeting_link), status = coalesce($8, status),
              reminded_at = CASE WHEN $9::boolean THEN NULL ELSE reminded_at END WHERE id = $1 RETURNING *`,
      [id, patch.title ?? null, patch.description ?? null, starts, ends, patch.location ?? null, patch.meeting_link ?? null, patch.status ?? null, moved]);
    const who = (await this.db.rows<{ user_id: string }>(`SELECT user_id FROM lnd_participants WHERE session_id = $1`, [id])).map((r) => r.user_id);
    if (patch.status === 'cancelled') await this.notifications.notify(who, { type: 'lnd.session_changed', title: `Cancelled: ${s.title}`, link: { session_id: id }, critical: true });
    else if (moved) await this.notifications.notify(who, { type: 'lnd.session_changed', title: `Rescheduled: ${row.title}`, body: `Now ${new Date(row.starts_at).toISOString().slice(0, 16).replace('T', ' ')} UTC${row.location ? `, ${row.location}` : ''}`, link: { session_id: id }, critical: true });
    await this.audit.record({ action: patch.status === 'cancelled' ? 'lnd.session_cancelled' : 'lnd.session_updated', entity: 'lnd_session', entityId: id, meta: { by: user.id } });
    return row;
  }

  async rsvp(user: AuthUser, id: string, response: 'yes' | 'no') {
    const { s, mine } = await this.sessionFor(user, id);
    if (!mine) throw new NotFoundException('You are not invited to that session');
    if (s.status !== 'scheduled') throw new ConflictException(`The session is ${s.status}`);
    await this.db.query(`UPDATE lnd_participants SET rsvp = $3 WHERE session_id = $1 AND user_id = $2`, [id, user.id, response]);
    return { rsvp: response };
  }

  async invite(id: string, userIds: string[], user: AuthUser) {
    const s = await this.db.one(`SELECT * FROM lnd_sessions WHERE id = $1`, [id]);
    if (!s) throw new NotFoundException('Session not found');
    if (s.status !== 'scheduled') throw new ConflictException(`The session is ${s.status}`);
    const found = await this.people(userIds);
    if (found.length !== new Set(userIds).size) throw new BadRequestException('One or more people were not found or are inactive');
    let added = 0;
    for (const p of found) added += (await this.db.query(`INSERT INTO lnd_participants (session_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, p.id, this.db.companyId])).rowCount ?? 0;
    await this.notifications.notify(found.map((p) => p.id), { type: 'lnd.session_invite', title: `Invitation: ${s.title}`, link: { session_id: id } });
    void user;
    return { invited: added };
  }

  /** Records who came. Allowed once the session has started, by its facilitator or anyone who may mark; the session then counts as held. */
  async markAttendance(user: AuthUser, id: string, marks: { user_id: string; status: 'present' | 'late' | 'absent' | 'excused'; note?: string }[]) {
    const { s } = await this.sessionFor(user, id);
    if (!this.canMark(user, s)) throw new ForbiddenException('Only the facilitator or the learning team can record attendance');
    if (s.status === 'cancelled') throw new ConflictException('The session was cancelled');
    if (new Date(s.starts_at) > new Date()) throw new ConflictException('The session has not started yet');
    const invited = new Set((await this.db.rows<{ user_id: string }>(`SELECT user_id FROM lnd_participants WHERE session_id = $1`, [id])).map((r) => r.user_id));
    const stranger = marks.find((m) => !invited.has(m.user_id));
    if (stranger) throw new BadRequestException(`${stranger.user_id} was not invited to this session; invite them first`);
    for (const m of marks) await this.db.query(`UPDATE lnd_participants SET attendance = $3, note = $4, marked_by = $5, marked_at = now() WHERE session_id = $1 AND user_id = $2`, [id, m.user_id, m.status, m.note ?? null, user.id]);
    await this.db.query(`UPDATE lnd_sessions SET status = 'held' WHERE id = $1`, [id]);
    await this.audit.record({ action: 'lnd.attendance_marked', entity: 'lnd_session', entityId: id, meta: { count: marks.length } });
    const sum = await this.db.rows<{ attendance: string | null; n: number }>(`SELECT attendance, count(*)::int AS n FROM lnd_participants WHERE session_id = $1 GROUP BY attendance`, [id]);
    return { marked: marks.length, summary: Object.fromEntries(sum.map((r) => [r.attendance ?? 'not_marked', r.n])) };
  }

  // ───────── Materials and the reading list (LND-03, LND-08) ─────────

  async addMaterial(programmeId: string, i: { title: string; kind?: string; url: string; description?: string; required?: boolean; session_id?: string; position?: number }, user: AuthUser) {
    await this.programme(programmeId);
    if (i.session_id && !(await this.db.one(`SELECT 1 FROM lnd_sessions WHERE id = $1 AND programme_id = $2`, [i.session_id, programmeId]))) throw new BadRequestException('That session is not part of this programme');
    const m = await this.db.one(`INSERT INTO lnd_materials (company_id, programme_id, session_id, title, kind, url, description, required, position, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, programmeId, i.session_id ?? null, i.title, i.kind ?? 'link', i.url, i.description ?? null, i.required ?? false, i.position ?? 0, user.id]);
    if (fileIdOf(i.url)) await this.files.attach(i.url, 'lnd_material', m.id, user);
    await this.audit.record({ action: 'lnd.material_added', entity: 'lnd_material', entityId: m.id, after: { title: i.title, required: m.required } });
    return m;
  }

  async removeMaterial(id: string) {
    const r = await this.db.query(`DELETE FROM lnd_materials WHERE id = $1`, [id]);
    if (!r.rowCount) throw new NotFoundException('Material not found');
    return { removed: true };
  }

  async materials(user: AuthUser, programmeId: string) {
    await this.visibleProgramme(user, programmeId);
    return this.db.rows(
      `SELECT m.id, m.title, m.kind, m.url, m.description, m.required, m.session_id, m.position, (mp.user_id IS NOT NULL) AS completed, mp.completed_at
         FROM lnd_materials m LEFT JOIN lnd_material_progress mp ON mp.material_id = m.id AND mp.user_id = $2 WHERE m.programme_id = $1 ORDER BY m.position, m.title`, [programmeId, user.id]).then((r) => r.map((m: any) => ({ ...m, download_url: this.files.link(m.url) })));
  }

  async setMaterialDone(user: AuthUser, id: string, done: boolean) {
    const m = await this.db.one(`SELECT programme_id FROM lnd_materials WHERE id = $1`, [id]);
    if (!m) throw new NotFoundException('Material not found');
    await this.visibleProgramme(user, m.programme_id);
    if (done) await this.db.query(`INSERT INTO lnd_material_progress (material_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, user.id, this.db.companyId]);
    else await this.db.query(`DELETE FROM lnd_material_progress WHERE material_id = $1 AND user_id = $2`, [id, user.id]);
    return { completed: done };
  }

  /** Required reading across the programmes the person is part of, with what they have finished. */
  async readingList(user: AuthUser) {
    const rows = await this.db.rows<any>(
      `SELECT m.id, m.title, m.kind, m.url, p.id AS programme_id, p.title AS programme, p.audience, p.quarter, (mp.user_id IS NOT NULL) AS completed, mp.completed_at
         FROM lnd_materials m JOIN lnd_programmes p ON p.id = m.programme_id LEFT JOIN lnd_material_progress mp ON mp.material_id = m.id AND mp.user_id = $1
        WHERE m.required AND p.status = 'active' ORDER BY p.quarter DESC, m.position, m.title`, [user.id]);
    return rows.filter((r) => inAudience(r.audience, this.me(user))).map(({ audience, ...r }) => r);
  }

  // ───────── Assignments and submissions (LND-06) ─────────

  async createAssignment(programmeId: string, i: { title: string; instructions?: string; due_at: string; max_score?: number; weight?: number; allow_late?: boolean; session_id?: string }, user: AuthUser) {
    const p = await this.programme(programmeId);
    if (p.status === 'closed') throw new ConflictException('That programme is closed');
    if (i.session_id && !(await this.db.one(`SELECT 1 FROM lnd_sessions WHERE id = $1 AND programme_id = $2`, [i.session_id, programmeId]))) throw new BadRequestException('That session is not part of this programme');
    const a = await this.db.one(`INSERT INTO lnd_assignments (company_id, programme_id, session_id, title, instructions, due_at, max_score, weight, allow_late, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, programmeId, i.session_id ?? null, i.title, i.instructions ?? null, i.due_at, i.max_score ?? 100, i.weight ?? 1, i.allow_late ?? true, user.id]);
    if (p.status === 'active') await this.notifications.notify((await this.cohort(p.audience)).map((c) => c.id), { type: 'lnd.assignment_set', title: `New assignment: ${a.title}`, body: `Due ${new Date(a.due_at).toISOString().slice(0, 16).replace('T', ' ')} UTC`, link: { assignment_id: a.id } });
    await this.audit.record({ action: 'lnd.assignment_created', entity: 'lnd_assignment', entityId: a.id, after: { title: a.title } });
    return a;
  }

  async listAssignments(user: AuthUser, q: { programme_id?: string }) {
    const rows = await this.db.rows<any>(
      `SELECT a.id, a.programme_id, p.title AS programme, p.audience, a.title, a.instructions, a.due_at, a.max_score, a.weight, a.allow_late, s.id AS submission_id, s.status AS submission_status, s.submitted_at, s.late, s.score, s.feedback
         FROM lnd_assignments a JOIN lnd_programmes p ON p.id = a.programme_id LEFT JOIN lnd_submissions s ON s.assignment_id = a.id AND s.user_id = $1
        WHERE p.status <> 'draft' AND ($2::uuid IS NULL OR a.programme_id = $2) ORDER BY a.due_at`, [user.id, q.programme_id ?? null]);
    const staff = this.isManager(user) || this.policy.can(user, 'learning', 'grade');
    const visible = rows.filter((a) => this.isManager(user) || inAudience(a.audience, this.me(user)));
    // The learning team also sees how many have handed in and how many wait to be marked, against the cohort's size.
    const counts = staff && visible.length ? await this.db.rows<any>(`SELECT assignment_id, count(*)::int AS submitted, count(*) FILTER (WHERE status = 'submitted')::int AS to_grade FROM lnd_submissions WHERE assignment_id = ANY($1::uuid[]) GROUP BY assignment_id`, [visible.map((a) => a.id)]) : [];
    const people = staff ? await this.people() : [];
    return visible.map(({ audience, ...a }) => {
      const c = counts.find((x) => x.assignment_id === a.id);
      return { ...a, max_score: Number(a.max_score), score: num(a.score), overdue: !a.submission_id && new Date(a.due_at) < new Date(),
        ...(staff ? { cohort: people.filter((x) => inAudience(audience, x)).length, submitted_count: c?.submitted ?? 0, to_grade: c?.to_grade ?? 0 } : {}) };
    });
  }

  async getAssignment(user: AuthUser, id: string) {
    const a = await this.db.one(`SELECT a.*, p.audience, p.title AS programme FROM lnd_assignments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE a.id = $1`, [id]);
    if (!a || (!this.isManager(user) && !this.policy.can(user, 'learning', 'grade') && !inAudience(a.audience, this.me(user)))) throw new NotFoundException('Assignment not found');
    const mine = await this.db.one(`SELECT * FROM lnd_submissions WHERE assignment_id = $1 AND user_id = $2`, [id, user.id]);
    const { audience, ...rest } = a;
    const out: any = { ...rest, max_score: Number(a.max_score), my_submission: mine ? { ...mine, score: num(mine.score) } : null };
    if (this.policy.can(user, 'learning', 'grade')) {
      const cohort = await this.cohort(audience);
      const subs = await this.db.rows<any>(`SELECT s.id, s.user_id, u.full_name AS person, s.content, s.url, s.submitted_at, s.late, s.status, s.score, s.feedback FROM lnd_submissions s JOIN users u ON u.id = s.user_id WHERE s.assignment_id = $1 ORDER BY s.submitted_at`, [id]);
      out.submissions = subs.map((s) => ({ ...s, score: num(s.score), download_url: this.files.link(s.url) }));
      out.not_submitted = cohort.filter((c) => !subs.some((s) => s.user_id === c.id)).map((c) => ({ user_id: c.id, name: c.full_name }));
    }
    return out;
  }

  async submit(user: AuthUser, id: string, i: { content?: string; url?: string }) {
    const a = await this.db.one(`SELECT a.*, p.audience, p.status AS programme_status FROM lnd_assignments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE a.id = $1`, [id]);
    if (!a || a.programme_status === 'draft' || !inAudience(a.audience, this.me(user))) throw new NotFoundException('Assignment not found');
    if (!i.content?.trim() && !i.url) throw new BadRequestException('Add your answer as text or a link');
    if (a.programme_status === 'closed') throw new ConflictException('The programme is closed');
    const late = new Date(a.due_at) < new Date();
    if (late && !a.allow_late) throw new ConflictException('The deadline has passed and late work is not accepted for this assignment');
    const prior = await this.db.one(`SELECT status FROM lnd_submissions WHERE assignment_id = $1 AND user_id = $2`, [id, user.id]);
    if (prior?.status === 'graded') throw new ConflictException('This work has already been marked');
    const row = await this.db.one(
      `INSERT INTO lnd_submissions (company_id, assignment_id, user_id, content, url, late) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (assignment_id, user_id) DO UPDATE SET content = EXCLUDED.content, url = EXCLUDED.url, submitted_at = now(), late = EXCLUDED.late RETURNING *`,
      [this.db.companyId, id, user.id, i.content ?? null, i.url ?? null, late]);
    if (fileIdOf(i.url)) await this.files.attach(i.url!, 'lnd_submission', row.id, user);
    return { ...row, score: num(row.score), download_url: this.files.link(row.url) };
  }

  async gradeSubmission(user: AuthUser, submissionId: string, i: { score: number; feedback?: string }) {
    const s = await this.db.one(`SELECT s.*, a.max_score, a.title FROM lnd_submissions s JOIN lnd_assignments a ON a.id = s.assignment_id WHERE s.id = $1`, [submissionId]);
    if (!s) throw new NotFoundException('Submission not found');
    if (s.user_id === user.id) throw new ForbiddenException('You cannot mark your own work');
    if (i.score < 0 || i.score > Number(s.max_score)) throw new BadRequestException(`The score is between 0 and ${Number(s.max_score)}`);
    const row = await this.db.one(`UPDATE lnd_submissions SET score = $2, feedback = $3, status = 'graded', graded_by = $4, graded_at = now() WHERE id = $1 RETURNING *`, [submissionId, i.score, i.feedback ?? null, user.id]);
    await this.audit.record({ action: 'lnd.submission_marked', entity: 'lnd_submission', entityId: submissionId, after: { score: i.score } });
    await this.notifications.notify([s.user_id], { type: 'lnd.assignment_graded', title: `${s.title}: marked (${i.score}/${Number(s.max_score)})`, body: i.feedback, link: { assignment_id: s.assignment_id } });
    return { ...row, score: num(row.score) };
  }

  // ───────── Continuous assessment (LND-07) ─────────

  /** Each person's progress in one programme: attendance, assignments, assessments and reading, combined by the programme's weights. */
  async progress(programme: any, userIds: string[]): Promise<Map<string, Progress>> {
    const out = new Map<string, Progress>();
    if (!userIds.length) return out;
    const [att, assigns, subs, assess, attempts, required, done, indiv] = await Promise.all([
      this.db.rows<any>(`SELECT p.user_id, p.attendance FROM lnd_participants p JOIN lnd_sessions s ON s.id = p.session_id WHERE s.programme_id = $1 AND s.status = 'held' AND p.user_id = ANY($2::uuid[])`, [programme.id, userIds]),
      this.db.rows<any>(`SELECT id, due_at, max_score, weight FROM lnd_assignments WHERE programme_id = $1`, [programme.id]),
      this.db.rows<any>(`SELECT s.assignment_id, s.user_id, s.status, s.score FROM lnd_submissions s JOIN lnd_assignments a ON a.id = s.assignment_id WHERE a.programme_id = $1 AND s.user_id = ANY($2::uuid[])`, [programme.id, userIds]),
      this.db.rows<any>(`SELECT id, weight, status, closes_at FROM lnd_assessments WHERE programme_id = $1 AND status <> 'draft'`, [programme.id]),
      this.db.rows<any>(`SELECT t.assessment_id, t.user_id, t.status, t.score, t.max_score FROM lnd_attempts t JOIN lnd_assessments a ON a.id = t.assessment_id WHERE a.programme_id = $1 AND t.user_id = ANY($2::uuid[]) AND t.status <> 'in_progress'`, [programme.id, userIds]),
      this.db.rows<any>(`SELECT id FROM lnd_materials WHERE programme_id = $1 AND required`, [programme.id]),
      this.db.rows<any>(`SELECT mp.user_id, mp.material_id FROM lnd_material_progress mp JOIN lnd_materials m ON m.id = mp.material_id WHERE m.programme_id = $1 AND m.required AND mp.user_id = ANY($2::uuid[])`, [programme.id, userIds]),
      this.db.rows<any>(`SELECT user_id, status FROM lnd_reading_assignments WHERE programme_id = $1 AND user_id = ANY($2::uuid[])`, [programme.id, userIds]),      // books assigned to one person (LND-07)
    ]);
    const now = Date.now(), w = programme.weights as Weights;
    for (const uid of userIds) {
      const a = attendancePct(att.filter((x) => x.user_id === uid).map((x) => x.attendance));
      const asg = weightedPct(assigns.map((x) => {
        const s = subs.find((y) => y.assignment_id === x.id && y.user_id === uid);
        if (s) return { weight: x.weight, pct: s.status === 'graded' ? pct(Number(s.score), Number(x.max_score)) : null };       // handed in but not yet marked: left out
        return { weight: x.weight, pct: new Date(x.due_at).getTime() < now ? 0 : null };                                          // past due and nothing handed in: zero
      }));
      const ass = weightedPct(assess.map((x) => {
        const mine = attempts.filter((y) => y.assessment_id === x.id && y.user_id === uid && y.status === 'graded');
        if (mine.length) return { weight: x.weight, pct: Math.max(...mine.map((y) => pct(Number(y.score), Number(y.max_score)))) };       // best attempt counts
        const over = x.status === 'closed' || (x.closes_at && new Date(x.closes_at).getTime() < now);
        const waiting = attempts.some((y) => y.assessment_id === x.id && y.user_id === uid);
        return { weight: x.weight, pct: over && !waiting ? 0 : null };
      }));
      const mineBooks = indiv.filter((x) => x.user_id === uid);
      const rd = required.length + mineBooks.length ? round((done.filter((x) => x.user_id === uid).length + mineBooks.filter((x) => x.status === 'completed').length) / (required.length + mineBooks.length) * 100) : null;
      const { score } = combine(w, { attendance: a, assignments: asg, assessments: ass, reading: rd });
      out.set(uid, { user_id: uid, attendance: a, assignments: asg, assessments: ass, reading: rd, score, passed: score === null ? null : score >= programme.pass_mark });
    }
    return out;
  }

  /** The cohort's continuous assessment for a programme, limited to the people the caller may see results for. */
  async results(user: AuthUser, programmeId: string) {
    const p = await this.programme(programmeId);
    const scope = this.policy.require(user, 'learning', 'results');
    const sc = this.policy.scopeSql(user, scope, 'u.id', 1);
    const visible = new Set((await this.db.rows<{ id: string }>(`SELECT u.id FROM users u WHERE u.status = 'active' AND ${sc.sql}`, sc.params)).map((r) => r.id));
    const cohort = (await this.cohort(p.audience)).filter((c) => visible.has(c.id));
    const prog = await this.progress(p, cohort.map((c) => c.id));
    const rows = cohort.map((c) => ({ name: c.full_name, department: c.department, ...prog.get(c.id)! }));
    const scored = rows.filter((r) => r.score !== null);
    return {
      programme: { id: p.id, title: p.title, quarter: p.quarter, status: p.status, pass_mark: p.pass_mark, weights: p.weights },
      summary: { people: rows.length, scored: scored.length, average: scored.length ? round(scored.reduce((n, r) => n + (r.score as number), 0) / scored.length) : null, passing: scored.filter((r) => r.passed).length, failing: scored.filter((r) => !r.passed).length },
      data: rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
    };
  }

  /** One person's training record: programmes with their scores, attendance record and certificates. */
  async profile(user: AuthUser, userId: string) {
    if (userId !== user.id) {
      const sc = this.policy.scopeSql(user, this.policy.require(user, 'learning', 'results'), 'u.id', 1);
      if (!(await this.db.one(`SELECT 1 FROM users u WHERE u.id = $${sc.params.length + 1} AND ${sc.sql}`, [...sc.params, userId]))) throw new ForbiddenException('You cannot see that person\'s training record');
    }
    const u = await this.db.one(`SELECT u.id, u.full_name, d.name AS department FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [userId]);
    if (!u) throw new NotFoundException('User not found');
    const [mine] = await this.people([userId]);
    const programmes = (await this.db.rows<any>(`SELECT * FROM lnd_programmes WHERE status <> 'draft' ORDER BY quarter DESC, title`)).filter((p) => inAudience(p.audience, mine));
    const items: any[] = [];
    for (const p of programmes) { const pr = (await this.progress(p, [userId])).get(userId)!; items.push({ programme_id: p.id, title: p.title, quarter: p.quarter, status: p.status, pass_mark: p.pass_mark, ...pr }); }
    const sessions = await this.db.rows(`SELECT s.title, s.starts_at, pt.attendance FROM lnd_participants pt JOIN lnd_sessions s ON s.id = pt.session_id WHERE pt.user_id = $1 AND s.status = 'held' ORDER BY s.starts_at DESC LIMIT 50`, [userId]);
    const records = await this.db.rows(`SELECT id, title, quarter, completed_on, score, hours, provider, notes, source FROM lnd_training_records WHERE user_id = $1 ORDER BY completed_on DESC LIMIT 200`, [userId]);
    const reading = await this.db.rows(`SELECT id, book, author, target_date, progress, status, completed_at FROM lnd_reading_assignments WHERE user_id = $1 ORDER BY target_date DESC LIMIT 100`, [userId]);
    return { user: u, programmes: items, sessions_attended: sessions, certificates: await this.certificates(userId), training_records: records, reading };
  }

  /** Quarter by quarter: the average of a person's programme scores in each quarter, for people the caller may see. */
  async quarterResults(user: AuthUser, quarter: string) {
    const programmes = await this.db.rows<any>(`SELECT * FROM lnd_programmes WHERE quarter = $1 AND status <> 'draft'`, [quarter]);
    const scope = this.policy.require(user, 'learning', 'results');
    const sc = this.policy.scopeSql(user, scope, 'u.id', 1);
    const people = await this.db.rows<{ id: string; full_name: string }>(`SELECT u.id, u.full_name FROM users u WHERE u.status = 'active' AND ${sc.sql} ORDER BY u.full_name`, sc.params);
    const all = await this.people(people.map((x) => x.id));
    const per = new Map<string, { programme: string; score: number | null }[]>();
    for (const p of programmes) {
      const members = all.filter((m) => inAudience(p.audience, m));
      const prog = await this.progress(p, members.map((m) => m.id));
      for (const m of members) per.set(m.id, [...(per.get(m.id) ?? []), { programme: p.title, score: prog.get(m.id)?.score ?? null }]);
    }
    const data = people.filter((x) => per.has(x.id)).map((x) => {
      const items = per.get(x.id)!, have = items.filter((i) => i.score !== null) as { programme: string; score: number }[];
      return { user_id: x.id, name: x.full_name, programmes: items, score: have.length ? round(have.reduce((n, i) => n + i.score, 0) / have.length) : null };
    });
    return { quarter, data: data.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)) };
  }

  /** What the signed-in person has on their plate: upcoming sessions, work due, assessments to sit, reading, and how they are doing. */
  async my(user: AuthUser) {
    const programmes = (await this.listProgrammes(user, { status: 'active' })).filter((p) => inAudience(p.audience, this.me(user)));
    const full: any[] = [];
    for (const p of programmes) { const row = await this.programme(p.id); const pr = (await this.progress(row, [user.id])).get(user.id)!; full.push({ id: p.id, title: p.title, theme: p.theme, quarter: p.quarter, pass_mark: p.pass_mark, weights: row.weights, ...pr }); }
    const horizon = new Date(Date.now() + 30 * 864e5).toISOString();
    return {
      programmes: full,
      upcoming_sessions: await this.listSessions(user, { from: new Date().toISOString(), to: horizon }),
      assignments_due: (await this.listAssignments(user, {})).filter((a) => !a.submission_id && (new Date(a.due_at) > new Date() || a.allow_late)),
      assessments_open: (await this.assessments.list(user)).filter((a) => a.open && (a.attempts_left > 0 || a.in_progress_attempt_id)),
      reading: (await this.readingList(user)).filter((r) => !r.completed),
      reading_assignments: await this.db.rows(`SELECT id, book, author, url, target_date, progress, status, summary FROM lnd_reading_assignments WHERE user_id = $1 AND status <> 'completed' ORDER BY target_date`, [user.id]),
      certificates: await this.certificates(user.id),
    };
  }

  // ───────── Certificates (LND-09) ─────────

  async certificates(userId: string) {
    return this.db.rows(`SELECT c.id, c.number, c.score, c.issued_at, c.user_id, c.programme_id, p.title AS programme, p.quarter FROM lnd_certificates c JOIN lnd_programmes p ON p.id = c.programme_id WHERE c.user_id = $1 ORDER BY c.issued_at DESC`, [userId]);
  }

  /** Every certificate issued to the people the caller may see results for. */
  async allCertificates(user: AuthUser) {
    const sc = this.policy.scopeSql(user, this.policy.require(user, 'learning', 'results'), 'u.id', 1);
    return this.db.rows(`SELECT c.id, c.number, c.score, c.issued_at, c.user_id, u.full_name AS person, c.programme_id, p.title AS programme, p.quarter FROM lnd_certificates c JOIN lnd_programmes p ON p.id = c.programme_id JOIN users u ON u.id = c.user_id
      WHERE ${sc.sql} ORDER BY c.issued_at DESC`, sc.params);
  }

  /** Issues a certificate to everyone in a closed programme's cohort who reached the pass mark. Safe to repeat: nobody gets two. */
  async issueCertificates(programmeId: string, user: AuthUser) {
    const p = await this.programme(programmeId);
    if (p.status !== 'closed') throw new ConflictException('Close the programme first, so that every score is final');
    const cohort = await this.cohort(p.audience);
    const prog = await this.progress(p, cohort.map((c) => c.id));
    const issued: string[] = [];
    for (const c of cohort) {
      const r = prog.get(c.id)!;
      if (!r.passed || r.score === null) continue;
      if (await this.db.one(`SELECT 1 FROM lnd_certificates WHERE programme_id = $1 AND user_id = $2`, [programmeId, c.id])) continue;
      const number = await this.numbering.next('certificate', 'CERT', { pad: 5 });
      await this.db.query(`INSERT INTO lnd_certificates (company_id, number, programme_id, user_id, score, issued_by) VALUES ($1,$2,$3,$4,$5,$6)`, [this.db.companyId, number, programmeId, c.id, r.score, user.id]);
      issued.push(c.id);
    }
    await this.notifications.notify(issued, { type: 'lnd.certificate', title: `Certificate issued: ${p.title}`, link: { programme_id: programmeId } });
    await this.audit.record({ action: 'lnd.certificates_issued', entity: 'lnd_programme', entityId: programmeId, meta: { issued: issued.length } });
    return { issued: issued.length, cohort: cohort.length };
  }

  // ───────── Scheduled work ─────────

  async runJobs() {
    let session_reminders = 0, assignment_reminders = 0;
    for (const s of await this.db.rows<any>(`SELECT s.id, s.title, s.starts_at, s.location FROM lnd_sessions s JOIN lnd_programmes p ON p.id = s.programme_id WHERE s.status = 'scheduled' AND p.status = 'active' AND s.reminded_at IS NULL AND s.starts_at > now() AND s.starts_at <= now() + interval '24 hours'`)) {
      const who = (await this.db.rows<{ user_id: string }>(`SELECT user_id FROM lnd_participants WHERE session_id = $1 AND rsvp <> 'no'`, [s.id])).map((r) => r.user_id);
      await this.notifications.notify(who, { type: 'lnd.session_reminder', title: `Tomorrow: ${s.title}`, body: `${new Date(s.starts_at).toISOString().slice(0, 16).replace('T', ' ')} UTC${s.location ? `, ${s.location}` : ''}`, link: { session_id: s.id } });
      await this.db.query(`UPDATE lnd_sessions SET reminded_at = now() WHERE id = $1`, [s.id]); session_reminders++;
    }
    for (const a of await this.db.rows<any>(`SELECT a.id, a.title, p.audience FROM lnd_assignments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE p.status = 'active' AND a.reminded_at IS NULL AND a.due_at > now() AND a.due_at <= now() + interval '24 hours'`)) {
      const done = new Set((await this.db.rows<{ user_id: string }>(`SELECT user_id FROM lnd_submissions WHERE assignment_id = $1`, [a.id])).map((r) => r.user_id));
      const cohort = (await this.cohort(a.audience)).filter((c) => !done.has(c.id));
      await this.notifications.notify(cohort.map((c) => c.id), { type: 'lnd.assignment_due', title: `Due within a day: ${a.title}`, link: { assignment_id: a.id } });
      await this.db.query(`UPDATE lnd_assignments SET reminded_at = now() WHERE id = $1`, [a.id]); assignment_reminders++;
    }
    return { session_reminders, assignment_reminders, assessments: await this.assessments.runJobs(), reading: await this.extras.runJobs() };
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
