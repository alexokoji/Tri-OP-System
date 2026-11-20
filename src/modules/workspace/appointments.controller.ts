import { Body, Controller, ForbiddenException, Get, Header, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { AppointmentsService } from './appointments.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM');
const mode = z.enum(['in_person', 'virtual', 'phone']);
class BookDto extends createZodDto(z.object({
  client_id: z.string().uuid().optional(), lead_id: z.string().uuid().optional(),
  visitor_name: z.string().min(2).max(120).optional(), visitor_phone: z.string().max(40).optional(), visitor_email: z.string().email().optional(),
  host_id: z.string().uuid(), attendee_ids: z.array(z.string().uuid()).max(10).optional(), title: z.string().max(160).optional(), purpose: z.string().max(500).optional(),
  date, time, duration_minutes: z.number().int().min(5).max(600).optional(), mode: mode.optional(), location: z.string().max(200).optional(), meeting_link: z.string().max(500).optional(), notes: z.string().max(2000).optional(),
})) {}
class PatchDto extends createZodDto(z.object({
  date: date.optional(), time: time.optional(), duration_minutes: z.number().int().min(5).max(600).optional(), host_id: z.string().uuid().optional(),
  mode: mode.optional(), location: z.string().max(200).optional(), meeting_link: z.string().max(500).optional(), purpose: z.string().max(500).optional(), notes: z.string().max(2000).optional(),
})) {}
class CancelDto extends createZodDto(z.object({ reason: z.string().min(3, 'A reason is required').max(300) })) {}
class CompleteDto extends createZodDto(z.object({ outcome: z.string().min(3, 'Say what happened').max(1500), no_show: z.boolean().optional() })) {}

/**
 * Appointments (Customer Experience). People see the appointments they host, are invited to or booked; roles with company scope see everyone's.
 * The person being seen, whoever booked it, and anyone who can manage appointments may confirm, move or cancel it.
 */
@ApiTags('Appointments') @ApiBearerAuth() @Controller('appointments')
export class AppointmentsController {
  constructor(private db: DbService, private svc: AppointmentsService, private policy: PolicyService) {}

  private scoped(u: AuthUser, startIdx: number) {
    const scope = this.policy.require(u, 'appointments', 'view');
    const sc = this.policy.scopeSql(u, scope, 'a.host_id', startIdx);
    return { sql: `(${sc.sql} OR a.created_by = $${startIdx + sc.params.length} OR $${startIdx + sc.params.length} = ANY(a.attendee_ids))`, params: [...sc.params, u.id] };
  }

  private async visible(u: AuthUser, id: string) {
    const sc = this.scoped(u, 2);
    const row = await this.db.one(`SELECT a.id, a.host_id, a.created_by FROM appointments a WHERE a.id = $1 AND ${sc.sql}`, [id, ...sc.params]);
    if (!row) throw new NotFoundException('Appointment not found');
    return row;
  }

  /** The host, the person who booked it, or someone who manages appointments. */
  private async mayChange(u: AuthUser, id: string) {
    const row = await this.visible(u, id);
    if (row.host_id !== u.id && row.created_by !== u.id && !this.policy.can(u, 'appointments', 'manage')) throw new ForbiddenException('Only the person being seen, whoever booked it, or an appointments manager can change this appointment');
  }

  @Get() @Can('appointments', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    await this.svc.remindersIfDue();
    const sc = this.scoped(u, 1);
    const p: any[] = [...sc.params]; const w = [sc.sql];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.status) add('a.status = ?', q.status);
    if (q.host_id) add('a.host_id = ?', q.host_id);
    if (q.client_id) add('a.client_id = ?', q.client_id);
    if (q.lead_id) add('a.lead_id = ?', q.lead_id);
    if (q.from) add('a.scheduled_date >= ?', q.from);
    if (q.to) add('a.scheduled_date <= ?', q.to);
    const rows = await this.db.rows(`${this.svc.select} WHERE ${w.join(' AND ')} ORDER BY a.scheduled_date DESC, a.start_time DESC LIMIT 1000`, p);
    return { data: rows };
  }

  /** When a person is already booked on a day, so the form can steer around it. */
  @Get('availability') @Can('appointments', 'view')
  async availability(@Query('host_id', ParseUUIDPipe) host: string, @Query('date') d: string, @Query('ignore') ignore?: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d ?? '')) return { data: [] };
    return { data: await this.svc.busy(host, d, ignore && /^[0-9a-f-]{36}$/.test(ignore) ? ignore : undefined) };
  }

  /** The private address a person adds to Google, Outlook or Apple Calendar to see their appointments there. */
  @Get('feed-link') @Can('appointments', 'view')
  feedLink(@CurrentUser() u: AuthUser) { return { path: `/appointments/calendar/${this.svc.feedToken(u.id)}.ics` }; }

  @Public() @NoTx() @Get('calendar/:token') @Header('content-type', 'text/calendar; charset=utf-8') @Header('cache-control', 'private, max-age=300')
  async feed(@Param('token') token: string) {
    const uid = this.svc.checkToken(token);
    const user = uid ? (await this.db.system<{ id: string; company_id: string }>(`SELECT id, company_id FROM users WHERE id = $1 AND status = 'active'`, [uid])).rows[0] : undefined;
    if (!user) throw new NotFoundException('Calendar not found');
    return this.db.runInTenant(user.company_id, user.id, () => this.svc.feed(user.id));
  }

  @Get(':id') @Can('appointments', 'view')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { await this.visible(u, id); return this.svc.get(id); }

  /** A single appointment as a calendar file, to add to any calendar. */
  @Get(':id/ics') @Can('appointments', 'view') @Header('content-type', 'text/calendar; charset=utf-8')
  async ics(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: any) {
    await this.visible(u, id);
    const f = await this.svc.ics(id);
    res.setHeader('content-disposition', `attachment; filename="${f.name}"`);
    return f.body;
  }

  @Post() @Can('appointments', 'create')
  book(@Body() dto: BookDto, @CurrentUser() u: AuthUser) {
    return this.svc.book({ client_id: dto.client_id, lead_id: dto.lead_id, visitor_name: dto.visitor_name, visitor_phone: dto.visitor_phone, visitor_email: dto.visitor_email, host_id: dto.host_id, attendee_ids: dto.attendee_ids,
      title: dto.title, purpose: dto.purpose, date: dto.date, time: dto.time, duration_minutes: dto.duration_minutes, mode: dto.mode, location: dto.location, meeting_link: dto.meeting_link, notes: dto.notes }, u);
  }

  @Patch(':id') @Can('appointments', 'view')
  async change(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchDto, @CurrentUser() u: AuthUser) { await this.mayChange(u, id); return this.svc.reschedule(id, dto, u); }

  @Post(':id/confirm') @HttpCode(200) @Can('appointments', 'view')
  async confirm(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { await this.mayChange(u, id); return this.svc.confirm(id, u); }

  @Post(':id/cancel') @HttpCode(200) @Can('appointments', 'view')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto, @CurrentUser() u: AuthUser) { await this.mayChange(u, id); return this.svc.cancel(id, dto.reason, u); }

  @Post(':id/complete') @HttpCode(200) @Can('appointments', 'view')
  async complete(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CompleteDto, @CurrentUser() u: AuthUser) { await this.mayChange(u, id); return this.svc.complete(id, dto, u); }

  @Post(':id/resend') @HttpCode(200) @Can('appointments', 'view')
  async resend(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { await this.mayChange(u, id); return this.svc.resend(id); }
}
