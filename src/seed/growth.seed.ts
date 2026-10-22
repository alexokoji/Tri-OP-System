import { Injectable } from '@nestjs/common';
import { cfg } from '../config';
import { DbService } from '../db/db.service';

const SEEDED = 'growth_demo_seeded';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plusDays = (n: number) => iso(new Date(Date.now() + n * 864e5));

/**
 * Demo content for the growth area: appraisal cycles with a spread of stages, books assigned to people, past training records and a
 * past CAVE paper exam. Synthetic, and idempotent (guarded by a flag in the company settings). It runs by itself, once, the first time a
 * screen of this area asks for its data in demo mode, because the main demo seed does not know about this area; `ensure()` may also be
 * called at the end of `seedDemo` instead.
 */
@Injectable()
export class GrowthSeed {
  constructor(private db: DbService) {}

  async ensure(): Promise<boolean> {
    if (!cfg.demoMode) return false;
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    if (!co || (co.settings as any)?.[SEEDED]) return false;
    const users = await this.db.rows<{ id: string; email: string; line_manager_id: string | null; department_id: string | null }>(`SELECT id, lower(email) AS email, line_manager_id, department_id FROM users WHERE email LIKE '%@triconna.demo'`);
    const hr = users.find((u) => u.email === 'hr@triconna.demo');
    if (!hr) return false;                                     // not the demo company
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ [SEEDED]: true })]);
    const by = (e: string) => users.find((u) => u.email === `${e}@triconna.demo`)!;
    const heads = new Map((await this.db.rows<{ id: string; head_user_id: string | null }>(`SELECT id, head_user_id FROM departments`)).map((d) => [d.id, d.head_user_id]));
    const managerOf = (u: { id: string; line_manager_id: string | null; department_id: string | null }) => u.line_manager_id ?? ((u.department_id && heads.get(u.department_id) !== u.id) ? heads.get(u.department_id) ?? null : null);
    const people = ['sales1', 'sales2', 'sales.manager', 'hod.sales', 'cx', 'cxlead', 'finance1', 'property', 'pm', 'staff'].map(by);
    const year = new Date().getUTCFullYear();

    // ── Appraisals: last half-year finished, this half-year in progress ──
    const done = await this.db.one(
      `INSERT INTO appraisal_cycles (company_id, name, description, period_start, period_end, self_due, manager_due, calibration_due, status, created_by, closed_at, closed_by)
       VALUES ($1,$2,'First half-year review.',$3,$4,$5,$6,$7,'closed',$8, now() - interval '60 days', $8) RETURNING id`,
      [this.db.companyId, `H1 ${year}`, `${year}-01-01`, `${year}-06-30`, `${year}-07-10`, `${year}-07-20`, `${year}-07-31`, hr.id]);
    const R1 = [4, 3, 5, 4, 3, 4, 4, 3, 5, 3], FINAL = [4, 3, 5, 4, 4, 4, 4, 3, 5, 3];
    for (const [i, u] of people.entries()) {
      await this.db.query(
        `INSERT INTO appraisals (company_id, cycle_id, user_id, manager_id, status, self_review, self_rating, self_submitted_at, manager_review, manager_rating, manager_by, manager_submitted_at, final_rating, calibration_note, calibrated_by, calibrated_at)
         VALUES ($1,$2,$3,$4,'calibrated',$5,$6,now() - interval '90 days',$7,$8,$4,now() - interval '80 days',$9,$10,$11,now() - interval '70 days')`,
        [this.db.companyId, done.id, u.id, managerOf(u),
          'Met my targets for the half-year, kept clients informed and supported colleagues. I want to improve on documentation and follow-up discipline.', Math.min(5, R1[i] + 1),
          'Reliable and well regarded by colleagues. Targets met; the main development point is planning the week ahead.', R1[i], FINAL[i],
          FINAL[i] !== R1[i] ? 'Raised after calibration with the department heads: the team context supports a higher rating.' : null, hr.id]);
    }
    const open = await this.db.one(
      `INSERT INTO appraisal_cycles (company_id, name, description, period_start, period_end, self_due, manager_due, calibration_due, status, created_by)
       VALUES ($1,$2,'Second half-year review.',$3,$4,$5,$6,$7,'open',$8) RETURNING id`,
      [this.db.companyId, `H2 ${year}`, `${year}-07-01`, `${year}-12-31`, plusDays(14), plusDays(28), plusDays(42), hr.id]);
    const stages = ['self_submitted', 'pending', 'manager_done', 'pending', 'self_submitted', 'pending', 'pending', 'manager_done', 'pending', 'pending'];
    for (const [i, u] of people.entries()) {
      const st = stages[i];
      await this.db.query(
        `INSERT INTO appraisals (company_id, cycle_id, user_id, manager_id, status, self_review, self_rating, self_submitted_at, manager_review, manager_rating, manager_by, manager_submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [this.db.companyId, open.id, u.id, managerOf(u), st,
          st === 'pending' ? null : 'Closed a good number of sales and improved my follow-up routine. Challenges: heavy admin in the last month.', st === 'pending' ? null : 4, st === 'pending' ? null : new Date().toISOString(),
          st === 'manager_done' ? 'Strong half-year with clear ownership of the pipeline. Keep building the habit of weekly planning.' : null, st === 'manager_done' ? 4 : null,
          st === 'manager_done' ? managerOf(u) : null, st === 'manager_done' ? new Date().toISOString() : null]);
    }

    // ── Reading assigned to people ──
    const book = async (email: string, title: string, author: string, target: string, progress: number, status: string, summary: string | null) => {
      const r = await this.db.one(
        `INSERT INTO lnd_reading_assignments (company_id, user_id, book, author, target_date, progress, status, summary, assigned_by, last_checkin_at, completed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [this.db.companyId, by(email).id, title, author, target, progress, status, summary, hr.id, progress ? new Date().toISOString() : null, status === 'completed' ? new Date().toISOString() : null]);
      if (progress) await this.db.query(`INSERT INTO lnd_reading_checkins (company_id, assignment_id, progress, note) VALUES ($1,$2,$3,$4)`, [this.db.companyId, r.id, progress, status === 'completed' ? 'Finished it' : 'Halfway through the second part']);
    };
    await book('sales1', 'Think and Grow Rich', 'Napoleon Hill', plusDays(30), 40, 'reading', null);
    await book('sales2', 'The Psychology of Selling', 'Brian Tracy', plusDays(14), 0, 'assigned', null);
    await book('staff', 'Atomic Habits', 'James Clear', plusDays(-5), 100, 'completed', 'Small habits compound. The book argues for changing identity first, then systems, then goals. I plan to apply the two-minute rule to my daily reports.');

    // ── Past training records and a past CAVE paper exam, as an import would leave them ──
    const batch = await this.db.one(`INSERT INTO lnd_import_batches (company_id, kind, filename, rows_read, imported, summary, created_by) VALUES ($1,'training','cida-training-2025.csv',3,3,'{}',$2) RETURNING id`, [this.db.companyId, hr.id]);
    for (const [e, t, q, d, s, h, p] of [['sales1', 'Customer care basics', `${year - 1}-Q2`, `${year - 1}-05-16`, 82, 6, 'CIDA'], ['staff', 'Fire safety', `${year - 1}-Q2`, `${year - 1}-06-02`, null, 2, 'External trainer'], ['cx', 'Handling difficult clients', `${year - 1}-Q3`, `${year - 1}-08-21`, 91, 4, 'CIDA']] as const) {
      await this.db.query(`INSERT INTO lnd_training_records (company_id, user_id, title, quarter, completed_on, score, hours, provider, source, batch_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'import',$9,$10)`, [this.db.companyId, by(e).id, t, q, d, s, h, p, batch.id, hr.id]);
    }
    const exam = people.slice(0, 6);
    const prog = await this.db.one(
      `INSERT INTO lnd_programmes (company_id, title, theme, quarter, description, audience, pass_mark, status, owner_id, created_by) VALUES ($1,$2,'Imported past results',$3,'Imported from past records.',$4,50,'closed',$5,$5) RETURNING id`,
      [this.db.companyId, `CAVE ${year - 1} Q4`, `${year - 1}-Q4`, JSON.stringify({ type: 'users', ids: exam.map((u) => u.id) }), hr.id]);
    const a = await this.db.one(
      `INSERT INTO lnd_assessments (company_id, programme_id, kind, title, question_count, duration_minutes, pass_mark, max_attempts, weight, status, max_score, held_on, created_by) VALUES ($1,$2,'paper','CAVE exam',0,0,50,1,1,'closed',100,$3,$4) RETURNING id, pass_mark`,
      [this.db.companyId, prog.id, `${year - 1}-12-12`, hr.id]);
    for (const [i, u] of exam.entries()) {
      const score = [72, 58, 85, 46, 63, 91][i];
      await this.db.query(
        `INSERT INTO lnd_attempts (company_id, assessment_id, user_id, attempt_no, started_at, deadline_at, submitted_at, questions, answers, marks, max_score, score, status, passed, graded_by, graded_at, source, entered_by, sat_on)
         VALUES ($1,$2,$3,1,$4::timestamptz,$4::timestamptz,$4::timestamptz,'[]','{}','{}',100,$5,'graded',$6,$7,now(),'paper',$7,$8::date)`,
        [this.db.companyId, a.id, u.id, `${year - 1}-12-12`, score, score >= 50, hr.id, `${year - 1}-12-12`]);
    }
    return true;
  }
}
