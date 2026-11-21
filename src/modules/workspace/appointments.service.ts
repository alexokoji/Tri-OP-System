import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { normalizeEmail, normalizePhone } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { MilestonesService } from '../cx/milestones.service';

export interface AppointmentInput {
  client_id?: string; lead_id?: string; visitor_name?: string; visitor_phone?: string; visitor_email?: string;
  host_id: string; attendee_ids?: string[]; title?: string; purpose?: string; date: string; time: string; duration_minutes?: number;
  mode?: 'in_person' | 'virtual' | 'phone'; location?: string; meeting_link?: string; notes?: string;
}
type Actor = { id: string };

/** Lagos is UTC+1 all year, so a booked date and time convert to an instant without a time-zone database. */
export const apptStart = (date: string, time: string) => Date.parse(`${date}T${time}:00+01:00`);
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const LIVE = `('scheduled','confirmed')`;
const MODE: Record<string, string> = { in_person: 'In person', virtual: 'Video call', phone: 'Phone call' };
const when = (date: string, time: string) => `${date} at ${time}`;
const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsTime = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Appointments: a client, a lead or any visitor books time with someone in the company. The host is told at once (in the app, and by email),
 * it appears on their calendar and can be added to Google, Outlook or Apple Calendar, the visitor is sent the details, both are reminded the
 * day before, and the host is asked to record what happened. A host cannot be booked into two overlapping appointments.
 */
@Injectable()
export class AppointmentsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private milestones: MilestonesService) {}

  readonly select = `SELECT a.*, h.full_name AS host_name, h.email AS host_email, coalesce(c.name, l.name, a.visitor_name) AS who_name, coalesce(c.phone, l.phone, a.visitor_phone) AS who_phone,
      coalesce(c.email, l.email, a.visitor_email) AS who_email, cb.full_name AS created_by_name,
      CASE WHEN a.client_id IS NOT NULL THEN 'client' WHEN a.lead_id IS NOT NULL THEN 'lead' ELSE 'visitor' END AS who_kind
      FROM appointments a JOIN users h ON h.id = a.host_id LEFT JOIN clients c ON c.id = a.client_id LEFT JOIN leads l ON l.id = a.lead_id LEFT JOIN users cb ON cb.id = a.created_by`;

  async get(id: string) {
    const r = await this.db.one(`${this.select} WHERE a.id = $1`, [id]);
    if (!r) throw new NotFoundException('Appointment not found');
    return r;
  }

  /** Who the visitor is, with the contact details we can reach them on. */
  private async person(a: any): Promise<{ name: string; first: string; phone: string | null; email: string | null; clientId: string | null }> {
    const name = a.who_name ?? a.visitor_name ?? 'there';
    let phone: string | null = null, email: string | null = null;
    if (a.client_id) { const c = await this.db.one(`SELECT phone_norm, email FROM clients WHERE id = $1`, [a.client_id]); phone = c?.phone_norm ?? null; email = c?.email ?? null; }
    else if (a.lead_id) { const l = await this.db.one(`SELECT phone_norm, email FROM leads WHERE id = $1`, [a.lead_id]); phone = l?.phone_norm ?? null; email = l?.email ?? null; }
    else { phone = normalizePhone(a.visitor_phone); email = normalizeEmail(a.visitor_email); }
    return { name, first: String(name).split(' ')[0], phone, email, clientId: a.client_id ?? null };
  }

  /** Free-text description of how to attend. */
  private how(a: any) {
    const bits = [MODE[a.mode] ?? 'In person'];
    if (a.mode === 'virtual' && a.meeting_link) bits.push(a.meeting_link);
    else if (a.location) bits.push(a.location);
    return bits.join(' · ');
  }

  private lastRun = new Map<string, number>();
  /** Call inside a request: runs the reminders unless they ran for this company in the last five minutes (servers without a background timer rely on this). */
  async remindersIfDue() {
    const id = this.db.companyId;
    if (Date.now() - (this.lastRun.get(id) ?? 0) < 5 * 60_000) return;
    this.lastRun.set(id, Date.now());
    await this.runReminders();
  }

  /** Busy times for one person on one day (the booking form shows these so nobody picks a taken time). */
  async busy(hostId: string, date: string, ignoreId?: string) {
    const rows = await this.db.rows<{ id: string; start_time: string; duration_minutes: number }>(
      `SELECT id, start_time, duration_minutes FROM appointments WHERE host_id = $1 AND scheduled_date = $2 AND status IN ${LIVE} AND ($3::uuid IS NULL OR id <> $3) ORDER BY start_time`, [hostId, date, ignoreId ?? null]);
    return rows.map((r) => ({ id: r.id, start: r.start_time, end: hhmm(minutes(r.start_time) + r.duration_minutes) }));
  }

  private async assertFree(hostId: string, date: string, time: string, duration: number, ignoreId?: string) {
    const s = minutes(time), e = s + duration;
    for (const b of await this.busy(hostId, date, ignoreId)) {
      if (s < minutes(b.end) && e > minutes(b.start)) throw new ConflictException(`That person is already booked from ${b.start} to ${b.end}. Choose another time.`);
    }
  }

  async book(input: AppointmentInput, actor: Actor) {
    const given = [input.client_id, input.lead_id].filter(Boolean).length;
    if (given > 1) throw new BadRequestException('Choose a client or a lead, not both');
    if (!given && !input.visitor_name?.trim()) throw new BadRequestException("Choose a client or lead, or enter the visitor's name");
    if (!given && !input.visitor_phone?.trim() && !input.visitor_email?.trim()) throw new BadRequestException('Add a phone number or an email so the visitor can be sent the details');
    const duration = input.duration_minutes ?? 30;
    if (apptStart(input.date, input.time) < Date.now()) throw new BadRequestException('An appointment cannot be set in the past');
    const mode = input.mode ?? 'in_person';
    if (mode === 'virtual' && input.meeting_link && !/^https?:\/\//i.test(input.meeting_link)) throw new BadRequestException('The meeting link must start with https://');
    const host = await this.db.one(`SELECT id, full_name FROM users WHERE id = $1 AND status = 'active'`, [input.host_id]);
    if (!host) throw new BadRequestException('The person to be seen is not an active user');
    const attendees = [...new Set((input.attendee_ids ?? []).filter((x) => x !== input.host_id))];
    if (attendees.length && (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE id = ANY($1::uuid[]) AND status = 'active'`, [attendees]))!.n !== attendees.length) throw new BadRequestException('One of the other attendees is not an active user');
    if (input.client_id && !(await this.db.one(`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, [input.client_id]))) throw new NotFoundException('Client not found');
    if (input.lead_id && !(await this.db.one(`SELECT 1 FROM leads WHERE id = $1 AND deleted_at IS NULL`, [input.lead_id]))) throw new NotFoundException('Lead not found');
    await this.assertFree(input.host_id, input.date, input.time, duration);

    const ref = await this.numbering.next('appointment', 'APT', { pad: 5 });
    const row = await this.db.one(
      `INSERT INTO appointments (company_id, ref, client_id, lead_id, visitor_name, visitor_phone, visitor_email, host_id, attendee_ids, title, purpose, scheduled_date, start_time, duration_minutes, mode, location, meeting_link, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
      [this.db.companyId, ref, input.client_id ?? null, input.lead_id ?? null, given ? null : input.visitor_name!.trim(), given ? null : input.visitor_phone?.trim() || null, given ? null : normalizeEmail(input.visitor_email),
        input.host_id, attendees, '', input.purpose?.trim() || null, input.date, input.time, duration, mode, input.location?.trim() || null, input.meeting_link?.trim() || null, input.notes?.trim() || null, actor.id]);
    const created = await this.get(row!.id);
    const title = input.title?.trim() || `Meeting with ${created.who_name}`;
    await this.db.query(`UPDATE appointments SET title = $2 WHERE id = $1`, [created.id, title]);
    const a = { ...created, title };

    if (a.client_id || a.lead_id) {
      await this.db.query(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id) VALUES ($1,$2,$3,'appointment',$4,$5)`,
        [this.db.companyId, a.lead_id, a.client_id, `Appointment booked with ${a.host_name}: ${when(a.scheduled_date, a.start_time)}${a.purpose ? ' (' + a.purpose + ')' : ''}`, actor.id]);
    }
    await this.audit.record({ action: 'appointment.booked', entity: 'appointment', entityId: a.id, after: { ref, who: a.who_name, host_id: a.host_id, date: a.scheduled_date, time: a.start_time } });
    // The person being seen (and anyone else invited) is told at once, in the app and by email
    await this.notifications.notify([a.host_id, ...attendees].filter((x) => x !== actor.id), {
      type: 'appointment.booked', title: `Appointment: ${a.who_name} on ${when(a.scheduled_date, a.start_time)}`, body: `${a.purpose ?? title}. ${this.how(a)}. Booked by ${a.created_by_name ?? 'a colleague'}.`, link: { appointment_id: a.id }, critical: true });
    await this.sendDetails(a, 'booked');
    return this.get(a.id);
  }

  /** Sends the visitor the details by SMS and email (whichever we hold). */
  private async sendDetails(a: any, kind: 'booked' | 'moved' | 'cancelled' | 'reminder') {
    const p = await this.person(a);
    const text = kind === 'cancelled'
      ? `Triconna: your appointment with ${a.host_name} on ${when(a.scheduled_date, a.start_time)} has been cancelled.${a.cancel_reason ? ' ' + a.cancel_reason : ''} Please call us to book another time.`
      : kind === 'reminder'
        ? `Triconna: a reminder of your appointment with ${a.host_name} on ${when(a.scheduled_date, a.start_time)}. ${this.how(a)}. Please call us if you need to change it.`
        : `Triconna: ${kind === 'moved' ? 'your appointment has been moved. It is now' : 'your appointment is booked.'} ${a.host_name}, ${when(a.scheduled_date, a.start_time)} (${a.duration_minutes} min). ${this.how(a)}. Ref ${a.ref}.`;
    if (p.phone) await this.milestones.queue({ channel: 'sms', to: p.phone, body: text, clientId: p.clientId, relatedType: 'appointment', relatedId: a.id });
    if (p.email) {
      const subject = kind === 'cancelled' ? `Appointment cancelled: ${a.ref}` : kind === 'reminder' ? `Reminder: your appointment with ${a.host_name}` : `Your appointment with ${a.host_name} (${a.ref})`;
      const body = kind === 'cancelled' ? `Hello ${p.first},\n\n${text}\n\nTriconna Real Estate`
        : `Hello ${p.first},\n\n${kind === 'moved' ? 'Your appointment has been moved.' : kind === 'reminder' ? 'This is a reminder of your appointment.' : 'Your appointment is confirmed.'}\n\nWith: ${a.host_name}\nWhen: ${when(a.scheduled_date, a.start_time)} (${a.duration_minutes} minutes)\nHow: ${this.how(a)}\n${a.purpose ? 'About: ' + a.purpose + '\n' : ''}Reference: ${a.ref}\n\nPlease call us if you need to change it.\n\nTriconna Real Estate`;
      await this.milestones.queue({ channel: 'email', to: p.email, subject, body, clientId: p.clientId, relatedType: 'appointment', relatedId: a.id });
    }
    return { sms: !!p.phone, email: !!p.email };
  }

  async resend(id: string) { return this.sendDetails(await this.get(id), 'booked'); }

  private async open(id: string) {
    const cur = await this.db.one(`SELECT * FROM appointments WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur) throw new NotFoundException('Appointment not found');
    if (!['scheduled', 'confirmed'].includes(cur.status)) throw new ConflictException(`This appointment is already ${cur.status.replace('_', ' ')}`);
    return cur;
  }

  /** Move to another time, or to another host. The host (and the visitor) are told. */
  async reschedule(id: string, patch: { date?: string; time?: string; duration_minutes?: number; host_id?: string; location?: string; meeting_link?: string; mode?: 'in_person' | 'virtual' | 'phone'; purpose?: string; notes?: string }, actor: Actor) {
    const cur = await this.open(id);
    const date = patch.date ?? cur.scheduled_date, time = patch.time ?? cur.start_time, host = patch.host_id ?? cur.host_id, dur = patch.duration_minutes ?? cur.duration_minutes;
    const moved = date !== cur.scheduled_date || time !== cur.start_time || dur !== cur.duration_minutes;
    if (moved && apptStart(date, time) < Date.now()) throw new BadRequestException('An appointment cannot be moved into the past');
    if (patch.host_id && !(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [patch.host_id]))) throw new BadRequestException('The person to be seen is not an active user');
    if (patch.meeting_link && !/^https?:\/\//i.test(patch.meeting_link)) throw new BadRequestException('The meeting link must start with https://');
    if (moved || host !== cur.host_id) await this.assertFree(host, date, time, dur, id);
    const reset = moved || host !== cur.host_id;
    await this.db.query(
      `UPDATE appointments SET scheduled_date = $2, start_time = $3, duration_minutes = $4, host_id = $5, mode = coalesce($6, mode), location = coalesce($7, location), meeting_link = coalesce($8, meeting_link),
              purpose = coalesce($9, purpose), notes = coalesce($10, notes), status = CASE WHEN $11 THEN 'scheduled' ELSE status END,
              host_reminder_sent_at = CASE WHEN $11 THEN NULL ELSE host_reminder_sent_at END, client_reminder_sent_at = CASE WHEN $11 THEN NULL ELSE client_reminder_sent_at END,
              overdue_notified_at = NULL, updated_at = now() WHERE id = $1`,
      [id, date, time, dur, host, patch.mode ?? null, patch.location ?? null, patch.meeting_link ?? null, patch.purpose ?? null, patch.notes ?? null, reset]);
    await this.audit.record({ action: 'appointment.rescheduled', entity: 'appointment', entityId: id, before: { date: cur.scheduled_date, time: cur.start_time, host_id: cur.host_id }, after: { date, time, host_id: host } });
    const a = await this.get(id);
    if (reset) {
      await this.notifications.notify([host, ...(a.attendee_ids ?? [])].filter((x: string) => x !== actor.id), {
        type: 'appointment.rescheduled', title: `Appointment ${moved ? 'moved' : 'assigned to you'}: ${a.who_name}`, body: `${when(date, time)}. ${this.how(a)}`, link: { appointment_id: id }, critical: true });
      if (host !== cur.host_id && cur.host_id !== actor.id) await this.notifications.notify([cur.host_id], { type: 'appointment.cancelled', title: `Appointment handed to ${a.host_name}: ${a.who_name}`, body: when(cur.scheduled_date, cur.start_time), link: { appointment_id: id } });
      await this.sendDetails(a, 'moved');
    }
    return a;
  }

  /** The person being seen accepts the appointment. */
  async confirm(id: string, actor: Actor) {
    const cur = await this.open(id);
    if (cur.status === 'confirmed') return this.get(id);
    await this.db.query(`UPDATE appointments SET status = 'confirmed', updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'appointment.confirmed', entity: 'appointment', entityId: id });
    const a = await this.get(id);
    if (cur.created_by && cur.created_by !== actor.id) await this.notifications.notify([cur.created_by], { type: 'appointment.confirmed', title: `${a.host_name} confirmed the appointment with ${a.who_name}`, body: when(a.scheduled_date, a.start_time), link: { appointment_id: id } });
    return a;
  }

  async cancel(id: string, reason: string, actor: Actor) {
    const cur = await this.open(id);
    await this.db.query(`UPDATE appointments SET status = 'cancelled', cancel_reason = $2, updated_at = now() WHERE id = $1`, [id, reason]);
    await this.audit.record({ action: 'appointment.cancelled', entity: 'appointment', entityId: id, meta: { reason } });
    const a = await this.get(id);
    await this.notifications.notify([cur.host_id, ...(cur.attendee_ids ?? []), cur.created_by].filter((x: string) => x && x !== actor.id), { type: 'appointment.cancelled', title: `Appointment cancelled: ${a.who_name}`, body: `${when(a.scheduled_date, a.start_time)}. ${reason}`, link: { appointment_id: id } });
    await this.sendDetails(a, 'cancelled');
    return a;
  }

  /** What happened: held, or the visitor did not come. */
  async complete(id: string, input: { outcome: string; no_show?: boolean }, actor: Actor) {
    const cur = await this.open(id);
    await this.db.query(`UPDATE appointments SET status = $2, outcome = $3, completed_at = now(), updated_at = now() WHERE id = $1`, [id, input.no_show ? 'no_show' : 'completed', input.outcome]);
    await this.audit.record({ action: input.no_show ? 'appointment.no_show' : 'appointment.completed', entity: 'appointment', entityId: id });
    if (cur.lead_id || cur.client_id) {
      await this.db.query(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id) VALUES ($1,$2,$3,'appointment',$4,$5)`,
        [this.db.companyId, cur.lead_id, cur.client_id, `Appointment ${input.no_show ? 'missed' : 'held'}: ${input.outcome}`, actor.id]);
      if (cur.lead_id) await this.db.query(`UPDATE leads SET last_activity_at = now() WHERE id = $1`, [cur.lead_id]);
      if (cur.client_id && !input.no_show) await this.db.query(`UPDATE clients SET last_contact_at = GREATEST(coalesce(last_contact_at, 'epoch'::timestamptz), now()) WHERE id = $1`, [cur.client_id]);   // a held meeting is contact
    }
    return this.get(id);
  }

  /**
   * Reminders, each sent once: the host and attendees (in the app and by email) and the visitor (SMS and email) the day before;
   * the host is asked to record what happened when an appointment is over and still open. Safe to run often.
   */
  async runReminders(now = Date.now()): Promise<{ reminded: number; chased: number }> {
    const rows = await this.db.rows(`${this.select} WHERE a.status IN ${LIVE} AND (a.host_reminder_sent_at IS NULL OR a.overdue_notified_at IS NULL) AND a.scheduled_date BETWEEN (current_date - 3) AND (current_date + 3)`);
    let reminded = 0, chased = 0;
    for (const a of rows) {
      const at = apptStart(a.scheduled_date, a.start_time);
      const hoursTo = (at - now) / 3_600_000;
      if (!a.host_reminder_sent_at && hoursTo <= 24 && hoursTo > 0) {
        await this.notifications.notify([a.host_id, ...(a.attendee_ids ?? [])], { type: 'appointment.reminder', title: `Coming up: ${a.who_name}`, body: `${when(a.scheduled_date, a.start_time)}. ${this.how(a)}`, link: { appointment_id: a.id }, critical: true });
        if (!a.client_reminder_sent_at) { await this.sendDetails(a, 'reminder'); await this.db.query(`UPDATE appointments SET client_reminder_sent_at = now() WHERE id = $1`, [a.id]); }
        await this.db.query(`UPDATE appointments SET host_reminder_sent_at = now() WHERE id = $1`, [a.id]);
        reminded++;
      }
      const endsAt = at + a.duration_minutes * 60_000;
      if (!a.overdue_notified_at && now - endsAt > 3_600_000) {
        await this.notifications.notify([a.host_id], { type: 'appointment.overdue', title: `Record what happened with ${a.who_name}`, body: when(a.scheduled_date, a.start_time), link: { appointment_id: a.id } });
        await this.db.query(`UPDATE appointments SET overdue_notified_at = now() WHERE id = $1`, [a.id]);
        chased++;
      }
    }
    return { reminded, chased };
  }

  // ---------- calendar files (iCalendar) ----------

  /** One VEVENT. Opens in Google Calendar, Outlook and Apple Calendar. */
  private vevent(a: any) {
    const start = apptStart(a.scheduled_date, a.start_time), end = start + a.duration_minutes * 60_000;
    const lines = ['BEGIN:VEVENT', `UID:${a.id}@tri-op`, `DTSTAMP:${icsTime(Date.now())}`, `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(end)}`,
      `SUMMARY:${icsEscape(a.title)}`, `DESCRIPTION:${icsEscape([a.purpose, `With: ${a.host_name}`, `Visitor: ${a.who_name}${a.who_phone ? ' ' + a.who_phone : ''}`, a.mode === 'virtual' && a.meeting_link ? `Link: ${a.meeting_link}` : '', `Ref ${a.ref}`].filter(Boolean).join('\n'))}`,
      `STATUS:${a.status === 'cancelled' ? 'CANCELLED' : a.status === 'confirmed' ? 'CONFIRMED' : 'TENTATIVE'}`];
    const loc = a.mode === 'virtual' ? a.meeting_link : a.location;
    if (loc) lines.push(`LOCATION:${icsEscape(loc)}`);
    lines.push('BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(a.title)}`, 'END:VALARM', 'END:VEVENT');
    return lines.join('\r\n');
  }
  private calendar(events: any[], name: string) {
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Triconna//Tri-OP Appointments//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsEscape(name)}`, 'X-WR-TIMEZONE:Africa/Lagos', ...events.map((a) => this.vevent(a)), 'END:VCALENDAR', ''].join('\r\n');
  }
  async ics(id: string) { const a = await this.get(id); return { name: `${a.ref}.ics`, body: this.calendar([a], 'Triconna appointment') }; }

  /** Everything this person is hosting or invited to (the feed their calendar app subscribes to). */
  async feed(userId: string) {
    const rows = await this.db.rows(`${this.select} WHERE (a.host_id = $1 OR $1 = ANY(a.attendee_ids)) AND a.status <> 'cancelled' AND a.scheduled_date >= current_date - 30 ORDER BY a.scheduled_date, a.start_time`, [userId]);
    return this.calendar(rows, 'Tri-OP appointments');
  }

  private sign(userId: string) { return createHmac('sha256', cfg.jwtSecret).update(`appointments-feed:${userId}`).digest('hex').slice(0, 32); }
  /** The private address a person adds to their calendar app. Anyone holding it can read their appointments, so it is only shown to them. */
  feedToken(userId: string) { return `${userId}.${this.sign(userId)}`; }
  /** Returns the user id when the token is genuine. */
  checkToken(token: string): string | null {
    const parts = String(token).replace(/\.ics$/, '').split('.');
    const [uid, sig] = parts;
    if (parts.length !== 2 || !uid || !sig || !/^[0-9a-f-]{36}$/.test(uid)) return null;
    const want = Buffer.from(this.sign(uid)), got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got) ? uid : null;
  }
}

/** Sends appointment reminders every five minutes on a server that stays up. */
@Injectable()
export class AppointmentsBackground implements OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger('AppointmentJobs');
  private timer?: NodeJS.Timeout;
  constructor(private db: DbService, private svc: AppointmentsService) {}
  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.APPOINTMENT_JOBS === 'off') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e?.stack || String(e))), 5 * 60_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async tick() { for (const c of (await this.db.system<{ id: string }>(`SELECT id FROM companies`)).rows) await this.db.runInTenant(c.id, undefined, () => this.svc.runReminders()); }
}
