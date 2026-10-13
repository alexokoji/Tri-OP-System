import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, ForbiddenException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { pageOf } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { CrmService } from './crm.service';

export const leadShape = z.object({
  name: z.string().min(2), phone: z.string().optional(), email: z.string().email().optional(), source: z.string().max(40).optional(),
  campaign: z.string().optional(), budget_kobo: z.number().int().min(0).optional(), property_interest: z.string().optional(),
  assigned_to: z.string().uuid().optional(), realtor_ref: z.string().optional(),
});
class LeadDto extends createZodDto(leadShape) {}
class LeadPatchDto extends createZodDto(leadShape.partial().extend({ next_followup_at: z.string().datetime().optional() })) {}
class StageDto extends createZodDto(z.object({ stage: z.string().min(2), reason: z.string().optional() })) {}
class AssignDto extends createZodDto(z.object({ assigned_to: z.string().uuid() })) {}
class InteractionDto extends createZodDto(z.object({ type: z.enum(['call', 'visit', 'email', 'whatsapp', 'note', 'inspection']), summary: z.string().min(2), next_followup_at: z.string().datetime().optional() })) {}
class ConvertDto extends createZodDto(z.object({
  plot_id: z.string().uuid(), plan_ref: z.string().optional(), plan_name: z.string().optional(),
  price_kobo: z.number().int().min(0).optional(), deposit_kobo: z.number().int().min(0).optional(), realtor_ref: z.string().optional(),
})) {}
class ImportDto extends createZodDto(z.object({ csv: z.string().min(5) })) {}

@ApiTags('CRM') @ApiBearerAuth() @Controller()
export class CrmController {
  constructor(private db: DbService, private svc: CrmService, private policy: PolicyService, private audit: AuditService) {}

  private async scopedLead(u: AuthUser, id: string, action: string) {
    const scope = this.policy.require(u, 'crm', action);
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 2);
    // People who can assign leads also see the unassigned queue (e.g. leads held for review).
    const unassigned = this.policy.can(u, 'crm', 'assign') ? ' OR l.assigned_to IS NULL' : '';
    const lead = await this.db.one(`SELECT l.* FROM leads l WHERE l.id = $1 AND (${sc.sql} OR l.created_by = $${2 + sc.params.length}${unassigned})`, [id, ...sc.params, u.id]);
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  @Post('leads') @Can('crm', 'create')
  create(@Body() dto: LeadDto, @CurrentUser() u: AuthUser) {
    if (dto.assigned_to && dto.assigned_to !== u.id) this.policy.require(u, 'crm', 'assign');
    return this.svc.capture(dto, u.id);
  }

  @Post('leads/import') @Can('crm', 'create')
  import(@Body() dto: ImportDto, @CurrentUser() u: AuthUser) { return this.svc.importCsv(dto.csv, u.id); }

  @Get('leads') @Can('crm', 'view')
  async leads(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    const scope = this.policy.scope(u, 'crm', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 1);
    const unassigned = this.policy.can(u, 'crm', 'assign') ? ' OR l.assigned_to IS NULL' : '';
    const p = [...sc.params]; const w = [`(${sc.sql} OR l.created_by = $${sc.params.length + 1}${unassigned})`]; p.push(u.id);
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.stage) add('l.stage_key = ?', q.stage);
    if (q.source) add('l.source = ?', q.source);
    if (q.assigned_to) add('l.assigned_to = ?', q.assigned_to);
    if (q.q) { p.push(`%${q.q}%`); w.push(`(l.name ILIKE $${p.length} OR l.phone ILIKE $${p.length} OR l.email ILIKE $${p.length})`); }
    if (q.followup_due === 'true') w.push(`l.next_followup_at <= now() AND l.stage_key NOT IN ('won','lost')`);
    const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
    const rows = await this.db.rows(
      `SELECT l.*, u.full_name AS assignee_name FROM leads l LEFT JOIN users u ON u.id = l.assigned_to WHERE ${w.join(' AND ')}
        ORDER BY l.created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
    return { data: rows };
  }

  @Get('crm/call-list') @Can('crm', 'view')
  async callList(@CurrentUser() u: AuthUser) {
    return { data: await this.db.rows(
      `SELECT id, name, phone, stage_key, next_followup_at, property_interest FROM leads
        WHERE assigned_to = $1 AND stage_key NOT IN ('won','lost') AND next_followup_at < (current_date + 1)::timestamptz ORDER BY next_followup_at`, [u.id]) };
  }

  @Get('pipeline') @Can('crm', 'view')
  async pipeline(@CurrentUser() u: AuthUser) {
    const scope = this.policy.scope(u, 'crm', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 'l.assigned_to', 1);
    const stages = await this.db.rows(
      `SELECT s.key, s.name, s.position, s.is_won, s.is_lost, count(l.id)::int AS leads, coalesce(sum(l.budget_kobo),0)::bigint AS budget_kobo
         FROM pipeline_stages s LEFT JOIN leads l ON l.stage_key = s.key AND ${sc.sql} GROUP BY s.id ORDER BY s.position`, sc.params);
    return { stages };
  }

  @Get('leads/:id') @Can('crm', 'view')
  async lead(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const lead = await this.scopedLead(u, id, 'view');
    const [history, interactions] = await Promise.all([
      this.db.rows(`SELECT h.*, a.full_name AS actor_name FROM lead_stage_history h LEFT JOIN users a ON a.id = h.actor_id WHERE lead_id = $1 ORDER BY h.id`, [id]),
      this.db.rows(`SELECT i.*, a.full_name AS actor_name FROM interactions i LEFT JOIN users a ON a.id = i.actor_id WHERE lead_id = $1 ORDER BY i.at DESC`, [id]),
    ]);
    return { ...lead, history, interactions };
  }

  @Patch('leads/:id') @Can('crm', 'edit')
  async patch(@Param('id') id: string, @Body() dto: LeadPatchDto, @CurrentUser() u: AuthUser) {
    const before = await this.scopedLead(u, id, 'edit');
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) {
      if (v === undefined || k === 'assigned_to' || k === 'realtor_ref') continue;
      p.push(v); sets.push(`${k} = $${p.length}`);
      if (k === 'phone') { p.push((await import('../../common/util')).normalizePhone(v as string)); sets.push(`phone_norm = $${p.length}`); }
      if (k === 'email') { p.push(String(v).toLowerCase()); sets.push(`email_norm = $${p.length}`); }
    }
    if (!sets.length) return before;
    const after = await this.db.one(`UPDATE leads SET ${sets.join(', ')}, last_activity_at = now() WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'lead.updated', entity: 'lead', entityId: id, before, after });
    return after;
  }

  @Post('leads/:id/stage') @Can('crm', 'edit')
  async stage(@Param('id') id: string, @Body() dto: StageDto, @CurrentUser() u: AuthUser) {
    await this.scopedLead(u, id, 'edit');
    return this.svc.changeStage(id, dto.stage, dto.reason, u.id);
  }

  @Post('leads/:id/assign') @Can('crm', 'assign')
  async assign(@Param('id') id: string, @Body() dto: AssignDto, @CurrentUser() u: AuthUser) {
    const before = await this.scopedLead(u, id, 'assign');
    await this.db.query(`UPDATE leads SET assigned_to = $2, last_activity_at = now() WHERE id = $1`, [id, dto.assigned_to]);
    await this.audit.record({ action: 'lead.assigned', entity: 'lead', entityId: id, before: { assigned_to: before.assigned_to }, after: { assigned_to: dto.assigned_to } });
    return { id, assigned_to: dto.assigned_to };
  }

  @Post('leads/:id/interactions') @Can('crm', 'edit')
  async interact(@Param('id') id: string, @Body() dto: InteractionDto, @CurrentUser() u: AuthUser) {
    const lead = await this.scopedLead(u, id, 'edit');
    const row = await this.db.one(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, id, lead.client_id, dto.type, dto.summary, u.id]);
    await this.db.query(`UPDATE leads SET last_activity_at = now(), next_followup_at = coalesce($2::timestamptz, now() + interval '48 hours'),
      stage_key = CASE WHEN stage_key = 'new' THEN 'contacted' ELSE stage_key END WHERE id = $1`, [id, dto.next_followup_at ?? null]);
    return row;
  }

  @Post('leads/:id/convert') @Can('crm', 'convert')
  async convert(@Param('id') id: string, @Body() dto: ConvertDto, @CurrentUser() u: AuthUser) {
    await this.scopedLead(u, id, 'convert');
    if (dto.price_kobo !== undefined) this.policy.require(u, 'crm', 'edit');
    return this.svc.convert(id, dto, u.id);
  }

  // Clients and sales
  @Get('clients') @Can('crm', 'view')
  async clients(@Query('q') q?: string) {
    const p: any[] = []; let w = 'TRUE';
    if (q) { p.push(`%${q}%`); w = `(c.name ILIKE $1 OR c.phone ILIKE $1 OR c.email ILIKE $1)`; }
    return { data: await this.db.rows(
      `SELECT c.*, (SELECT count(*)::int FROM sales s WHERE s.client_id = c.id) AS purchases FROM clients c WHERE ${w} ORDER BY c.created_at DESC LIMIT 100`, p) };
  }

  /** CRM-04: client 360 — contacts, interactions, purchases, payments and tasks in one response. */
  @Get('clients/:id') @Can('crm', 'view')
  async client(@Param('id') id: string) {
    const c = await this.db.one(`SELECT * FROM clients WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('Client not found');
    const [sales, interactions, payments, tasks, tickets] = await Promise.all([
      this.db.rows(`SELECT s.*, p.plot_number, e.name AS estate_name FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.client_id = $1 ORDER BY s.created_at DESC`, [id]),
      this.db.rows(`SELECT * FROM interactions WHERE client_id = $1 ORDER BY at DESC LIMIT 100`, [id]),
      this.db.rows(`SELECT cp.* FROM client_payments cp JOIN sales s ON s.id = cp.sale_id WHERE s.client_id = $1 ORDER BY cp.created_at DESC`, [id]),
      this.db.rows(`SELECT t.* FROM tasks t WHERE t.linked_type = 'client' AND t.linked_id = $1 ORDER BY t.created_at DESC`, [id]),
      this.db.rows(`SELECT t.id, t.ticket_no, t.subject, t.status, t.priority, t.channel, t.plot_id, t.created_at, t.breached_resolution FROM tickets t WHERE t.client_id = $1 ORDER BY t.created_at DESC`, [id]),
    ]);
    return { ...c, sales, interactions, payments, tasks, tickets };
  }

  @Post('clients/:id/interactions') @Can('crm', 'edit')
  async clientInteraction(@Param('id') id: string, @Body() dto: InteractionDto, @CurrentUser() u: AuthUser) {
    return this.db.one(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, id, dto.type, dto.summary, u.id]);
  }

  @Get('sales') @Can('crm', 'view')
  async sales(@CurrentUser() u: AuthUser, @Query('status') status?: string) {
    const scope = this.policy.scope(u, 'crm', 'view')!;
    const sc = this.policy.scopeSql(u, scope, 's.officer_id', 1);
    const p = [...sc.params]; const w = [sc.sql];
    if (status) { p.push(status); w.push(`s.status = $${p.length}`); }
    return { data: await this.db.rows(
      `SELECT s.*, c.name AS client_name, p.plot_number, e.name AS estate_name FROM sales s JOIN clients c ON c.id = s.client_id
         JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE ${w.join(' AND ')} ORDER BY s.created_at DESC LIMIT 200`, p) };
  }

  @Get('sales/:id') @Can('crm', 'view')
  async sale(@Param('id') id: string) {
    const s = await this.db.one(`SELECT s.*, c.name AS client_name, p.plot_number, e.name AS estate_name FROM sales s JOIN clients c ON c.id = s.client_id
      JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.id = $1`, [id]);
    if (!s) throw new NotFoundException('Sale not found');
    const [installments, payments] = await Promise.all([
      this.db.rows(`SELECT * FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [id]),
      this.db.rows(`SELECT * FROM client_payments WHERE sale_id = $1 ORDER BY created_at`, [id]),
    ]);
    return { ...s, balance_kobo: s.price_kobo - s.paid_kobo, installments, payments };
  }
}
