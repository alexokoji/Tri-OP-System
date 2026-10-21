import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { GrowthSeed } from '../../seed/growth.seed';
import { ImportKind, RawRow, readCsv, TEMPLATES, toDate, toNumber, toQuarter } from './lnd-import';
import { pct } from './marking';

const today = () => new Date().toISOString().slice(0, 10);
const fmt = (d: unknown) => (d ? String(d).slice(0, 10) : '');
const isPast = (quarter: string) => { const [y, q] = quarter.split('-Q').map(Number); return new Date(Date.UTC(y, q * 3, 0)).getTime() < Date.now(); };

const IMPORTED_THEME = 'Imported past results';
export interface ImportError { row: number; message: string }

/**
 * The learning gaps: paper exam scores (LND-04), books assigned to one person with check-ins and a summary (LND-07),
 * reminders sent by hand (LND-02) and importing past CAVE results and training records from CSV (LND-10).
 */
@Injectable()
export class LearningExtrasService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private seed: GrowthSeed) {}

  private isManager = (u: AuthUser) => this.policy.can(u, 'learning', 'manage');

  private async programme(id: string) {
    const p = await this.db.one(`SELECT * FROM lnd_programmes WHERE id = $1`, [id]);
    if (!p) throw new NotFoundException('Programme not found');
    return p;
  }

  // ───────── Paper exams (LND-04) ─────────

  async createPaper(programmeId: string, i: { title: string; max_score: number; pass_mark?: number; held_on?: string; weight?: number; instructions?: string }, user: AuthUser) {
    const p = await this.programme(programmeId);
    if (p.status === 'closed') throw new ConflictException('That programme is closed');
    if (i.held_on && !toDate(i.held_on)) throw new BadRequestException('Give the date as YYYY-MM-DD');
    if (await this.db.one(`SELECT 1 FROM lnd_assessments WHERE programme_id = $1 AND kind = 'paper' AND lower(title) = lower($2)`, [programmeId, i.title.trim()])) throw new ConflictException('This programme already has a paper exam with that title');
    const a = await this.db.one(
      `INSERT INTO lnd_assessments (company_id, programme_id, kind, title, instructions, question_count, duration_minutes, pass_mark, max_attempts, weight, status, max_score, held_on, created_by)
       VALUES ($1,$2,'paper',$3,$4,0,0,$5,1,$6,'published',$7,$8,$9) RETURNING *`,
      [this.db.companyId, programmeId, i.title.trim(), i.instructions ?? null, i.pass_mark ?? p.pass_mark, i.weight ?? 1, i.max_score, i.held_on ?? null, user.id]);
    await this.audit.record({ action: 'lnd.paper_exam_created', entity: 'lnd_assessment', entityId: a.id, after: { title: a.title, max_score: i.max_score } });
    return { ...a, max_score: Number(a.max_score) };
  }

  private async paper(id: string) {
    const a = await this.db.one(`SELECT a.*, p.status AS programme_status, p.title AS programme FROM lnd_assessments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('Assessment not found');
    if (a.kind !== 'paper') throw new BadRequestException('Scores can only be entered for a paper exam. Online tests are marked by the system.');
    return a;
  }

  /** Enters or corrects marks for people who sat a paper exam. They count in the continuous assessment like any marked test. */
  async enterScores(user: AuthUser, assessmentId: string, scores: { user_id: string; score: number; note?: string }[], satOn?: string) {
    const a = await this.paper(assessmentId);
    if (a.programme_status === 'closed') throw new ConflictException('The programme is closed, so its scores are final');
    if (satOn && !toDate(satOn)) throw new BadRequestException('Give the date as YYYY-MM-DD');
    const max = Number(a.max_score);
    const ids = scores.map((s) => s.user_id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('A person appears twice in the list');
    if (ids.includes(user.id)) throw new ForbiddenException('You cannot enter your own score');
    const found = await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [ids]);
    if (found.length !== ids.length) throw new BadRequestException('One or more people were not found or are no longer active');
    for (const s of scores) if (s.score < 0 || s.score > max) throw new BadRequestException(`A score is between 0 and ${max} for this exam`);
    let created = 0, corrected = 0; const told: { id: string; percent: number; passed: boolean }[] = [];
    for (const s of scores) {
      const percent = pct(s.score, max), passed = percent >= a.pass_mark, day = satOn ?? a.held_on ?? today();
      const prior = await this.db.one(`SELECT id, score FROM lnd_attempts WHERE assessment_id = $1 AND user_id = $2 AND source = 'paper'`, [assessmentId, s.user_id]);
      if (prior) {
        await this.db.query(`UPDATE lnd_attempts SET score = $2, max_score = $3, passed = $4, sat_on = $5::date, note = $6, entered_by = $7, graded_by = $7, graded_at = now(), submitted_at = $5::date::timestamptz WHERE id = $1`, [prior.id, s.score, max, passed, day, s.note ?? null, user.id]);
        await this.audit.record({ action: 'lnd.paper_score_corrected', entity: 'lnd_attempt', entityId: prior.id, before: { score: Number(prior.score) }, after: { score: s.score }, meta: { assessment: assessmentId, user_id: s.user_id } });
        corrected++;
      } else {
        const next = ((await this.db.one<{ n: number }>(`SELECT coalesce(max(attempt_no), 0)::int AS n FROM lnd_attempts WHERE assessment_id = $1 AND user_id = $2`, [assessmentId, s.user_id]))!.n) + 1;
        await this.db.query(
          `INSERT INTO lnd_attempts (company_id, assessment_id, user_id, attempt_no, started_at, deadline_at, submitted_at, questions, answers, marks, max_score, score, status, passed, graded_by, graded_at, source, entered_by, sat_on, note)
           VALUES ($1,$2,$3,$4,$7::timestamptz,$7::timestamptz,$7::timestamptz,'[]','{}','{}',$5,$6,'graded',$8,$9,now(),'paper',$9,$7::date,$10)`,
          [this.db.companyId, assessmentId, s.user_id, next, max, s.score, day, passed, user.id, s.note ?? null]);
        created++;
      }
      told.push({ id: s.user_id, percent, passed });
    }
    await this.audit.record({ action: 'lnd.paper_scores_entered', entity: 'lnd_assessment', entityId: assessmentId, meta: { title: a.title, entered: created, corrected, by: user.id } });
    for (const t of told) await this.notifications.notify([t.id], { type: 'lnd.assessment_graded', title: `${a.title}: ${t.passed ? 'passed' : 'not passed'} (${t.percent}%)`, link: { assessment_id: assessmentId } });
    return { entered: created, corrected, max_score: max };
  }

  async paperScores(assessmentId: string) {
    const a = await this.paper(assessmentId);
    const rows = await this.db.rows<any>(
      `SELECT t.id, t.user_id, u.full_name AS person, d.name AS department, t.score, t.max_score, t.passed, t.sat_on, t.note, e.full_name AS entered_by
         FROM lnd_attempts t JOIN users u ON u.id = t.user_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users e ON e.id = t.entered_by
        WHERE t.assessment_id = $1 AND t.source = 'paper' ORDER BY u.full_name`, [assessmentId]);
    return { assessment: { id: a.id, title: a.title, programme: a.programme, max_score: Number(a.max_score), pass_mark: a.pass_mark, held_on: a.held_on }, data: rows.map((r) => ({ ...r, score: Number(r.score), max_score: Number(r.max_score), percent: pct(Number(r.score), Number(r.max_score)) })) };
  }

  async removePaperScore(assessmentId: string, userId: string, actor: AuthUser) {
    const a = await this.paper(assessmentId);
    if (a.programme_status === 'closed') throw new ConflictException('The programme is closed, so its scores are final');
    const t = await this.db.one(`SELECT id, score FROM lnd_attempts WHERE assessment_id = $1 AND user_id = $2 AND source = 'paper'`, [assessmentId, userId]);
    if (!t) throw new NotFoundException('No score was entered for that person');
    await this.db.query(`DELETE FROM lnd_attempts WHERE id = $1`, [t.id]);
    await this.audit.record({ action: 'lnd.paper_score_removed', entity: 'lnd_attempt', entityId: t.id, before: { score: Number(t.score) }, meta: { assessment: assessmentId, user_id: userId, by: actor.id } });
    return { removed: true };
  }

  // ───────── Reading assigned to people (LND-07) ─────────

  async assignReading(i: { book: string; author?: string; url?: string; user_ids: string[]; target_date: string; programme_id?: string }, user: AuthUser) {
    if (i.target_date < today()) throw new BadRequestException('The target date cannot be in the past');
    if (i.programme_id) await this.programme(i.programme_id);
    const ids = [...new Set(i.user_ids)];
    const people = await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [ids]);
    if (people.length !== ids.length) throw new BadRequestException('One or more people were not found or are no longer active');
    const made: string[] = [];
    for (const p of ids) {
      if (await this.db.one(`SELECT 1 FROM lnd_reading_assignments WHERE user_id = $1 AND lower(book) = lower($2) AND status <> 'completed'`, [p, i.book.trim()])) continue;      // already reading it
      const r = await this.db.one(`INSERT INTO lnd_reading_assignments (company_id, user_id, programme_id, book, author, url, target_date, assigned_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [this.db.companyId, p, i.programme_id ?? null, i.book.trim(), i.author ?? null, i.url ?? null, i.target_date, user.id]);
      made.push(r.id);
    }
    if (!made.length) throw new ConflictException('Everyone chosen is already reading that book');
    const who = (await this.db.rows<{ user_id: string }>(`SELECT user_id FROM lnd_reading_assignments WHERE id = ANY($1::uuid[])`, [made])).map((r) => r.user_id);
    await this.notifications.notify(who, { type: 'lnd.reading_assigned', title: `Reading list: ${i.book.trim()}`, body: `Target date ${i.target_date}. Check in as you go and write a short summary when you finish.`, link: { reading_id: made[0] } });
    await this.audit.record({ action: 'lnd.reading_assigned', entity: 'lnd_reading', entityId: made[0], meta: { book: i.book.trim(), people: made.length, target_date: i.target_date, by: user.id } });
    return { assigned: made.length, skipped: ids.length - made.length };
  }

  /** The person's own books; the learning team (and people with results access) see the books of everyone they may see. */
  async readingAssignments(user: AuthUser, q: { user_id?: string; status?: string }) {
    await this.seed.ensure();
    const staff = this.isManager(user) || this.policy.can(user, 'learning', 'results');
    const p: any[] = [];
    let scope = '';
    if (!staff) { p.push(user.id); scope = `a.user_id = $1`; }
    else {
      const sc = this.policy.scopeSql(user, this.isManager(user) ? 'company' : this.policy.require(user, 'learning', 'results'), 'a.user_id', 1);
      scope = sc.sql; p.push(...sc.params);
    }
    if (q.user_id) { p.push(q.user_id); scope += ` AND a.user_id = $${p.length}::uuid`; }
    if (q.status) { p.push(q.status); scope += ` AND a.status = $${p.length}`; }
    const rows = await this.db.rows<any>(
      `SELECT a.id, a.user_id, u.full_name AS person, d.name AS department, a.programme_id, a.book, a.author, a.url, a.target_date, a.progress, a.status, a.summary, a.assigned_at, a.last_checkin_at, a.completed_at,
              ab.full_name AS assigned_by_name, (a.status <> 'completed' AND a.target_date < current_date) AS overdue,
              (SELECT count(*)::int FROM lnd_reading_checkins c WHERE c.assignment_id = a.id) AS checkins
         FROM lnd_reading_assignments a JOIN users u ON u.id = a.user_id LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users ab ON ab.id = a.assigned_by
        WHERE ${scope} ORDER BY (a.status = 'completed'), a.target_date, u.full_name LIMIT 1000`, p);
    // A summary is the person's own writing: others see it only if they may see the person's results
    return rows;
  }

  async reading(user: AuthUser, id: string) {
    const a = await this.db.one(`SELECT a.*, u.full_name AS person FROM lnd_reading_assignments a JOIN users u ON u.id = a.user_id WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('Reading assignment not found');
    if (a.user_id !== user.id && !this.isManager(user)) {
      if (!this.policy.can(user, 'learning', 'results')) throw new NotFoundException('Reading assignment not found');
      const sc = this.policy.scopeSql(user, this.policy.require(user, 'learning', 'results'), 'u.id', 1);
      if (!(await this.db.one(`SELECT 1 FROM users u WHERE u.id = $${sc.params.length + 1} AND ${sc.sql}`, [...sc.params, a.user_id]))) throw new NotFoundException('Reading assignment not found');
    }
    const checkins = await this.db.rows(`SELECT progress, note, at FROM lnd_reading_checkins WHERE assignment_id = $1 ORDER BY id`, [id]);
    return { ...a, checkins };
  }

  /** A progress check-in by the reader. At 100% a short summary is needed and the book is complete. */
  async checkIn(user: AuthUser, id: string, i: { progress: number; note?: string; summary?: string }) {
    const a = await this.db.one(`SELECT * FROM lnd_reading_assignments WHERE id = $1`, [id]);
    if (!a || a.user_id !== user.id) throw new NotFoundException('Reading assignment not found');
    if (a.status === 'completed') throw new ConflictException('You have already finished this book');
    if (i.progress < a.progress) throw new BadRequestException(`You said ${a.progress}% last time. Progress cannot go back.`);
    const done = i.progress >= 100;
    const summary = i.summary?.trim() ?? '';
    if (done && summary.length < 30) throw new BadRequestException('Write a short summary of what you read (at least a couple of sentences) to finish the book');
    await this.db.query(`INSERT INTO lnd_reading_checkins (company_id, assignment_id, progress, note) VALUES ($1,$2,$3,$4)`, [this.db.companyId, id, i.progress, i.note ?? null]);
    const row = await this.db.one(
      `UPDATE lnd_reading_assignments SET progress = $2, status = $3, last_checkin_at = now(), summary = CASE WHEN $4::boolean THEN $5 ELSE summary END, completed_at = CASE WHEN $4::boolean THEN now() ELSE completed_at END WHERE id = $1 RETURNING *`,
      [id, Math.min(i.progress, 100), done ? 'completed' : (i.progress > 0 ? 'reading' : 'assigned'), done, summary]);
    if (done && a.assigned_by && a.assigned_by !== user.id) await this.notifications.notify([a.assigned_by], { type: 'lnd.reading_finished', title: `${user.fullName} finished: ${a.book}`, body: summary.slice(0, 200), link: { reading_id: id } });
    if (done) await this.audit.record({ action: 'lnd.reading_completed', entity: 'lnd_reading', entityId: id, meta: { book: a.book, user_id: user.id } });
    return row;
  }

  async removeReading(id: string, user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM lnd_reading_assignments WHERE id = $1`, [id]);
    if (!a) throw new NotFoundException('Reading assignment not found');
    if (a.status === 'completed') throw new ConflictException('A finished book stays on the record');
    await this.db.query(`DELETE FROM lnd_reading_assignments WHERE id = $1`, [id]);
    await this.audit.record({ action: 'lnd.reading_removed', entity: 'lnd_reading', entityId: id, meta: { book: a.book, user_id: a.user_id, by: user.id } });
    return { removed: true };
  }

  // ───────── Session reminders by hand (LND-02) ─────────

  /** Sends a reminder now to everyone invited who has not declined. Not more than once an hour for the same session. */
  async remindSession(sessionId: string, user: AuthUser, onlyUnanswered = false) {
    const s = await this.db.one(`SELECT s.*, p.status AS programme_status FROM lnd_sessions s JOIN lnd_programmes p ON p.id = s.programme_id WHERE s.id = $1`, [sessionId]);
    if (!s) throw new NotFoundException('Session not found');
    if (s.status !== 'scheduled') throw new ConflictException(`The session is ${s.status}`);
    if (new Date(s.starts_at) < new Date()) throw new ConflictException('The session has already started');
    if (s.manual_reminded_at && Date.now() - new Date(s.manual_reminded_at).getTime() < 3600e3) throw new ConflictException('A reminder went out less than an hour ago');
    const who = (await this.db.rows<{ user_id: string }>(`SELECT user_id FROM lnd_participants WHERE session_id = $1 AND rsvp <> 'no' AND ($2::boolean = false OR rsvp = 'pending')`, [sessionId, onlyUnanswered])).map((r) => r.user_id);
    if (!who.length) throw new ConflictException(onlyUnanswered ? 'Everyone invited has already answered' : 'Nobody is left to remind');
    const when = new Date(s.starts_at).toISOString().slice(0, 16).replace('T', ' ');
    await this.notifications.notify(who, { type: 'lnd.session_reminder', title: `Reminder: ${s.title}`, body: `${when} UTC${s.location ? `, ${s.location}` : ''}${s.meeting_link ? `. Join: ${s.meeting_link}` : ''}`, link: { session_id: sessionId } });
    await this.db.query(`UPDATE lnd_sessions SET manual_reminded_at = now(), manual_reminders = manual_reminders + 1 WHERE id = $1`, [sessionId]);
    await this.audit.record({ action: 'lnd.session_reminded', entity: 'lnd_session', entityId: sessionId, meta: { reminded: who.length, only_unanswered: onlyUnanswered, by: user.id } });
    return { reminded: who.length };
  }

  // ───────── Importing past results and training (LND-10) ─────────

  template(kind: ImportKind) { return { filename: `${kind === 'results' ? 'past-cave-results' : 'past-training-records'}.csv`, content: TEMPLATES[kind] }; }

  async imports() {
    return this.db.rows(`SELECT b.id, b.kind, b.filename, b.rows_read, b.imported, b.duplicates, b.errors, b.summary, b.created_at, u.full_name AS imported_by FROM lnd_import_batches b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.created_at DESC LIMIT 50`);
  }

  /** People by email, employee number or exact name (a name shared by two people is refused rather than guessed). */
  private async directory() {
    const users = await this.db.rows<any>(`SELECT u.id, u.full_name, lower(u.email) AS email, lower(e.employee_no) AS employee_no, u.status FROM users u LEFT JOIN employees e ON e.user_id = u.id`);
    const byEmail = new Map<string, any>(), byNo = new Map<string, any>(), byName = new Map<string, any[]>();
    for (const u of users) {
      byEmail.set(u.email, u); if (u.employee_no) byNo.set(u.employee_no, u);
      const k = u.full_name.trim().toLowerCase(); byName.set(k, [...(byName.get(k) ?? []), u]);
    }
    return (r: RawRow): { user?: any; error?: string } => {
      const email = String(r.email ?? '').trim().toLowerCase(), no = String(r.employee_no ?? '').trim().toLowerCase(), name = String(r.name ?? '').trim().toLowerCase();
      const u = email ? byEmail.get(email) : no ? byNo.get(no) : name ? (byName.get(name)?.length === 1 ? byName.get(name)![0] : undefined) : undefined;
      if (!u) {
        if (!email && !no && !name) return { error: 'Nobody is named on this row' };
        if (!email && !no && (byName.get(name)?.length ?? 0) > 1) return { error: `More than one person is called ${r.name}. Use their email or employee number.` };
        return { error: `Could not find ${email || no || r.name} among the staff` };
      }
      return { user: u };
    };
  }

  /**
   * Imports a CSV of past CAVE results or past training records. With dry_run the file is checked and reported on but nothing is saved.
   * Results become paper exams inside a closed programme for their quarter; a result already recorded for the same person and exam is skipped.
   */
  async importCsv(user: AuthUser, kind: ImportKind, csv: string, dryRun: boolean, filename?: string) {
    let parsed: ReturnType<typeof readCsv>;
    try { parsed = readCsv(csv, kind); } catch (e: any) { throw new BadRequestException(e.message); }
    const find = await this.directory();
    const errors: ImportError[] = [], warnings: ImportError[] = [];
    const seen = new Set<string>();
    interface Good { row: number; user: any; title: string; quarter: string; date: string; score: number | null; max: number; pass: number | null; programme: string; hours: number | null; provider: string | null; notes: string | null }
    const good: Good[] = [];
    for (const r of parsed.rows) {
      const who = find(r);
      if (!who.user) { errors.push({ row: r.row, message: who.error! }); continue; }
      const title = String(kind === 'results' ? r.exam ?? '' : r.training ?? '').trim();
      if (title.length < 2) { errors.push({ row: r.row, message: kind === 'results' ? 'The exam is missing' : 'The training is missing' }); continue; }
      const dateRaw = String((kind === 'results' ? r.date : r.completed_on) ?? '').trim();
      const date = dateRaw ? toDate(dateRaw) : null;
      if (dateRaw && !date) { errors.push({ row: r.row, message: `“${dateRaw}” is not a date. Use YYYY-MM-DD or DD/MM/YYYY.` }); continue; }
      const quarter = toQuarter(r.quarter, date);
      if (r.quarter && !quarter) { errors.push({ row: r.row, message: `“${r.quarter}” is not a quarter. Use 2025-Q3 or Q3 2025.` }); continue; }
      if (kind === 'training' && !date) { errors.push({ row: r.row, message: 'The completion date is missing' }); continue; }
      if (kind === 'results' && !quarter) { errors.push({ row: r.row, message: 'Give the quarter or the date the exam was sat' }); continue; }
      const scoreRaw = r.score === undefined ? null : toNumber(r.score);
      if (kind === 'results' && scoreRaw === null) { errors.push({ row: r.row, message: `“${r.score ?? ''}” is not a score` }); continue; }
      if (kind === 'training' && r.score !== undefined && scoreRaw === null) { errors.push({ row: r.row, message: `“${r.score}” is not a score` }); continue; }
      const max = r.max_score === undefined ? 100 : toNumber(r.max_score);
      if (max === null || max <= 0) { errors.push({ row: r.row, message: `“${r.max_score}” is not a valid maximum` }); continue; }
      if (scoreRaw !== null && (scoreRaw < 0 || scoreRaw > (kind === 'results' ? max : 100))) { errors.push({ row: r.row, message: `The score ${scoreRaw} is outside 0 to ${kind === 'results' ? max : 100}` }); continue; }
      const pass = r.pass_mark === undefined ? null : toNumber(r.pass_mark);
      const hours = r.hours === undefined ? null : toNumber(r.hours);
      const key = `${who.user.id}|${title.toLowerCase()}|${kind === 'results' ? quarter : date}`;
      if (seen.has(key)) { errors.push({ row: r.row, message: 'This person and exam appear twice in the file' }); continue; }
      seen.add(key);
      if (who.user.status !== 'active') warnings.push({ row: r.row, message: `${who.user.full_name} is no longer active; the record is kept on their profile` });
      good.push({ row: r.row, user: who.user, title, quarter: quarter as string, date: date ?? '', score: scoreRaw, max, pass, programme: String(r.programme ?? '').trim(), hours, provider: r.provider ? String(r.provider) : null, notes: r.notes ? String(r.notes) : null });
    }

    let imported = 0, duplicates = 0; const created = { programmes: 0, exams: 0 };   // 'imported' counts what is saved; in a dry run, what would be
    const plan: { row: number; person: string; title: string; quarter: string | null; result: string }[] = [];
    const batch = dryRun ? null : await this.db.one(`INSERT INTO lnd_import_batches (company_id, kind, filename, rows_read, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [this.db.companyId, kind, filename ?? null, parsed.rows.length, user.id]);
    const programmes = new Map<string, any>(), exams = new Map<string, any>();

    for (const g of good) {
      if (kind === 'training') {
        const dup = await this.db.one(`SELECT 1 FROM lnd_training_records WHERE user_id = $1 AND lower(title) = lower($2) AND completed_on = $3`, [g.user.id, g.title, g.date]);
        if (dup) { duplicates++; plan.push({ row: g.row, person: g.user.full_name, title: g.title, quarter: g.quarter, result: 'Already recorded' }); continue; }
        plan.push({ row: g.row, person: g.user.full_name, title: g.title, quarter: g.quarter, result: 'Will be added' });
        if (!dryRun) {
          await this.db.query(`INSERT INTO lnd_training_records (company_id, user_id, title, quarter, completed_on, score, hours, provider, notes, batch_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [this.db.companyId, g.user.id, g.title, g.quarter ?? null, g.date, g.score, g.hours, g.provider, g.notes, batch!.id, user.id]);
        }
        imported++; continue;
      }
      // Results: a paper exam in a programme for the quarter (a closed one when the quarter is over)
      const pTitle = g.programme || `CAVE ${g.quarter.replace('-', ' ')}`;
      const pKey = `${pTitle.toLowerCase()}|${g.quarter}`;
      let prog: any = programmes.get(pKey) ?? await this.db.one(`SELECT * FROM lnd_programmes WHERE lower(title) = lower($1) AND quarter = $2`, [pTitle, g.quarter]);
      if (prog && !prog.dry && prog.status === 'closed' && prog.theme !== IMPORTED_THEME) { errors.push({ row: g.row, message: `The programme “${pTitle}” is closed, so its scores are final` }); continue; }
      if (!prog) {
        created.programmes++;
        prog = dryRun ? { dry: true } : await this.db.one(`INSERT INTO lnd_programmes (company_id, title, theme, quarter, description, audience, pass_mark, status, owner_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
          [this.db.companyId, pTitle, IMPORTED_THEME, g.quarter, 'Imported from past records.', JSON.stringify({ type: 'users', ids: [] }), g.pass ?? 50, isPast(g.quarter) ? 'closed' : 'active', user.id]);
      }
      programmes.set(pKey, prog);
      const eKey = `${pKey}|${g.title.toLowerCase()}`;
      let exam: any = exams.get(eKey) ?? (prog.id ? await this.db.one(`SELECT * FROM lnd_assessments WHERE programme_id = $1 AND kind = 'paper' AND lower(title) = lower($2)`, [prog.id, g.title]) : null);
      if (!exam) {
        created.exams++;
        exam = dryRun ? { dry: true, max_score: g.max } : await this.db.one(
          `INSERT INTO lnd_assessments (company_id, programme_id, kind, title, question_count, duration_minutes, pass_mark, max_attempts, weight, status, max_score, held_on, created_by) VALUES ($1,$2,'paper',$3,0,0,$4,1,1,$5,$6,$7,$8) RETURNING *`,
          [this.db.companyId, prog.id, g.title, g.pass ?? prog.pass_mark, prog.status === 'closed' ? 'closed' : 'published', g.max, g.date || null, user.id]);
      }
      exams.set(eKey, exam);
      if (exam.max_score && Number(exam.max_score) !== g.max) { errors.push({ row: g.row, message: `${g.title} is out of ${Number(exam.max_score)} elsewhere, but this row says ${g.max}` }); continue; }
      const dup = exam.id ? await this.db.one(`SELECT 1 FROM lnd_attempts WHERE assessment_id = $1 AND user_id = $2 AND source = 'paper'`, [exam.id, g.user.id]) : null;
      if (dup) { duplicates++; plan.push({ row: g.row, person: g.user.full_name, title: g.title, quarter: g.quarter, result: 'Already recorded' }); continue; }
      const percent = pct(g.score!, g.max), passed = percent >= (exam.pass_mark ?? g.pass ?? prog.pass_mark ?? 50);
      plan.push({ row: g.row, person: g.user.full_name, title: g.title, quarter: g.quarter, result: `${percent}% (${passed ? 'pass' : 'below pass mark'})` });
      if (!dryRun) {
        await this.db.query(
          `INSERT INTO lnd_attempts (company_id, assessment_id, user_id, attempt_no, started_at, deadline_at, submitted_at, questions, answers, marks, max_score, score, status, passed, graded_by, graded_at, source, entered_by, sat_on, note, import_batch_id)
           VALUES ($1,$2,$3,1,$4::timestamptz,$4::timestamptz,$4::timestamptz,'[]','{}','{}',$5,$6,'graded',$7,$8,now(),'paper',$8,$9::date,$10,$11)`,
          [this.db.companyId, exam.id, g.user.id, g.date || `${g.quarter.slice(0, 4)}-${String(Number(g.quarter.slice(-1)) * 3).padStart(2, '0')}-15`, g.max, g.score, passed, user.id, g.date || null, g.notes, batch!.id]);
        // The programme's cohort is the people with results in it
        const aud = prog.audience?.type === 'users' ? prog.audience : null;
        if (aud && !aud.ids.includes(g.user.id)) { aud.ids.push(g.user.id); await this.db.query(`UPDATE lnd_programmes SET audience = $2 WHERE id = $1`, [prog.id, JSON.stringify(aud)]); }
      }
      imported++;
    }

    const summary = { created, warnings: warnings.length };
    if (batch) {
      await this.db.query(`UPDATE lnd_import_batches SET imported = $2, duplicates = $3, errors = $4, summary = $5 WHERE id = $1`, [batch.id, imported, duplicates, errors.length, JSON.stringify(summary)]);
      await this.audit.record({ action: 'lnd.past_records_imported', entity: 'lnd_import', entityId: batch.id, meta: { kind, rows: parsed.rows.length, imported, duplicates, errors: errors.length, by: user.id } });
    }
    return {
      dry_run: dryRun, kind, batch_id: batch?.id ?? null, rows: parsed.rows.length, valid: good.length, imported: dryRun ? 0 : imported, would_import: imported, duplicates, errors, warnings,
      unknown_columns: parsed.unknown, created, preview: plan.slice(0, 200),
    };
  }

  // ───────── Scheduled work ─────────

  async runJobs(): Promise<{ reading_reminders: number; reading_overdue: number }> {
    let reading_reminders = 0, reading_overdue = 0;
    for (const a of await this.db.rows<any>(`SELECT id, user_id, book, target_date FROM lnd_reading_assignments WHERE status <> 'completed' AND reminded_at IS NULL AND target_date >= current_date AND target_date <= current_date + 3`)) {
      await this.notifications.notify([a.user_id], { type: 'lnd.reading_due', title: `Reading target soon: ${a.book}`, body: `Target date ${fmt(a.target_date)}. Check in with how far you have got.`, link: { reading_id: a.id } });
      await this.db.query(`UPDATE lnd_reading_assignments SET reminded_at = now() WHERE id = $1`, [a.id]); reading_reminders++;
    }
    for (const a of await this.db.rows<any>(`SELECT a.id, a.user_id, a.book, a.assigned_by, u.full_name FROM lnd_reading_assignments a JOIN users u ON u.id = a.user_id WHERE a.status <> 'completed' AND a.overdue_notified_at IS NULL AND a.target_date < current_date`)) {
      await this.notifications.notify([a.user_id, a.assigned_by], { type: 'lnd.reading_overdue', title: `Past its target date: ${a.book}`, body: `${a.full_name} has not finished it yet.`, link: { reading_id: a.id } });
      await this.db.query(`UPDATE lnd_reading_assignments SET overdue_notified_at = now() WHERE id = $1`, [a.id]); reading_overdue++;
    }
    return { reading_reminders, reading_overdue };
  }
}
