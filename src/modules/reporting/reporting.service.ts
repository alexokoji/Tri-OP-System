import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { PROVIDERS } from '../performance/providers';
import { finish } from '../performance/scoring';
import { DigestService } from './digest.service';
import { FigureRow, FollowUp, Section, validateContent, validateSections } from './form';
import { Cadence, dueAt, periodContaining, previousPeriod, ReportPeriod } from './periods';

const todayIn = (offsetMin: number) => new Date(Date.now() + offsetMin * 60000).toISOString().slice(0, 10);
const EDITABLE = ['due', 'draft', 'returned'];

export interface TemplateInput {
  key: string; name: string; description?: string; cadence: Cadence; sections: Section[];
  submitters?: { type: 'department_heads' } | { type: 'role'; role_keys: string[] } | { type: 'users'; user_ids: string[] };
  department_ids?: string[] | null; reviewer?: 'line_manager' | 'department_head' | 'company_executive'; due_days_after?: number;
}

/**
 * Departmental reporting (RPT-01..04): templates built as forms, the reports each template makes people owe every period,
 * submit → review → accept/return, deadline tracking with reminders and escalation, and the register that replaces TR-OPS-REG-001.
 * Figures that the system already knows are calculated by the same data sources the scorecards use.
 */
@Injectable()
export class ReportingService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private policy: PolicyService, private digest: DigestService) {}

  private async settings(): Promise<any> { return (await this.db.one(`SELECT settings, fy_start_month FROM companies WHERE id = $1`, [this.db.companyId])) ?? { settings: {}, fy_start_month: 7 }; }
  private async offset(): Promise<number> { return Number(((await this.settings()).settings as any)?.utc_offset_minutes ?? 60); }

  // ───────── Templates (RPT-01) ─────────

  async listTemplates(includeInactive = false) {
    return this.db.rows(`SELECT id, key, name, description, cadence, sections, submitters, department_ids, reviewer, due_days_after, active, version, created_at FROM report_templates WHERE ($1::boolean OR active) ORDER BY cadence, name`, [includeInactive]);
  }

  async getTemplate(id: string) {
    const t = await this.db.one(`SELECT * FROM report_templates WHERE id = $1`, [id]);
    if (!t) throw new NotFoundException('Report template not found');
    return t;
  }

  private checkTemplate(i: Partial<TemplateInput>) {
    if (i.sections) {
      const issues = validateSections(i.sections);
      if (issues.length) throw new UnprocessableEntityException({ message: 'The report form has problems', issues });
      for (const s of i.sections) if (s.type === 'figures') for (const r of s.rows) if (r.source && !PROVIDERS[r.source]) throw new BadRequestException(`Unknown data source ${r.source} for figure ${r.key}. See GET /performance/providers.`);
    }
    if (i.cadence === 'adhoc' && i.submitters) throw new BadRequestException('An ad-hoc report is requested from named people, not on a schedule');
  }

  async createTemplate(i: TemplateInput, user: AuthUser) {
    this.checkTemplate(i);
    if (await this.db.one(`SELECT 1 FROM report_templates WHERE key = $1`, [i.key])) throw new ConflictException(`A template with key ${i.key} already exists`);
    const t = await this.db.one(
      `INSERT INTO report_templates (company_id, key, name, description, cadence, sections, submitters, department_ids, reviewer, due_days_after, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, i.key, i.name, i.description ?? null, i.cadence, JSON.stringify(i.sections), JSON.stringify(i.submitters ?? { type: 'department_heads' }),
        i.department_ids ? JSON.stringify(i.department_ids) : null, i.reviewer ?? 'line_manager', i.due_days_after ?? 2, user.id]);
    await this.audit.record({ action: 'report_template.created', entity: 'report_template', entityId: t.id, after: { key: t.key, cadence: t.cadence } });
    return t;
  }

  /** Changing the form raises the version. Reports already raised keep the form they were raised with. */
  async updateTemplate(id: string, patch: Partial<TemplateInput> & { active?: boolean }, user: AuthUser) {
    const before = await this.getTemplate(id);
    if (patch.cadence && patch.cadence !== before.cadence) throw new BadRequestException('A template\'s cadence cannot be changed; create a new template instead');
    this.checkTemplate(patch);
    const formChanged = patch.sections !== undefined && JSON.stringify(patch.sections) !== JSON.stringify(before.sections);
    const row = await this.db.one(
      `UPDATE report_templates SET name = coalesce($2, name), description = coalesce($3, description), sections = coalesce($4::jsonb, sections), submitters = coalesce($5::jsonb, submitters),
              department_ids = CASE WHEN $6::boolean THEN $7::jsonb ELSE department_ids END, reviewer = coalesce($8, reviewer), due_days_after = coalesce($9, due_days_after), active = coalesce($10, active),
              version = version + $11 WHERE id = $1 RETURNING *`,
      [id, patch.name ?? null, patch.description ?? null, patch.sections ? JSON.stringify(patch.sections) : null, patch.submitters ? JSON.stringify(patch.submitters) : null,
        patch.department_ids !== undefined, patch.department_ids ? JSON.stringify(patch.department_ids) : null, patch.reviewer ?? null, patch.due_days_after ?? null, patch.active ?? null, formChanged ? 1 : 0]);
    await this.audit.record({ action: 'report_template.updated', entity: 'report_template', entityId: id, before: { version: before.version, active: before.active }, after: { version: row.version, active: row.active } });
    return row;
  }

  // ───────── Obligations: who owes which report for which period ─────────

  private async submittersOf(t: any): Promise<{ id: string; department_id: string | null }[]> {
    const depts: string[] | null = t.department_ids ?? null;
    const s = t.submitters ?? { type: 'department_heads' };
    if (s.type === 'department_heads') {
      return this.db.rows(`SELECT d.head_user_id AS id, d.id AS department_id FROM departments d JOIN users u ON u.id = d.head_user_id AND u.status = 'active'
        WHERE d.head_user_id IS NOT NULL AND ($1::uuid[] IS NULL OR d.id = ANY($1::uuid[])) ORDER BY d.name`, [depts]);
    }
    if (s.type === 'role') {
      return this.db.rows(`SELECT DISTINCT u.id, u.department_id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'active' AND r.key = ANY($1::text[]) AND ($2::uuid[] IS NULL OR u.department_id = ANY($2::uuid[]))`, [s.role_keys ?? [], depts]);
    }
    return this.db.rows(`SELECT id, department_id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [s.user_ids ?? []]);
  }

  private async raise(t: any, userId: string, departmentId: string | null, p: { key: string; from: string | null; to: string | null; label: string }, due: Date): Promise<boolean> {
    if (await this.db.one(`SELECT 1 FROM report_submissions WHERE template_id = $1 AND submitter_id = $2 AND period_key = $3`, [t.id, userId, p.key])) return false;
    const ref = await this.numbering.next('report', 'RPT', { pad: 5 });
    await this.db.query(
      `INSERT INTO report_submissions (company_id, ref, template_id, template_version, sections, title, submitter_id, department_id, period_key, period_start, period_end, due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [this.db.companyId, ref, t.id, t.version, JSON.stringify(t.sections), `${t.name}: ${p.label}`, userId, departmentId, p.key, p.from, p.to, due.toISOString()]);
    return true;
  }

  /**
   * Raises the reports people now owe. Called daily by the scheduler for the current and the just-ended period; `asOf` raises the period
   * containing that date instead (to backfill history or run a scenario), without checking whether the person or template existed then.
   */
  async ensureObligations(asOf?: string): Promise<{ raised: number }> {
    const { fy_start_month: fy } = await this.settings();
    const off = await this.offset(), today = asOf ?? todayIn(off);
    let raised = 0;
    for (const t of await this.db.rows(`SELECT * FROM report_templates WHERE active AND cadence <> 'adhoc'`)) {
      const cur = periodContaining(t.cadence, today, fy);
      const periods: { p: ReportPeriod; checkExisted: boolean }[] = [{ p: cur, checkExisted: false }];
      if (!asOf) periods.push({ p: previousPeriod(t.cadence, cur, fy), checkExisted: true });
      for (const { p, checkExisted } of periods) {
        for (const s of await this.submittersOf(t)) {
          if (checkExisted) {
            const e = await this.db.one(`SELECT (u.created_at::date <= $2::date AND $3::date <= $2::date) AS ok FROM users u WHERE u.id = $1`, [s.id, p.to, t.created_at.toISOString().slice(0, 10)]);
            if (!e?.ok) continue;
          }
          if (await this.raise(t, s.id, s.department_id, p, dueAt(p.to, t.due_days_after, off))) raised++;
        }
      }
    }
    return { raised };
  }

  /** An ad-hoc report, requested from named people with a deadline (for example a one-off status update). */
  async requestAdhoc(templateId: string, i: { user_ids: string[]; due_at: string; title?: string }, user: AuthUser) {
    const t = await this.getTemplate(templateId);
    if (t.cadence !== 'adhoc') throw new BadRequestException('Only ad-hoc templates are requested by hand; the others are raised on their schedule');
    if (new Date(i.due_at) <= new Date()) throw new BadRequestException('The deadline must be in the future');
    const people = await this.db.rows<{ id: string; department_id: string | null }>(`SELECT id, department_id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [i.user_ids]);
    if (people.length !== new Set(i.user_ids).size) throw new BadRequestException('One or more people were not found or are inactive');
    const n = (await this.db.one<{ n: number }>(`SELECT count(*)::int + 1 AS n FROM report_submissions WHERE template_id = $1`, [t.id]))!.n;
    const out: unknown[] = [];
    for (const [k, p] of people.entries()) {
      const key = `adhoc-${n + k}`;
      await this.raise(t, p.id, p.department_id, { key, from: null, to: null, label: i.title ?? `requested ${new Date().toISOString().slice(0, 10)}` }, new Date(i.due_at));
      out.push(p.id);
    }
    await this.notifications.notify(out as string[], { type: 'report.requested', title: `${t.name} requested by ${user.fullName}`, body: `Due ${new Date(i.due_at).toISOString().slice(0, 16).replace('T', ' ')} UTC.`, link: { template_id: t.id } });
    await this.audit.record({ action: 'report.requested', entity: 'report_template', entityId: t.id, meta: { people: out.length, due_at: i.due_at } });
    return { requested: out.length };
  }

  // ───────── Who can see or review what ─────────

  private async inScope(user: AuthUser, action: 'view' | 'review', targetUserId: string): Promise<boolean> {
    if (!this.policy.can(user, 'reports', action)) return false;
    const sc = this.policy.scopeSql(user, this.policy.require(user, 'reports', action), 'u.id', 1);
    return !!(await this.db.one(`SELECT 1 FROM users u WHERE u.id = $${sc.params.length + 1} AND ${sc.sql}`, [...sc.params, targetUserId]));
  }

  private async load(id: string) {
    const s = await this.db.one(`SELECT * FROM report_submissions WHERE id = $1`, [id]);
    if (!s) throw new NotFoundException('Report not found');
    return s;
  }

  private async canSee(user: AuthUser, s: any) {
    return s.submitter_id === user.id || s.reviewer_id === user.id || (await this.inScope(user, 'view', s.submitter_id));
  }

  /** Line manager, else department head, else a company executive (never the author), per the template's rule. */
  async resolveReviewer(s: { submitter_id: string }, rule: string): Promise<string | null> {
    const u = await this.db.one(`SELECT u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [s.submitter_id]);
    const exec = async (key: string) => (await this.db.one<{ id: string }>(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key = $1 AND u.id <> $2 AND u.status = 'active' ORDER BY u.full_name LIMIT 1`, [key, s.submitter_id]))?.id ?? null;
    const order = rule === 'company_executive' ? ['exec'] : rule === 'department_head' ? ['head', 'manager', 'exec'] : ['manager', 'head', 'exec'];
    for (const o of order) {
      const id = o === 'manager' ? u?.line_manager_id : o === 'head' ? u?.head_user_id : (await exec('company_executive')) ?? (await exec('group_executive'));
      if (id && id !== s.submitter_id) return id;
    }
    return null;
  }

  // ───────── Reading ─────────

  private readonly listSql = `SELECT s.id, s.ref, s.title, s.period_key, s.period_start, s.period_end, s.status, s.due_at, s.submitted_at, s.first_submitted_at, s.late, s.revisions, s.accepted_at,
        t.key AS template_key, t.name AS template, t.cadence, u.id AS submitter_id, u.full_name AS submitter, d.name AS department, s.department_id, rv.full_name AS reviewer, s.reviewer_id,
        (s.status IN ('due', 'draft') AND s.due_at < now()) AS overdue
      FROM report_submissions s JOIN report_templates t ON t.id = s.template_id JOIN users u ON u.id = s.submitter_id LEFT JOIN departments d ON d.id = s.department_id LEFT JOIN users rv ON rv.id = s.reviewer_id`;

  /** Reports the person owes or has handed in, most pressing first. */
  async mine(user: AuthUser, status?: string) {
    return this.db.rows(`${this.listSql} WHERE s.submitter_id = $1 AND ($2::text IS NULL OR s.status = $2) ORDER BY (s.status IN ('due', 'draft', 'returned')) DESC, s.due_at DESC LIMIT 200`, [user.id, status ?? null]);
  }

  /** Reports waiting for this person's decision. */
  async toReview(user: AuthUser) {
    const rows = await this.db.rows(`${this.listSql} WHERE s.status = 'submitted' AND s.submitter_id <> $1 ORDER BY s.submitted_at`, [user.id]);
    const out: any[] = [];
    for (const r of rows as any[]) if (r.reviewer_id === user.id || (this.policy.can(user, 'reports', 'review') && (await this.inScope(user, 'review', r.submitter_id)))) out.push(r);
    return out;
  }

  /** The register (RPT-04): every report owed, with its status, lateness and reviewer, inside the caller's data scope. */
  async register(user: AuthUser, q: { period?: string; template_key?: string; department_id?: string; status?: string; overdue?: string; submitter_id?: string; limit?: string }) {
    const scope = this.policy.require(user, 'reports', 'view');
    const sc = this.policy.scopeSql(user, scope, 's.submitter_id', 1);
    const p: any[] = [...sc.params, user.id]; const where = [`(${sc.sql} OR s.reviewer_id = $${p.length})`];
    const add = (cond: string, v: unknown) => { p.push(v); where.push(cond.replace('?', `$${p.length}`)); };
    if (q.period) add('s.period_key = ?', q.period);
    if (q.template_key) add('t.key = ?', q.template_key);
    if (q.department_id) add('s.department_id = ?::uuid', q.department_id);
    if (q.submitter_id) add('s.submitter_id = ?::uuid', q.submitter_id);
    if (q.status) add('s.status = ?', q.status);
    if (q.overdue === 'true') where.push(`(s.status IN ('due', 'draft') AND s.due_at < now())`);
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 200, 1), 500);
    const rows = await this.db.rows<any>(`${this.listSql} WHERE ${where.join(' AND ')} ORDER BY s.due_at DESC, d.name, u.full_name LIMIT ${limit}`, p);
    const handedIn = rows.filter((r) => r.first_submitted_at);
    const byDept: Record<string, { reports: number; handed_in: number; late: number; overdue: number; accepted: number }> = {};
    for (const r of rows) {
      const d = (byDept[r.department ?? 'No department'] ??= { reports: 0, handed_in: 0, late: 0, overdue: 0, accepted: 0 });
      d.reports++; if (r.first_submitted_at) { d.handed_in++; if (r.late) d.late++; } if (r.overdue) d.overdue++; if (r.status === 'accepted') d.accepted++;
    }
    return {
      summary: {
        total: rows.length, accepted: rows.filter((r) => r.status === 'accepted').length, awaiting_review: rows.filter((r) => r.status === 'submitted').length,
        returned: rows.filter((r) => r.status === 'returned').length, outstanding: rows.filter((r) => ['due', 'draft'].includes(r.status)).length, overdue: rows.filter((r) => r.overdue).length,
        late: handedIn.filter((r) => r.late).length, on_time_pct: handedIn.length ? Math.round((handedIn.filter((r) => !r.late).length / handedIn.length) * 100) : null,
      },
      by_department: Object.entries(byDept).map(([department, d]) => ({ department, ...d, on_time_pct: d.handed_in ? Math.round(((d.handed_in - d.late) / d.handed_in) * 100) : null })).sort((a, b) => a.department.localeCompare(b.department)),
      data: rows,
    };
  }

  async get(user: AuthUser, id: string) {
    const s = await this.load(id);
    if (!(await this.canSee(user, s))) throw new NotFoundException('Report not found');
    const [submitter, reviews, template] = await Promise.all([
      this.db.one(`SELECT u.id, u.full_name, d.name AS department FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [s.submitter_id]),
      this.db.rows(`SELECT r.revision, r.decision, r.comment, r.at, u.full_name AS reviewer FROM report_reviews r JOIN users u ON u.id = r.reviewer_id WHERE r.submission_id = $1 ORDER BY r.id`, [id]),
      this.db.one(`SELECT key, name, cadence FROM report_templates WHERE id = $1`, [s.template_id]),
    ]);
    const editable = EDITABLE.includes(s.status) && s.submitter_id === user.id;
    const system = editable ? await this.systemFigures(s) : s.system_figures;
    return {
      ...s, template, submitter, reviews, editable,
      can_review: s.status === 'submitted' && s.submitter_id !== user.id && (s.reviewer_id === user.id || (await this.inScope(user, 'review', s.submitter_id))),
      system_figures: system, ...(editable ? { suggested_followups: await this.suggestedFollowups(s) } : {}),
    };
  }

  /** Open items from the person's previous report of the same kind, so each report starts from where the last one ended. */
  private async suggestedFollowups(s: any): Promise<{ section: string; items: FollowUp[] }[]> {
    const keys = (s.sections as Section[]).filter((x) => x.type === 'followups').map((x) => x.key);
    if (!keys.length) return [];
    const prev = await this.db.one(
      `SELECT content FROM report_submissions WHERE template_id = $1 AND submitter_id = $2 AND id <> $3 AND status IN ('submitted', 'accepted') AND (period_end IS NULL OR period_end < $4::date) ORDER BY coalesce(period_end, created_at::date) DESC, created_at DESC LIMIT 1`,
      [s.template_id, s.submitter_id, s.id, s.period_start ?? new Date().toISOString().slice(0, 10)]);
    return keys.map((k) => ({
      section: k,
      items: (((prev?.content as any)?.[k] ?? []) as FollowUp[]).filter((f) => f.status !== 'done').map((f) => ({ item: f.item, status: f.status === 'blocked' ? 'blocked' : 'in_progress', comment: '' }) as FollowUp),
    }));
  }

  /** What the system itself calculates for each figure that has a data source, for the report's period. */
  async systemFigures(s: any): Promise<Record<string, Record<string, number | null>>> {
    const out: Record<string, Record<string, number | null>> = {};
    if (!s.period_start || !s.period_end) return out;
    const dept = s.department_id ? (await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE department_id = $1 AND status = 'active'`, [s.department_id])).map((u) => u.id) : [];
    const cache = new Map<string, Map<string, { num: number; den: number | null }>>();
    for (const sec of s.sections as Section[]) {
      if (sec.type !== 'figures') continue;
      for (const r of sec.rows as FigureRow[]) {
        const pv = r.source ? PROVIDERS[r.source] : undefined;
        if (!pv) continue;
        const people = (r.basis ?? 'department') === 'department' && dept.length ? dept : [s.submitter_id];
        const ck = `${r.source}|${people.length}|${people[0]}`;
        if (!cache.has(ck)) cache.set(ck, await pv.run(this.db, people, s.period_start.toISOString?.().slice(0, 10) ?? String(s.period_start).slice(0, 10), s.period_end.toISOString?.().slice(0, 10) ?? String(s.period_end).slice(0, 10)));
        const comps = [...cache.get(ck)!.values()];
        const num = comps.reduce((n, c) => n + c.num, 0), den = comps.some((c) => c.den !== null) ? comps.reduce((n, c) => n + (c.den ?? 0), 0) : null;
        (out[sec.key] ??= {})[r.key] = comps.length || pv.mode === 'sum' ? finish(pv.mode, num, den) : null;
      }
    }
    return out;
  }

  // ───────── Writing, submitting and reviewing (RPT-02, RPT-03) ─────────

  private async mineEditable(user: AuthUser, id: string) {
    const s = await this.load(id);
    if (s.submitter_id !== user.id) throw new NotFoundException('Report not found');
    if (!EDITABLE.includes(s.status)) throw new ConflictException(`This report is ${s.status} and can no longer be edited`);
    return s;
  }

  private fail(issues: { section: string; message: string }[]): never {
    throw new UnprocessableEntityException({ message: 'The report needs attention', issues });
  }

  /** Saves work in progress. Answers replace the sections they name; sections not mentioned are left as they were. */
  async save(user: AuthUser, id: string, content: Record<string, unknown>) {
    const s = await this.mineEditable(user, id);
    const issues = validateContent(s.sections, content, false);
    if (issues.length) this.fail(issues);
    const merged = { ...(s.content as object), ...content };
    const row = await this.db.one(`UPDATE report_submissions SET content = $2, status = CASE WHEN status = 'due' THEN 'draft' ELSE status END WHERE id = $1 RETURNING id, ref, status, content`, [id, JSON.stringify(merged)]);
    return row;
  }

  async submit(user: AuthUser, id: string, content?: Record<string, unknown>) {
    const s = await this.mineEditable(user, id);
    const merged = { ...(s.content as Record<string, any>), ...(content ?? {}) };
    const system = await this.systemFigures(s);
    // A figure left blank takes the system's number; a typed figure that disagrees with the system must be explained.
    const issues: { section: string; message: string }[] = [];
    for (const sec of s.sections as Section[]) {
      if (sec.type !== 'figures') continue;
      const figs = { ...(merged[sec.key] ?? {}) };
      for (const r of sec.rows) {
        const sys = system[sec.key]?.[r.key];
        if (sys === undefined || sys === null) continue;
        const typed = figs[r.key];
        if (typed?.value === undefined || typed.value === null) figs[r.key] = { ...(typed ?? {}), value: sys };
        else if (Math.abs(typed.value - sys) > 0.009 && !String(typed.note ?? '').trim()) issues.push({ section: sec.key, message: `${r.label}: you entered ${typed.value} but the system shows ${sys}. Explain the difference in the note.` });
      }
      merged[sec.key] = figs;
    }
    issues.push(...validateContent(s.sections, merged, true));
    if (issues.length) this.fail(issues);
    const reviewerRule = (await this.db.one(`SELECT reviewer FROM report_templates WHERE id = $1`, [s.template_id]))?.reviewer ?? 'line_manager';
    const reviewer = await this.resolveReviewer(s, reviewerRule);
    const first = !s.first_submitted_at;
    const row = await this.db.one(
      `UPDATE report_submissions SET content = $2, system_figures = $3, status = 'submitted', submitted_at = now(), first_submitted_at = coalesce(first_submitted_at, now()),
              late = CASE WHEN first_submitted_at IS NULL THEN now() > due_at ELSE late END, revisions = revisions + 1, reviewer_id = $4 WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(merged), JSON.stringify(system), reviewer]);
    const resubmitted = !first;
    await this.audit.record({ action: resubmitted ? 'report.resubmitted' : 'report.submitted', entity: 'report', entityId: id, meta: { ref: s.ref, late: row.late, revision: row.revisions } });
    await this.notifications.notify([reviewer], { type: 'report.submitted', title: `${user.fullName} ${resubmitted ? 'resubmitted' : 'submitted'}: ${s.title}`, body: row.late ? 'Submitted after the deadline.' : undefined, link: { submission_id: id } });
    return row;
  }

  async review(user: AuthUser, id: string, decision: 'accept' | 'return', comment?: string) {
    const s = await this.load(id);
    if (!(await this.canSee(user, s))) throw new NotFoundException('Report not found');
    if (s.submitter_id === user.id) throw new ForbiddenException('You cannot review your own report');
    if (s.status !== 'submitted') throw new ConflictException(`This report is ${s.status}, not waiting for review`);
    if (s.reviewer_id !== user.id && !(await this.inScope(user, 'review', s.submitter_id))) throw new ForbiddenException('This report is not yours to review');
    if (decision === 'return' && (comment ?? '').trim().length < 3) throw new BadRequestException('Say what needs to change when returning a report');
    await this.db.query(`INSERT INTO report_reviews (company_id, submission_id, revision, reviewer_id, decision, comment) VALUES ($1,$2,$3,$4,$5,$6)`, [this.db.companyId, id, s.revisions, user.id, decision, comment ?? null]);
    const row = await this.db.one(
      `UPDATE report_submissions SET status = $2, accepted_at = CASE WHEN $2 = 'accepted' THEN now() ELSE NULL END, reviewer_id = $3 WHERE id = $1 RETURNING *`,
      [id, decision === 'accept' ? 'accepted' : 'returned', user.id]);
    await this.audit.record({ action: `report.${decision === 'accept' ? 'accepted' : 'returned'}`, entity: 'report', entityId: id, meta: { ref: s.ref, revision: s.revisions } });
    await this.notifications.notify([s.submitter_id], { type: decision === 'accept' ? 'report.accepted' : 'report.returned', title: `${s.title} was ${decision === 'accept' ? 'accepted' : 'returned to you'}`, body: comment, link: { submission_id: id }, critical: decision === 'return' });
    return row;
  }

  // ───────── Deadlines: reminders, overdue notices and escalation (RPT-03) ─────────

  async runJobs(): Promise<{ raised: number; reminded: number; overdue: number; escalated: number; digest: { compiled: number; emailed: number } }> {
    const { raised } = await this.ensureObligations();
    const set = (await this.settings()).settings as any;
    const remindHours = Number(set.report_reminder_hours ?? 24), escalateHours = Number(set.report_escalate_hours ?? 48);
    let reminded = 0, overdue = 0, escalated = 0;
    for (const s of await this.db.rows<any>(`SELECT id, title, submitter_id, due_at FROM report_submissions WHERE status IN ('due', 'draft', 'returned') AND reminded_at IS NULL AND due_at > now() AND due_at <= now() + make_interval(hours => $1::int)`, [remindHours])) {
      await this.notifications.notify([s.submitter_id], { type: 'report.reminder', title: `Due soon: ${s.title}`, body: `Due ${new Date(s.due_at).toISOString().slice(0, 16).replace('T', ' ')} UTC.`, link: { submission_id: s.id } });
      await this.db.query(`UPDATE report_submissions SET reminded_at = now() WHERE id = $1`, [s.id]); reminded++;
    }
    for (const s of await this.db.rows<any>(`SELECT s.*, t.reviewer AS rule FROM report_submissions s JOIN report_templates t ON t.id = s.template_id WHERE s.status IN ('due', 'draft') AND s.due_at < now() AND s.overdue_notified_at IS NULL`)) {
      const boss = await this.resolveReviewer(s, s.rule);
      await this.notifications.notify([s.submitter_id, boss], { type: 'report.overdue', title: `Overdue: ${s.title}`, body: 'The deadline has passed and the report has not been submitted.', link: { submission_id: s.id }, critical: true });
      await this.db.query(`UPDATE report_submissions SET overdue_notified_at = now() WHERE id = $1`, [s.id]); overdue++;
    }
    for (const s of await this.db.rows<any>(`SELECT s.*, d.head_user_id FROM report_submissions s LEFT JOIN departments d ON d.id = s.department_id WHERE s.status IN ('due', 'draft') AND s.escalated_at IS NULL AND s.due_at < now() - make_interval(hours => $1::int)`, [escalateHours])) {
      const execs = (await this.db.rows<{ id: string }>(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key = 'company_executive' AND u.status = 'active'`)).map((u) => u.id);
      const to = (s.head_user_id && s.head_user_id !== s.submitter_id ? [s.head_user_id] : []).concat(s.head_user_id && s.head_user_id !== s.submitter_id ? [] : execs);
      await this.notifications.notify(to, { type: 'report.escalated', title: `Still not submitted: ${s.title}`, body: `More than ${escalateHours} hours past the deadline.`, link: { submission_id: s.id }, critical: true });
      await this.db.query(`UPDATE report_submissions SET escalated_at = now() WHERE id = $1`, [s.id]); escalated++;
    }
    return { raised, reminded, overdue, escalated, digest: await this.digest.runJobs() };
  }
}
