import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { inAudience } from './audience';
import { BankQuestion, DrawnQuestion, draw, forTaker, markAttempt, pct } from './marking';

const GRACE_SECONDS = 30;           // allowance for network delay when a person submits at the last moment

export interface QuestionInput { kind: 'mcq' | 'multi' | 'short'; prompt: string; options?: { key: string; text: string }[]; correct?: string[]; points?: number; explanation?: string }

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Question banks, timed randomised assessments, automatic marking and manual marking of short answers (LND-04, LND-05). */
@Injectable()
export class AssessmentsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService) {}

  // ───────── Question banks ─────────

  private checkQuestion(q: QuestionInput, at = ''): void {
    const bad = (m: string): never => { throw new UnprocessableEntityException(`${at}${m}`); };
    if (q.kind === 'short') { if (q.options?.length || q.correct?.length) bad('A short-answer question has no options or answer key; it is marked by a person'); return; }
    const keys = (q.options ?? []).map((o) => o.key);
    if (keys.length < 2) bad('Choice questions need at least two options');
    if (new Set(keys).size !== keys.length) bad('Option keys must be unique');
    const correct = q.correct ?? [];
    if (!correct.length) bad('Give the correct answer');
    if (correct.some((k) => !keys.includes(k))) bad('The correct answer must be one of the options');
    if (new Set(correct).size !== correct.length) bad('The correct answer lists a key twice');
    if (q.kind === 'mcq' && correct.length !== 1) bad('A single-choice question has exactly one correct answer');
    if (q.kind === 'multi' && correct.length < 2) bad('A multiple-answer question has at least two correct answers');
  }

  async createBank(i: { title: string; description?: string }, user: AuthUser) {
    const b = await this.db.one(`INSERT INTO lnd_question_banks (company_id, title, description, created_by) VALUES ($1,$2,$3,$4) RETURNING *`, [this.db.companyId, i.title, i.description ?? null, user.id]);
    await this.audit.record({ action: 'lnd.bank_created', entity: 'lnd_bank', entityId: b.id, after: { title: i.title } });
    return b;
  }

  async listBanks() {
    return this.db.rows(`SELECT b.*, (SELECT count(*)::int FROM lnd_questions q WHERE q.bank_id = b.id AND q.active) AS questions FROM lnd_question_banks b ORDER BY b.title`);
  }

  async getBank(id: string) {
    const b = await this.db.one(`SELECT * FROM lnd_question_banks WHERE id = $1`, [id]);
    if (!b) throw new NotFoundException('Question bank not found');
    return { ...b, questions: (await this.db.rows(`SELECT id, kind, prompt, options, correct, points, explanation, active FROM lnd_questions WHERE bank_id = $1 ORDER BY created_at, id`, [id])).map((q: any) => ({ ...q, points: Number(q.points) })) };
  }

  async addQuestions(bankId: string, questions: QuestionInput[]) {
    if (!(await this.db.one(`SELECT 1 FROM lnd_question_banks WHERE id = $1`, [bankId]))) throw new NotFoundException('Question bank not found');
    questions.forEach((q, i) => this.checkQuestion(q, `Question ${i + 1}: `));
    for (const q of questions) {
      await this.db.query(`INSERT INTO lnd_questions (company_id, bank_id, kind, prompt, options, correct, points, explanation) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [this.db.companyId, bankId, q.kind, q.prompt, q.options ? JSON.stringify(q.options) : null, q.correct ? JSON.stringify(q.correct) : null, q.points ?? 1, q.explanation ?? null]);
    }
    return { added: questions.length };
  }

  /** Attempts keep their own copy of the questions, so a bank can be edited freely without changing anyone's result. */
  async updateQuestion(id: string, patch: Partial<QuestionInput> & { active?: boolean }) {
    const q = await this.db.one(`SELECT * FROM lnd_questions WHERE id = $1`, [id]);
    if (!q) throw new NotFoundException('Question not found');
    const merged: QuestionInput = { kind: q.kind, prompt: patch.prompt ?? q.prompt, options: patch.options ?? q.options ?? undefined, correct: patch.correct ?? q.correct ?? undefined, points: patch.points ?? Number(q.points), explanation: patch.explanation ?? q.explanation };
    if (patch.kind && patch.kind !== q.kind) throw new BadRequestException('A question\'s type cannot be changed; add a new question instead');
    this.checkQuestion(merged);
    return this.db.one(`UPDATE lnd_questions SET prompt = $2, options = $3, correct = $4, points = $5, explanation = $6, active = coalesce($7, active) WHERE id = $1 RETURNING *`,
      [id, merged.prompt, merged.options ? JSON.stringify(merged.options) : null, merged.correct ? JSON.stringify(merged.correct) : null, merged.points, merged.explanation ?? null, patch.active ?? null]);
  }

  // ───────── Assessments ─────────

  private async programme(id: string) {
    const p = await this.db.one(`SELECT * FROM lnd_programmes WHERE id = $1`, [id]);
    if (!p) throw new NotFoundException('Programme not found');
    return p;
  }

  private person = (u: AuthUser) => ({ id: u.id, department_id: u.departmentId, roles: u.roles });

  async create(programmeId: string, i: { bank_id: string; title: string; instructions?: string; question_count: number; duration_minutes: number; pass_mark?: number; max_attempts?: number; opens_at?: string; closes_at?: string; weight?: number; show_results?: string; shuffle_options?: boolean }, user: AuthUser) {
    const p = await this.programme(programmeId);
    if (p.status === 'closed') throw new ConflictException('That programme is closed');
    const available = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM lnd_questions WHERE bank_id = $1 AND active`, [i.bank_id]))?.n ?? 0;
    if (!(await this.db.one(`SELECT 1 FROM lnd_question_banks WHERE id = $1`, [i.bank_id]))) throw new BadRequestException('Question bank not found');
    if (available < i.question_count) throw new UnprocessableEntityException(`The bank has only ${available} active questions; ${i.question_count} are needed`);
    if (i.opens_at && i.closes_at && new Date(i.closes_at) <= new Date(i.opens_at)) throw new BadRequestException('It must close after it opens');
    const a = await this.db.one(
      `INSERT INTO lnd_assessments (company_id, programme_id, bank_id, title, instructions, question_count, duration_minutes, pass_mark, max_attempts, opens_at, closes_at, weight, show_results, shuffle_options, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, programmeId, i.bank_id, i.title, i.instructions ?? null, i.question_count, i.duration_minutes, i.pass_mark ?? p.pass_mark, i.max_attempts ?? 1, i.opens_at ?? null, i.closes_at ?? null, i.weight ?? 1, i.show_results ?? 'after_submit', i.shuffle_options ?? true, user.id]);
    await this.audit.record({ action: 'lnd.assessment_created', entity: 'lnd_assessment', entityId: a.id, after: { title: i.title } });
    return a;
  }

  async setStatus(id: string, status: 'published' | 'closed', user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM lnd_assessments WHERE id = $1`, [id]);
    if (!a) throw new NotFoundException('Assessment not found');
    if (status === 'published') {
      if (a.status !== 'draft') throw new ConflictException(`It is already ${a.status}`);
      const available = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM lnd_questions WHERE bank_id = $1 AND active`, [a.bank_id]))!.n;
      if (available < a.question_count) throw new UnprocessableEntityException(`The bank has only ${available} active questions; ${a.question_count} are needed`);
    } else if (a.status !== 'published') throw new ConflictException('Only a published assessment can be closed');
    const row = await this.db.one(`UPDATE lnd_assessments SET status = $2 WHERE id = $1 RETURNING *`, [id, status]);
    await this.audit.record({ action: `lnd.assessment_${status}`, entity: 'lnd_assessment', entityId: id });
    if (status === 'published') {
      const p = await this.programme(a.programme_id);
      const people = await this.db.rows<{ id: string; department_id: string | null; roles: string[] }>(`SELECT u.id, u.department_id, coalesce(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id WHERE u.status = 'active' GROUP BY u.id`);
      await this.notifications.notify(people.filter((x) => inAudience(p.audience, x)).map((x) => x.id), { type: 'lnd.assessment_open', title: `Assessment available: ${a.title}`, body: `${a.duration_minutes} minutes, ${a.question_count} questions.`, link: { assessment_id: id } });
    }
    return row;
  }

  /** What a person can sit, with their attempts so far. Managers see every assessment of a programme. */
  async list(user: AuthUser, q: { programme_id?: string } = {}) {
    const manager = this.policy.can(user, 'learning', 'manage');
    const rows = await this.db.rows<any>(
      `SELECT a.id, a.programme_id, p.title AS programme, p.audience, a.title, a.instructions, a.question_count, a.duration_minutes, a.pass_mark, a.max_attempts, a.opens_at, a.closes_at, a.weight, a.show_results, a.status, a.kind, a.max_score, a.held_on
         FROM lnd_assessments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE ($1::uuid IS NULL OR a.programme_id = $1) AND ($2::boolean OR a.status IN ('published', 'closed')) ORDER BY a.closes_at NULLS LAST, a.title`, [q.programme_id ?? null, manager]);
    const mine = await this.db.rows<any>(`SELECT id, assessment_id, attempt_no, status, score, max_score, passed, submitted_at, deadline_at, source FROM lnd_attempts WHERE user_id = $1 ORDER BY attempt_no`, [user.id]);
    // Managers also see the size of each bank and how many people have sat each assessment.
    const extra = manager ? await this.db.rows<any>(`SELECT a.id, (SELECT count(*)::int FROM lnd_questions q WHERE q.bank_id = a.bank_id AND q.active) AS bank_questions,
        (SELECT count(DISTINCT t.user_id)::int FROM lnd_attempts t WHERE t.assessment_id = a.id AND t.status <> 'in_progress') AS taken FROM lnd_assessments a`) : [];
    const now = Date.now();
    return rows.filter((a) => manager || inAudience(a.audience, this.person(user))).map(({ audience, ...a }) => {
      const attempts = mine.filter((m) => m.assessment_id === a.id);
      const open = a.kind !== 'paper' && a.status === 'published' && (!a.opens_at || new Date(a.opens_at).getTime() <= now) && (!a.closes_at || new Date(a.closes_at).getTime() > now);
      const inProgress = attempts.find((m) => m.status === 'in_progress');
      const x = extra.find((e) => e.id === a.id);
      const online = attempts.filter((m) => m.source !== 'paper');
      return { ...a, max_score: a.max_score === null ? null : Number(a.max_score), ...(x ? { bank_questions: x.bank_questions, taken: x.taken } : {}), open, attempts_used: online.length, attempts_left: a.kind === 'paper' ? 0 : Math.max(0, a.max_attempts - online.length), in_progress_attempt_id: inProgress?.id ?? null,
        my_attempts: attempts.map((m) => ({ id: m.id, attempt_no: m.attempt_no, status: m.status, passed: m.passed, submitted_at: m.submitted_at, source: m.source, percent: m.score === null ? null : pct(Number(m.score), Number(m.max_score)) })) };
    });
  }

  // ───────── Taking an assessment ─────────

  async start(user: AuthUser, assessmentId: string) {
    const a = await this.db.one(`SELECT a.*, p.audience, p.status AS programme_status FROM lnd_assessments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE a.id = $1`, [assessmentId]);
    if (!a || a.status === 'draft' || !inAudience(a.audience, this.person(user))) throw new NotFoundException('Assessment not found');
    if (a.kind === 'paper') throw new ConflictException('This is a paper exam. The learning team enters your score after marking it.');
    const resume = await this.db.one(`SELECT id FROM lnd_attempts WHERE assessment_id = $1 AND user_id = $2 AND status = 'in_progress'`, [assessmentId, user.id]);
    if (resume) return this.view(user, resume.id);
    const now = new Date();
    if (a.status !== 'published') throw new ConflictException('This assessment is closed');
    if (a.opens_at && new Date(a.opens_at) > now) throw new ConflictException(`It opens on ${new Date(a.opens_at).toISOString()}`);
    if (a.closes_at && new Date(a.closes_at) <= now) throw new ConflictException('It has closed');
    const tally = (await this.db.one<{ used: number; last: number }>(`SELECT count(*) FILTER (WHERE source = 'online')::int AS used, coalesce(max(attempt_no), 0)::int AS last FROM lnd_attempts WHERE assessment_id = $1 AND user_id = $2`, [assessmentId, user.id]))!;
    const used = tally.used;
    if (used >= a.max_attempts) throw new ConflictException(`You have used all ${a.max_attempts} attempt${a.max_attempts === 1 ? '' : 's'}`);
    const bank = (await this.db.rows<any>(`SELECT id, kind, prompt, options, correct, points, explanation FROM lnd_questions WHERE bank_id = $1 AND active`, [a.bank_id])).map((q) => ({ ...q, points: Number(q.points) })) as BankQuestion[];
    let questions: DrawnQuestion[];
    try { questions = draw(bank, a.question_count, a.shuffle_options); } catch (e: any) { throw new UnprocessableEntityException(e.message); }
    // The clock is the server's: it starts now and cannot run past the assessment's closing time.
    const byDuration = new Date(now.getTime() + a.duration_minutes * 60000);
    const deadline = a.closes_at && new Date(a.closes_at) < byDuration ? new Date(a.closes_at) : byDuration;
    const row = await this.db.one(
      `INSERT INTO lnd_attempts (company_id, assessment_id, user_id, attempt_no, started_at, deadline_at, questions, max_score) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [this.db.companyId, assessmentId, user.id, tally.last + 1, now.toISOString(), deadline.toISOString(), JSON.stringify(questions), questions.reduce((n, q) => n + q.points, 0)]);
    return this.view(user, row.id);
  }

  private async attempt(id: string) {
    const t = await this.db.one(`SELECT t.*, a.title AS assessment, a.show_results, a.pass_mark, a.status AS assessment_status, a.programme_id FROM lnd_attempts t JOIN lnd_assessments a ON a.id = t.assessment_id WHERE t.id = $1`, [id]);
    if (!t) throw new NotFoundException('Attempt not found');
    return t;
  }

  /** A person's own attempt; a marker may also read it. What is revealed depends on the assessment's results rule. */
  async view(user: AuthUser, id: string) {
    const t = await this.attempt(id);
    const grader = this.policy.can(user, 'learning', 'grade');
    if (t.user_id !== user.id && !grader) throw new NotFoundException('Attempt not found');
    const base = { id: t.id, assessment_id: t.assessment_id, assessment: t.assessment, attempt_no: t.attempt_no, status: t.status, started_at: t.started_at, deadline_at: t.deadline_at, submitted_at: t.submitted_at, timed_out: t.timed_out };
    const qs = t.questions as DrawnQuestion[];
    if (t.status === 'in_progress') {
      return { ...base, seconds_remaining: Math.max(0, Math.floor((new Date(t.deadline_at).getTime() - Date.now()) / 1000)), questions: qs.map(forTaker), answers: t.answers };
    }
    const reveal = t.user_id !== user.id || t.show_results === 'after_submit' || (t.show_results === 'after_close' && t.assessment_status === 'closed');
    if (t.status === 'submitted') return { ...base, message: 'Your short answers are waiting to be marked.', answers: t.answers, ...(reveal ? { partial_score: num(t.score) } : {}) };
    const score = num(t.score), max = Number(t.max_score);
    if (!reveal) return { ...base, message: t.show_results === 'never' ? 'Results for this assessment are not shown to participants.' : 'Your result will be shown when the assessment closes.' };
    return { ...base, score, max_score: max, percent: pct(score ?? 0, max), passed: t.passed, pass_mark: t.pass_mark,
      review: qs.map((q) => ({ id: q.id, kind: q.kind, prompt: q.prompt, options: q.options, points: q.points, your_answer: t.answers[q.id] ?? null, correct: q.correct, awarded: (t.marks as any)[q.id] ?? 0, explanation: q.explanation ?? null })) };
  }

  /** Saves answers as the person goes. Refused once the server's clock says time is up. */
  async saveAnswers(user: AuthUser, id: string, answers: Record<string, unknown>) {
    const t = await this.attempt(id);
    if (t.user_id !== user.id) throw new NotFoundException('Attempt not found');
    if (t.status !== 'in_progress') throw new ConflictException('This attempt has already been submitted');
    if (new Date(t.deadline_at) < new Date()) throw new ConflictException('Time is up. Submit to finish; answers saved before the deadline count.');
    const ids = new Set((t.questions as DrawnQuestion[]).map((q) => q.id));
    const bad = Object.keys(answers).find((k) => !ids.has(k));
    if (bad) throw new BadRequestException(`Question ${bad} is not part of this attempt`);
    const merged = { ...(t.answers as object), ...answers };
    await this.db.query(`UPDATE lnd_attempts SET answers = $2 WHERE id = $1`, [id, JSON.stringify(merged)]);
    return { saved: Object.keys(answers).length, seconds_remaining: Math.max(0, Math.floor((new Date(t.deadline_at).getTime() - Date.now()) / 1000)) };
  }

  async submit(user: AuthUser, id: string, answers?: Record<string, unknown>) {
    const t = await this.attempt(id);
    if (t.user_id !== user.id) throw new NotFoundException('Attempt not found');
    if (t.status !== 'in_progress') throw new ConflictException('This attempt has already been submitted');
    const lateBy = (Date.now() - new Date(t.deadline_at).getTime()) / 1000;
    const timedOut = lateBy > GRACE_SECONDS;                     // answers sent with a late submission are ignored; what was saved in time counts
    if (answers && !timedOut) {
      const ids = new Set((t.questions as DrawnQuestion[]).map((q) => q.id));
      const bad = Object.keys(answers).find((k) => !ids.has(k));
      if (bad) throw new BadRequestException(`Question ${bad} is not part of this attempt`);
      t.answers = { ...(t.answers as object), ...answers };
    }
    await this.finalize(t, timedOut);
    return this.view(user, id);
  }

  /** Marks what can be marked automatically; an attempt with answered short questions waits for a marker. */
  private async finalize(t: any, timedOut: boolean) {
    const r = markAttempt(t.questions, t.answers, t.marks);
    const done = r.pending.length === 0;
    const passed = done ? pct(r.score, r.max) >= t.pass_mark : null;
    await this.db.query(`UPDATE lnd_attempts SET answers = $2, marks = $3, score = $4, status = $5, passed = $6, submitted_at = now(), timed_out = $7 WHERE id = $1`,
      [t.id, JSON.stringify(t.answers), JSON.stringify(r.marks), r.score, done ? 'graded' : 'submitted', passed, timedOut]);
    await this.audit.record({ action: 'lnd.attempt_submitted', entity: 'lnd_attempt', entityId: t.id, meta: { assessment: t.assessment_id, user_id: t.user_id, timed_out: timedOut, pending: r.pending.length } });
    if (done) await this.notifications.notify([t.user_id], { type: 'lnd.assessment_graded', title: `${t.assessment}: ${passed ? 'passed' : 'not passed'} (${pct(r.score, r.max)}%)`, link: { attempt_id: t.id } });
  }

  /** Finished attempts by the people the caller may see results for (the training record and KPI scores). */
  async attempts(user: AuthUser, q: { user_id?: string } = {}) {
    const sc = this.policy.scopeSql(user, this.policy.require(user, 'learning', 'results'), 'u.id', 1);
    const rows = await this.db.rows<any>(
      `SELECT t.id, t.assessment_id, a.title AS assessment, a.programme_id, t.user_id, u.full_name AS person, t.attempt_no, t.status, t.score, t.max_score, t.passed, t.submitted_at, t.timed_out, t.source
         FROM lnd_attempts t JOIN lnd_assessments a ON a.id = t.assessment_id JOIN users u ON u.id = t.user_id
        WHERE t.status <> 'in_progress' AND ${sc.sql} AND ($${sc.params.length + 1}::uuid IS NULL OR t.user_id = $${sc.params.length + 1}) ORDER BY t.submitted_at DESC LIMIT 2000`, [...sc.params, q.user_id ?? null]);
    return rows.map(({ score, max_score, ...t }) => ({ ...t, percent: t.status === 'graded' && score !== null ? pct(Number(score), Number(max_score)) : null }));
  }

  // ───────── Marking short answers (LND-05) ─────────

  async gradingQueue() {
    const rows = await this.db.rows<any>(
      `SELECT t.id, t.assessment_id, a.title AS assessment, t.attempt_no, t.submitted_at, u.id AS user_id, u.full_name AS person, t.questions, t.answers, t.marks
         FROM lnd_attempts t JOIN lnd_assessments a ON a.id = t.assessment_id JOIN users u ON u.id = t.user_id WHERE t.status = 'submitted' ORDER BY t.submitted_at`);
    return rows.map((t) => ({
      id: t.id, assessment_id: t.assessment_id, assessment: t.assessment, attempt_no: t.attempt_no, submitted_at: t.submitted_at, user_id: t.user_id, person: t.person,
      to_mark: (t.questions as DrawnQuestion[]).filter((q) => q.kind === 'short' && t.marks[q.id] === undefined).map((q) => ({ question_id: q.id, prompt: q.prompt, points: q.points, answer: t.answers[q.id] ?? '' })),
    }));
  }

  async grade(user: AuthUser, attemptId: string, marks: Record<string, number>) {
    const t = await this.attempt(attemptId);
    if (t.status !== 'submitted') throw new ConflictException(`This attempt is ${t.status}, not waiting to be marked`);
    if (t.user_id === user.id) throw new ForbiddenException('You cannot mark your own assessment');
    const qs = t.questions as DrawnQuestion[];
    for (const [qid, pts] of Object.entries(marks)) {
      const q = qs.find((x) => x.id === qid);
      if (!q || q.kind !== 'short') throw new BadRequestException(`Question ${qid} is not a short-answer question in this attempt`);
      if (typeof pts !== 'number' || pts < 0 || pts > q.points) throw new BadRequestException(`Marks for a question are between 0 and ${q.points}`);
    }
    const merged = { ...(t.marks as Record<string, number>), ...marks };
    const r = markAttempt(qs, t.answers, merged);
    const done = r.pending.length === 0;
    const passed = done ? pct(r.score, r.max) >= t.pass_mark : null;
    await this.db.query(`UPDATE lnd_attempts SET marks = $2, score = $3, status = $4, passed = $5, graded_by = $6, graded_at = now() WHERE id = $1`, [attemptId, JSON.stringify(r.marks), r.score, done ? 'graded' : 'submitted', passed, user.id]);
    await this.audit.record({ action: 'lnd.attempt_marked', entity: 'lnd_attempt', entityId: attemptId, meta: { marks, complete: done } });
    if (done) await this.notifications.notify([t.user_id], { type: 'lnd.assessment_graded', title: `${t.assessment}: ${passed ? 'passed' : 'not passed'} (${pct(r.score, r.max)}%)`, link: { attempt_id: attemptId } });
    return { status: done ? 'graded' : 'submitted', score: r.score, max_score: r.max, percent: pct(r.score, r.max), passed, still_to_mark: r.pending };
  }

  // ───────── Scheduled work ─────────

  async runJobs(): Promise<{ expired: number; closed: number; reminded: number }> {
    let expired = 0, closed = 0, reminded = 0;
    for (const id of (await this.db.rows<{ id: string }>(`SELECT id FROM lnd_attempts WHERE status = 'in_progress' AND deadline_at < now() - make_interval(secs => $1::int)`, [GRACE_SECONDS])).map((r) => r.id)) {
      await this.finalize(await this.attempt(id), true); expired++;
    }
    closed = (await this.db.query(`UPDATE lnd_assessments SET status = 'closed' WHERE status = 'published' AND closes_at < now() AND NOT EXISTS (SELECT 1 FROM lnd_attempts t WHERE t.assessment_id = lnd_assessments.id AND t.status = 'in_progress')`)).rowCount ?? 0;
    for (const a of await this.db.rows<any>(`SELECT a.id, a.title, a.closes_at, p.audience FROM lnd_assessments a JOIN lnd_programmes p ON p.id = a.programme_id WHERE a.status = 'published' AND a.reminded_at IS NULL AND a.closes_at > now() AND a.closes_at <= now() + interval '24 hours'`)) {
      const people = await this.db.rows<{ id: string; department_id: string | null; roles: string[] }>(
        `SELECT u.id, u.department_id, coalesce(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.status = 'active' AND NOT EXISTS (SELECT 1 FROM lnd_attempts t WHERE t.assessment_id = $1 AND t.user_id = u.id) GROUP BY u.id`, [a.id]);
      await this.notifications.notify(people.filter((x) => inAudience(a.audience, x)).map((x) => x.id), { type: 'lnd.assessment_closing', title: `Closing soon: ${a.title}`, body: 'You have not started it yet.', link: { assessment_id: a.id } });
      await this.db.query(`UPDATE lnd_assessments SET reminded_at = now() WHERE id = $1`, [a.id]); reminded++;
    }
    return { expired, closed, reminded };
  }
}
