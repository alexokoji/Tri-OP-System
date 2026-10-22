import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { today } from '../../common/util';
import { HrService } from './hr.service';

/** The four people who sign an exit slip off, and the checklist owner each one answers for. */
export const CLEARANCE_ITEMS = ['HR', 'IT', 'Finance', 'Line manager'] as const;
export type ClearanceItem = typeof CLEARANCE_ITEMS[number];
const OWNER_OF: Record<ClearanceItem, string> = { HR: 'hr', IT: 'it', Finance: 'finance', 'Line manager': 'line manager' };

export type CardsState = 'issued' | 'returned' | 'not_applicable';

/**
 * HR-08 Exit access control (TRC-OPS-POL-004): the digital authorisation slip, card issue and return, the HR exit log,
 * the exceptions register and the monthly compliance report. Starting a slip starts the offboarding checklist, whose tasks
 * for HR, IT, Finance and the line manager must be finished before that clearance can be ticked.
 */
@Injectable()
export class ExitAccessService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService, private hr: HrService) {}

  // ───────── Reading ─────────

  private static SELECT = `s.*, e.full_name AS employee_name, e.employee_no, e.user_id AS employee_user_id, d.name AS department, e.status AS employee_status,
      (SELECT count(*)::int FROM exit_cards c WHERE c.slip_id = s.id) AS cards_total,
      (SELECT count(*)::int FROM exit_cards c WHERE c.slip_id = s.id AND c.status = 'issued') AS cards_issued,
      (SELECT count(*)::int FROM exit_cards c WHERE c.slip_id = s.id AND c.status = 'lost') AS cards_lost,
      (SELECT count(*)::int FROM exit_exceptions x WHERE x.slip_id = s.id AND x.status = 'open') AS open_exceptions`;

  private shape(r: any) {
    const cards = r.cards_total === 0 ? 'not_applicable' : r.cards_issued > 0 ? 'issued' : r.cards_lost > 0 ? 'lost' : 'returned';
    return { ...r, cards, clearance_done: CLEARANCE_ITEMS.filter((i) => r.clearance?.[i]) };
  }

  async list(q: { status?: string; month?: string }) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.status) { p.push(q.status); w.push(`s.status = $${p.length}`); }
    if (q.month) { p.push(q.month); w.push(`to_char(s.last_day, 'YYYY-MM') = $${p.length}`); }
    const rows = await this.db.rows(`SELECT ${ExitAccessService.SELECT} FROM exit_slips s JOIN employees e ON e.id = s.employee_id LEFT JOIN departments d ON d.id = e.department_id WHERE ${w.join(' AND ')} ORDER BY s.last_day DESC, s.created_at DESC LIMIT 500`, p);
    return rows.map((r) => this.shape(r));
  }

  async require(id: string) {
    const r = await this.db.one(`SELECT ${ExitAccessService.SELECT} FROM exit_slips s JOIN employees e ON e.id = s.employee_id LEFT JOIN departments d ON d.id = e.department_id WHERE s.id = $1`, [id]);
    if (!r) throw new NotFoundException('Exit slip not found');
    return this.shape(r);
  }

  /** Offboarding checklist tasks grouped by who answers for them, so the slip shows what is still outstanding for each clearance. */
  private async checklistFor(employeeId: string) {
    const tasks = await this.db.rows(
      `SELECT t.id, t.title, t.status, t.due_at, t.description, u.full_name AS assignee FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.deleted_at IS NULL AND t.linked_type = 'employee' AND t.linked_id = $1 AND t.title LIKE '[Offboarding]%' ORDER BY t.due_at, t.title`, [employeeId]);
    const out: Record<string, { total: number; done: number; open: { id: string; title: string; assignee: string | null }[] }> = {};
    for (const item of CLEARANCE_ITEMS) {
      const mine = tasks.filter((t: any) => (t.description ?? '').toLowerCase() === `owner: ${OWNER_OF[item]}`);
      out[item] = { total: mine.length, done: mine.filter((t: any) => t.status === 'done' || t.status === 'cancelled').length,
        open: mine.filter((t: any) => t.status !== 'done' && t.status !== 'cancelled').map((t: any) => ({ id: t.id, title: t.title, assignee: t.assignee })) };
    }
    return out;
  }

  async detail(id: string) {
    const s = await this.require(id);
    const [cards, exceptions, checklist] = await Promise.all([
      this.db.rows(`SELECT c.*, u.full_name AS received_by_name FROM exit_cards c LEFT JOIN users u ON u.id = c.received_by WHERE c.slip_id = $1 ORDER BY c.created_at`, [id]),
      this.db.rows(`SELECT * FROM exit_exceptions WHERE slip_id = $1 ORDER BY created_at`, [id]),
      this.checklistFor(s.employee_id),
    ]);
    const names = await this.db.rows<{ id: string; full_name: string }>(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [[s.issued_by, s.access_revoked_by, s.completed_by, ...Object.values(s.clearance ?? {}).map((c: any) => c.by)].filter(Boolean)]);
    const nm = (u?: string | null) => names.find((x) => x.id === u)?.full_name ?? null;
    return { ...s, cards_list: cards, exceptions, checklist, issued_by_name: nm(s.issued_by), access_revoked_by_name: nm(s.access_revoked_by), completed_by_name: nm(s.completed_by),
      clearance_detail: Object.fromEntries(CLEARANCE_ITEMS.map((i) => [i, s.clearance?.[i] ? { by: s.clearance[i].by, by_name: nm(s.clearance[i].by), at: s.clearance[i].at } : null])) };
  }

  // ───────── Issuing and changing a slip ─────────

  async issue(input: { employee_id: string; last_day: string; reason?: string; cards?: CardsState }, user: AuthUser) {
    const e = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [input.employee_id]);
    if (!e) throw new NotFoundException('Employee not found');
    if (e.status === 'exited') throw new ConflictException('This employee has already exited');
    if (input.last_day < e.start_date) throw new BadRequestException('The last day cannot be before the start date');
    if (await this.db.one(`SELECT 1 FROM exit_slips WHERE employee_id = $1 AND status = 'in_progress'`, [e.id])) throw new ConflictException('There is already an open exit slip for this employee');
    const reason = input.reason?.trim() || 'Exit access slip';
    // Recording the exit and starting the offboarding checklist (HR-05) is shared with the offboarding action
    if (e.status === 'active') await this.hr.startExit(e.id, input.last_day, reason.length >= 3 ? reason : 'Exit', user.id);
    else {
      await this.db.query(`UPDATE employees SET end_date = $2 WHERE id = $1`, [e.id, input.last_day]);
      const started = await this.db.one(`SELECT 1 FROM tasks WHERE deleted_at IS NULL AND linked_type = 'employee' AND linked_id = $1 AND title LIKE '[Offboarding]%'`, [e.id]);
      if (!started) await this.hr.startChecklist(e.id, 'offboarding', user.id);
    }
    const no = await this.numbering.next('exit_slip', 'EXS', { pad: 4 });
    const s = await this.db.one(`INSERT INTO exit_slips (company_id, slip_no, employee_id, last_day, reason, issued_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [this.db.companyId, no, e.id, input.last_day, reason, user.id]);
    const cards = input.cards ?? 'not_applicable';
    if (cards === 'issued' || cards === 'returned') await this.addCardRow(s.id, 'Access card', null, cards, user.id);
    await this.audit.record({ action: 'exit_slip.issued', entity: 'exit_slip', entityId: s.id, after: { slip_no: no, employee: e.full_name, last_day: input.last_day, cards } });
    const line = e.line_manager_id ? await this.db.one(`SELECT user_id FROM employees WHERE id = $1`, [e.line_manager_id]) : null;
    await this.notifications.notify([line?.user_id], { type: 'hr.exit_slip', title: `Exit slip ${no}: ${e.full_name} leaves on ${input.last_day}`, body: 'Your handover and clearance tasks are on your task list.', link: { employee_id: e.id } });
    await this.notifications.notifyRole('hr_officer', { type: 'hr.exit_slip', title: `Exit slip ${no} issued for ${e.full_name}`, link: { employee_id: e.id } });
    return this.detail(s.id);
  }

  private async addCardRow(slipId: string, type: string, no: string | null, status: 'issued' | 'returned', userId: string) {
    return this.db.one(
      `INSERT INTO exit_cards (company_id, slip_id, card_type, card_no, status, issued_on, returned_on, received_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, slipId, type, no, status, today(), status === 'returned' ? today() : null, status === 'returned' ? userId : null]);
  }

  private async open(id: string) {
    const s = await this.db.one(`SELECT * FROM exit_slips WHERE id = $1 FOR UPDATE`, [id]);
    if (!s) throw new NotFoundException('Exit slip not found');
    if (s.status !== 'in_progress') throw new ConflictException(`This slip is ${s.status}`);
    return s;
  }

  async setClearance(id: string, item: string, done: boolean, user: AuthUser) {
    if (!(CLEARANCE_ITEMS as readonly string[]).includes(item)) throw new BadRequestException(`Clearance is one of: ${CLEARANCE_ITEMS.join(', ')}`);
    const s = await this.open(id);
    if (done) {
      const mine = (await this.checklistFor(s.employee_id))[item];
      if (mine.open.length) throw new ConflictException(`${mine.open.length} offboarding task(s) for ${item} are still open: ${mine.open.map((t) => t.title.replace(/^\[Offboarding\]\s*/, '').split(':')[0]).join(', ')}`);
    }
    const clearance = { ...(s.clearance ?? {}) };
    if (done) clearance[item] = { by: user.id, at: new Date().toISOString() }; else delete clearance[item];
    await this.db.query(`UPDATE exit_slips SET clearance = $2 WHERE id = $1`, [id, JSON.stringify(clearance)]);
    await this.audit.record({ action: done ? 'exit_slip.cleared' : 'exit_slip.clearance_removed', entity: 'exit_slip', entityId: id, meta: { item, slip_no: s.slip_no } });
    return this.detail(id);
  }

  async setCards(id: string, state: CardsState, user: AuthUser) {
    const s = await this.open(id);
    const cards = await this.db.rows(`SELECT * FROM exit_cards WHERE slip_id = $1`, [id]);
    if (state === 'returned') {
      if (!cards.length) await this.addCardRow(id, 'Access card', null, 'returned', user.id);
      else await this.db.query(`UPDATE exit_cards SET status = 'returned', returned_on = current_date, received_by = $2 WHERE slip_id = $1 AND status = 'issued'`, [id, user.id]);
    } else if (state === 'issued') {
      if (!cards.length) await this.addCardRow(id, 'Access card', null, 'issued', user.id);
      else if (!cards.some((c: any) => c.status === 'issued')) throw new ConflictException('Those cards were returned. Add a card to issue another.');
    } else if (cards.length) throw new ConflictException('Cards are recorded against this slip. Return them instead.');
    await this.audit.record({ action: 'exit_slip.cards_updated', entity: 'exit_slip', entityId: id, meta: { state, slip_no: s.slip_no } });
    return this.detail(id);
  }

  async addCard(id: string, input: { card_type?: string; card_no?: string }, user: AuthUser) {
    const s = await this.open(id);
    const c = await this.addCardRow(id, input.card_type?.trim() || 'Access card', input.card_no?.trim() || null, 'issued', user.id);
    await this.audit.record({ action: 'exit_slip.card_issued', entity: 'exit_slip', entityId: id, meta: { slip_no: s.slip_no, card_type: c.card_type, card_no: c.card_no } });
    return this.detail(id);
  }

  async returnCard(id: string, cardId: string, input: { lost?: boolean; note?: string }, user: AuthUser) {
    const s = await this.open(id);
    const c = await this.db.one(`SELECT * FROM exit_cards WHERE id = $1 AND slip_id = $2`, [cardId, id]);
    if (!c) throw new NotFoundException('Card not found on this slip');
    if (c.status !== 'issued') throw new ConflictException(`That card is already ${c.status}`);
    await this.db.query(`UPDATE exit_cards SET status = $3, returned_on = current_date, received_by = $4, note = coalesce($5, note) WHERE id = $1 AND slip_id = $2`, [cardId, id, input.lost ? 'lost' : 'returned', user.id, input.note ?? null]);
    await this.audit.record({ action: input.lost ? 'exit_slip.card_lost' : 'exit_slip.card_returned', entity: 'exit_slip', entityId: id, meta: { slip_no: s.slip_no, card_type: c.card_type, card_no: c.card_no } });
    return this.detail(id);
  }

  /** Revoking access switches the employee's Tri-OP login off; setting it back to active turns it on again while the person is still employed. */
  async setAccess(id: string, access: 'active' | 'revoked', user: AuthUser) {
    const s = await this.open(id);
    const e = await this.db.one(`SELECT user_id, full_name FROM employees WHERE id = $1`, [s.employee_id]);
    if (s.access === access) return this.detail(id);
    if (e?.user_id === user.id) throw new ConflictException('You cannot change access to your own login');
    await this.db.query(`UPDATE exit_slips SET access = $2, access_revoked_at = CASE WHEN $2 = 'revoked' THEN now() END, access_revoked_by = CASE WHEN $2 = 'revoked' THEN $3::uuid END WHERE id = $1`, [id, access, user.id]);
    if (e?.user_id) {
      await this.db.query(`UPDATE users SET status = $2 WHERE id = $1`, [e.user_id, access === 'revoked' ? 'disabled' : 'active']);
    }
    await this.audit.record({ action: access === 'revoked' ? 'exit_slip.access_revoked' : 'exit_slip.access_restored', entity: 'exit_slip', entityId: id, meta: { slip_no: s.slip_no, employee: e?.full_name, login_changed: !!e?.user_id } });
    return this.detail(id);
  }

  /** Completing the exit needs every clearance. Cards not back or access not revoked do not block it; they go into the exceptions register. */
  async complete(id: string, user: AuthUser) {
    const s = await this.open(id);
    const missing = CLEARANCE_ITEMS.filter((i) => !s.clearance?.[i]);
    if (missing.length) throw new UnprocessableEntityException(`Every clearance box must be ticked first. Still to clear: ${missing.join(', ')}.`);
    const e = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [s.employee_id]);
    const cards = await this.db.rows(`SELECT * FROM exit_cards WHERE slip_id = $1`, [id]);
    const raised: string[] = [];
    const raise = async (reason: string) => {
      await this.db.query(`INSERT INTO exit_exceptions (company_id, slip_id, employee_id, who, reason, auto, logged_by) VALUES ($1,$2,$3,$4,$5,true,$6)`, [this.db.companyId, id, s.employee_id, e.full_name, reason, user.id]);
      raised.push(reason);
    };
    if (cards.some((c: any) => c.status === 'issued')) await raise('Cards not returned');
    if (cards.some((c: any) => c.status === 'lost')) await raise('Card reported lost');
    if (s.access !== 'revoked') await raise('Access not revoked');
    await this.db.query(`UPDATE exit_slips SET status = 'completed', completed_at = now(), completed_by = $2 WHERE id = $1`, [id, user.id]);
    // The person is marked exited once their last day has come; an earlier completion waits for the nightly job to finalise it.
    const done = s.last_day <= today();
    if (done) {
      await this.db.query(`UPDATE employees SET status = 'exited', end_date = $2 WHERE id = $1`, [e.id, s.last_day]);
      if (s.access === 'revoked' && e.user_id) await this.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [e.user_id]);
    }
    await this.audit.record({ action: 'exit_slip.completed', entity: 'exit_slip', entityId: id, meta: { slip_no: s.slip_no, employee: e.full_name, exceptions: raised, employee_exited: done } });
    await this.notifications.notifyRole('hr_officer', { type: 'hr.exit_completed', title: `Exit completed: ${e.full_name} (${s.slip_no})`, body: raised.length ? `Exceptions logged: ${raised.join(', ')}` : undefined, critical: raised.length > 0, link: { employee_id: e.id } });
    return this.detail(id);
  }

  async cancel(id: string, reason: string, user: AuthUser) {
    const s = await this.open(id);
    const e = await this.db.one(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [s.employee_id]);
    await this.db.query(`UPDATE exit_slips SET status = 'cancelled' WHERE id = $1`, [id]);
    if (e.status === 'exiting') await this.db.query(`UPDATE employees SET status = 'active', end_date = NULL WHERE id = $1`, [e.id]);
    if (s.access === 'revoked' && e.user_id) await this.db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [e.user_id]);
    await this.audit.record({ action: 'exit_slip.cancelled', entity: 'exit_slip', entityId: id, meta: { slip_no: s.slip_no, reason } });
    return this.detail(id);
  }

  // ───────── Exceptions register ─────────

  async exceptions(q: { status?: string }) {
    return this.db.rows(
      `SELECT x.*, s.slip_no, u.full_name AS logged_by_name, c.full_name AS closed_by_name FROM exit_exceptions x LEFT JOIN exit_slips s ON s.id = x.slip_id LEFT JOIN users u ON u.id = x.logged_by LEFT JOIN users c ON c.id = x.closed_by
        WHERE ($1::text IS NULL OR x.status = $1) ORDER BY (x.status = 'open') DESC, x.occurred_on DESC, x.created_at DESC LIMIT 500`, [q.status ?? null]);
  }

  async logException(input: { who: string; reason: string; slip_id?: string; employee_id?: string; occurred_on?: string }, user: AuthUser) {
    let employeeId = input.employee_id ?? null;
    if (input.slip_id) {
      const s = await this.db.one(`SELECT employee_id FROM exit_slips WHERE id = $1`, [input.slip_id]);
      if (!s) throw new NotFoundException('Exit slip not found');
      employeeId = s.employee_id;
    }
    const x = await this.db.one(
      `INSERT INTO exit_exceptions (company_id, slip_id, employee_id, who, reason, occurred_on, logged_by) VALUES ($1,$2,$3,$4,$5,coalesce($6::date, current_date),$7) RETURNING *`,
      [this.db.companyId, input.slip_id ?? null, employeeId, input.who.trim(), input.reason.trim(), input.occurred_on ?? null, user.id]);
    await this.audit.record({ action: 'exit_exception.logged', entity: 'exit_exception', entityId: x.id, after: { who: x.who, reason: x.reason } });
    return x;
  }

  async closeException(id: string, note: string | undefined, user: AuthUser) {
    const x = await this.db.one(`SELECT * FROM exit_exceptions WHERE id = $1 FOR UPDATE`, [id]);
    if (!x) throw new NotFoundException('Exception not found');
    if (x.status === 'closed') throw new ConflictException('That exception is already closed');
    const row = await this.db.one(`UPDATE exit_exceptions SET status = 'closed', closed_by = $2, closed_at = now(), closing_note = $3 WHERE id = $1 RETURNING *`, [id, user.id, note ?? null]);
    await this.audit.record({ action: 'exit_exception.closed', entity: 'exit_exception', entityId: id, meta: { who: x.who, reason: x.reason, note } });
    return row;
  }

  // ───────── Monthly compliance report ─────────

  /**
   * One month of exits (by last day): how many were completed, completed on time, with access revoked and cards back, plus the exceptions
   * logged in the month and those still open. A slip is "compliant" when it is complete, finished by its last day, cards are back and access is revoked.
   */
  async report(month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('month must be YYYY-MM');
    const slips = (await this.list({ month })).filter((s: any) => s.status !== 'cancelled');
    const exceptions = await this.db.rows(`SELECT x.*, s.slip_no FROM exit_exceptions x LEFT JOIN exit_slips s ON s.id = x.slip_id WHERE to_char(x.occurred_on, 'YYYY-MM') = $1 ORDER BY x.occurred_on`, [month]);
    const onTime = (s: any) => s.status === 'completed' && s.completed_at && new Date(s.completed_at).toISOString().slice(0, 10) <= s.last_day;
    const compliant = (s: any) => onTime(s) && s.cards !== 'issued' && s.cards !== 'lost' && s.access === 'revoked';
    const openAtEnd = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM exit_exceptions WHERE status = 'open'`);
    return {
      month,
      exits: slips.length, completed: slips.filter((s: any) => s.status === 'completed').length, in_progress: slips.filter((s: any) => s.status === 'in_progress').length,
      completed_on_time: slips.filter(onTime).length, access_revoked: slips.filter((s: any) => s.access === 'revoked').length,
      cards_returned: slips.filter((s: any) => s.cards === 'returned').length, cards_outstanding: slips.filter((s: any) => s.cards === 'issued' || s.cards === 'lost').length,
      exceptions_logged: exceptions.length, exceptions_open: exceptions.filter((x: any) => x.status === 'open').length, exceptions_open_all_time: openAtEnd!.n,
      compliance_rate_pct: slips.length ? Math.round((slips.filter(compliant).length / slips.length) * 1000) / 10 : null,
      slips: slips.map((s: any) => ({ id: s.id, slip_no: s.slip_no, employee: s.employee_name, department: s.department, last_day: s.last_day, status: s.status, cards: s.cards, access: s.access, completed_at: s.completed_at, compliant: compliant(s) })),
      exceptions: exceptions.map((x: any) => ({ id: x.id, slip_no: x.slip_no, who: x.who, reason: x.reason, occurred_on: x.occurred_on, status: x.status, closed_at: x.closed_at })),
    };
  }

  async reportCsv(month: string) {
    const r = await this.report(month);
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Slip', 'Employee', 'Department', 'Last day', 'Status', 'Cards', 'Access', 'Compliant'].join(',')];
    for (const s of r.slips) lines.push([s.slip_no, s.employee, s.department, s.last_day, s.status, s.cards, s.access, s.compliant ? 'Yes' : 'No'].map(q).join(','));
    lines.push('', ['Exception', 'Who', 'Date', 'Status'].join(','));
    for (const x of r.exceptions) lines.push([x.reason, x.who, x.occurred_on, x.status].map(q).join(','));
    return lines.join('\n');
  }
}
