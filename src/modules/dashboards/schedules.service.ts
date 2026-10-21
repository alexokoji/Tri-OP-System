import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { JobsService } from '../../platform/jobs/jobs.service';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { PlatformSeedService } from '../../seed/platform.seed';
import { FinanceService } from '../finance/finance.service';
import { nextRunAt, REPORT_KINDS, ReportBuilder } from './reports.builder';

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

export interface ScheduleInput {
  name: string; report_key: string; frequency: 'daily' | 'weekdays' | 'weekly' | 'monthly'; send_time: string;
  weekday?: number | null; day_of_month?: number | null; recipient_user_ids: string[]; recipient_emails: string[]; active?: boolean;
}

/** DSH-05: reports compiled from the company's data and sent by email on a schedule, with a history of each run. */
@Injectable()
export class SchedulesService implements OnModuleInit {
  private log = new Logger('ScheduledReports');
  constructor(private db: DbService, private audit: AuditService, private messaging: MessagingService, private finance: FinanceService, private policy: PolicyService, private moduleRef: ModuleRef, private seed: PlatformSeedService) {}

  /** Makes the existing job runner (POST /admin/jobs/run and the timer) also send the reports that are due. */
  onModuleInit() {
    const jobs = this.moduleRef.get(JobsService, { strict: false });
    const original = jobs.tick.bind(jobs);
    jobs.tick = async () => {
      let sent: unknown;
      try { sent = await this.runDueAll(); } catch (e: any) { this.log.error(e?.stack || String(e)); sent = { error: String(e?.message ?? e) }; }
      const r: any = await original();
      if (r && typeof r === 'object') r.scheduled_reports = sent;
      return r;
    };
  }

  kinds() { return Object.entries(REPORT_KINDS).map(([key, k]) => ({ key, label: k.label, about: k.about })); }

  private async offset() {
    return Number(((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings as any)?.utc_offset_minutes ?? 60);
  }

  private check(dto: ScheduleInput, user?: AuthUser) {
    const kind = REPORT_KINDS[dto.report_key];
    if (!kind) throw new BadRequestException('Unknown report');
    if (user && !this.policy.can(user, kind.needs[0], kind.needs[1])) throw new ForbiddenException(`You cannot schedule this report because you cannot see its figures (${kind.needs[0]}.${kind.needs[1]})`);
    if (!dto.recipient_user_ids.length && !dto.recipient_emails.length) throw new BadRequestException('Choose at least one recipient');
    for (const e of dto.recipient_emails) if (!EMAIL_RE.test(e)) throw new BadRequestException(`${e} is not a valid email address`);
    if (dto.frequency === 'weekly' && dto.weekday == null) throw new BadRequestException('Choose the day of the week');
    if (dto.frequency === 'monthly' && dto.day_of_month == null) throw new BadRequestException('Choose the day of the month');
  }

  async list() {
    await this.seed.ensure();
    const rows = await this.db.rows<any>(
      `SELECT s.*, (SELECT status FROM scheduled_report_runs r WHERE r.schedule_id = s.id ORDER BY r.ran_at DESC LIMIT 1) AS last_status FROM scheduled_reports s ORDER BY s.created_at`);
    const users = await this.db.rows<any>(`SELECT id, full_name, email FROM users`);
    return rows.map((r) => ({ ...r, recipients: [...(r.recipient_user_ids as string[]).map((id) => users.find((u) => u.id === id)).filter(Boolean).map((u) => ({ id: u.id, name: u.full_name, email: u.email })), ...(r.recipient_emails as string[]).map((e) => ({ id: null, name: e, email: e }))] }));
  }

  async create(dto: ScheduleInput, user: AuthUser) {
    this.check(dto, user);
    const next = nextRunAt(dto, new Date(), await this.offset());
    const row = await this.db.one(
      `INSERT INTO scheduled_reports (company_id, name, report_key, frequency, send_time, weekday, day_of_month, recipient_user_ids, recipient_emails, active, next_run_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, dto.name, dto.report_key, dto.frequency, dto.send_time, dto.frequency === 'weekly' ? dto.weekday : null, dto.frequency === 'monthly' ? dto.day_of_month : null,
        JSON.stringify(dto.recipient_user_ids), JSON.stringify(dto.recipient_emails), dto.active ?? true, next.toISOString(), user.id]);
    await this.audit.record({ action: 'scheduled_report.created', entity: 'scheduled_report', entityId: row.id, after: { name: dto.name, report: dto.report_key, frequency: dto.frequency, send_time: dto.send_time, recipients: dto.recipient_user_ids.length + dto.recipient_emails.length } });
    return row;
  }

  async update(id: string, patch: Partial<ScheduleInput>, user: AuthUser) {
    const cur = await this.db.one<any>(`SELECT * FROM scheduled_reports WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Schedule not found');
    const merged: ScheduleInput = {
      name: patch.name ?? cur.name, report_key: patch.report_key ?? cur.report_key, frequency: patch.frequency ?? cur.frequency, send_time: patch.send_time ?? cur.send_time,
      weekday: patch.weekday !== undefined ? patch.weekday : cur.weekday, day_of_month: patch.day_of_month !== undefined ? patch.day_of_month : cur.day_of_month,
      recipient_user_ids: patch.recipient_user_ids ?? cur.recipient_user_ids, recipient_emails: patch.recipient_emails ?? cur.recipient_emails, active: patch.active ?? cur.active,
    };
    this.check(merged, patch.report_key ? user : undefined);
    const next = merged.active ? nextRunAt(merged, new Date(), await this.offset()) : null;
    const row = await this.db.one(
      `UPDATE scheduled_reports SET name=$2, report_key=$3, frequency=$4, send_time=$5, weekday=$6, day_of_month=$7, recipient_user_ids=$8, recipient_emails=$9, active=$10, next_run_at=$11 WHERE id=$1 RETURNING *`,
      [id, merged.name, merged.report_key, merged.frequency, merged.send_time, merged.frequency === 'weekly' ? merged.weekday : null, merged.frequency === 'monthly' ? merged.day_of_month : null,
        JSON.stringify(merged.recipient_user_ids), JSON.stringify(merged.recipient_emails), merged.active, next?.toISOString() ?? null]);
    await this.audit.record({ action: 'scheduled_report.updated', entity: 'scheduled_report', entityId: id, before: { name: cur.name, active: cur.active, send_time: cur.send_time, frequency: cur.frequency }, after: { name: row.name, active: row.active, send_time: row.send_time, frequency: row.frequency } });
    return row;
  }

  async remove(id: string) {
    const cur = await this.db.one<any>(`SELECT name FROM scheduled_reports WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Schedule not found');
    await this.db.query(`DELETE FROM scheduled_reports WHERE id = $1`, [id]);
    await this.audit.record({ action: 'scheduled_report.deleted', entity: 'scheduled_report', entityId: id, before: { name: cur.name } });
    return { id, deleted: true };
  }

  async runs(id: string) {
    return this.db.rows(`SELECT id, ran_at, trigger, status, recipients, subject, summary, error FROM scheduled_report_runs WHERE schedule_id = $1 ORDER BY ran_at DESC LIMIT 50`, [id]);
  }

  async preview(key: string) {
    if (!REPORT_KINDS[key]) throw new BadRequestException('Unknown report');
    return new ReportBuilder(this.db, this.finance).build(key);
  }

  /** Builds the report and queues one email per recipient. Delivery itself is done by the messaging job (a minute or less). */
  async run(id: string, trigger: 'schedule' | 'manual', userId?: string) {
    const s = await this.db.one<any>(`SELECT * FROM scheduled_reports WHERE id = $1`, [id]);
    if (!s) throw new NotFoundException('Schedule not found');
    const report = await new ReportBuilder(this.db, this.finance).build(s.report_key);
    const users = (s.recipient_user_ids as string[]).length ? await this.db.rows<any>(`SELECT id, email FROM users WHERE id = ANY($1::uuid[]) AND status = 'active'`, [s.recipient_user_ids]) : [];
    const targets = new Map<string, string | null>();
    for (const u of users) targets.set(u.email.toLowerCase(), u.id);
    for (const e of s.recipient_emails as string[]) if (!targets.has(e.toLowerCase())) targets.set(e.toLowerCase(), null);
    for (const [to, uid] of targets) await this.messaging.queue({ channel: 'email', to, subject: report.subject, body: report.body, userId: uid, relatedType: 'scheduled_report', relatedId: s.id });
    const status = targets.size ? 'sent' : 'no_recipients';
    await this.db.query(`INSERT INTO scheduled_report_runs (company_id, schedule_id, trigger, status, recipients, subject, summary, run_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [this.db.companyId, id, trigger, status, targets.size, report.subject, report.summary, userId ?? null]);
    await this.audit.record({ action: 'scheduled_report.run', entity: 'scheduled_report', entityId: id, meta: { trigger, recipients: targets.size, subject: report.subject } });
    return { status, recipients: targets.size, subject: report.subject, summary: report.summary };
  }

  /** The job: sends every active schedule whose time has come, in every company. Each schedule is claimed before it runs, so two servers never send twice. */
  async runDueAll() {
    const companies = (await this.db.system<{ id: string }>(`SELECT id FROM companies`)).rows;
    let sent = 0, failed = 0;
    for (const c of companies) {
      await this.db.runInTenant(c.id, undefined, async () => {
        const off = await this.offset();
        const due = await this.db.rows<any>(`SELECT * FROM scheduled_reports WHERE active AND next_run_at <= now() ORDER BY next_run_at FOR UPDATE SKIP LOCKED`);
        for (const s of due) {
          await this.db.query(`UPDATE scheduled_reports SET last_run_at = now(), next_run_at = $2 WHERE id = $1`, [s.id, nextRunAt(s, new Date(), off).toISOString()]);
          const ok = await this.db.attempt(() => this.run(s.id, 'schedule'));
          if (ok.ok) sent++; else { failed++; this.log.warn(`Report ${s.name} failed: ${(ok.error as any)?.message}`); await this.db.query(`INSERT INTO scheduled_report_runs (company_id, schedule_id, trigger, status, error) VALUES ($1,$2,'schedule','failed',$3)`, [c.id, s.id, String((ok.error as any)?.message).slice(0, 500)]); }
        }
      });
    }
    return { sent, failed };
  }

}
