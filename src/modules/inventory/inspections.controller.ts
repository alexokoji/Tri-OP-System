import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { InventoryBackground } from './inventory-demo.service';
import { InspectionsService } from './inspections.service';
import { InspectionCodesService } from '../workspace/inspection-codes.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM');
class BookDto extends createZodDto(z.object({
  lead_id: z.string().uuid().optional(), client_id: z.string().uuid().optional(), estate_id: z.string().uuid(), plot_id: z.string().uuid().optional(),
  date, time, officer_id: z.string().uuid().optional(), notes: z.string().max(1000).optional(),
}).refine((v) => !!v.lead_id !== !!v.client_id, 'Choose either a lead or a client')) {}
class PatchDto extends createZodDto(z.object({ date: date.optional(), time: time.optional(), officer_id: z.string().uuid().optional(), notes: z.string().max(1000).optional() })) {}
class CancelDto extends createZodDto(z.object({ reason: z.string().min(3, 'A reason is required').max(300) })) {}
class OutcomeDto extends createZodDto(z.object({ outcome: z.string().min(3, 'Say what happened').max(1000), result: z.enum(['interested', 'undecided', 'not_interested']).optional() })) {}

/** INV-09: site inspections. People see the inspections of their scope (their own, their team's, or the company's). */
@ApiTags('Inspections') @ApiBearerAuth() @Controller('inspections')
export class InspectionsController {
  constructor(private db: DbService, private svc: InspectionsService, private policy: PolicyService, private bg: InventoryBackground, private codes: InspectionCodesService) {}

  /** Row filter for the caller's scope: an inspection belongs to its assigned officer and to whoever booked it. */
  private scoped(u: AuthUser, action: string, startIdx: number) {
    const scope = this.policy.require(u, 'inspections', action);
    const sc = this.policy.scopeSql(u, scope, 'i.officer_id', startIdx);
    return { sql: `(${sc.sql} OR i.created_by = $${startIdx + sc.params.length})`, params: [...sc.params, u.id] };
  }

  private async owned(u: AuthUser, id: string, action: string) {
    const sc = this.scoped(u, action, 2);
    const row = await this.db.one(`SELECT i.id FROM site_inspections i WHERE i.id = $1 AND ${sc.sql}`, [id, ...sc.params]);
    if (!row) throw new NotFoundException('Inspection not found');
  }

  @Get() @Can('inspections', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    await this.bg.ensureDemo(); await this.bg.remindersIfDue();
    const sc = this.scoped(u, 'view', 1);
    const p: any[] = [...sc.params]; const w = [sc.sql];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.status) add('i.status = ?', q.status);
    if (q.estate_id) add('i.estate_id = ?', q.estate_id);
    if (q.officer_id) add('i.officer_id = ?', q.officer_id);
    if (q.lead_id) add('i.lead_id = ?', q.lead_id);
    if (q.client_id) add('i.client_id = ?', q.client_id);
    if (q.from) add('i.scheduled_date >= ?', q.from);
    if (q.to) add('i.scheduled_date <= ?', q.to);
    const rows = await this.db.rows(
      `SELECT i.*, e.name AS estate_name, p.plot_number, coalesce(l.name, c.name) AS who_name, coalesce(l.phone, c.phone) AS who_phone, u.full_name AS officer_name
         FROM site_inspections i JOIN estates e ON e.id = i.estate_id LEFT JOIN plots p ON p.id = i.plot_id LEFT JOIN leads l ON l.id = i.lead_id
         LEFT JOIN clients c ON c.id = i.client_id LEFT JOIN users u ON u.id = i.officer_id
        WHERE ${w.join(' AND ')} ORDER BY i.scheduled_date DESC, i.scheduled_time DESC LIMIT 500`, p);
    return { data: rows };
  }

  /** Checks an inspection code the way the website and Tri-Pay do: who it belongs to, what they chose, and whether they may pay. */
  @Get('check-code/:code') @Can('inspections', 'view')
  async checkCode(@Param('code') code: string) { return { data: (await this.codes.lookup(code)).data }; }

  @Get(':id') @Can('inspections', 'view')
  async one(@Param('id') id: string, @CurrentUser() u: AuthUser) { await this.owned(u, id, 'view'); return this.svc.get(id); }

  @Post() @Can('inspections', 'create')
  async book(@Body() dto: BookDto, @CurrentUser() u: AuthUser) {
    if (dto.officer_id && dto.officer_id !== u.id && !this.policy.can(u, 'crm', 'assign') && !this.policy.can(u, 'inventory', 'edit')) throw new ForbiddenException('You can only assign inspections to yourself');
    return this.svc.book({ lead_id: dto.lead_id, client_id: dto.client_id, estate_id: dto.estate_id, plot_id: dto.plot_id, date: dto.date, time: dto.time, officer_id: dto.officer_id, notes: dto.notes }, u);
  }

  /** Sends the person their inspection code again by SMS and email. */
  @Post(':id/resend-code') @Can('inspections', 'edit')
  async resend(@Param('id') id: string, @CurrentUser() u: AuthUser) { await this.owned(u, id, 'edit'); return this.svc.sendCode(id); }

  @Patch(':id') @Can('inspections', 'edit')
  async reschedule(@Param('id') id: string, @Body() dto: PatchDto, @CurrentUser() u: AuthUser) {
    await this.owned(u, id, 'edit');
    if (dto.officer_id && dto.officer_id !== u.id && !this.policy.can(u, 'crm', 'assign') && !this.policy.can(u, 'inventory', 'edit')) throw new ForbiddenException('You can only assign inspections to yourself');
    return this.svc.reschedule(id, dto, u);
  }

  @Post(':id/cancel') @Can('inspections', 'edit')
  async cancel(@Param('id') id: string, @Body() dto: CancelDto, @CurrentUser() u: AuthUser) { await this.owned(u, id, 'edit'); return this.svc.cancel(id, dto.reason, u); }

  @Post(':id/outcome') @Can('inspections', 'edit')
  async outcome(@Param('id') id: string, @Body() dto: OutcomeDto, @CurrentUser() u: AuthUser) { await this.owned(u, id, 'edit'); return this.svc.recordOutcome(id, dto, u); }
}
