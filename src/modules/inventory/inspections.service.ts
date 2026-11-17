import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { MilestonesService } from '../cx/milestones.service';
import { CrmService } from '../crm/crm.service';

export interface BookInput { lead_id?: string; client_id?: string; estate_id: string; plot_id?: string; date: string; time: string; officer_id?: string; notes?: string; mode?: 'physical' | 'virtual'; source?: string; interest_plot_ids?: string[] }

/** Letters and digits that cannot be mistaken for each other when read out or typed (no 0, O, 1, I, L). */
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export type InspectionResult = 'interested' | 'undecided' | 'not_interested';

/** Lagos is UTC+1 all year, so a booked date and time convert to an instant without a time-zone database. */
export const instant = (date: string, time: string) => Date.parse(`${date}T${time}:00+01:00`);
const when = (date: string, time: string) => `${date} at ${time}`;

/**
 * INV-09: site inspections booked from a lead or a client, with a calendar, an assigned officer, reminders and a recorded outcome.
 * Booking moves a new lead to Inspection; recording the outcome moves it on (or closes it) and logs the visit on the lead or client.
 */
@Injectable()
export class InspectionsService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private milestones: MilestonesService, private crm: CrmService) {}

  private readonly select = `SELECT i.*, e.name AS estate_name, p.plot_number, coalesce(l.name, c.name) AS who_name, coalesce(l.phone, c.phone) AS who_phone,
      u.full_name AS officer_name FROM site_inspections i JOIN estates e ON e.id = i.estate_id LEFT JOIN plots p ON p.id = i.plot_id
      LEFT JOIN leads l ON l.id = i.lead_id LEFT JOIN clients c ON c.id = i.client_id LEFT JOIN users u ON u.id = i.officer_id`;

  /** A new inspection code like INS-K7M2-Q9XA. Each inspection has its own, and it never repeats. */
  async newCode(): Promise<string> {
    for (let i = 0; i < 20; i++) {
      const pick = (n: number) => Array.from(randomBytes(n), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
      const code = `INS-${pick(4)}-${pick(4)}`;
      if (!(await this.db.one(`SELECT 1 FROM site_inspections WHERE inspection_code = $1`, [code]))) return code;
    }
    throw new ConflictException('Could not make an inspection code. Try again.');
  }

  /** Sends the person their code by SMS and by email (whichever contact details we hold). Safe to call again to resend. */
  async sendCode(id: string): Promise<{ sms: boolean; email: boolean }> {
    const r: any = await this.db.one(`${this.select} WHERE i.id = $1`, [id]);
    if (!r) throw new NotFoundException('Inspection not found');
    const person: any = r.client_id ? await this.db.one(`SELECT id, name, phone_norm, email FROM clients WHERE id = $1`, [r.client_id]) : await this.db.one(`SELECT id, name, phone_norm, email FROM leads WHERE id = $1`, [r.lead_id]);
    const first = String(person?.name ?? 'there').split(' ')[0];
    const how = r.mode === 'virtual' ? 'virtual inspection' : 'site inspection';
    const line = `${r.estate_name}, ${r.scheduled_date} at ${r.scheduled_time} (${how})`;
    let sms = false, email = false;
    if (person?.phone_norm) { await this.milestones.queue({ channel: 'sms', to: person.phone_norm, body: `Triconna: your inspection code is ${r.inspection_code} for ${line}. Keep it safe: you will need it to make payment.`, clientId: r.client_id, relatedType: 'inspection_code', relatedId: id }); sms = true; }
    if (person?.email) {
      await this.milestones.queue({ channel: 'email', to: person.email, subject: `Your Triconna inspection code ${r.inspection_code}`, clientId: r.client_id, relatedType: 'inspection_code', relatedId: id,
        body: `Hello ${first},\n\nThank you for booking an inspection with Triconna.\n\nInspection code: ${r.inspection_code}\nEstate: ${r.estate_name}\nWhen: ${r.scheduled_date} at ${r.scheduled_time}\nType: ${how}\n\nKeep this code safe. When you are ready to buy, enter it on the Make payment page: it brings up your details and the plots you chose, and shows that your inspection is done.\n\nTriconna Real Estate` });
      email = true;
    }
    if (sms || email) await this.db.query(`UPDATE site_inspections SET code_sent_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'inspection.code_sent', entity: 'inspection', entityId: id, meta: { sms, email } });
    return { sms, email };
  }

  async get(id: string) {
    const r = await this.db.one(`${this.select} WHERE i.id = $1`, [id]);
    if (!r) throw new NotFoundException('Inspection not found');
    return r;
  }

  async book(input: BookInput, actor: { id: string }) {
    if (!input.lead_id && !input.client_id) throw new BadRequestException('Choose a lead or a client');
    if (input.date < today()) throw new BadRequestException('An inspection cannot be booked in the past');
    const estate = await this.db.one(`SELECT id, name FROM estates WHERE id = $1`, [input.estate_id]);
    if (!estate) throw new NotFoundException('Estate not found');
    if (input.plot_id && !(await this.db.one(`SELECT 1 FROM plots WHERE id = $1 AND estate_id = $2`, [input.plot_id, input.estate_id]))) throw new BadRequestException('That plot is not in this estate');
    const lead = input.lead_id ? await this.db.one(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL`, [input.lead_id]) : null;
    if (input.lead_id && !lead) throw new NotFoundException('Lead not found');
    const client = input.client_id ? await this.db.one(`SELECT * FROM clients WHERE id = $1 AND deleted_at IS NULL`, [input.client_id]) : null;
    if (input.client_id && !client) throw new NotFoundException('Client not found');
    // A booking made by the website has no person behind it: the lead's officer takes it, or it waits for one to be assigned.
    const officer = input.officer_id ?? lead?.assigned_to ?? client?.assigned_officer_id ?? (input.source === 'website' ? null : actor.id);
    if (officer && !(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [officer]))) throw new BadRequestException('The assigned officer is not an active user');
    // the same officer cannot be in two places at once (a visitor choosing a time on the website is not refused for it)
    const clash = officer && input.source !== 'website' ? await this.db.one(`SELECT 1 FROM site_inspections WHERE officer_id = $1 AND scheduled_date = $2 AND scheduled_time = $3 AND status = 'scheduled'`, [officer, input.date, input.time]) : null;
    if (clash) throw new ConflictException('That officer already has an inspection at this time');

    const row = await this.db.one(
      `INSERT INTO site_inspections (company_id, lead_id, client_id, estate_id, plot_id, scheduled_date, scheduled_time, officer_id, notes, created_by, inspection_code, mode, source, interest_plot_ids)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [this.db.companyId, input.lead_id ?? null, input.client_id ?? null, input.estate_id, input.plot_id ?? null, input.date, input.time, officer, input.notes ?? null, actor.id, await this.newCode(), input.mode ?? 'physical', input.source ?? 'staff', input.interest_plot_ids ?? []]);
    const who = lead?.name ?? client!.name;
    if (lead && ['new', 'contacted'].includes(lead.stage_key)) await this.crm.changeStage(lead.id, 'inspection', `Site inspection booked for ${when(input.date, input.time)}`, actor.id);
    if (lead) await this.db.query(`UPDATE leads SET last_activity_at = now() WHERE id = $1`, [lead.id]);
    await this.db.query(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id) VALUES ($1,$2,$3,'inspection',$4,$5)`,
      [this.db.companyId, lead?.id ?? null, client?.id ?? lead?.client_id ?? null, `Site inspection booked: ${estate.name}, ${when(input.date, input.time)}`, actor.id]);
    await this.audit.record({ action: 'inspection.booked', entity: 'inspection', entityId: row!.id, after: { who, estate: estate.name, date: input.date, time: input.time, officer_id: officer } });
    await this.sendCode(row!.id);
    if (officer && officer !== actor.id) {
      await this.notifications.notify([officer], { type: 'inspection.booked', title: `Site inspection booked: ${who}`, body: `${estate.name}, ${when(input.date, input.time)}`, link: { inspection_id: row!.id } });
    }
    return this.get(row!.id);
  }

  /** Move a scheduled inspection to another time or officer. */
  async reschedule(id: string, patch: { date?: string; time?: string; officer_id?: string; notes?: string }, actor: { id: string }) {
    const cur = await this.db.one(`SELECT * FROM site_inspections WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur) throw new NotFoundException('Inspection not found');
    if (cur.status !== 'scheduled') throw new ConflictException(`This inspection is already ${cur.status}`);
    const date = patch.date ?? cur.scheduled_date, time = patch.time ?? cur.scheduled_time, officer = patch.officer_id ?? cur.officer_id;
    if (patch.date && patch.date < today()) throw new BadRequestException('An inspection cannot be moved into the past');
    if (patch.officer_id && !(await this.db.one(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [patch.officer_id]))) throw new BadRequestException('The assigned officer is not an active user');
    const clash = await this.db.one(`SELECT 1 FROM site_inspections WHERE officer_id = $1 AND scheduled_date = $2 AND scheduled_time = $3 AND status = 'scheduled' AND id <> $4`, [officer, date, time, id]);
    if (clash) throw new ConflictException('That officer already has an inspection at this time');
    const moved = date !== cur.scheduled_date || time !== cur.scheduled_time;
    await this.db.query(`UPDATE site_inspections SET scheduled_date = $2, scheduled_time = $3, officer_id = $4, notes = coalesce($5, notes), reminder_sent_at = CASE WHEN $6 THEN NULL ELSE reminder_sent_at END, overdue_notified_at = NULL WHERE id = $1`,
      [id, date, time, officer, patch.notes ?? null, moved]);
    await this.audit.record({ action: 'inspection.rescheduled', entity: 'inspection', entityId: id, before: { date: cur.scheduled_date, time: cur.scheduled_time, officer_id: cur.officer_id }, after: { date, time, officer_id: officer } });
    const r = await this.get(id);
    if (officer && officer !== actor.id && (moved || officer !== cur.officer_id)) {
      await this.notifications.notify([officer], { type: 'inspection.rescheduled', title: `Site inspection ${moved ? 'moved' : 'assigned to you'}: ${r.who_name}`, body: `${r.estate_name}, ${when(date, time)}`, link: { inspection_id: id } });
    }
    return r;
  }

  async cancel(id: string, reason: string, actor: { id: string }) {
    const cur = await this.db.one(`SELECT * FROM site_inspections WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur) throw new NotFoundException('Inspection not found');
    if (cur.status !== 'scheduled') throw new ConflictException(`This inspection is already ${cur.status}`);
    await this.db.query(`UPDATE site_inspections SET status = 'cancelled', cancel_reason = $2 WHERE id = $1`, [id, reason]);
    await this.audit.record({ action: 'inspection.cancelled', entity: 'inspection', entityId: id, meta: { reason } });
    if (cur.officer_id && cur.officer_id !== actor.id) {
      const r = await this.get(id);
      await this.notifications.notify([cur.officer_id], { type: 'inspection.cancelled', title: `Site inspection cancelled: ${r.who_name}`, body: reason, link: { inspection_id: id } });
    }
    return this.get(id);
  }

  /**
   * Records what happened. The lead moves on the pipeline: interested goes to Negotiation, undecided stays at Inspection with a follow-up in two days,
   * not interested is closed as Lost with the outcome as the reason. The visit is logged on the lead or client.
   */
  async recordOutcome(id: string, input: { outcome: string; result?: InspectionResult }, actor: { id: string }) {
    const cur = await this.db.one(`SELECT * FROM site_inspections WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur) throw new NotFoundException('Inspection not found');
    if (cur.status !== 'scheduled') throw new ConflictException(`This inspection is already ${cur.status}`);
    const result = input.result ?? 'interested';
    await this.db.query(`UPDATE site_inspections SET status = 'completed', result = $2, outcome = $3, completed_at = now(), completed_by = $4 WHERE id = $1`, [id, result, input.outcome, actor.id]);
    let moved: string | null = null;
    if (cur.lead_id) {
      const lead = await this.db.one(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [cur.lead_id]);
      if (lead && !['won', 'lost'].includes(lead.stage_key)) {
        if (result === 'interested' && ['new', 'contacted', 'inspection'].includes(lead.stage_key)) { await this.crm.changeStage(lead.id, 'negotiation', `Inspection outcome: ${input.outcome}`, actor.id); moved = 'negotiation'; }
        else if (result === 'not_interested') { await this.crm.changeStage(lead.id, 'lost', input.outcome, actor.id); moved = 'lost'; }
        else if (result === 'undecided') {
          if (['new', 'contacted'].includes(lead.stage_key)) { await this.crm.changeStage(lead.id, 'inspection', 'Inspection done, client undecided', actor.id); moved = 'inspection'; }
          await this.db.query(`UPDATE leads SET next_followup_at = now() + interval '2 days' WHERE id = $1`, [lead.id]);
        }
        await this.db.query(`UPDATE leads SET last_activity_at = now() WHERE id = $1`, [lead.id]);
      }
    }
    await this.db.query(`INSERT INTO interactions (company_id, lead_id, client_id, type, summary, actor_id) VALUES ($1,$2,$3,'visit',$4,$5)`,
      [this.db.companyId, cur.lead_id, cur.client_id, `Site inspection: ${input.outcome}`, actor.id]);
    await this.audit.record({ action: 'inspection.completed', entity: 'inspection', entityId: id, meta: { result, lead_moved_to: moved } });
    return { ...(await this.get(id)), lead_moved_to: moved };
  }

  /**
   * Reminders: the officer is told the day before; the person visiting gets a text the day before; an inspection still open after its time
   * prompts the officer to record the outcome. Each is sent once. Safe to run often.
   */
  async runReminders(now = Date.now()): Promise<{ reminded: number; chased: number }> {
    const rows = await this.db.rows(
      `${this.select} WHERE i.status = 'scheduled' AND (i.reminder_sent_at IS NULL OR i.overdue_notified_at IS NULL) AND i.scheduled_date BETWEEN (current_date - 3) AND (current_date + 3)`);
    let reminded = 0, chased = 0;
    for (const r of rows) {
      const at = instant(r.scheduled_date, r.scheduled_time);
      const hoursTo = (at - now) / 3_600_000;
      if (!r.reminder_sent_at && hoursTo <= 24 && hoursTo > 0) {
        if (r.officer_id) await this.notifications.notify([r.officer_id], { type: 'inspection.reminder', title: `Site inspection coming up: ${r.who_name}`, body: `${r.estate_name}, ${when(r.scheduled_date, r.scheduled_time)}`, link: { inspection_id: r.id } });
        const phone = r.client_id ? (await this.db.one(`SELECT phone_norm, id FROM clients WHERE id = $1`, [r.client_id])) : (await this.db.one(`SELECT phone_norm FROM leads WHERE id = $1`, [r.lead_id]));
        if (phone?.phone_norm) {
          await this.milestones.queue({ channel: 'sms', to: phone.phone_norm, body: `Triconna: a reminder of your site inspection at ${r.estate_name} on ${when(r.scheduled_date, r.scheduled_time)}. Please call us if you need to change it.`, clientId: r.client_id, relatedType: 'inspection', relatedId: r.id });
        }
        await this.db.query(`UPDATE site_inspections SET reminder_sent_at = now() WHERE id = $1`, [r.id]);
        reminded++;
      }
      if (!r.overdue_notified_at && hoursTo < -2 && r.officer_id) {
        await this.notifications.notify([r.officer_id], { type: 'inspection.overdue', title: `Record the outcome of the inspection with ${r.who_name}`, body: `${r.estate_name}, ${when(r.scheduled_date, r.scheduled_time)}`, link: { inspection_id: r.id } });
        await this.db.query(`UPDATE site_inspections SET overdue_notified_at = now() WHERE id = $1`, [r.id]);
        chased++;
      }
    }
    return { reminded, chased };
  }
}
