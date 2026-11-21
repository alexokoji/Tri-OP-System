import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { normalizeEmail, normalizePhone, parseCsv, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { MilestonesService } from './milestones.service';

/** Words a client list may use for the payment status, mapped to the three the system keeps. */
const STATUS_WORDS: Record<string, 'active_installment' | 'completed' | 'defaulting'> = {
  active: 'active_installment', 'active installment': 'active_installment', 'active instalment': 'active_installment', installment: 'active_installment', instalment: 'active_installment', 'active_installment': 'active_installment', ongoing: 'active_installment',
  completed: 'completed', complete: 'completed', paid: 'completed', 'fully paid': 'completed', 'fully_paid': 'completed',
  defaulting: 'defaulting', default: 'defaulting', defaulted: 'defaulting', overdue: 'defaulting', owing: 'defaulting',
};
export const PAYMENT_STATUS_LABEL: Record<string, string> = { active_installment: 'Active installment', completed: 'Completed', defaulting: 'Defaulting' };

/** The lists CX picks from. A company can change them in Customer Experience settings; these are the starting points from the request. */
export const DEFAULT_THEMES: [string, string][] = [['trust', 'Trust'], ['communication', 'Communication'], ['speed', 'Speed'], ['documents', 'Documents'], ['payment', 'Payment'], ['personal_touch', 'Personal touch']];
export const DEFAULT_COMPLAINT_TYPES: [string, string][] = [['flooding', 'Flooding'], ['repossession', 'Repossession'], ['payment_discrepancy', 'Payment discrepancy'], ['change_not_communicated', 'Change not communicated'], ['other', 'Other']];
const DEFAULTS = { checkin_months: 6, checkin_months_hni: 3, review_target_pct: 30, documentation_days: 14, documentation_admin_roles: ['super_admin'] };
const CX_ROLES = ['customer_experience', 'customer_experience_lead'];
const CONTACT_TYPES = ['call', 'visit', 'email', 'whatsapp', 'sms'];

type Actor = { id: string };

/**
 * The relationship side of Customer Experience: who the client is and where they stand (payment status, HNI, diaspora or local), what we said to them
 * and when, what they said back (CSAT and NPS with a reason and a theme, reviews), what changed on their property and whether they were told,
 * the two-week documentation clock, and the reminders that stop clients going quiet.
 */
@Injectable()
export class CxRelationshipService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private milestones: MilestonesService) {}

  // ───────── lists CX chooses from, and the reminder periods ─────────

  async settings() {
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    const pairs = (v: any, d: [string, string][]) => (Array.isArray(v) && v.length ? v.map((x: any) => (Array.isArray(x) ? x : [x.key, x.name])) : d).map(([key, name]: string[]) => ({ key, name }));
    return {
      themes: pairs(s.cx_themes, DEFAULT_THEMES), complaint_types: pairs(s.cx_complaint_types, DEFAULT_COMPLAINT_TYPES),
      checkin_months: Number(s.cx_checkin_months ?? DEFAULTS.checkin_months), checkin_months_hni: Number(s.cx_checkin_months_hni ?? DEFAULTS.checkin_months_hni),
      review_target_pct: Number(s.cx_review_target_pct ?? DEFAULTS.review_target_pct), documentation_days: Number(s.cx_documentation_days ?? DEFAULTS.documentation_days),
      documentation_admin_roles: (s.cx_documentation_admin_roles as string[]) ?? DEFAULTS.documentation_admin_roles,
    };
  }

  async saveSettings(p: { themes?: { key: string; name: string }[]; complaint_types?: { key: string; name: string }[]; checkin_months?: number; checkin_months_hni?: number; review_target_pct?: number; documentation_days?: number; documentation_admin_roles?: string[] }, actor: Actor) {
    const set: Record<string, unknown> = {};
    if (p.themes) set.cx_themes = p.themes; if (p.complaint_types) set.cx_complaint_types = p.complaint_types;
    if (p.checkin_months !== undefined) set.cx_checkin_months = p.checkin_months; if (p.checkin_months_hni !== undefined) set.cx_checkin_months_hni = p.checkin_months_hni;
    if (p.review_target_pct !== undefined) set.cx_review_target_pct = p.review_target_pct; if (p.documentation_days !== undefined) set.cx_documentation_days = p.documentation_days;
    if (p.documentation_admin_roles) set.cx_documentation_admin_roles = p.documentation_admin_roles;
    if (Object.keys(set).length) await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify(set)]);
    await this.audit.record({ action: 'cx.settings_changed', entity: 'company', entityId: this.db.companyId, meta: { changed: Object.keys(set), by: actor.id } });
    return this.settings();
  }

  private async assertTheme(theme: string) {
    if (!(await this.settings()).themes.some((t) => t.key === theme)) throw new BadRequestException('Choose a theme from the list');
  }

  // ───────── the client list upload ─────────

  /**
   * Reads the client list. Each row needs a name and a phone number; payment status (active installment, completed or defaulting) is what lets
   * views filter by it. A phone number already in the system updates that client rather than adding a second one. Without `commit` nothing is saved:
   * the answer says what would happen, row by row, so mistakes are found before they are in.
   * Columns (any order): name, phone, email, payment_status, plan, next_due_date, balance, plot, birthday, hni, residency, last_contact, product_interest, address.
   */
  async importClients(csv: string, commit: boolean, actor: Actor) {
    const rows = parseCsv(csv);
    if (!rows.length) throw new BadRequestException('The file has no rows. The first row must hold the column names.');
    if (rows.length > 5000) throw new BadRequestException('Upload at most 5000 clients at a time');
    const need = ['name', 'phone']; const head = Object.keys(rows[0]);
    const missing = need.filter((c) => !head.includes(c));
    if (missing.length) throw new BadRequestException(`The file needs a ${missing.join(' and ')} column`);
    const out = { created: 0, updated: 0, skipped: 0, by_status: { active_installment: 0, completed: 0, defaulting: 0, none: 0 } as Record<string, number>, errors: [] as { row: number; name: string; message: string }[], committed: commit };
    const seen = new Set<string>();
    for (const [idx, r] of rows.entries()) {
      const n = idx + 2; const name = (r.name ?? '').trim();
      const fail = (message: string) => { out.skipped++; out.errors.push({ row: n, name, message }); };
      if (!name) { fail('No name'); continue; }
      const phone = normalizePhone(r.phone);
      if (!phone) { fail('The phone number is not valid'); continue; }
      if (seen.has(phone)) { fail('This phone number appears twice in the file'); continue; }
      seen.add(phone);
      const raw = (r.payment_status ?? r.status ?? '').trim().toLowerCase();
      let status: string | null = null;
      if (raw) { status = STATUS_WORDS[raw] ?? null; if (!status) { fail(`Payment status "${r.payment_status ?? r.status}" is not active installment, completed or defaulting`); continue; } }
      const dateOf = (v?: string) => { if (!v) return null; const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/) ?? v.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); if (!m) return undefined; const iso = m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; return Number.isNaN(Date.parse(iso)) ? undefined : iso; };
      const due = dateOf(r.next_due_date ?? r.next_due), birthday = dateOf(r.birthday ?? r.date_of_birth), lastContact = dateOf(r.last_contact ?? r.last_contact_date);
      if (due === undefined) { fail('Next due date is not a date (use YYYY-MM-DD or DD/MM/YYYY)'); continue; }
      if (birthday === undefined) { fail('Birthday is not a date (use YYYY-MM-DD or DD/MM/YYYY)'); continue; }
      if (lastContact === undefined) { fail('Last contact is not a date (use YYYY-MM-DD or DD/MM/YYYY)'); continue; }
      const balance = (r.balance ?? '').replace(/[₦,\s]/g, '');
      if (balance && !/^\d+(\.\d{1,2})?$/.test(balance)) { fail('Balance must be a number in naira'); continue; }
      const resRaw = (r.residency ?? r.diaspora_or_local ?? r.location_type ?? '').trim().toLowerCase();
      const residency = !resRaw ? null : /diaspora|abroad|overseas/.test(resRaw) ? 'diaspora' : /local|nigeria|home/.test(resRaw) ? 'local' : undefined;
      if (residency === undefined) { fail('Residency must be diaspora or local'); continue; }
      const hni = /^(y|yes|true|1|hni)$/i.test((r.hni ?? '').trim());
      const interest = (r.product_interest ?? '').split(/[;|]/).map((x) => x.trim()).filter(Boolean);
      const email = normalizeEmail(r.email) || null;
      const existing = await this.db.one<any>(`SELECT id, profile FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [phone]);
      out.by_status[status ?? 'none']++;
      if (existing) out.updated++; else out.created++;
      if (!commit) continue;
      const profile: Record<string, any> = {};
      if (birthday) profile.date_of_birth = birthday;
      const kycAddress = (r.address ?? '').trim();
      if (existing) {
        const merged = { ...(existing.profile ?? {}), ...profile };
        await this.db.query(
          `UPDATE clients SET payment_status = coalesce($2, payment_status), hni = hni OR $3, residency = coalesce($4, residency), last_contact_at = coalesce($5::date::timestamptz, last_contact_at),
                  product_interest = CASE WHEN cardinality($6::text[]) > 0 THEN $6::text[] ELSE product_interest END, import_plan = coalesce($7, import_plan), import_next_due = coalesce($8::date, import_next_due),
                  import_balance_kobo = coalesce($9::bigint, import_balance_kobo), import_plot = coalesce($10, import_plot), imported_at = now(), profile = $11::jsonb, email = coalesce(email, $12)
            WHERE id = $1`,
          [existing.id, status, hni, residency, lastContact, interest, r.plan || null, due, balance ? Math.round(Number(balance) * 100) : null, r.plot || null, JSON.stringify(merged), email]);
      } else {
        await this.db.query(
          `INSERT INTO clients (company_id, name, phone, phone_norm, email, kyc, profile, payment_status, hni, residency, last_contact_at, product_interest, import_plan, import_next_due, import_balance_kobo, import_plot, imported_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11::date::timestamptz,$12::text[],$13,$14::date,$15::bigint,$16,now())`,
          [this.db.companyId, name, r.phone, phone, email, JSON.stringify(kycAddress ? { address: kycAddress } : {}), JSON.stringify(profile), status, hni, residency, lastContact, interest, r.plan || null, due, balance ? Math.round(Number(balance) * 100) : null, r.plot || null]);
      }
    }
    if (commit) await this.audit.record({ action: 'cx.clients_imported', entity: 'client', meta: { created: out.created, updated: out.updated, skipped: out.skipped, by: actor.id } });
    return out;
  }

  /**
   * Checks the plan and due dates on the client list against the Tri-Pay schedule held for each purchase: the plan name, the next unpaid due date,
   * and the balance. `sample` checks that many clients chosen at random (the check the request asks for after an upload); without it every active client is checked.
   */
  async reconcile(sample?: number) {
    const clients = await this.db.rows<any>(`SELECT id, name, phone, import_plan, import_next_due, import_balance_kobo, import_plot FROM clients WHERE payment_status = 'active_installment' AND deleted_at IS NULL`);
    const pool = sample && sample > 0 && sample < clients.length ? clients.map((c) => ({ c, k: Math.random() })).sort((a, b) => a.k - b.k).slice(0, sample).map((x) => x.c) : clients;
    const items: any[] = [];
    for (const c of pool) {
      const sales = await this.db.rows<any>(`SELECT s.id, s.sale_no, s.plan_name, s.price_kobo, s.paid_kobo, p.plot_number, e.name AS estate FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.client_id = $1 AND s.status = 'active' ORDER BY s.created_at`, [c.id]);
      if (!sales.length) { items.push({ client_id: c.id, name: c.name, result: 'not_in_tripay', differences: ['No active purchase for this client in Tri-Pay'] }); continue; }
      if (!c.import_plan && !c.import_next_due && c.import_balance_kobo == null) { items.push({ client_id: c.id, name: c.name, result: 'no_list_data', differences: ['The client list had no plan, due date or balance to check'] }); continue; }
      // the purchase that best fits the plot named in the list, otherwise the one with the nearest next due date
      let best: any = null;
      for (const s of sales) {
        const next = await this.db.one<any>(`SELECT due_date, amount_kobo - paid_kobo AS outstanding FROM sale_installments WHERE sale_id = $1 AND paid_kobo < amount_kobo ORDER BY seq LIMIT 1`, [s.id]);
        const diffs: string[] = [];
        if (c.import_plan && s.plan_name && c.import_plan.trim().toLowerCase() !== String(s.plan_name).trim().toLowerCase()) diffs.push(`Plan: list says "${c.import_plan}", Tri-Pay says "${s.plan_name}"`);
        if (c.import_next_due) {
          if (!next) diffs.push(`Next due: list says ${c.import_next_due}, Tri-Pay has no unpaid installment`);
          else if (String(next.due_date).slice(0, 10) !== String(c.import_next_due).slice(0, 10)) diffs.push(`Next due: list says ${String(c.import_next_due).slice(0, 10)}, Tri-Pay says ${String(next.due_date).slice(0, 10)}`);
        }
        const balance = Number(s.price_kobo) - Number(s.paid_kobo);
        if (c.import_balance_kobo != null && Math.abs(Number(c.import_balance_kobo) - balance) > 100) diffs.push(`Balance: list says ₦${(Number(c.import_balance_kobo) / 100).toLocaleString('en-NG')}, Tri-Pay says ₦${(balance / 100).toLocaleString('en-NG')}`);
        const fits = c.import_plot && `${s.plot_number} ${s.estate}`.toLowerCase().includes(String(c.import_plot).trim().toLowerCase());
        const score = diffs.length - (fits ? 10 : 0);
        if (!best || score < best.score) best = { score, s, diffs, next };
      }
      items.push({ client_id: c.id, name: c.name, sale_no: best.s.sale_no, plot: `${best.s.plot_number}, ${best.s.estate}`, result: best.diffs.length ? 'differs' : 'matches', differences: best.diffs, tripay_next_due: best.next ? String(best.next.due_date).slice(0, 10) : null, list_next_due: c.import_next_due ? String(c.import_next_due).slice(0, 10) : null });
    }
    const count = (r: string) => items.filter((i) => i.result === r).length;
    return { checked: items.length, of: clients.length, sampled: items.length < clients.length, matches: count('matches'), differs: count('differs'), not_in_tripay: count('not_in_tripay'), no_list_data: count('no_list_data'), items: items.sort((a, b) => (a.result === 'matches' ? 1 : 0) - (b.result === 'matches' ? 1 : 0)) };
  }

  // ───────── client fields and the interaction log ─────────

  async setClientFields(id: string, f: { payment_status?: string | null; hni?: boolean; residency?: string | null; product_interest?: string[] }, actor: Actor) {
    const before = await this.db.one<any>(`SELECT payment_status, hni, residency, product_interest FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!before) throw new NotFoundException('Client not found');
    const sets: string[] = []; const p: any[] = [id];
    const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
    if (f.payment_status !== undefined) set('payment_status', f.payment_status);
    if (f.hni !== undefined) set('hni', f.hni);
    if (f.residency !== undefined) set('residency', f.residency);
    if (f.product_interest !== undefined) set('product_interest', f.product_interest);
    if (sets.length) await this.db.query(`UPDATE clients SET ${sets.join(', ')} WHERE id = $1`, p);
    await this.audit.record({ action: 'client.cx_fields_changed', entity: 'client', entityId: id, before, after: f, meta: { by: actor.id } });
    return this.db.one(`SELECT id, payment_status, hni, residency, product_interest, last_contact_at FROM clients WHERE id = $1`, [id]);
  }

  /** Moves the last contact date forward (never back). Called whenever something that counts as speaking to the client is logged. */
  async touch(clientId: string | null | undefined, at: Date | string = new Date()) {
    if (!clientId) return;
    await this.db.query(`UPDATE clients SET last_contact_at = GREATEST(coalesce(last_contact_at, 'epoch'::timestamptz), $2::timestamptz) WHERE id = $1`, [clientId, new Date(at).toISOString()]);
  }

  async logInteraction(clientId: string, i: {
    type: 'call' | 'visit' | 'email' | 'whatsapp' | 'sms' | 'note' | 'wellness_visit'; summary: string; outcome?: string; direction?: 'inbound' | 'outbound'; duration_min?: number; at?: string;
    wellness_status?: 'booked' | 'completed' | 'video_checkin' | 'declined'; product_interest?: string; promise_date?: string; follow_up_kind?: 'payment' | 'pickup' | 'other'; themes?: string[];
  }, actor: Actor) {
    if (!(await this.db.one(`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, [clientId]))) throw new NotFoundException('Client not found');
    if (i.type === 'wellness_visit' && !i.wellness_status) throw new BadRequestException('Say whether the wellness visit was booked, completed, a video check-in or declined');
    if (i.type !== 'wellness_visit' && (i.wellness_status || i.product_interest)) throw new BadRequestException('Wellness status and product interest belong to wellness visits only');
    if (i.promise_date && i.follow_up_kind !== 'payment') throw new BadRequestException('A promise date is for payments only');
    if (i.promise_date && i.promise_date < today()) throw new BadRequestException('A promise date cannot be in the past');
    const themes = [...new Set(i.themes ?? [])]; for (const t of themes) await this.assertTheme(t);
    const at = i.at ? new Date(i.at) : new Date();
    const row = await this.db.one<any>(
      `INSERT INTO interactions (company_id, client_id, type, summary, actor_id, direction, duration_min, outcome, at, wellness_status, product_interest, promise_date, follow_up_kind, follow_up_status, themes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, clientId, i.type, i.summary, actor.id, i.direction ?? null, i.duration_min ?? null, i.outcome ?? null, at.toISOString(), i.wellness_status ?? null, i.product_interest?.trim() || null,
        i.promise_date ?? null, i.follow_up_kind ?? null, i.follow_up_kind ? 'notified' : null, themes]);
    // A booked or declined wellness visit is not a conversation; the others are, and so are calls, visits, WhatsApp, SMS and email.
    if (CONTACT_TYPES.includes(i.type) || (i.type === 'wellness_visit' && ['completed', 'video_checkin'].includes(i.wellness_status!))) await this.touch(clientId, at);
    if (i.product_interest?.trim()) await this.db.query(`UPDATE clients SET product_interest = (SELECT array_agg(DISTINCT x) FROM unnest(product_interest || $2::text) x) WHERE id = $1`, [clientId, i.product_interest.trim()]);
    await this.audit.record({ action: 'cx.interaction_logged', entity: 'client', entityId: clientId, meta: { type: i.type, follow_up: i.follow_up_kind ?? null } });
    return row;
  }

  /** The client followed through (collected their documents, paid, came in): the follow-up is resolved. */
  async resolveFollowUp(id: string, actor: Actor) {
    const r = await this.db.one<any>(`SELECT * FROM interactions WHERE id = $1`, [id]);
    if (!r || !r.follow_up_kind) throw new NotFoundException('Follow-up not found');
    if (r.follow_up_status === 'resolved') throw new ConflictException('This follow-up is already resolved');
    await this.db.query(`UPDATE interactions SET follow_up_status = 'resolved', follow_up_resolved_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'cx.follow_up_resolved', entity: 'client', entityId: r.client_id, meta: { interaction_id: id, by: actor.id } });
    return this.db.one(`SELECT * FROM interactions WHERE id = $1`, [id]);
  }

  async interactions(clientId: string) {
    return this.db.rows(
      `SELECT i.*, u.full_name AS actor_name, CASE WHEN i.follow_up_status = 'notified' THEN (current_date - i.at::date) END AS days_open
         FROM interactions i LEFT JOIN users u ON u.id = i.actor_id WHERE i.client_id = $1 ORDER BY i.at DESC LIMIT 300`, [clientId]);
  }

  /** Every follow-up still open (notified, not resolved), oldest first, with how many days it has been open. */
  async openFollowUps() {
    return this.db.rows(
      `SELECT i.id, i.client_id, c.name AS client, i.follow_up_kind, i.summary, i.promise_date, i.at, (current_date - i.at::date) AS days_open
         FROM interactions i JOIN clients c ON c.id = i.client_id WHERE i.follow_up_status = 'notified' AND c.deleted_at IS NULL ORDER BY i.at`);
  }

  // ───────── CSAT and NPS: the number, why, and a theme ─────────

  /**
   * A score the client gave staff in person, on WhatsApp or by phone. It cannot be saved without the client's reason and a theme.
   * Survey rows can be inserted but not updated inside a request, so an NPS answer to a survey already sent is saved through the system connection
   * between two short transactions (the route is declared without a request transaction for that reason).
   */
  async recordFeedback(i: { kind: 'csat' | 'nps'; client_id: string; score: number; collected_via: 'in_person' | 'whatsapp' | 'call'; why: string; theme: string; ticket_id?: string; sale_id?: string; milestone?: string }, user: AuthUser) {
    const tx = <T>(fn: () => Promise<T>) => this.db.runInTenant(user.companyId, user.id, fn);
    const why = i.why?.trim();
    if (!why) throw new BadRequestException("Write the client's reason in one line");
    const pre = await tx(async () => {
      await this.assertTheme(i.theme);
      if (!(await this.db.one(`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, [i.client_id]))) throw new NotFoundException('Client not found');
      if (i.kind === 'csat') {
        if (i.score < 1 || i.score > 5) throw new BadRequestException('A CSAT score is 1 to 5');
        if (i.ticket_id && !(await this.db.one(`SELECT 1 FROM tickets WHERE id = $1 AND client_id = $2`, [i.ticket_id, i.client_id]))) throw new BadRequestException("That ticket is not this client's");
        return {};
      }
      if (i.score < 0 || i.score > 10) throw new BadRequestException('An NPS score is 0 to 10');
      const sale = await this.db.one<any>(`SELECT id FROM sales WHERE client_id = $1 AND ($2::uuid IS NULL OR id = $2) AND status IN ('active','completed') ORDER BY created_at DESC LIMIT 1`, [i.client_id, i.sale_id ?? null]);
      if (!sale) throw new BadRequestException('This client has no purchase to ask about');
      const milestone = i.milestone ?? 'allocated';
      const ex = await this.db.one<any>(`SELECT id, responded_at FROM nps_surveys WHERE sale_id = $1 AND milestone = $2`, [sale.id, milestone]);
      if (ex?.responded_at) throw new ConflictException('The client has already answered this survey. Record a different milestone.');
      return { sale, milestone, ex };
    });
    const token = `m-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    if (i.kind === 'nps' && (pre as any).ex) {
      await this.db.system(`UPDATE nps_surveys SET score = $2, comment = $3, why = $3, theme = $4, collected_via = $5, entered_by = $6, responded_at = now() WHERE id = $1 AND company_id = $7`, [(pre as any).ex.id, i.score, why, i.theme, i.collected_via, user.id, user.companyId]);
    }
    return tx(async () => {
      let id: string;
      if (i.kind === 'csat') {
        id = (await this.db.one<any>(`INSERT INTO csat_responses (company_id, ticket_id, client_id, token, score, comment, why, theme, collected_via, entered_by, responded_at) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,now()) RETURNING id`,
          [this.db.companyId, i.ticket_id ?? null, i.client_id, token, i.score, why, i.theme, i.collected_via, user.id]))!.id;
        await this.audit.record({ action: 'cx.csat_recorded', entity: 'client', entityId: i.client_id, after: { score: i.score, theme: i.theme, via: i.collected_via } });
      } else {
        const p = pre as any;
        id = p.ex ? p.ex.id : (await this.db.one<any>(`INSERT INTO nps_surveys (company_id, client_id, sale_id, milestone, token, score, comment, why, theme, collected_via, entered_by, responded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,now()) RETURNING id`,
          [this.db.companyId, i.client_id, p.sale.id, p.milestone, token, i.score, why, i.theme, i.collected_via, user.id]))!.id;
        await this.audit.record({ action: 'cx.nps_recorded', entity: 'client', entityId: i.client_id, after: { score: i.score, milestone: p.milestone, theme: i.theme, via: i.collected_via } });
      }
      await this.touch(i.client_id);
      return { id, kind: i.kind };
    });
  }

  /** Every score on file (CSAT and NPS), with the reason, the theme and how it was collected. */
  async feedback(clientId?: string) {
    const w = clientId ? 'AND x.client_id = $1' : ''; const p = clientId ? [clientId] : [];
    return this.db.rows(
      `SELECT x.*, c.name AS client FROM (
         SELECT cs.id, 'csat' AS kind, coalesce(cs.client_id, t.client_id) AS client_id, cs.score, coalesce(cs.why, cs.comment) AS why, cs.theme, coalesce(cs.collected_via, 'link') AS collected_via, NULL AS milestone, t.ticket_no AS ref, cs.responded_at
           FROM csat_responses cs LEFT JOIN tickets t ON t.id = cs.ticket_id WHERE cs.responded_at IS NOT NULL
         UNION ALL
         SELECT n.id, 'nps', n.client_id, n.score, coalesce(n.why, n.comment), n.theme, coalesce(n.collected_via, 'link'), n.milestone, s.sale_no, n.responded_at
           FROM nps_surveys n JOIN sales s ON s.id = n.sale_id WHERE n.responded_at IS NOT NULL
       ) x JOIN clients c ON c.id = x.client_id WHERE TRUE ${w} ORDER BY x.responded_at DESC LIMIT 500`, p);
  }

  /** Theme counts for CSAT and NPS reasons and for interaction notes: what clients say drives (or hurts) recommendations. */
  async themeCounts() {
    const rows = await this.db.rows<{ theme: string; n: number; source: string }>(
      `SELECT theme, count(*)::int AS n, 'feedback' AS source FROM (SELECT theme FROM csat_responses WHERE theme IS NOT NULL UNION ALL SELECT theme FROM nps_surveys WHERE theme IS NOT NULL) f GROUP BY theme
       UNION ALL SELECT t, count(*)::int, 'interactions' FROM interactions, unnest(themes) t GROUP BY t`);
    const names = new Map((await this.settings()).themes.map((t) => [t.key, t.name]));
    const by = new Map<string, { key: string; name: string; feedback: number; interactions: number }>();
    for (const r of rows) { const e = by.get(r.theme) ?? { key: r.theme, name: names.get(r.theme) ?? r.theme, feedback: 0, interactions: 0 }; if (r.source === 'feedback') e.feedback = r.n; else e.interactions = r.n; by.set(r.theme, e); }
    return [...by.values()].sort((a, b) => b.feedback + b.interactions - (a.feedback + a.interactions));
  }

  // ───────── reviews ─────────

  async addReview(i: { client_id: string; left_review: 'yes' | 'no' | 'declined'; review_type?: 'google' | 'video'; review_date?: string; note?: string }, actor: Actor) {
    if (!(await this.db.one(`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, [i.client_id]))) throw new NotFoundException('Client not found');
    if (i.left_review === 'yes' && !i.review_type) throw new BadRequestException('Say whether the review is on Google or a video');
    if (i.review_date && i.review_date > today()) throw new BadRequestException('The review date cannot be in the future');
    const row = await this.db.one(`INSERT INTO client_reviews (company_id, client_id, left_review, review_type, review_date, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, i.client_id, i.left_review, i.left_review === 'yes' ? i.review_type : null, i.review_date ?? (i.left_review === 'yes' ? today() : null), i.note?.trim() || null, actor.id]);
    await this.audit.record({ action: 'cx.review_recorded', entity: 'client', entityId: i.client_id, after: { left: i.left_review, type: i.review_type } });
    return row;
  }

  async reviews(clientId?: string) {
    return this.db.rows(`SELECT r.*, c.name AS client, u.full_name AS recorded_by_name FROM client_reviews r JOIN clients c ON c.id = r.client_id LEFT JOIN users u ON u.id = r.recorded_by ${clientId ? 'WHERE r.client_id = $1' : ''} ORDER BY r.created_at DESC LIMIT 500`, clientId ? [clientId] : []);
  }

  /** How many clients left reviews and how that compares with the target (completed clients are the pool). */
  async reviewStats() {
    const s = await this.settings();
    const r = await this.db.one<any>(
      `WITH latest AS (SELECT DISTINCT ON (client_id) client_id, left_review FROM client_reviews ORDER BY client_id, created_at DESC)
       SELECT (SELECT count(*)::int FROM clients WHERE payment_status = 'completed' AND deleted_at IS NULL) AS completed_clients,
              (SELECT count(*)::int FROM latest WHERE left_review = 'yes') AS left_yes, (SELECT count(*)::int FROM latest WHERE left_review = 'no') AS left_no,
              (SELECT count(*)::int FROM latest WHERE left_review = 'declined') AS declined,
              (SELECT count(*)::int FROM latest l JOIN client_reviews r2 ON r2.client_id = l.client_id AND r2.left_review = 'yes' AND r2.review_type = 'google') AS google`);
    const pool = Math.max(r.completed_clients, r.left_yes + r.left_no + r.declined);
    return { ...r, conversion_pct: pool ? Math.round((r.left_yes * 100) / pool) : 0, target_pct: s.review_target_pct };
  }

  // ───────── property changes ─────────

  /** Logs a change to a client's plot or record, and tells CX so the client hears about it from us first. */
  async recordChange(i: { client_id: string; sale_id?: string | null; plot_id?: string | null; source: 'plot' | 'client' | 'sale' | 'manual'; what: string; changed_by?: string | null }) {
    const row = await this.db.one<any>(`INSERT INTO property_changes (company_id, client_id, sale_id, plot_id, source, what, changed_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [this.db.companyId, i.client_id, i.sale_id ?? null, i.plot_id ?? null, i.source, i.what, i.changed_by ?? this.db.userId ?? null]);
    const c = await this.db.one<any>(`SELECT name FROM clients WHERE id = $1`, [i.client_id]);
    for (const role of CX_ROLES) await this.notifications.notifyRole(role, { type: 'cx.property_changed', title: `Tell ${c?.name ?? 'the client'}: ${i.what}`, body: 'A change was made to their property or record. Let them know before they find it in their documents, then log how you told them.', link: { client_id: i.client_id }, critical: true });
    await this.audit.record({ action: 'cx.property_change_recorded', entity: 'client', entityId: i.client_id, after: { what: i.what, source: i.source } });
    return row;
  }

  /** Plot or sale changes find the client through the live purchase on that plot. */
  async recordChangeForPlot(plotId: string, what: string, actorId?: string | null) {
    const s = await this.db.one<any>(`SELECT id, client_id FROM sales WHERE plot_id = $1 AND status IN ('active','completed') ORDER BY created_at DESC LIMIT 1`, [plotId]);
    if (s) await this.recordChange({ client_id: s.client_id, sale_id: s.id, plot_id: plotId, source: 'plot', what, changed_by: actorId });
  }

  async changes(q: { client_id?: string; open?: boolean }) {
    const w: string[] = ['TRUE']; const p: any[] = [];
    if (q.client_id) { p.push(q.client_id); w.push(`pc.client_id = $${p.length}`); }
    if (q.open) w.push('pc.informed_at IS NULL');
    return this.db.rows(
      `SELECT pc.*, c.name AS client, pl.plot_number, e.name AS estate, s.sale_no, cb.full_name AS changed_by_name, ib.full_name AS informed_by_name
         FROM property_changes pc JOIN clients c ON c.id = pc.client_id LEFT JOIN plots pl ON pl.id = pc.plot_id LEFT JOIN estates e ON e.id = pl.estate_id LEFT JOIN sales s ON s.id = pc.sale_id
         LEFT JOIN users cb ON cb.id = pc.changed_by LEFT JOIN users ib ON ib.id = pc.informed_by WHERE ${w.join(' AND ')} ORDER BY pc.changed_at DESC LIMIT 500`, p);
  }

  /** Records that the client was told: when, how, and who told them. */
  async inform(id: string, i: { channel: 'call' | 'whatsapp' | 'email' | 'sms' | 'visit' | 'letter'; note?: string; at?: string }, actor: Actor) {
    const pc = await this.db.one<any>(`SELECT * FROM property_changes WHERE id = $1 FOR UPDATE`, [id]);
    if (!pc) throw new NotFoundException('Change not found');
    if (pc.informed_at) throw new ConflictException('The client was already told about this change');
    const at = i.at ? new Date(i.at) : new Date();
    if (at.getTime() > Date.now() + 60_000) throw new BadRequestException('The date the client was told cannot be in the future');
    await this.db.query(`UPDATE property_changes SET informed_at = $2, informed_channel = $3, informed_by = $4, informed_note = $5 WHERE id = $1`, [id, at.toISOString(), i.channel, actor.id, i.note?.trim() || null]);
    await this.db.query(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id, at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, pc.client_id, i.channel === 'whatsapp' ? 'whatsapp' : i.channel === 'email' ? 'email' : i.channel === 'sms' ? 'sms' : i.channel === 'visit' ? 'visit' : 'call', `Told the client about a change: ${pc.what}`, actor.id, at.toISOString()]);
    await this.touch(pc.client_id, at);
    await this.audit.record({ action: 'cx.property_change_informed', entity: 'client', entityId: pc.client_id, meta: { change_id: id, channel: i.channel, by: actor.id } });
    return this.db.one(`SELECT * FROM property_changes WHERE id = $1`, [id]);
  }

  // ───────── the documentation tracker ─────────

  /** A client who has paid in full is owed their documents. Admin is asked to begin and the clock starts (two weeks by default). Called when a sale is fully paid. */
  async openCase(saleId: string) {
    const ex = await this.db.one(`SELECT id FROM documentation_cases WHERE sale_id = $1`, [saleId]);
    if (ex) return ex;
    const s = await this.db.one<any>(`SELECT s.id, s.sale_no, s.client_id, s.plot_id, s.status, s.price_kobo, s.paid_kobo, c.name AS client, p.plot_number FROM sales s JOIN clients c ON c.id = s.client_id JOIN plots p ON p.id = s.plot_id WHERE s.id = $1`, [saleId]);
    if (!s) throw new NotFoundException('Sale not found');
    if (Number(s.paid_kobo) < Number(s.price_kobo)) throw new ConflictException('This purchase is not paid in full yet');
    const cfg = await this.settings();
    const row = await this.db.one<any>(`INSERT INTO documentation_cases (company_id, sale_id, client_id, plot_id, deadline_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' days')::interval) RETURNING *`, [this.db.companyId, saleId, s.client_id, s.plot_id, String(cfg.documentation_days)]);
    for (const role of cfg.documentation_admin_roles) await this.notifications.notifyRole(role, { type: 'documentation.due', title: `Begin documentation: ${s.client}, plot ${s.plot_number}`, body: `Paid in full. The documents are due within ${cfg.documentation_days} days.`, link: { client_id: s.client_id }, critical: true });
    for (const role of CX_ROLES) await this.notifications.notifyRole(role, { type: 'cx.documentation_due', title: `Client due for documentation: ${s.client}`, body: `Final payment cleared on ${s.sale_no}. Admin has been asked to begin; the ${cfg.documentation_days}-day clock is running.`, link: { client_id: s.client_id } });
    await this.audit.record({ action: 'documentation.opened', entity: 'sale', entityId: saleId, meta: { deadline: row.deadline_at } });
    return row;
  }

  async cases(q: { status?: string; client_id?: string }) {
    const w: string[] = ['TRUE']; const p: any[] = [];
    if (q.status) { p.push(q.status); w.push(`d.status = $${p.length}`); }
    if (q.client_id) { p.push(q.client_id); w.push(`d.client_id = $${p.length}`); }
    return this.db.rows(
      `SELECT d.*, c.name AS client, s.sale_no, pl.plot_number, e.name AS estate, ub.full_name AS started_by_name,
              (SELECT count(*)::int FROM property_changes pc WHERE pc.client_id = d.client_id AND pc.plot_id = d.plot_id AND pc.informed_at IS NULL) AS untold_changes,
              (SELECT count(*)::int FROM property_changes pc WHERE pc.client_id = d.client_id AND pc.plot_id = d.plot_id) AS changes,
              CASE WHEN d.status IN ('ready','collected') THEN NULL ELSE ceil(extract(epoch FROM (d.deadline_at - now())) / 86400)::int END AS days_left
         FROM documentation_cases d JOIN clients c ON c.id = d.client_id JOIN sales s ON s.id = d.sale_id LEFT JOIN plots pl ON pl.id = d.plot_id LEFT JOIN estates e ON e.id = pl.estate_id LEFT JOIN users ub ON ub.id = d.started_by
        WHERE ${w.join(' AND ')} ORDER BY (d.status IN ('ready','collected')), d.deadline_at`, p);
  }

  private async openCaseRow(id: string) {
    const d = await this.db.one<any>(`SELECT * FROM documentation_cases WHERE id = $1 FOR UPDATE`, [id]);
    if (!d) throw new NotFoundException('Documentation case not found');
    return d;
  }

  async startCase(id: string, actor: Actor) {
    const d = await this.openCaseRow(id);
    if (d.status !== 'pending') throw new ConflictException('Documentation has already begun');
    await this.db.query(`UPDATE documentation_cases SET status = 'in_progress', started_at = now(), started_by = $2 WHERE id = $1`, [id, actor.id]);
    await this.audit.record({ action: 'documentation.started', entity: 'sale', entityId: d.sale_id });
    return (await this.cases({ client_id: d.client_id })).find((x: any) => x.id === id);
  }

  /** A document cannot be marked ready while a change on the record is unreported to the client. */
  async markReady(id: string, actor: Actor) {
    const d = await this.openCaseRow(id);
    if (!['pending', 'in_progress'].includes(d.status)) throw new ConflictException(`This case is already ${d.status.replace('_', ' ')}`);
    const untold = await this.db.rows<any>(`SELECT what FROM property_changes WHERE client_id = $1 AND plot_id = $2 AND informed_at IS NULL`, [d.client_id, d.plot_id]);
    if (untold.length) throw new ConflictException(`The documents cannot be marked ready: the client has not been told about ${untold.length === 1 ? 'a change' : untold.length + ' changes'} (${untold.map((u) => u.what).join('; ')}). Tell the client and log it first.`);
    await this.db.query(`UPDATE documentation_cases SET status = 'ready', ready_at = now(), started_at = coalesce(started_at, now()), started_by = coalesce(started_by, $2) WHERE id = $1`, [id, actor.id]);
    for (const role of CX_ROLES) await this.notifications.notifyRole(role, { type: 'cx.documentation_ready', title: 'Documents ready for pick-up', link: { client_id: d.client_id } });
    await this.audit.record({ action: 'documentation.ready', entity: 'sale', entityId: d.sale_id });
    return (await this.cases({ client_id: d.client_id })).find((x: any) => x.id === id);
  }

  /** The client collected their documents. Any open "pick-up" follow-up for them is resolved. */
  async markCollected(id: string, actor: Actor) {
    const d = await this.openCaseRow(id);
    if (d.status !== 'ready') throw new ConflictException('Only documents that are ready can be collected');
    await this.db.query(`UPDATE documentation_cases SET status = 'collected', collected_at = now() WHERE id = $1`, [id]);
    await this.db.query(`UPDATE interactions SET follow_up_status = 'resolved', follow_up_resolved_at = now() WHERE client_id = $1 AND follow_up_kind = 'pickup' AND follow_up_status = 'notified'`, [d.client_id]);
    await this.audit.record({ action: 'documentation.collected', entity: 'sale', entityId: d.sale_id, meta: { by: actor.id } });
    return (await this.cases({ client_id: d.client_id })).find((x: any) => x.id === id);
  }

  /** The milestone update to the client: what is done, what remains and the due date. Sent by SMS and email, and logged. */
  async sendMilestoneUpdate(id: string, i: { done: string; remaining: string }, actor: Actor) {
    const d = await this.openCaseRow(id);
    if (['ready', 'collected'].includes(d.status)) throw new ConflictException('The documents are already ready');
    const c = await this.db.one<any>(`SELECT id, name, phone_norm, email FROM clients WHERE id = $1`, [d.client_id]);
    const due = new Date(d.deadline_at).toISOString().slice(0, 10); const first = String(c.name).split(' ')[0];
    const text = `Triconna: an update on your documents. Done: ${i.done}. Remaining: ${i.remaining}. Due: ${due}.`;
    let sms = false, email = false;
    if (c.phone_norm) { await this.milestones.queue({ channel: 'sms', to: c.phone_norm, body: text, clientId: c.id, relatedType: 'documentation', relatedId: id }); sms = true; }
    if (c.email) { await this.milestones.queue({ channel: 'email', to: c.email, subject: 'An update on your documents', body: `Hello ${first},\n\nHere is where your documents stand.\n\nDone: ${i.done}\nRemaining: ${i.remaining}\nDue: ${due}\n\nTriconna Real Estate`, clientId: c.id, relatedType: 'documentation', relatedId: id }); email = true; }
    await this.db.query(`UPDATE documentation_cases SET client_update_at = now() WHERE id = $1`, [id]);
    await this.db.query(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id, follow_up_kind, follow_up_status) VALUES ($1,$2,'note',$3,$4,'pickup','notified')`, [this.db.companyId, c.id, `Documentation update sent. Done: ${i.done}. Remaining: ${i.remaining}. Due ${due}.`, actor.id]);
    await this.touch(c.id);
    await this.audit.record({ action: 'documentation.client_updated', entity: 'sale', entityId: d.sale_id, meta: { sms, email, by: actor.id } });
    return { sms, email, due };
  }

  // ───────── alerts to CX, each sent once ─────────

  private async once(key: string) {
    const r = await this.db.attempt(() => this.db.query(`INSERT INTO cx_alert_log (company_id, alert_key) VALUES ($1,$2)`, [this.db.companyId, key]));
    return r.ok;
  }
  private async tellCx(n: { type: string; title: string; body?: string; link?: Record<string, unknown>; critical?: boolean }) { for (const role of CX_ROLES) await this.notifications.notifyRole(role, n); }

  /** Called when Finance confirms a payment: CX hears of a first payment and of a final payment (and the documentation clock starts). */
  async onPaymentConfirmed(saleId: string, fully_paid: boolean) {
    const s = await this.db.one<any>(`SELECT s.id, s.sale_no, s.client_id, c.name AS client FROM sales s JOIN clients c ON c.id = s.client_id WHERE s.id = $1`, [saleId]);
    if (!s) return;
    const n = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM client_payments WHERE sale_id = $1 AND status = 'confirmed'`, [saleId]))!.n;
    if (n === 1 && (await this.once(`first:${saleId}`))) await this.tellCx({ type: 'cx.first_payment', title: `First payment received: ${s.client}`, body: `${s.sale_no}. A welcome call is a good idea.`, link: { client_id: s.client_id } });
    if (fully_paid) {
      await this.db.query(`UPDATE clients SET payment_status = 'completed' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM sales WHERE client_id = $1 AND status = 'active')`, [s.client_id]);
      if (await this.once(`final:${saleId}`)) await this.tellCx({ type: 'cx.final_payment', title: `Final payment cleared: ${s.client}`, body: s.sale_no, link: { client_id: s.client_id } });
      await this.openCase(saleId);
    }
  }

  /**
   * The daily rounds: clients behind on an installment, the documentation clock (a reminder at the one-week mark for CX and Admin, and again if
   * it is overdue), clients not spoken to for too long (a shorter period for HNI clients), and birthdays. Safe to run often.
   */
  async runJobs(now = new Date()) {
    const cfg = await this.settings(); const out = { behind: 0, documentation: 0, checkins: 0, birthdays: 0 };
    // behind on payment
    for (const i of await this.db.rows<any>(
      `SELECT i.id, i.seq, i.due_date, (current_date - i.due_date) AS days, s.sale_no, s.client_id, c.name AS client FROM sale_installments i JOIN sales s ON s.id = i.sale_id JOIN clients c ON c.id = s.client_id
        WHERE s.status = 'active' AND i.paid_kobo < i.amount_kobo AND i.due_date < current_date AND c.deleted_at IS NULL`)) {
      if (await this.once(`behind:${i.id}`)) { await this.tellCx({ type: 'cx.behind_on_payment', title: `Behind on payment: ${i.client}`, body: `Installment ${i.seq} on ${i.sale_no} was due ${String(i.due_date).slice(0, 10)} (${i.days} days ago).`, link: { client_id: i.client_id } }); out.behind++; }
    }
    // documentation: the one-week mark and overdue
    for (const d of await this.db.rows<any>(`SELECT d.*, c.name AS client FROM documentation_cases d JOIN clients c ON c.id = d.client_id WHERE d.status IN ('pending','in_progress')`)) {
      const left = (new Date(d.deadline_at).getTime() - now.getTime()) / 86_400_000; const half = cfg.documentation_days / 2;
      if (!d.week_alert_at && left <= half && left > 0) {
        await this.tellCx({ type: 'cx.documentation_week', title: `Documentation half-way: ${d.client}`, body: `${Math.ceil(left)} days left. Send the client a milestone update (done, remaining, due date).`, link: { client_id: d.client_id } });
        for (const role of cfg.documentation_admin_roles) await this.notifications.notifyRole(role, { type: 'documentation.week', title: `Documentation half-way: ${d.client}`, body: `${Math.ceil(left)} days left.`, link: { client_id: d.client_id }, critical: true });
        await this.db.query(`UPDATE documentation_cases SET week_alert_at = now() WHERE id = $1`, [d.id]); out.documentation++;
      }
      if (!d.overdue_alert_at && left <= 0) {
        await this.tellCx({ type: 'cx.documentation_overdue', title: `Documentation overdue: ${d.client}`, body: 'The deadline has passed. Tell the client where it stands.', link: { client_id: d.client_id }, critical: true });
        for (const role of cfg.documentation_admin_roles) await this.notifications.notifyRole(role, { type: 'documentation.overdue', title: `Documentation overdue: ${d.client}`, link: { client_id: d.client_id }, critical: true });
        await this.db.query(`UPDATE documentation_cases SET overdue_alert_at = now() WHERE id = $1`, [d.id]); out.documentation++;
      }
    }
    // clients going quiet
    for (const c of await this.db.rows<any>(
      `SELECT id, name, hni, coalesce(last_contact_at, created_at) AS last_at FROM clients WHERE deleted_at IS NULL AND (payment_status IS NOT NULL OR EXISTS (SELECT 1 FROM sales s WHERE s.client_id = clients.id))`)) {
      const months = c.hni ? cfg.checkin_months_hni : cfg.checkin_months;
      const cutoff = new Date(now); cutoff.setMonth(cutoff.getMonth() - months);
      if (new Date(c.last_at) < cutoff && (await this.once(`checkin:${c.id}:${new Date(c.last_at).toISOString().slice(0, 10)}`))) {
        await this.tellCx({ type: 'cx.checkin_due', title: `Check in with ${c.name}`, body: `Last spoken to ${new Date(c.last_at).toISOString().slice(0, 10)}. ${c.hni ? 'HNI clients are checked in on every ' + months + ' months.' : 'The check-in period is ' + months + ' months.'}`, link: { client_id: c.id } }); out.checkins++;
      }
    }
    // birthdays
    const md = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    for (const c of await this.db.rows<any>(`SELECT id, name FROM clients WHERE deleted_at IS NULL AND substr(profile->>'date_of_birth', 6, 5) = $1`, [md])) {
      if (await this.once(`birthday:${c.id}:${now.getFullYear()}`)) { await this.tellCx({ type: 'cx.birthday', title: `Birthday today: ${c.name}`, body: 'A call or a message goes a long way.', link: { client_id: c.id } }); out.birthdays++; }
    }
    return out;
  }

  // ───────── one client, everything ─────────

  /** Everything about one client in one response: payment, contact, tags, documents, changes, tickets, scores, reviews, wellness visits. */
  async profile(clientId: string, canSeeIdentity: boolean) {
    const c = await this.db.one<any>(`SELECT id, name, phone, email, payment_status, hni, residency, last_contact_at, product_interest, import_plan, import_next_due, import_balance_kobo, created_at, profile FROM clients WHERE id = $1 AND deleted_at IS NULL`, [clientId]);
    if (!c) throw new NotFoundException('Client not found');
    const [sales, interactions, changes, cases, tickets, feedback, reviews, wellness] = await Promise.all([
      this.db.rows<any>(`SELECT s.id, s.sale_no, s.status, s.plan_name, s.price_kobo, s.paid_kobo, p.plot_number, e.name AS estate,
                                (SELECT due_date FROM sale_installments i WHERE i.sale_id = s.id AND i.paid_kobo < i.amount_kobo ORDER BY seq LIMIT 1) AS next_due,
                                (SELECT amount_kobo - paid_kobo FROM sale_installments i WHERE i.sale_id = s.id AND i.paid_kobo < i.amount_kobo ORDER BY seq LIMIT 1) AS next_amount_kobo
                           FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.client_id = $1 ORDER BY s.created_at DESC`, [clientId]),
      this.interactions(clientId), this.changes({ client_id: clientId }), this.cases({ client_id: clientId }),
      this.db.rows<any>(`SELECT t.id, t.ticket_no, t.subject, t.status, t.kind, t.complaint_type, t.channel, t.created_at, t.resolution FROM tickets t WHERE t.client_id = $1 ORDER BY t.created_at DESC`, [clientId]),
      this.feedback(clientId), this.reviews(clientId),
      this.db.rows<any>(`SELECT i.id, i.at, i.wellness_status, i.product_interest, i.summary FROM interactions i WHERE i.client_id = $1 AND i.type = 'wellness_visit' ORDER BY i.at DESC`, [clientId]),
    ]);
    const p = c.profile ?? {};
    return {
      id: c.id, name: c.name, phone: c.phone, email: c.email, payment_status: c.payment_status, hni: c.hni, residency: c.residency, last_contact_at: c.last_contact_at, birthday: p.date_of_birth ?? null,
      product_interest: c.product_interest ?? [], can_see_identity: canSeeIdentity, has_nin: !!p.nin_enc, has_passport_photo: !!p.photo_file_id, has_id_document: !!p.nin_doc,
      balance_kobo: sales.some((s) => s.status === 'active') ? sales.filter((s) => s.status === 'active').reduce((n, s) => n + (Number(s.price_kobo) - Number(s.paid_kobo)), 0) : Number(c.import_balance_kobo ?? 0),
      list_plan: c.import_plan || c.import_next_due || c.import_balance_kobo != null ? { plan: c.import_plan, next_due: c.import_next_due ? String(c.import_next_due).slice(0, 10) : null, balance_kobo: c.import_balance_kobo != null ? Number(c.import_balance_kobo) : null, from_tripay: sales.some((s) => s.status === 'active') } : null, sales,
      interactions, open_follow_ups: interactions.filter((x: any) => x.follow_up_status === 'notified').length, changes, documentation: cases, tickets, feedback, reviews, wellness,
    };
  }

  // ───────── monthly report ─────────

  /** One month in numbers with the three months before it, for trends. `month` is YYYY-MM. */
  async monthly(month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('Month is YYYY-MM');
    const start = (m: string, back: number) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 - back, 1)); return d.toISOString().slice(0, 10); };
    const months = [3, 2, 1, 0].map((b) => ({ month: start(month, b).slice(0, 7), from: start(month, b), to: start(month, b - 1) }));
    const out: any[] = [];
    for (const m of months) {
      const q = async (sql: string) => (await this.db.one<any>(sql, [m.from, m.to]))!;
      const t = await q(`SELECT count(*)::int AS tickets, count(*) FILTER (WHERE kind = 'complaint')::int AS complaints, count(*) FILTER (WHERE channel = 'whatsapp')::int AS whatsapp, count(*) FILTER (WHERE status IN ('resolved','closed'))::int AS resolved FROM tickets WHERE created_at >= $1 AND created_at < $2`);
      const cs = await q(`SELECT round(avg(score)::numeric, 2)::float AS csat, count(*)::int AS csat_n FROM csat_responses WHERE responded_at >= $1 AND responded_at < $2`);
      const np = await q(`SELECT count(*)::int AS nps_n, CASE WHEN count(*) = 0 THEN NULL ELSE round(((count(*) FILTER (WHERE score >= 9) - count(*) FILTER (WHERE score <= 6)) * 100.0 / count(*))::numeric, 0)::int END AS nps FROM nps_surveys WHERE responded_at >= $1 AND responded_at < $2 AND score IS NOT NULL`);
      const rv = await q(`SELECT count(*) FILTER (WHERE left_review = 'yes')::int AS reviews_left, count(*)::int AS reviews_asked FROM client_reviews WHERE created_at >= $1 AND created_at < $2`);
      const ia = await q(`SELECT count(*)::int AS interactions, count(*) FILTER (WHERE type = 'wellness_visit' AND wellness_status IN ('completed','video_checkin'))::int AS wellness FROM interactions WHERE at >= $1 AND at < $2 AND client_id IS NOT NULL`);
      const pay = await q(`SELECT coalesce(sum(amount_kobo), 0)::bigint AS collected_kobo, count(*)::int AS payments FROM client_payments WHERE status = 'confirmed' AND coalesce(confirmed_at, created_at) >= $1 AND coalesce(confirmed_at, created_at) < $2`);
      out.push({ month: m.month, ...t, ...cs, ...np, ...rv, ...ia, payments: pay.payments, collected_kobo: Number(pay.collected_kobo) });
    }
    const [from, to] = [months[3].from, months[3].to];
    const complaintTypes = await this.db.rows(`SELECT coalesce(complaint_type, 'unspecified') AS type, count(*)::int AS n FROM tickets WHERE kind = 'complaint' AND created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY n DESC`, [from, to]);
    const channels = await this.db.rows(`SELECT channel, count(*)::int AS n FROM tickets WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY n DESC`, [from, to]);
    const repeat = await this.db.rows(`SELECT c.name AS client, count(*)::int AS complaints FROM tickets t JOIN clients c ON c.id = t.client_id WHERE t.kind = 'complaint' AND t.created_at >= $1 AND t.created_at < $2 GROUP BY c.name HAVING count(*) > 1 ORDER BY complaints DESC`, [from, to]);
    return { month, trend: out, complaint_types: complaintTypes, channels, repeat_complainants: repeat, themes: await this.themeCounts(), reviews: await this.reviewStats() };
  }

  async monthlyCsv(month: string) {
    const r = await this.monthly(month);
    const rows: (string | number)[][] = [['Month', 'Tickets', 'Complaints', 'WhatsApp tickets', 'Resolved', 'CSAT average', 'CSAT answers', 'NPS', 'NPS answers', 'Reviews left', 'Interactions', 'Wellness visits held', 'Payments confirmed', 'Collected (naira)']];
    for (const t of r.trend) rows.push([t.month, t.tickets, t.complaints, t.whatsapp, t.resolved, t.csat ?? '', t.csat_n, t.nps ?? '', t.nps_n, t.reviews_left, t.interactions, t.wellness, t.payments, t.collected_kobo / 100]);
    rows.push([], ['Complaints by type, ' + month], ...r.complaint_types.map((x: any) => [x.type, x.n]));
    return rows.map((row) => row.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')).join('\n') + '\n';
  }
}

/** Runs the daily rounds every hour on a server that stays up (servers without a timer run them when someone opens Customer Experience). */
@Injectable()
export class CxRelationshipBackground implements OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger('CxJobs');
  private timer?: NodeJS.Timeout;
  private lastRun = new Map<string, number>();
  constructor(private db: DbService, private svc: CxRelationshipService) {}
  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.CX_JOBS === 'off') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e?.stack || String(e))), 60 * 60_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async tick() { for (const c of (await this.db.system<{ id: string }>(`SELECT id FROM companies`)).rows) await this.db.runInTenant(c.id, undefined, () => this.svc.runJobs()); }
  /** Call inside a request. */
  async roundsIfDue() {
    const id = this.db.companyId;
    if (Date.now() - (this.lastRun.get(id) ?? 0) < 60 * 60_000) return;
    this.lastRun.set(id, Date.now());
    await this.svc.runJobs();
  }
}
