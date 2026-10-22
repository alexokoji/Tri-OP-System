import { BadRequestException, Injectable } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { Section } from './form';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => iso(new Date(new Date(date + 'T00:00:00Z').getTime() + n * 864e5));
/** The Monday of the week containing a date. */
export const mondayOf = (date: string) => { const d = new Date(date + 'T00:00:00Z'); return addDays(date, -((d.getUTCDay() + 6) % 7)); };

export interface DigestSettings { enabled: boolean; send_day: number; send_hour: number; recipient_ids: string[] }
const DEFAULTS: DigestSettings = { enabled: false, send_day: 1, send_hour: 8, recipient_ids: [] };

interface Figure { section: string; key: string; label: string; unit: string; value: number | null; note: string | null; extra: boolean; system: number | null }

const money = (kobo: number) => '₦' + Math.round(kobo / 100).toLocaleString('en-NG');
export const showFigure = (unit: string, v: number | null) => v === null ? '—' : unit === 'kobo' ? money(v) : unit === 'percent' ? `${Math.round(v * 10) / 10}%` : unit === 'hours' ? `${Math.round(v * 10) / 10} h` : unit === 'minutes' ? `${Math.round(v)} min` : String(Math.round(v * 100) / 100);

/**
 * The executive weekly digest (RPT-04). It is compiled from the week's weekly departmental reports: who submitted, who was late,
 * who has not, what each department achieved, the figures they gave (including any rows they added) and the follow-up items still open.
 * A compiled digest is kept; it can be compiled again (to pick up reports handed in since) and emailed to the executives.
 */
@Injectable()
export class DigestService {
  constructor(private db: DbService, private audit: AuditService, private messaging: MessagingService) {}

  // ───────── Settings ─────────

  private async company(): Promise<{ settings: any; offset: number }> {
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const settings = (co?.settings ?? {}) as any;
    return { settings, offset: Number(settings.utc_offset_minutes ?? 60) };
  }

  async getSettings(): Promise<DigestSettings & { recipients: { id: string; name: string; email: string }[] }> {
    const { settings } = await this.company();
    const s: DigestSettings = { ...DEFAULTS, ...(settings.weekly_digest ?? {}) };
    const recipients = await this.recipients(s);
    return { ...s, recipients };
  }

  async setSettings(i: Partial<DigestSettings>, user: AuthUser) {
    const before = (await this.company()).settings.weekly_digest ?? DEFAULTS;
    const next: DigestSettings = { ...DEFAULTS, ...before, ...i };
    if (next.recipient_ids.length) {
      const found = await this.db.rows(`SELECT id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [next.recipient_ids]);
      if (found.length !== new Set(next.recipient_ids).size) throw new BadRequestException('One or more recipients were not found or are inactive');
    }
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ weekly_digest: next })]);
    await this.audit.record({ action: 'digest.settings_changed', entity: 'company', entityId: this.db.companyId, before, after: next, meta: { by: user.id } });
    return this.getSettings();
  }

  /** Named recipients, else the company's executives. */
  private async recipients(s: DigestSettings): Promise<{ id: string; name: string; email: string }[]> {
    if (s.recipient_ids.length) return this.db.rows(`SELECT id, full_name AS name, email FROM users WHERE status = 'active' AND id = ANY($1::uuid[]) ORDER BY full_name`, [s.recipient_ids]);
    return this.db.rows(
      `SELECT DISTINCT u.id, u.full_name AS name, u.email FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'active' AND r.key IN ('group_executive', 'company_executive') ORDER BY u.full_name`);
  }

  // ───────── Compiling ─────────

  /** Reads the week's weekly reports and works out the digest. Nothing is stored here. */
  async compile(weekStart: string) {
    const from = mondayOf(weekStart), to = addDays(from, 6);
    const rows = await this.db.rows<any>(
      `SELECT s.id, s.ref, s.status, s.late, s.due_at, s.submitted_at, s.first_submitted_at, s.content, s.system_figures, s.sections, s.department_id, d.name AS department,
              u.id AS submitter_id, u.full_name AS submitter, rv.full_name AS reviewer, (s.status IN ('due', 'draft') AND s.due_at < now()) AS overdue
         FROM report_submissions s JOIN report_templates t ON t.id = s.template_id JOIN users u ON u.id = s.submitter_id LEFT JOIN departments d ON d.id = s.department_id LEFT JOIN users rv ON rv.id = s.reviewer_id
        WHERE t.cadence = 'weekly' AND s.period_start = $1::date ORDER BY d.name NULLS LAST, u.full_name`, [from]);

    const departments = rows.map((r) => {
      const secs = (r.sections ?? []) as Section[];
      const content = (r.content ?? {}) as Record<string, any>;
      const sys = (r.system_figures ?? {}) as Record<string, Record<string, number | null>>;
      const sent = !!r.first_submitted_at;
      const text: { title: string; text: string }[] = [];
      const followups: { item: string; status: string; comment: string }[] = [];
      const figures: Figure[] = [];
      for (const s of secs) {
        const v = content[s.key];
        if (s.type === 'text' && typeof v === 'string' && v.trim()) text.push({ title: s.title, text: v.trim() });
        else if (s.type === 'number' && typeof v === 'number') text.push({ title: s.title, text: String(v) });
        else if (s.type === 'followups' && Array.isArray(v)) for (const f of v) followups.push({ item: String(f.item ?? ''), status: String(f.status ?? 'in_progress'), comment: String(f.comment ?? '') });
        else if (s.type === 'figures' && sent) {
          const fig = (v ?? {}) as Record<string, any>;
          for (const row of s.rows) {
            const given = fig[row.key]?.value;
            const value = typeof given === 'number' ? given : (sys[s.key]?.[row.key] ?? null);
            figures.push({ section: s.key, key: row.key, label: row.label.replace(' (₦, in kobo)', ''), unit: row.unit ?? 'count', value, note: fig[row.key]?.note ?? null, extra: false, system: sys[s.key]?.[row.key] ?? null });
          }
          for (const [i, e] of ((fig._extra ?? []) as any[]).entries()) if (e && typeof e.label === 'string') figures.push({ section: s.key, key: `extra_${i}`, label: e.label, unit: e.unit ?? 'count', value: typeof e.value === 'number' ? e.value : null, note: e.note ?? null, extra: true, system: null });
        }
      }
      return {
        report_id: r.id, ref: r.ref, department: r.department ?? 'No department', department_id: r.department_id, submitter_id: r.submitter_id, submitter: r.submitter, reviewer: r.reviewer,
        status: r.status, submitted: sent, late: sent && !!r.late, overdue: !!r.overdue, submitted_at: r.first_submitted_at, due_at: r.due_at,
        text: sent ? text : [], followups: sent ? followups : [], figures,
      };
    });

    const sent = departments.filter((d) => d.submitted);
    const summary = {
      expected: departments.length, submitted: sent.length, accepted: departments.filter((d) => d.status === 'accepted').length, awaiting_review: departments.filter((d) => d.status === 'submitted').length,
      returned: departments.filter((d) => d.status === 'returned').length, outstanding: departments.filter((d) => !d.submitted).length, overdue: departments.filter((d) => d.overdue).length,
      late: sent.filter((d) => d.late).length, on_time_pct: sent.length ? Math.round(((sent.length - sent.filter((d) => d.late).length) / sent.length) * 100) : null,
    };

    const key_followups = sent.flatMap((d) => d.followups.filter((f) => f.status !== 'done').map((f) => ({ department: d.department, submitter: d.submitter, ...f })))
      .sort((a, b) => Number(b.status === 'blocked') - Number(a.status === 'blocked')).slice(0, 40);

    // Totals across departments for figures that more than one department reports (counts and money add up; percentages average)
    const by = new Map<string, { label: string; unit: string; values: number[]; departments: number }>();
    for (const d of sent) for (const f of d.figures.filter((x) => !x.extra && x.value !== null)) {
      const k = `${f.key}|${f.unit}`; const e = by.get(k) ?? { label: f.label, unit: f.unit, values: [], departments: 0 };
      e.values.push(f.value as number); e.departments++; by.set(k, e);
    }
    const totals = [...by.values()].filter((e) => e.departments > 0).map((e) => ({
      label: e.label, unit: e.unit, departments: e.departments,
      value: ['percent', 'score'].includes(e.unit) ? Math.round((e.values.reduce((n, v) => n + v, 0) / e.values.length) * 10) / 10 : e.values.reduce((n, v) => n + v, 0),
      basis: ['percent', 'score'].includes(e.unit) ? 'average' : 'total',
    }));

    return {
      week_start: from, week_end: to, summary, departments, key_followups, totals,
      missing: departments.filter((d) => !d.submitted).map((d) => ({ department: d.department, submitter: d.submitter, status: d.status, due_at: d.due_at, overdue: d.overdue })),
    };
  }

  // ───────── Stored digests ─────────

  private async store(weekStart: string, by: string | null) {
    const content = await this.compile(weekStart);
    const row = await this.db.one(
      `INSERT INTO report_digests (company_id, week_start, week_end, content, generated_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, week_start) DO UPDATE SET content = EXCLUDED.content, generated_at = now(), generated_by = EXCLUDED.generated_by, compiled_times = report_digests.compiled_times + 1 RETURNING *`,
      [this.db.companyId, content.week_start, content.week_end, JSON.stringify(content), by]);
    return row;
  }

  private present(r: any) {
    return { id: r.id, week_start: r.week_start, week_end: r.week_end, generated_at: r.generated_at, generated_by: r.generated_by, compiled_times: r.compiled_times, emailed_at: r.emailed_at, emailed_count: r.emailed_count, ...r.content };
  }

  /** The digest for a week: the kept one, or compiled now if the week has none yet. */
  async get(week: string | undefined, user?: AuthUser) {
    const { offset } = await this.company();
    const localToday = iso(new Date(Date.now() + offset * 60000));
    const start = mondayOf(week ?? addDays(localToday, -7));
    let row = await this.db.one(`SELECT * FROM report_digests WHERE week_start = $1`, [start]);
    if (!row) row = await this.store(start, user?.id ?? null);
    // A recent week keeps filling up as reports arrive, so a kept digest older than a quarter of an hour is compiled again
    else if (addDays(start, 6) >= addDays(localToday, -21) && Date.now() - new Date(row.generated_at).getTime() > 15 * 60000) row = await this.store(start, row.generated_by);
    return this.present(row);
  }

  /** The weeks that have a digest, newest first, with the current week offered too. */
  async weeks() {
    return this.db.rows(`SELECT week_start, week_end, generated_at, emailed_at, (content->'summary') AS summary FROM report_digests ORDER BY week_start DESC LIMIT 26`);
  }

  async regenerate(week: string | undefined, user: AuthUser) {
    const { offset } = await this.company();
    const start = mondayOf(week ?? addDays(iso(new Date(Date.now() + offset * 60000)), -7));
    const row = await this.store(start, user.id);
    await this.audit.record({ action: 'digest.regenerated', entity: 'report_digest', entityId: row.id, meta: { week_start: start, by: user.id } });
    return this.present(row);
  }

  // ───────── Email ─────────

  textOf(d: any): string {
    const s = d.summary;
    const L: string[] = [];
    L.push(`Executive weekly digest: week of ${d.week_start} to ${d.week_end}`, '');
    L.push(`Reports expected ${s.expected}; handed in ${s.submitted} (${s.late} late); accepted ${s.accepted}; waiting for review ${s.awaiting_review}; not received ${s.outstanding}${s.overdue ? ` (${s.overdue} overdue)` : ''}.`);
    if (s.on_time_pct !== null) L.push(`On-time rate: ${s.on_time_pct}%.`);
    if (d.totals.length) { L.push('', 'Key figures across departments'); for (const t of d.totals) L.push(`- ${t.label}: ${showFigure(t.unit, t.value)} (${t.basis})`); }
    for (const dep of d.departments.filter((x: any) => x.submitted)) {
      L.push('', `${dep.department} (${dep.submitter})${dep.late ? ', late' : ''}`);
      for (const t of dep.text) L.push(`${t.title}: ${t.text.replace(/\s+/g, ' ').slice(0, 400)}`);
      if (dep.figures.length) L.push('Figures: ' + dep.figures.filter((f: any) => f.value !== null).map((f: any) => `${f.label} ${showFigure(f.unit, f.value)}`).join('; '));
    }
    if (d.key_followups.length) { L.push('', 'Open follow-ups'); for (const f of d.key_followups.slice(0, 15)) L.push(`- ${f.department}: ${f.item} (${f.status.replace('_', ' ')})${f.comment ? ': ' + f.comment : ''}`); }
    if (d.missing.length) { L.push('', 'Not received: ' + d.missing.map((m: any) => `${m.department}${m.overdue ? ' (overdue)' : ''}`).join(', ')); }
    return L.join('\n');
  }

  /** Compiles the week again (so late reports are included) and queues the email to the recipients. */
  async send(week: string | undefined, user: AuthUser | null) {
    const settings = await this.getSettings();
    const to = settings.recipients.filter((r) => r.email);
    if (!to.length) throw new BadRequestException('There is nobody to send the digest to. Choose recipients, or give executives an email address.');
    const row = await this.store(mondayOf(week ?? addDays(iso(new Date(Date.now() + (await this.company()).offset * 60000)), -7)), user?.id ?? null);
    const d = this.present(row);
    const body = this.textOf(d);
    for (const r of to) await this.messaging.queue({ channel: 'email', to: r.email, subject: `Executive weekly digest: week of ${d.week_start}`, body, userId: r.id, relatedType: 'weekly_digest', relatedId: row.id });
    await this.db.query(`UPDATE report_digests SET emailed_at = now(), emailed_count = $2 WHERE id = $1`, [row.id, to.length]);
    await this.audit.record({ action: 'digest.emailed', entity: 'report_digest', entityId: row.id, meta: { week_start: d.week_start, recipients: to.length, by: user?.id ?? 'schedule' } });
    return { week_start: d.week_start, emailed: to.length };
  }

  // ───────── Scheduled work ─────────

  /** Compiles last week's digest once the week is over, and emails it at the time the company chose (if switched on). */
  async runJobs(): Promise<{ compiled: number; emailed: number }> {
    const { offset } = await this.company();
    const local = new Date(Date.now() + offset * 60000);
    const lastWeek = addDays(mondayOf(iso(local)), -7);
    let compiled = 0, emailed = 0;
    let row = await this.db.one(`SELECT * FROM report_digests WHERE week_start = $1`, [lastWeek]);
    if (!row) { row = await this.store(lastWeek, null); compiled++; }
    const s = (await this.company()).settings.weekly_digest as DigestSettings | undefined;
    if (s?.enabled && !row.emailed_at) {
      const sendAt = new Date(addDays(lastWeek, 7 + (Math.min(Math.max(s.send_day ?? 1, 1), 7) - 1)) + 'T00:00:00Z').getTime() + (s.send_hour ?? 8) * 3600e3;
      if (local.getTime() >= sendAt && local.getTime() - sendAt < 14 * 864e5) { try { await this.send(lastWeek, null); emailed++; } catch { /* nobody to send to: try again once recipients are set */ } }
    }
    return { compiled, emailed };
  }
}
