import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { cfg as appCfg } from '../../config';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { Scope } from '../../platform/rbac/catalog';
import { companyConfig, daysBetween, followupHours } from './finance.support';

export const OUTCOMES = ['Promise to pay', 'No answer', 'Paid', 'Dispute', 'Requested restructure'] as const;
/** 0 reminder and follow-up task, 1 line manager alert, 2 head of department alert, 3 default review. */
export const STAGES = ['reminder', 'manager_alert', 'hod_alert', 'default_review'] as const;
export const STAGE_LABEL = ['Reminder', 'Manager alert', 'HOD alert', 'Default review'];
const TARGET_PCT = 95;

export function thresholds(settings: Record<string, any>) {
  const n = (v: any, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return { manager: n(settings.collections_manager_days, 3), hod: n(settings.collections_hod_days, 7), default: n(settings.collections_default_days, 90) };
}
export const levelFor = (days: number, t: { manager: number; hod: number; default: number }) => (days >= t.default ? 3 : days >= t.hod ? 2 : days >= t.manager ? 1 : 0);

/**
 * FIN-06 collections: the overdue installments with their follow-up history, "Remind" (queued to the client through
 * the Tri-Pay outbox and messaging), and the daily sweep that creates follow-up tasks and escalates stale ones:
 * reminders, follow-up task, line manager, head of department, then a default review for an executive (Brief section 7, workflow 1).
 */
@Injectable()
export class CollectionsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private messaging: MessagingService, private outbox: OutboxService, private policy: PolicyService, private moduleRef: ModuleRef) {}

  // ───────── Reading ─────────

  private label(r: { seq: number; total: number; deposit_kobo: number; amount_kobo: number }) {
    if (r.total === 1) return 'Outright payment';
    const dep = r.deposit_kobo > 0 && r.amount_kobo === r.deposit_kobo && r.seq === 1;
    if (dep) return 'Initial deposit';
    const hasDep = r.deposit_kobo > 0;
    return `Instalment ${hasDep ? r.seq - 1 : r.seq} of ${hasDep ? r.total - 1 : r.total}`;
  }

  async overdue(user: AuthUser, asOf = today()) {
    const scope = this.policy.require(user, 'collections', 'view');
    const cfg = await companyConfig(this.db);
    const hours = followupHours(cfg.settings), t = thresholds(cfg.settings);
    const sc = this.policy.scopeSql(user, scope, 's.officer_id', 2);
    const rows = await this.db.rows(
      `SELECT i.id AS installment_id, i.seq, i.due_date, i.amount_kobo, i.paid_kobo, (i.amount_kobo - i.paid_kobo) AS outstanding_kobo, ($1::date - i.due_date) AS days_overdue,
              (SELECT count(*)::int FROM sale_installments x WHERE x.sale_id = s.id) AS total, s.deposit_kobo,
              s.id AS sale_id, s.sale_no, s.officer_id, o.full_name AS officer_name, c.id AS client_id, c.name AS client_name, c.phone AS client_phone
         FROM sale_installments i JOIN sales s ON s.id = i.sale_id JOIN clients c ON c.id = s.client_id LEFT JOIN users o ON o.id = s.officer_id
        WHERE i.paid_kobo < i.amount_kobo AND i.due_date < $1::date AND s.status = 'active' AND ${sc.sql}
        ORDER BY i.due_date`, [asOf, ...sc.params]);
    const ids = rows.map((r: any) => r.installment_id);
    const last = ids.length ? await this.db.rows(
      `SELECT DISTINCT ON (f.installment_id) f.id, f.installment_id, f.kind, f.outcome, f.note, f.promised_date, f.created_at, f.created_by, u.full_name AS by_name
         FROM collection_followups f LEFT JOIN users u ON u.id = f.created_by
        WHERE f.installment_id = ANY($1::uuid[]) AND f.kind IN ('followup', 'reminder') ORDER BY f.installment_id, f.created_at DESC`, [ids]) : [];
    const counts = ids.length ? await this.db.rows(
      `SELECT installment_id, count(*)::int AS n, max(level) FILTER (WHERE kind = 'escalation') AS level, max(created_at) FILTER (WHERE kind = 'reminder') AS last_reminder_at
         FROM collection_followups WHERE installment_id = ANY($1::uuid[]) GROUP BY installment_id`, [ids]) : [];
    const tasks = ids.length ? await this.db.rows(
      `SELECT DISTINCT ON (linked_id) id, linked_id, status, assignee_id, due_at, escalation_level, linked_type FROM tasks
        WHERE linked_type IN ('installment', 'default_review') AND linked_id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY linked_id, (linked_type = 'installment') DESC, created_at DESC`, [ids]) : [];
    const lastOf = new Map(last.map((x: any) => [x.installment_id, x])), countOf = new Map(counts.map((x: any) => [x.installment_id, x])), taskOf = new Map(tasks.map((x: any) => [x.linked_id, x]));
    const cutoff = Date.now() - hours * 3600e3;
    const items = rows.map((r: any) => {
      const lf: any = lastOf.get(r.installment_id), cn: any = countOf.get(r.installment_id), tk: any = taskOf.get(r.installment_id);
      const level = Math.max(levelFor(r.days_overdue, t), cn?.level ?? 0);
      return {
        key: `${r.sale_id}:${r.seq}`, installment_id: r.installment_id, seq: r.seq, label: this.label(r), due_date: r.due_date, amount_kobo: r.amount_kobo, outstanding_kobo: r.outstanding_kobo, days_overdue: r.days_overdue,
        bucket: r.days_overdue <= 30 ? '0_30' : r.days_overdue <= 60 ? '31_60' : r.days_overdue <= 90 ? '61_90' : '90_plus',
        sale_id: r.sale_id, sale_no: r.sale_no, officer_id: r.officer_id, officer_name: r.officer_name, client_id: r.client_id, client_name: r.client_name, client_phone: r.client_phone,
        level, stage: STAGES[level], stage_label: STAGE_LABEL[level],
        last_followup: lf ? { id: lf.id, kind: lf.kind, outcome: lf.outcome, note: lf.note, promised_date: lf.promised_date, at: lf.created_at, by: lf.created_by, by_name: lf.by_name } : null,
        followed_up: !!lf && new Date(lf.created_at).getTime() >= cutoff, followups: cn?.n ?? 0, last_reminder_at: cn?.last_reminder_at ?? null,
        promise_date: lf && lf.outcome === 'Promise to pay' && lf.promised_date && lf.promised_date >= asOf ? lf.promised_date : null,
        task: tk ? { id: tk.id, status: tk.status, assignee_id: tk.assignee_id, due_at: tk.due_at, escalation_level: tk.escalation_level, kind: tk.linked_type } : null,
      };
    });
    const buckets: Record<string, { count: number; total_kobo: number }> = { '0_30': { count: 0, total_kobo: 0 }, '31_60': { count: 0, total_kobo: 0 }, '61_90': { count: 0, total_kobo: 0 }, '90_plus': { count: 0, total_kobo: 0 } };
    for (const i of items) { buckets[i.bucket].count++; buckets[i.bucket].total_kobo += i.outstanding_kobo; }
    const followed = items.filter((i: any) => i.followed_up).length;
    return {
      as_of: asOf, data: items, buckets,
      metrics: { overdue_count: items.length, followed_up_count: followed, followed_up_pct: items.length ? Math.round(followed * 100 / items.length) : 100, window_hours: hours, target_pct: TARGET_PCT, overdue_total_kobo: items.reduce((s: number, i: any) => s + i.outstanding_kobo, 0) },
      thresholds: { manager_days: t.manager, hod_days: t.hod, default_review_days: t.default },
    };
  }

  async history(user: AuthUser, installmentId: string) {
    await this.authorise(user, 'view', installmentId);
    const rows = await this.db.rows(
      `SELECT f.*, u.full_name AS by_name FROM collection_followups f LEFT JOIN users u ON u.id = f.created_by WHERE f.installment_id = $1 ORDER BY f.created_at DESC LIMIT 200`, [installmentId]);
    return { data: rows };
  }

  // ───────── Writing ─────────

  /** Loads the installment and checks the caller may act on its sale (company-wide, or only their own / team / department sales). */
  private async authorise(user: AuthUser, action: 'view' | 'log' | 'remind', installmentId: string) {
    const scope = this.policy.require(user, 'collections', action) as Scope;
    const inst = await this.db.one(
      `SELECT i.*, s.sale_no, s.officer_id, s.client_id, s.status AS sale_status, c.name AS client_name, c.phone AS client_phone, c.email AS client_email
         FROM sale_installments i JOIN sales s ON s.id = i.sale_id JOIN clients c ON c.id = s.client_id WHERE i.id = $1`, [installmentId]);
    if (!inst) throw new NotFoundException('Installment not found');
    let ok = scope === 'company';
    if (scope === 'own') ok = inst.officer_id === user.id;
    else if (scope === 'team') ok = user.teamIds.includes(inst.officer_id);
    else if (scope === 'department') ok = inst.officer_id === user.id || (!!user.departmentId && !!(await this.db.one(`SELECT 1 AS x FROM users WHERE id = $1 AND department_id = $2`, [inst.officer_id, user.departmentId])));
    if (!ok) throw new ForbiddenException('This sale is outside your scope');
    return inst;
  }

  async logFollowup(input: { installment_id: string; outcome: string; note: string; promised_date?: string }, user: AuthUser) {
    const inst = await this.authorise(user, 'log', input.installment_id);
    if (!(OUTCOMES as readonly string[]).includes(input.outcome)) throw new BadRequestException(`Outcome must be one of: ${OUTCOMES.join(', ')}`);
    if (input.outcome === 'Promise to pay') {
      if (!input.promised_date) throw new UnprocessableEntityException('Enter the date the client promised to pay');
      if (input.promised_date < today()) throw new UnprocessableEntityException('The promised date cannot be in the past');
    }
    const row = await this.db.one(
      `INSERT INTO collection_followups (company_id, sale_id, installment_id, kind, outcome, note, promised_date, created_by) VALUES ($1,$2,$3,'followup',$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, inst.sale_id, inst.id, input.outcome, input.note.trim(), input.outcome === 'Promise to pay' ? input.promised_date : null, user.id]);
    await this.audit.record({ action: 'collections.followup_logged', entity: 'sale_installment', entityId: inst.id, after: { sale_no: inst.sale_no, outcome: input.outcome, promised_date: row!.promised_date } });
    if (inst.officer_id && inst.officer_id !== user.id) {
      await this.notifications.notify([inst.officer_id], { type: 'collections.followup', title: `Follow-up logged: ${inst.client_name} (${inst.sale_no})`, body: `${input.outcome}. ${input.note}`.slice(0, 300), link: { sale_id: inst.sale_id } });
    }
    return row;
  }

  /** "Remind": queues the client reminder through Tri-Pay (outbox) and by SMS or email, and logs it as a follow-up. */
  async remind(installmentId: string, user: AuthUser) {
    const inst = await this.authorise(user, 'remind', installmentId);
    if (inst.paid_kobo >= inst.amount_kobo) throw new ConflictException('This installment is already paid');
    const days = daysBetween(inst.due_date, today());
    if (days <= 0) throw new ConflictException('This installment is not overdue yet');
    const recent = await this.db.one(`SELECT created_at FROM collection_followups WHERE installment_id = $1 AND kind = 'reminder' AND created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 1`, [installmentId]);
    if (recent) throw new ConflictException('A reminder was already sent to this client in the last 24 hours');
    if (!inst.client_phone && !inst.client_email) throw new UnprocessableEntityException('This client has no phone number or email on file');
    const outstanding = inst.amount_kobo - inst.paid_kobo;
    const naira = (outstanding / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 });
    const cfg = await companyConfig(this.db);
    const text = `${cfg.name}: an instalment of NGN ${naira} on ${inst.sale_no} was due on ${inst.due_date}. Please pay in Tri-Pay, or contact us if you need help.`;
    const channels: string[] = [];
    if (inst.client_phone) { await this.messaging.queue({ channel: 'sms', to: inst.client_phone, body: text, clientId: inst.client_id, relatedType: 'installment', relatedId: inst.id }); channels.push('SMS'); }
    if (inst.client_email) { await this.messaging.queue({ channel: 'email', to: inst.client_email, subject: `Payment reminder: ${inst.sale_no}`, body: text, clientId: inst.client_id, relatedType: 'installment', relatedId: inst.id }); channels.push('email'); }
    await this.outbox.enqueue('installment.reminder',
      { sale_ref: inst.sale_no, installment_seq: inst.seq, due_date: inst.due_date, outstanding_kobo: outstanding, days_overdue: days, client_name: inst.client_name }, `installment.reminder:${inst.id}:${today()}`);
    const row = await this.db.one(
      `INSERT INTO collection_followups (company_id, sale_id, installment_id, kind, outcome, note, created_by) VALUES ($1,$2,$3,'reminder','Reminder sent',$4,$5) RETURNING *`,
      [this.db.companyId, inst.sale_id, inst.id, `Reminder queued through Tri-Pay${channels.length ? ' and by ' + channels.join(' and ') : ''}`, user.id]);
    await this.audit.record({ action: 'collections.reminder_sent', entity: 'sale_installment', entityId: inst.id, meta: { sale_no: inst.sale_no, channels, days_overdue: days } });
    return { ...row, channels, client_name: inst.client_name };
  }

  // ───────── The sweep ─────────

  private async executiveId(): Promise<string | null> {
    return (await this.db.one(`SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id WHERE r.key = 'company_executive' AND u.status = 'active' ORDER BY u.created_at LIMIT 1`))?.user_id ?? null;
  }

  /**
   * Run by the scheduler and by Finance. For each overdue installment: one follow-up task (not while a follow-up was logged within the
   * window), then escalation by days overdue (manager, head of department, default review). A kept promise to pay holds escalation
   * until the promised date; a broken one is flagged to the officer.
   */
  async sweep(): Promise<{ created: number; escalated: number; default_reviews: number; broken_promises: number }> {
    const cfg = await companyConfig(this.db);
    const hours = followupHours(cfg.settings), t = thresholds(cfg.settings);
    const now = today();
    const rows = await this.db.rows(
      `SELECT i.id, i.seq, i.due_date, (i.amount_kobo - i.paid_kobo) AS outstanding_kobo, ($1::date - i.due_date) AS days_overdue, s.id AS sale_id, s.sale_no, s.officer_id, c.name AS client_name
         FROM sale_installments i JOIN sales s ON s.id = i.sale_id JOIN clients c ON c.id = s.client_id
        WHERE i.paid_kobo < i.amount_kobo AND i.due_date < $1::date AND s.status = 'active' ORDER BY i.due_date`, [now]);
    let created = 0, escalated = 0, defaults = 0, broken = 0;
    const exec = await this.executiveId();
    for (const i of rows) {
      const recent = await this.db.one(`SELECT 1 AS x FROM collection_followups WHERE installment_id = $1 AND kind IN ('followup', 'reminder') AND created_at > now() - ($2 || ' hours')::interval LIMIT 1`, [i.id, String(hours)]);
      let task = await this.db.one(`SELECT id, assignee_id, escalation_level FROM tasks WHERE linked_type = 'installment' AND linked_id = $1 AND deleted_at IS NULL AND status IN ('open', 'in_progress') ORDER BY created_at DESC LIMIT 1`, [i.id]);
      if (!task && !recent) {
        const assignee = i.officer_id ?? exec;
        task = await this.db.one(
          `INSERT INTO tasks (company_id, title, description, assignee_id, due_at, priority, linked_type, linked_id)
           VALUES ($1,$2,$3,$4, now() + interval '48 hours', 'high', 'installment', $5) RETURNING id, assignee_id, escalation_level`,
          [this.db.companyId, `Follow up overdue installment: ${i.client_name} (${i.sale_no})`, `Installment ${i.seq} was due ${i.due_date}; ${i.outstanding_kobo} kobo outstanding.`, assignee, i.id]);
        await this.notifications.notify([assignee], { type: 'collections.overdue', title: `Overdue installment: ${i.client_name}`, link: { sale_id: i.sale_id } });
        created++;
      }
      // Promises: a promise still in date holds escalation; one that has lapsed is flagged once.
      const promise = await this.db.one(`SELECT outcome, promised_date, created_at FROM collection_followups WHERE installment_id = $1 AND kind = 'followup' ORDER BY created_at DESC LIMIT 1`, [i.id]);
      if (promise?.outcome === 'Promise to pay' && promise.promised_date) {
        if (promise.promised_date >= now) continue;
        const flagged = await this.db.one(`SELECT 1 AS x FROM collection_followups WHERE installment_id = $1 AND kind = 'system' AND outcome = 'Promise broken' AND created_at > $2 LIMIT 1`, [i.id, promise.created_at]);
        if (!flagged) {
          await this.db.query(`INSERT INTO collection_followups (company_id, sale_id, installment_id, kind, outcome, note) VALUES ($1,$2,$3,'system','Promise broken',$4)`,
            [this.db.companyId, i.sale_id, i.id, `Promised ${promise.promised_date}; still unpaid`]);
          await this.notifications.notify([i.officer_id ?? exec], { type: 'collections.promise_broken', title: `Promise to pay missed: ${i.client_name} (${i.sale_no})`, critical: true, link: { sale_id: i.sale_id } });
          broken++;
        }
      }
      const level = levelFor(i.days_overdue, t);
      const reached = (await this.db.one(`SELECT coalesce(max(level), 0)::int AS n FROM collection_followups WHERE installment_id = $1 AND kind = 'escalation'`, [i.id]))!.n;
      if (level > reached) {
        const assignee = task?.assignee_id ?? i.officer_id ?? exec;
        const mgr = await this.db.one(`SELECT u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [assignee]);
        const title = `${level === 1 ? 'Manager alert' : level === 2 ? 'HOD alert' : 'Default review'}: ${i.client_name} is ${i.days_overdue} days overdue`;
        if (level === 3) {
          const open = await this.db.one(`SELECT 1 AS x FROM tasks WHERE linked_type = 'default_review' AND linked_id = $1 AND deleted_at IS NULL AND status IN ('open', 'in_progress')`, [i.id]);
          if (!open) {
            await this.db.query(
              `INSERT INTO tasks (company_id, title, description, assignee_id, due_at, priority, linked_type, linked_id) VALUES ($1,$2,$3,$4, now() + interval '5 days', 'urgent', 'default_review', $5)`,
              [this.db.companyId, `Default review: ${i.client_name} (${i.sale_no})`, `More than ${t.default} days overdue. Decide: restructure, final notice or revoke.`, exec, i.id]);
            defaults++;
          }
          await this.notifications.notifyRole('company_executive', { type: 'collections.default_review', title, critical: true, link: { sale_id: i.sale_id } });
          await this.notifications.notifyRole('operations_director', { type: 'collections.default_review', title, critical: true, link: { sale_id: i.sale_id } });
        } else {
          const to = level === 1 ? (mgr?.line_manager_id ?? mgr?.head_user_id) : (mgr?.head_user_id ?? mgr?.line_manager_id);
          await this.notifications.notify([to ?? exec], { type: 'collections.escalated', title, critical: true, link: { sale_id: i.sale_id } });
        }
        await this.db.query(`INSERT INTO collection_followups (company_id, sale_id, installment_id, kind, outcome, note, level) VALUES ($1,$2,$3,'escalation',$4,$5,$6)`,
          [this.db.companyId, i.sale_id, i.id, STAGE_LABEL[level], `${i.days_overdue} days overdue`, level]);
        if (task) await this.db.query(`UPDATE tasks SET escalation_level = $2 WHERE id = $1 AND escalation_level < $2`, [task.id, Math.min(level, 2)]);
        escalated++;
      }
    }
    await this.demoContent();
    return { created, escalated, default_reviews: defaults, broken_promises: broken };
  }

  /**
   * Demo mode only (never under test): fills the finance screens with realistic content the first time the sweep runs after the
   * base demo data exists. The same function can be called from the demo seed directly (src/seed/finance.seed.ts).
   */
  private async demoContent() {
    if (!appCfg.demoMode || process.env.NODE_ENV === 'test') return;
    const marker = await this.db.one(`SELECT settings->>'demo_finance_seeded' AS done FROM companies WHERE id = $1`, [this.db.companyId]);
    if (marker?.done) return;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { seedFinanceDemo } = require('../../seed/finance.seed');
    await seedFinanceDemo((t: any) => this.moduleRef.get(t, { strict: false }));
  }
}
