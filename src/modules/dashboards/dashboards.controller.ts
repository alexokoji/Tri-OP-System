import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { PerformanceService } from '../performance/performance.service';
import { FinanceService } from '../finance/finance.service';
import '../../ext/platform.register';   // registers the platform area's controllers and providers

/**
 * Dashboards are built from server-side widgets that apply the caller's data scope, so no widget can show
 * data the user couldn't open elsewhere. Every figure carries a `drill` descriptor for click-through (DSH-01).
 */
@ApiTags('Dashboards') @ApiBearerAuth() @Controller('dashboards')
export class DashboardsController {
  constructor(private db: DbService, private policy: PolicyService, private finance: FinanceService, private approvals: ApprovalsService, private performance: PerformanceService) {}

  @Get('executive') @Can('dashboards', 'executive')
  async executive(@CurrentUser() u: AuthUser) {
    const one = async (sql: string, p: any[] = []) => (await this.db.one(sql, p)) as any;
    const [salesMonth, collMonth, collToday, plots, leads, tasks, expiring, aging, inbox, realtors, tickets] = await Promise.all([
      one(`SELECT count(*)::int AS n, coalesce(sum(price_kobo),0)::bigint AS value_kobo FROM sales WHERE created_at >= date_trunc('month', now()) AND status <> 'cancelled'`),
      one(`SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS total_kobo FROM client_payments WHERE status = 'confirmed' AND confirmed_at >= date_trunc('month', now())`),
      one(`SELECT coalesce(sum(amount_kobo),0)::bigint AS total_kobo FROM client_payments WHERE status = 'confirmed' AND confirmed_at::date = current_date`),
      this.db.rows(`SELECT status, count(*)::int AS n FROM plots GROUP BY status`),
      this.db.rows(`SELECT stage_key, count(*)::int AS n FROM leads WHERE deleted_at IS NULL GROUP BY stage_key`),
      one(`SELECT count(*) FILTER (WHERE status IN ('open','in_progress'))::int AS open, count(*) FILTER (WHERE due_at < now() AND status IN ('open','in_progress'))::int AS overdue FROM tasks WHERE deleted_at IS NULL`),
      one(`SELECT count(*)::int AS n FROM reservations WHERE status = 'active' AND expires_at < now() + interval '48 hours'`),
      this.finance.aging(),
      this.approvals.inbox(u),
      this.db.rows(`SELECT stage, count(*)::int AS n FROM realtors GROUP BY stage`),
      this.db.one(`SELECT count(*) FILTER (WHERE status IN ('open','in_progress','waiting_client'))::int AS open, count(*) FILTER (WHERE status IN ('open','in_progress') AND (breached_first_response OR breached_resolution))::int AS breached FROM tickets`),
    ]);
    const pending = await one(`SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS total_kobo FROM client_payments WHERE status = 'pending'`);
    return {
      generated_at: new Date().toISOString(),
      sales_this_month: { ...salesMonth, drill: { path: '/sales', query: { created: 'this_month' } } },
      collections_this_month: { ...collMonth, drill: { path: '/finance/payments', query: { status: 'confirmed' } } },
      collections_today: { ...collToday, drill: { path: '/finance/payments', query: { status: 'confirmed' } } },
      payments_awaiting_confirmation: { ...pending, drill: { path: '/finance/payments', query: { status: 'pending' } } },
      receivables: { overdue_total_kobo: aging.overdue_total_kobo, buckets: aging.buckets, drill: { path: '/finance/receivables/aging' } },
      inventory: { by_status: Object.fromEntries(plots.map((p: any) => [p.status, p.n])), drill: { path: '/plots' } },
      pipeline: { by_stage: Object.fromEntries(leads.map((l: any) => [l.stage_key, l.n])), drill: { path: '/pipeline' } },
      tasks: { ...tasks, drill: { path: '/tasks', query: { overdue: 'true' } } },
      reservations_expiring_48h: { n: expiring.n, drill: { path: '/reservations' } },
      realtors: { by_stage: Object.fromEntries(realtors.map((r: any) => [r.stage, r.n])), drill: { path: '/realtors/board' } },
      tickets: { ...(tickets as object), drill: { path: '/cx/tickets', query: { open: 'true' } } },
      pending_approvals: { n: inbox.length, drill: { path: '/approvals/inbox' } },
    };
  }

  @Get('sales') @Can('dashboards', 'view')
  async sales(@CurrentUser() u: AuthUser) {
    const scope = this.policy.scope(u, 'crm', 'view') ?? 'own';
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 1);
    const [bySource, byStage, due, mine] = await Promise.all([
      this.db.rows(`SELECT l.source, count(*)::int AS n FROM leads l WHERE l.deleted_at IS NULL AND ${sc.sql} AND l.created_at >= date_trunc('month', now()) GROUP BY l.source ORDER BY n DESC`, sc.params),
      this.db.rows(`SELECT l.stage_key, count(*)::int AS n FROM leads l WHERE l.deleted_at IS NULL AND ${sc.sql} GROUP BY l.stage_key`, sc.params),
      this.db.one(`SELECT count(*)::int AS n FROM leads l WHERE l.deleted_at IS NULL AND ${sc.sql} AND l.stage_key NOT IN ('won','lost') AND l.next_followup_at <= now()`, sc.params) as any,
      this.db.one(`SELECT count(*)::int AS n, coalesce(sum(price_kobo),0)::bigint AS value_kobo FROM sales s WHERE ${this.policy.scopeSql(u, scope, 's.officer_id', 1).sql} AND s.created_at >= date_trunc('month', now())`, this.policy.scopeSql(u, scope, 's.officer_id', 1).params) as any,
    ]);
    return {
      scope, new_leads_by_source: bySource, pipeline_by_stage: Object.fromEntries(byStage.map((r: any) => [r.stage_key, r.n])),
      followups_due: due.n, sales_this_month: mine, my_target: await this.performance.myTarget(u.id),
    };
  }

  @Get('me') @Can('dashboards', 'view')
  async me(@CurrentUser() u: AuthUser) {
    const [tasks, unread, approvals, account] = await Promise.all([
      this.db.one(`SELECT count(*) FILTER (WHERE status IN ('open','in_progress'))::int AS open, count(*) FILTER (WHERE due_at < now() AND status IN ('open','in_progress'))::int AS overdue FROM tasks WHERE assignee_id = $1 AND deleted_at IS NULL`, [u.id]) as any,
      this.db.one(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [u.id]) as any,
      this.policy.can(u, 'approvals', 'view') ? this.approvals.inbox(u) : [],
      this.db.one(`SELECT u.totp_enabled, u.phone, u.expires_at, coalesce(bool_or(r.requires_mfa), false) AS mfa_required
         FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id WHERE u.id = $1 GROUP BY u.id`, [u.id]) as any,
    ]);
    return { user: { id: u.id, name: u.fullName, roles: u.roles, totp_enabled: !!account?.totp_enabled, mfa_required: !!account?.mfa_required, phone: account?.phone ?? null, expires_at: account?.expires_at ?? null }, tasks, unread_notifications: unread.n, approvals_waiting: approvals.length };
  }
}
