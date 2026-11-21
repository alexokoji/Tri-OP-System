import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { normalizeEmail, normalizePhone } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { MilestonesService } from './milestones.service';
import { addMinutes, Calendar, hhmmToMinutes, minutesBetween } from './sla';
import { DEFAULT_COMPLAINT_TYPES, DEFAULT_THEMES } from './relationship.service';

export const TICKET_TRANSITIONS: Record<string, string[]> = {
  open: ['in_progress', 'waiting_client', 'resolved'],
  in_progress: ['open', 'waiting_client', 'resolved'],
  waiting_client: ['open', 'in_progress', 'resolved'],
  resolved: ['open', 'closed'],
  closed: [],
};
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

export interface TicketInput {
  channel: 'email' | 'phone' | 'walk_in' | 'tripay' | 'web' | 'internal' | 'whatsapp';
  kind?: 'enquiry' | 'complaint'; complaint_type?: string;
  subject: string; description?: string; category?: string; priority?: string;
  client_id?: string; sale_id?: string; plot_id?: string; owner_id?: string;
  requester_name?: string; requester_phone?: string; requester_email?: string; external_ref?: string; message_external_id?: string;
}

@Injectable()
export class CxService {
  constructor(
    private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService,
    private outbox: OutboxService, private policy: PolicyService, private milestones: MilestonesService,
  ) {}

  // ───────── SLA clock ─────────

  private async calendar(): Promise<Calendar> {
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    const holidays = new Set((await this.db.rows<{ d: string }>(`SELECT holiday_date AS d FROM holidays WHERE holiday_date >= current_date - 7 AND holiday_date <= current_date + 400`)).map((h) => h.d));
    return { offsetMin: s.utc_offset_minutes ?? 60, startMin: hhmmToMinutes(s.cx_hours?.start ?? '08:30'), endMin: hhmmToMinutes(s.cx_hours?.end ?? '17:30'), holidays };
  }

  private async policyFor(priority: string) {
    const p = await this.db.one(`SELECT * FROM sla_policies WHERE priority = $1`, [priority]);
    if (!p) throw new UnprocessableEntityException(`No SLA policy is set for ${priority} priority`);
    return p;
  }

  private async dueDates(from: Date, priority: string) {
    const [p, cal] = [await this.policyFor(priority), await this.calendar()];
    return { first: addMinutes(from, p.first_response_minutes, p.business_hours, cal), resolution: addMinutes(from, p.resolution_minutes, p.business_hours, cal) };
  }

  /** What the SLA looks like right now for a ticket. */
  async slaState(t: any) {
    const done = ['resolved', 'closed'].includes(t.status);
    const [p, cal] = [await this.policyFor(t.priority), await this.calendar()];
    const left = (due: Date | null, remainingWhenPaused: number | null) => {
      if (!due) return null;
      if (t.paused_at) return remainingWhenPaused;
      const now = new Date();
      return new Date(due) > now ? minutesBetween(now, new Date(due), p.business_hours, cal) : -minutesBetween(new Date(due), now, p.business_hours, cal);
    };
    return {
      policy: { first_response_minutes: p.first_response_minutes, resolution_minutes: p.resolution_minutes, business_hours: p.business_hours },
      paused: !!t.paused_at,
      first_response: { due_at: t.first_response_due_at, responded_at: t.first_responded_at, breached: t.breached_first_response, minutes_left: t.first_responded_at || done ? null : left(t.first_response_due_at, t.first_remaining_min) },
      resolution: { due_at: t.resolution_due_at, resolved_at: t.resolved_at, breached: t.breached_resolution, minutes_left: done ? null : left(t.resolution_due_at, t.resolution_remaining_min) },
      escalation_level: t.escalation_level,
    };
  }

  // ───────── Creating tickets (CX-01, CX-03) ─────────

  private async autoOwner(roleKey: string | null): Promise<string | null> {
    for (const role of [roleKey ?? 'customer_experience', 'customer_experience', 'customer_experience_lead']) {
      const r = await this.db.one<{ id: string }>(
        `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
          WHERE r.key = $1 AND u.status = 'active'
          ORDER BY (SELECT count(*) FROM tickets t WHERE t.owner_id = u.id AND t.status IN ('open','in_progress','waiting_client')), u.id LIMIT 1`, [role]);
      if (r) return r.id;
    }
    return null;
  }

  /** Links a ticket to the client 360 and the plot: from an explicit sale/client, or by matching phone or email. */
  private async resolveLinks(i: TicketInput) {
    let { client_id: clientId, sale_id: saleId, plot_id: plotId } = i;
    if (saleId) {
      const s = await this.db.one(`SELECT client_id, plot_id FROM sales WHERE id = $1`, [saleId]);
      if (!s) throw new BadRequestException('Sale not found');
      if (clientId && clientId !== s.client_id) throw new BadRequestException('That sale belongs to a different client');
      clientId = s.client_id; plotId ??= s.plot_id;
    }
    if (!clientId) {
      const phone = normalizePhone(i.requester_phone), email = normalizeEmail(i.requester_email);
      const c = await this.db.one(`SELECT id FROM clients WHERE ($1::text IS NOT NULL AND phone_norm = $1) OR ($2::text IS NOT NULL AND lower(email) = $2) LIMIT 1`, [phone, email]);
      clientId = c?.id;
    }
    if (clientId && !saleId) {
      // A client with exactly one purchase is unambiguous; with several, staff choose the right one.
      const sales = await this.db.rows(`SELECT id, plot_id FROM sales WHERE client_id = $1 AND status IN ('active','completed')`, [clientId]);
      if (sales.length === 1 && (!plotId || plotId === sales[0].plot_id)) { saleId = sales[0].id; plotId = sales[0].plot_id; }
      else if (plotId) saleId = sales.find((s: any) => s.plot_id === plotId)?.id;
    }
    if (clientId && !(await this.db.one(`SELECT 1 FROM clients WHERE id = $1`, [clientId]))) throw new BadRequestException('Client not found');
    if (plotId && !(await this.db.one(`SELECT 1 FROM plots WHERE id = $1`, [plotId]))) throw new BadRequestException('Plot not found');
    return { clientId: clientId ?? null, saleId: saleId ?? null, plotId: plotId ?? null };
  }

  /** A theme must come from the company's list, so comments can be counted. */
  private async assertTheme(theme: string) {
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    const keys = (Array.isArray(s.cx_themes) && s.cx_themes.length ? s.cx_themes.map((x: any) => (Array.isArray(x) ? x[0] : x.key)) : DEFAULT_THEMES.map((x) => x[0])) as string[];
    if (!keys.includes(theme)) throw new BadRequestException('Choose a theme from the list');
  }

  /** What a complaint is about, from the company's list. A complaint raised on purpose must say; one that came from the complaint category may not know yet. */
  private async complaintType(kind: string, type: string | undefined, explicit: boolean): Promise<string | null> {
    if (kind !== 'complaint') { if (type) throw new BadRequestException('A complaint type belongs to complaints only'); return null; }
    if (!type) { if (explicit) throw new BadRequestException('Say what the complaint is about'); return null; }
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    const keys = (Array.isArray(s.cx_complaint_types) && s.cx_complaint_types.length ? s.cx_complaint_types.map((x: any) => (Array.isArray(x) ? x[0] : x.key)) : DEFAULT_COMPLAINT_TYPES.map((x) => x[0])) as string[];
    if (!keys.includes(type)) throw new BadRequestException('Choose a complaint type from the list');
    return type;
  }

  async create(i: TicketInput, user: { id: string } | null) {
    const cat = i.category ? await this.db.one(`SELECT * FROM ticket_categories WHERE key = $1 AND active`, [i.category]) : null;
    if (i.category && !cat) throw new BadRequestException(`Unknown category ${i.category}`);
    const priority = i.priority ?? cat?.default_priority ?? 'normal';
    if (!PRIORITIES.includes(priority)) throw new BadRequestException('Unknown priority');
    const kind = i.kind ?? (cat?.key === 'complaint' ? 'complaint' : 'enquiry');
    const complaintType = await this.complaintType(kind, i.complaint_type, !!i.kind);
    const links = await this.resolveLinks(i);
    const client = links.clientId ? await this.db.one(`SELECT name, phone_norm, email FROM clients WHERE id = $1`, [links.clientId]) : null;
    const owner = i.owner_id ?? (await this.autoOwner(cat?.owner_role ?? null));
    const now = new Date();
    const due = await this.dueDates(now, priority);
    const no = await this.numbering.next('ticket', 'TKT');
    const t = await this.db.one(
      `INSERT INTO tickets (company_id, ticket_no, channel, subject, description, category_id, priority, client_id, sale_id, plot_id, requester_name, requester_phone, requester_email,
                            owner_id, first_response_due_at, resolution_due_at, external_ref, created_by, created_at, kind, complaint_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [this.db.companyId, no, i.channel, i.subject, i.description ?? null, cat?.id ?? null, priority, links.clientId, links.saleId, links.plotId,
        i.requester_name ?? client?.name ?? null, normalizePhone(i.requester_phone) ?? client?.phone_norm ?? null, normalizeEmail(i.requester_email) ?? client?.email ?? null,
        owner, due.first.toISOString(), due.resolution.toISOString(), i.external_ref ?? null, user?.id ?? null, now.toISOString(), kind, complaintType]);
    if (i.description) await this.addMessage(t.id, { direction: i.channel === 'internal' ? 'note' : 'inbound', body: i.description, author_name: t.requester_name, channel: i.channel, external_id: i.message_external_id });
    await this.audit.record({ action: 'ticket.created', entity: 'ticket', entityId: t.id, after: { ticket_no: no, channel: i.channel, priority, owner_id: owner, client_id: links.clientId, plot_id: links.plotId } });
    await this.notifications.notify([owner], { type: 'ticket.assigned', title: `New ticket ${no}: ${i.subject}`, body: `${priority} priority`, link: { ticket_id: t.id }, critical: priority === 'urgent' });
    return t;
  }

  private async addMessage(ticketId: string, m: { direction: string; body: string; author_id?: string | null; author_name?: string | null; channel?: string | null; external_id?: string | null }) {
    return this.db.one(
      `INSERT INTO ticket_messages (company_id, ticket_id, direction, author_id, author_name, body, channel, external_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, ticketId, m.direction, m.author_id ?? null, m.author_name ?? null, m.body, m.channel ?? null, m.external_id ?? null]);
  }

  // ───────── Working a ticket ─────────

  async visible(user: AuthUser, id: string, action: string) {
    const scope = this.policy.require(user, 'cx', action);
    const sc = this.policy.scopeSql(user, scope, 't.owner_id', 2);
    const t = await this.db.one(`SELECT t.* FROM tickets t WHERE t.id = $1 AND (${sc.sql} OR t.created_by = $${2 + sc.params.length})`, [id, ...sc.params, user.id]);
    if (!t) throw new NotFoundException('Ticket not found');
    return t;
  }

  private async contactClient(t: any, subject: string, body: string) {
    if (t.channel === 'tripay') return;       // replies go back through Tri-Pay (see reply)
    const email = t.requester_email, phone = t.requester_phone;
    const channel = t.channel === 'email' && email ? 'email' : phone ? 'sms' : email ? 'email' : null;
    if (!channel) return;
    await this.milestones.queue({ channel, to: channel === 'email' ? email : phone, subject: channel === 'email' ? `[${t.ticket_no}] ${subject}` : undefined, body,
      clientId: t.client_id, ticketId: t.id, relatedType: 'ticket', relatedId: t.id });
  }

  /** A reply to the client (counts as the first response), an internal note, or the client's words logged by staff after a call or visit. */
  async reply(id: string, input: { body: string; kind: 'reply' | 'note' | 'client_said' }, user: AuthUser) {
    const t = await this.visible(user, id, 'edit');
    if (t.status === 'closed') throw new ConflictException('This ticket is closed. Open a new one.');
    const direction = input.kind === 'reply' ? 'outbound' : input.kind === 'note' ? 'note' : 'inbound';
    const m = await this.addMessage(id, { direction, body: input.body, author_id: user.id, author_name: user.fullName, channel: t.channel });
    if (input.kind === 'reply') {
      if (!t.first_responded_at) {
        const late = !t.paused_at && t.first_response_due_at && new Date(t.first_response_due_at) < new Date();
        await this.db.query(`UPDATE tickets SET first_responded_at = now(), breached_first_response = breached_first_response OR $2 WHERE id = $1`, [id, !!late]);
      }
      if (t.status === 'open') await this.db.query(`UPDATE tickets SET status = 'in_progress' WHERE id = $1`, [id]);
      await this.contactClient(t, `Re: ${t.subject}`, input.body);
      if (t.channel === 'tripay' && t.external_ref) await this.outbox.enqueue('ticket.replied', { ticket_ref: t.external_ref, message: input.body, agent: user.fullName }, `ticket.replied:${m.id}`);
    }
    if (input.kind === 'client_said') await this.afterClientActivity(t, user);
    await this.db.query(`UPDATE tickets SET updated_at = now() WHERE id = $1`, [id]);
    return m;
  }

  /** The client wrote or called again: a resolved ticket reopens, and one waiting for them goes back to work. */
  private async afterClientActivity(t: any, actor: { id?: string } | null) {
    if (t.status === 'resolved') await this.changeStatus(t.id, 'open', 'Client replied', null);
    else if (t.status === 'waiting_client') await this.changeStatus(t.id, 'in_progress', 'Client replied', null);
    await this.notifications.notify([t.owner_id], { type: 'ticket.client_replied', title: `Client replied on ${t.ticket_no}: ${t.subject}`, link: { ticket_id: t.id } });
  }

  async changeStatus(id: string, to: string, note: string | undefined, user: AuthUser | null) {
    const t = await this.db.one(`SELECT * FROM tickets WHERE id = $1 FOR UPDATE`, [id]);
    if (!t) throw new NotFoundException('Ticket not found');
    if (t.status === to) return t;
    if (!TICKET_TRANSITIONS[t.status].includes(to)) throw new UnprocessableEntityException(`A ${t.status.replace('_', ' ')} ticket cannot move to ${to.replace('_', ' ')}`);
    if (to === 'resolved' && !note?.trim()) throw new BadRequestException('Say how the ticket was resolved: what was done, and the outcome');
    if (to === 'resolved') note = note!.trim();
    const now = new Date();
    const [p, cal] = [await this.policyFor(t.priority), await this.calendar()];

    const sets: string[] = ['status = $2', 'updated_at = now()']; const params: any[] = [id, to];
    const set = (col: string, v: any) => { params.push(v); sets.push(`${col} = $${params.length}`); };
    if (to === 'waiting_client' && !t.paused_at) {          // stop the clock, remembering how much working time was left
      set('paused_at', now.toISOString());
      set('first_remaining_min', t.first_responded_at ? null : minutesBetween(now, new Date(t.first_response_due_at), p.business_hours, cal));
      set('resolution_remaining_min', minutesBetween(now, new Date(t.resolution_due_at), p.business_hours, cal));
    } else if (t.paused_at && to !== 'waiting_client') {     // restart it from what was left
      set('paused_at', null);
      if (t.first_remaining_min !== null && !t.first_responded_at) set('first_response_due_at', addMinutes(now, t.first_remaining_min, p.business_hours, cal).toISOString());
      set('resolution_due_at', addMinutes(now, t.resolution_remaining_min ?? 0, p.business_hours, cal).toISOString());
      set('first_remaining_min', null); set('resolution_remaining_min', null);
    }
    if (to === 'resolved') { set('resolved_at', now.toISOString()); set('resolution', note); }
    if (to === 'open' && t.status === 'resolved') { sets.push('resolved_at = NULL'); }
    if (to === 'closed') set('closed_at', now.toISOString());
    const late = to === 'resolved' && !t.paused_at && new Date(t.resolution_due_at) < now;
    if (late) sets.push('breached_resolution = true');
    const updated = await this.db.one(`UPDATE tickets SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    await this.addMessage(id, { direction: 'system', body: `Status changed from ${t.status.replace('_', ' ')} to ${to.replace('_', ' ')}${note ? `: ${note}` : ''}`, author_id: user?.id, author_name: user?.fullName ?? 'System' });
    await this.audit.record({ action: 'ticket.status_changed', entity: 'ticket', entityId: id, before: { status: t.status }, after: { status: to }, meta: { note } });
    if (to === 'resolved') {
      await this.contactClient(updated, `Resolved: ${t.subject}`, `Your request ${t.ticket_no} has been resolved: ${note}. If it is not fixed, just reply and we will reopen it.`);
      await this.notifications.notify([t.created_by], { type: 'ticket.resolved', title: `Ticket ${t.ticket_no} resolved`, link: { ticket_id: id } });
    }
    if (to === 'closed') await this.sendCsat(updated);
    if (['resolved', 'closed'].includes(to) && t.channel === 'tripay' && t.external_ref) {
      await this.outbox.enqueue('ticket.status_changed', { ticket_ref: t.external_ref, status: to, resolution: note ?? t.resolution }, `ticket.status:${id}:${to}`);
    }
    return updated;
  }

  async assign(id: string, ownerId: string, user: AuthUser) {
    const t = await this.db.one(`SELECT * FROM tickets WHERE id = $1 FOR UPDATE`, [id]);
    if (!t) throw new NotFoundException('Ticket not found');
    if (!(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [ownerId]))) throw new BadRequestException('That user is not active');
    await this.db.query(`UPDATE tickets SET owner_id = $2, updated_at = now() WHERE id = $1`, [id, ownerId]);
    await this.addMessage(id, { direction: 'system', body: 'Ticket reassigned', author_id: user.id, author_name: user.fullName });
    await this.audit.record({ action: 'ticket.assigned', entity: 'ticket', entityId: id, before: { owner_id: t.owner_id }, after: { owner_id: ownerId } });
    await this.notifications.notify([ownerId], { type: 'ticket.assigned', title: `Ticket ${t.ticket_no} assigned to you: ${t.subject}`, link: { ticket_id: id } });
    return { id, owner_id: ownerId };
  }

  async update(id: string, patch: { subject?: string; category?: string; priority?: string; kind?: 'enquiry' | 'complaint'; complaint_type?: string; client_id?: string; sale_id?: string; plot_id?: string }, user: AuthUser) {
    const t = await this.visible(user, id, 'edit');
    const sets: string[] = []; const p: any[] = [id];
    const set = (c: string, v: any) => { p.push(v); sets.push(`${c} = $${p.length}`); };
    if (patch.subject) set('subject', patch.subject);
    if (patch.category) {
      const c = await this.db.one(`SELECT id FROM ticket_categories WHERE key = $1`, [patch.category]);
      if (!c) throw new BadRequestException(`Unknown category ${patch.category}`);
      set('category_id', c.id);
    }
    if (patch.kind || patch.complaint_type) {
      const kind = patch.kind ?? t.kind; const type = await this.complaintType(kind, patch.kind === 'enquiry' ? undefined : (patch.complaint_type ?? t.complaint_type ?? undefined), patch.kind === 'complaint');
      set('kind', kind); set('complaint_type', type);
    }
    if (patch.client_id || patch.sale_id || patch.plot_id) {
      const l = await this.resolveLinks({ ...t, client_id: patch.client_id ?? undefined, sale_id: patch.sale_id, plot_id: patch.plot_id } as any);
      set('client_id', l.clientId); set('sale_id', l.saleId); set('plot_id', l.plotId);
    }
    if (patch.priority && patch.priority !== t.priority) {
      if (!PRIORITIES.includes(patch.priority)) throw new BadRequestException('Unknown priority');
      if (t.paused_at) throw new ConflictException('Change the priority once the ticket is no longer waiting for the client');
      const due = await this.dueDates(new Date(t.created_at), patch.priority);   // re-measured from when the ticket was raised
      set('priority', patch.priority); set('resolution_due_at', due.resolution.toISOString());
      if (!t.first_responded_at) set('first_response_due_at', due.first.toISOString());
    }
    if (!sets.length) return t;
    const after = await this.db.one(`UPDATE tickets SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'ticket.updated', entity: 'ticket', entityId: id, before: { priority: t.priority, client_id: t.client_id, plot_id: t.plot_id }, after: { priority: after.priority, client_id: after.client_id, plot_id: after.plot_id } });
    return after;
  }

  async detail(id: string, user: AuthUser) {
    const t = await this.visible(user, id, 'view');
    const [messages, client, sale, plot, csat, cat, owner] = await Promise.all([
      this.db.rows(`SELECT m.id, m.direction, m.author_name, m.body, m.channel, m.created_at FROM ticket_messages m WHERE m.ticket_id = $1 ORDER BY m.created_at, m.id`, [id]),
      t.client_id ? this.db.one(`SELECT id, name, phone, email FROM clients WHERE id = $1`, [t.client_id]) : null,
      t.sale_id ? this.db.one(`SELECT id, sale_no, status, price_kobo, paid_kobo FROM sales WHERE id = $1`, [t.sale_id]) : null,
      t.plot_id ? this.db.one(`SELECT p.id, p.plot_number, p.status, e.name AS estate FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1`, [t.plot_id]) : null,
      this.db.one(`SELECT score, comment, responded_at FROM csat_responses WHERE ticket_id = $1`, [id]),
      t.category_id ? this.db.one(`SELECT key, name FROM ticket_categories WHERE id = $1`, [t.category_id]) : null,
      t.owner_id ? this.db.one(`SELECT id, full_name FROM users WHERE id = $1`, [t.owner_id]) : null,
    ]);
    // Internal notes are for staff only; this endpoint is staff-facing, so everything is returned.
    return { ...t, category: cat, owner, client, sale, plot, messages, csat: csat ?? null, sla: await this.slaState(t), allowed_transitions: TICKET_TRANSITIONS[t.status] };
  }

  async list(user: AuthUser, q: Record<string, string>) {
    const scope = this.policy.require(user, 'cx', 'view');
    const sc = this.policy.scopeSql(user, scope, 't.owner_id', 1);
    const p = [...sc.params, user.id]; const w = [`(${sc.sql} OR t.created_by = $${p.length})`];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace(/\?/g, `$${p.length}`)); };
    if (q.status) add('t.status = ANY(string_to_array(?, \',\'))', q.status);
    if (q.open === 'true') w.push(`t.status IN ('open','in_progress','waiting_client')`);
    if (q.priority) add('t.priority = ?', q.priority);
    if (q.channel) add('t.channel = ?', q.channel);
    if (q.kind) add('t.kind = ?', q.kind);
    if (q.complaint_type) add('t.complaint_type = ?', q.complaint_type);
    if (q.category) add('c.key = ?', q.category);
    if (q.owner_id) add('t.owner_id = ?', q.owner_id);
    if (q.mine === 'true') add('t.owner_id = ?', user.id);
    if (q.client_id) add('t.client_id = ?', q.client_id);
    if (q.plot_id) add('t.plot_id = ?', q.plot_id);
    if (q.breached === 'true') w.push(`(t.breached_first_response OR t.breached_resolution)`);
    if (q.q) add('(t.subject ILIKE ? OR t.ticket_no ILIKE ? OR t.requester_name ILIKE ?)', `%${q.q}%`);
    const size = Math.min(Math.max(Number(q.page_size) || 25, 1), 200), off = (Math.max(Number(q.page) || 1, 1) - 1) * size;
    return this.db.rows(
      `SELECT t.id, t.ticket_no, t.subject, t.channel, t.priority, t.status, t.created_at, t.first_response_due_at, t.resolution_due_at, t.first_responded_at, t.paused_at,
              t.breached_first_response, t.breached_resolution, t.escalation_level, t.client_id, t.plot_id, t.requester_name, c.name AS category, u.full_name AS owner,
              t.owner_id, t.sale_id, t.resolved_at, t.closed_at, t.description, t.kind, t.complaint_type, t.resolution, c.key AS category_key, cs.score AS csat_score, cs.comment AS csat_comment
         FROM tickets t LEFT JOIN csat_responses cs ON cs.ticket_id = t.id LEFT JOIN ticket_categories c ON c.id = t.category_id LEFT JOIN users u ON u.id = t.owner_id
        WHERE ${w.join(' AND ')} ORDER BY (t.status IN ('resolved','closed')), CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.created_at DESC
        LIMIT ${size} OFFSET ${off}`, p);
  }

  // ───────── Inbound channels ─────────

  /** Email arriving from the mail provider: threads onto an existing ticket by reference or reply header, else opens one. */
  async ingestEmail(m: { message_id: string; from: string; from_name?: string; subject: string; text: string; in_reply_to?: string }) {
    const dup = await this.db.one(`SELECT ticket_id FROM ticket_messages WHERE external_id = $1`, [m.message_id]);
    if (dup) return { ticket_id: dup.ticket_id, duplicate: true };
    const ref = /\[(TKT-\d{4}-\d+)\]/i.exec(m.subject)?.[1]?.toUpperCase();
    let t = ref ? await this.db.one(`SELECT * FROM tickets WHERE ticket_no = $1`, [ref]) : null;
    if (!t && m.in_reply_to) {
      const parent = await this.db.one(`SELECT ticket_id FROM ticket_messages WHERE external_id = $1`, [m.in_reply_to]);
      if (parent) t = await this.db.one(`SELECT * FROM tickets WHERE id = $1`, [parent.ticket_id]);
    }
    if (t && t.status !== 'closed') {
      await this.addMessage(t.id, { direction: 'inbound', body: m.text, author_name: m.from_name ?? m.from, channel: 'email', external_id: m.message_id });
      await this.afterClientActivity(t, null);
      return { ticket_id: t.id, threaded: true };
    }
    const subject = m.subject.replace(/\[TKT-\d{4}-\d+\]/i, '').replace(/^((re|fwd?|fw):\s*)+/i, '').trim() || '(no subject)';
    const created = await this.create({ channel: 'email', subject, description: m.text, requester_name: m.from_name, requester_email: m.from, message_external_id: m.message_id }, null);
    return { ticket_id: created.id, created: true };
  }

  /** A ticket raised by a client in the Tri-Pay app. Safe to repeat. */
  async ingestTriPay(d: { ticket_ref: string; subject: string; description?: string; category?: string; sale_ref?: string; client_phone?: string; client_email?: string; client_name?: string }) {
    const existing = await this.db.one(`SELECT id FROM tickets WHERE external_ref = $1`, [d.ticket_ref]);
    if (existing) return existing;
    const sale = d.sale_ref ? await this.db.one(`SELECT id FROM sales WHERE sale_no = $1 OR tripay_ref = $1`, [d.sale_ref]) : null;
    const category = d.category && (await this.db.one(`SELECT key FROM ticket_categories WHERE key = $1`, [d.category])) ? d.category : undefined;
    return this.create({ channel: 'tripay', subject: d.subject, description: d.description, category, sale_id: sale?.id, requester_phone: d.client_phone, requester_email: d.client_email, requester_name: d.client_name, external_ref: d.ticket_ref }, null);
  }

  // ───────── Surveys (CX-04) ─────────

  private async sendCsat(t: any) {
    const token = randomBytes(18).toString('base64url');
    const r = await this.db.attempt(() => this.db.query(`INSERT INTO csat_responses (company_id, ticket_id, token) VALUES ($1,$2,$3)`, [this.db.companyId, t.id, token]));
    if (!r.ok) return;
    const base = (await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings?.public_base_url ?? '';
    await this.contactClient(t, `How did we do? ${t.subject}`, `Your request ${t.ticket_no} is now closed. Please rate our service from 1 to 5: ${base}/csat/${token}`);
  }

  // ───────── Scheduled work: SLA breaches, at-risk warnings, escalation, auto-close ─────────

  private async supervisorOf(ownerId: string | null): Promise<string | null> {
    if (ownerId) {
      const o = await this.db.one(`SELECT u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [ownerId]);
      if (o?.line_manager_id) return o.line_manager_id;
      if (o?.head_user_id && o.head_user_id !== ownerId) return o.head_user_id;
    }
    return (await this.db.one<{ id: string }>(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key = 'customer_experience_lead' AND u.status = 'active' ORDER BY u.id LIMIT 1`))?.id ?? null;
  }

  async runJobs(): Promise<{ breached: number; at_risk: number; escalated: number; auto_closed: number }> {
    let breached = 0, atRisk = 0, escalated = 0;
    const open = await this.db.rows(`SELECT * FROM tickets WHERE status IN ('open','in_progress') AND paused_at IS NULL FOR UPDATE`);
    const cal = await this.calendar();
    const now = new Date();
    const policies = new Map((await this.db.rows(`SELECT * FROM sla_policies`)).map((p: any) => [p.priority, p]));
    for (const t of open) {
      const p: any = policies.get(t.priority);
      let level = t.escalation_level;
      const firstLate = !t.first_responded_at && new Date(t.first_response_due_at) < now && !t.breached_first_response;
      const resLate = new Date(t.resolution_due_at) < now && !t.breached_resolution;
      if (firstLate || resLate) {
        if (firstLate) await this.db.query(`UPDATE tickets SET breached_first_response = true WHERE id = $1`, [t.id]);
        if (resLate) await this.db.query(`UPDATE tickets SET breached_resolution = true WHERE id = $1`, [t.id]);
        const sup = await this.supervisorOf(t.owner_id);
        level = Math.max(level, 1);
        await this.notifications.notify([sup, t.owner_id], { type: 'ticket.sla_breached', critical: true, link: { ticket_id: t.id },
          title: `SLA breached on ${t.ticket_no}: ${t.subject}`, body: firstLate ? 'No first response within target.' : 'Resolution target missed.' });
        breached++;
      }
      // A breach that has been left for a day goes to the company executive
      if ((t.breached_first_response || t.breached_resolution || firstLate || resLate) && level < 2 && t.escalated_at && now.getTime() - new Date(t.escalated_at).getTime() > 864e5) {
        level = 2;
        await this.notifications.notifyRole('company_executive', { type: 'ticket.escalated', critical: true, title: `Ticket ${t.ticket_no} is still breached after a day: ${t.subject}`, link: { ticket_id: t.id } });
        escalated++;
      }
      if (level !== t.escalation_level) {
        await this.db.query(`UPDATE tickets SET escalation_level = $2, escalated_at = coalesce(escalated_at, now()) WHERE id = $1`, [t.id, level]);
        await this.addMessage(t.id, { direction: 'system', body: `Escalated to level ${level}`, author_name: 'System' });
        await this.audit.record({ action: 'ticket.escalated', entity: 'ticket', entityId: t.id, before: { level: t.escalation_level }, after: { level } });
      }
      // Warn the owner once when 80% of the resolution time has gone
      if (!t.breached_resolution && !resLate && !t.at_risk_notified_at && p) {
        const used = minutesBetween(new Date(t.created_at), now, p.business_hours, cal);
        if (used >= p.resolution_minutes * 0.8) {
          await this.db.query(`UPDATE tickets SET at_risk_notified_at = now() WHERE id = $1`, [t.id]);
          await this.notifications.notify([t.owner_id], { type: 'ticket.sla_at_risk', title: `SLA at risk on ${t.ticket_no}: ${t.subject}`, link: { ticket_id: t.id } });
          atRisk++;
        }
      }
    }
    const days = Number(((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings?.cx_auto_close_days) ?? 3);
    const stale = await this.db.rows(`SELECT id FROM tickets WHERE status = 'resolved' AND resolved_at < now() - ($1::text || ' days')::interval`, [String(days)]);
    for (const s of stale) await this.changeStatus(s.id, 'closed', 'Closed automatically after the resolved period', null);
    return { breached, at_risk: atRisk, escalated, auto_closed: stale.length };
  }

  // ───────── Reports and dashboard ─────────

  async dashboard(user: AuthUser) {
    const scope = this.policy.require(user, 'cx', 'view');
    const sc = this.policy.scopeSql(user, scope, 't.owner_id', 1);
    const where = `(${sc.sql} OR t.created_by = $${sc.params.length + 1})`; const p = [...sc.params, user.id];
    const [byPriority, counts, csat, byChannel] = await Promise.all([
      this.db.rows(`SELECT t.priority, count(*)::int AS open FROM tickets t WHERE ${where} AND t.status IN ('open','in_progress','waiting_client') GROUP BY t.priority`, p),
      this.db.one(`SELECT count(*) FILTER (WHERE t.status IN ('open','in_progress','waiting_client'))::int AS open,
                          count(*) FILTER (WHERE t.status IN ('open','in_progress') AND (t.breached_first_response OR t.breached_resolution))::int AS breached,
                          count(*) FILTER (WHERE t.status IN ('open','in_progress') AND t.at_risk_notified_at IS NOT NULL AND NOT t.breached_resolution)::int AS at_risk,
                          count(*) FILTER (WHERE t.status = 'waiting_client')::int AS waiting_client,
                          count(*) FILTER (WHERE t.created_at >= date_trunc('month', now()))::int AS raised_this_month,
                          count(*) FILTER (WHERE t.resolved_at >= date_trunc('month', now()))::int AS resolved_this_month,
                          count(*) FILTER (WHERE t.status = 'open' AND t.owner_id IS NULL)::int AS unassigned
                     FROM tickets t WHERE ${where}`, p),
      this.db.one(`SELECT round(avg(c.score)::numeric, 2) AS average, count(c.score)::int AS responses FROM csat_responses c JOIN tickets t ON t.id = c.ticket_id WHERE ${where} AND c.score IS NOT NULL AND c.responded_at >= now() - interval '90 days'`, p),
      this.db.rows(`SELECT t.channel, count(*)::int AS n FROM tickets t WHERE ${where} AND t.created_at >= date_trunc('month', now()) GROUP BY t.channel`, p),
    ]);
    return { open_by_priority: Object.fromEntries(['urgent', 'high', 'normal', 'low'].map((k) => [k, byPriority.find((x: any) => x.priority === k)?.open ?? 0])), ...(counts as object), csat_90_days: csat, channels_this_month: byChannel };
  }

  async summary(from: string, to: string) {
    const [volume, sla, times, csat, nps] = await Promise.all([
      this.db.rows(`SELECT coalesce(c.name, 'Uncategorised') AS category, t.channel, count(*)::int AS tickets FROM tickets t LEFT JOIN ticket_categories c ON c.id = t.category_id WHERE t.created_at::date BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY tickets DESC`, [from, to]),
      this.db.one(`SELECT count(*)::int AS closed,
                          count(*) FILTER (WHERE NOT t.breached_resolution AND NOT t.breached_first_response)::int AS within_sla
                     FROM tickets t WHERE t.status IN ('resolved','closed') AND t.resolved_at::date BETWEEN $1 AND $2`, [from, to]),
      this.db.one(`SELECT round(avg(extract(epoch FROM (first_responded_at - created_at)) / 60)::numeric, 0) AS avg_first_response_minutes,
                          round(avg(extract(epoch FROM (resolved_at - created_at)) / 3600)::numeric, 1) AS avg_resolution_hours
                     FROM tickets WHERE resolved_at::date BETWEEN $1 AND $2`, [from, to]),
      this.db.one(`SELECT round(avg(score)::numeric, 2) AS average, count(*)::int AS responses FROM csat_responses WHERE score IS NOT NULL AND responded_at::date BETWEEN $1 AND $2`, [from, to]),
      this.db.one(`SELECT count(*)::int AS responses, count(*) FILTER (WHERE score >= 9)::int AS promoters, count(*) FILTER (WHERE score <= 6)::int AS detractors FROM nps_surveys WHERE score IS NOT NULL AND responded_at::date BETWEEN $1 AND $2`, [from, to]),
    ]);
    const s: any = sla, n: any = nps;
    return {
      from, to, volume, sla: { ...s, compliance_pct: s.closed ? Math.round((s.within_sla / s.closed) * 1000) / 10 : null },
      handling: times, csat, nps: { ...n, score: n.responses ? Math.round(((n.promoters - n.detractors) / n.responses) * 100) : null },
    };
  }

  /**
   * CSAT given to staff in person or on the phone when the ticket is closed. Survey rows can only be answered outside the tenant
   * transaction (the app role may not update them), so this runs without a request transaction: read and insert in the tenant, answer as the system.
   */
  async recordCsat(id: string, score: number, why: { why: string; theme: string; collected_via: string }, user: AuthUser) {
    const comment = why.why;
    const tx = <T>(fn: () => Promise<T>) => this.db.runInTenant(user.companyId, user.id, fn);
    const r = await tx(async () => {
      const t = await this.visible(user, id, 'edit');
      await this.assertTheme(why.theme);
      if (!['resolved', 'closed'].includes(t.status)) throw new ConflictException('Record satisfaction once the ticket is resolved or closed');
      return this.db.one(`SELECT id, responded_at FROM csat_responses WHERE ticket_id = $1`, [id]);
    });
    if (r?.responded_at) throw new ConflictException('The client has already rated this ticket');
    if (r) await this.db.system(`UPDATE csat_responses SET score = $2, comment = $3, why = $3, theme = $5, collected_via = $6, entered_by = $7, responded_at = now() WHERE id = $1 AND company_id = $4`, [r.id, score, comment, user.companyId, why.theme, why.collected_via, user.id]);
    await tx(async () => {
      if (!r) await this.db.query(`INSERT INTO csat_responses (company_id, ticket_id, client_id, token, score, comment, why, theme, collected_via, entered_by, responded_at) VALUES ($1,$2,(SELECT client_id FROM tickets WHERE id = $2),$3,$4,$5,$5,$6,$7,$8,now())`, [this.db.companyId, id, randomBytes(18).toString('base64url'), score, comment, why.theme, why.collected_via, user.id]);
      await this.audit.record({ action: 'ticket.csat_recorded', entity: 'ticket', entityId: id, after: { score }, meta: { by: 'staff' } });
    });
    return { ticket_id: id, score, comment, theme: why.theme, collected_via: why.collected_via };
  }

  /** NPS surveys sent at milestones, answered or not. */
  async npsList() {
    return this.db.rows(
      `SELECT n.id, n.client_id, c.name AS client, n.sale_id, s.sale_no, n.milestone, n.score, n.comment, n.why, n.theme, n.collected_via, n.sent_at, n.responded_at
         FROM nps_surveys n JOIN clients c ON c.id = n.client_id JOIN sales s ON s.id = n.sale_id ORDER BY coalesce(n.responded_at, n.sent_at) DESC LIMIT 500`);
  }

  /** Milestone messages sent to clients (CX-05). */
  async notices() {
    return this.db.rows(
      `SELECT m.id, m.client_id, c.name AS client, m.sale_id, s.sale_no, m.milestone, m.channels, m.created_at
         FROM client_notifications m JOIN clients c ON c.id = m.client_id JOIN sales s ON s.id = m.sale_id ORDER BY m.created_at DESC LIMIT 200`);
  }

  /** An NPS answer a client gave staff directly. It answers the survey already sent for that purchase and milestone, or records a new one (no request transaction; see recordCsat). */
  async recordNps(i: { client_id: string; milestone: string; score: number; why: string; theme: string; collected_via: string; sale_id?: string }, user: AuthUser) {
    const tx = <T>(fn: () => Promise<T>) => this.db.runInTenant(user.companyId, user.id, fn);
    const { sale, ex } = await tx(async () => {
      await this.assertTheme(i.theme);
      const sale = await this.db.one(`SELECT id FROM sales WHERE client_id = $1 AND ($2::uuid IS NULL OR id = $2) AND status IN ('active','completed') ORDER BY created_at DESC LIMIT 1`, [i.client_id, i.sale_id ?? null]);
      if (!sale) throw new BadRequestException('This client has no purchase to ask about');
      return { sale, ex: await this.db.one(`SELECT id, responded_at FROM nps_surveys WHERE sale_id = $1 AND milestone = $2`, [sale.id, i.milestone]) };
    });
    if (ex?.responded_at) throw new ConflictException('The client has already answered this survey');
    let row = ex ? (await this.db.system(`UPDATE nps_surveys SET score = $2, comment = $3, why = $3, theme = $5, collected_via = $6, entered_by = $7, responded_at = now() WHERE id = $1 AND company_id = $4 RETURNING *`, [ex.id, i.score, i.why, user.companyId, i.theme, i.collected_via, user.id])).rows[0] : null;
    row = await tx(async () => {
      const out = row ?? await this.db.one(`INSERT INTO nps_surveys (company_id, client_id, sale_id, milestone, token, score, comment, why, theme, collected_via, entered_by, responded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,now()) RETURNING *`,
        [this.db.companyId, i.client_id, sale.id, i.milestone, randomBytes(18).toString('base64url'), i.score, i.why, i.theme, i.collected_via, user.id]);
      await this.audit.record({ action: 'nps.recorded', entity: 'sale', entityId: sale.id, after: { milestone: i.milestone, score: i.score }, meta: { by: user.id } });
      return out;
    });
    const { token, ...out } = row;
    return out;
  }

  async answerCsat(token: string, score: number, comment?: string) {
    const r = (await this.db.system(`SELECT * FROM csat_responses WHERE token = $1`, [token])).rows[0];
    if (!r) throw new NotFoundException('This survey link is not valid');
    if (r.responded_at) throw new ConflictException('Thank you, this survey has already been answered');
    await this.db.system(`UPDATE csat_responses SET score = $2, comment = $3, responded_at = now() WHERE id = $1`, [r.id, score, comment ?? null]);
    return { thanks: true };
  }

  async answerNps(token: string, score: number, comment?: string) {
    const r = (await this.db.system(`SELECT * FROM nps_surveys WHERE token = $1`, [token])).rows[0];
    if (!r) throw new NotFoundException('This survey link is not valid');
    if (r.responded_at) throw new ConflictException('Thank you, this survey has already been answered');
    await this.db.system(`UPDATE nps_surveys SET score = $2, comment = $3, responded_at = now() WHERE id = $1`, [r.id, score, comment ?? null]);
    return { thanks: true };
  }
}
