import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { normalizeEmail, normalizePhone, parseCsv, today } from '../../common/util';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { cfg } from '../../config';

export const ONBOARDING_ITEMS = [
  { key: 'physical_onboarding', name: 'Physical onboarding' },
  { key: 'form_b', name: 'Form B' },
  { key: 'cbt_1', name: 'CBT #1' },
  { key: 'cbt_2', name: 'CBT #2' },
  { key: 'cbt_3', name: 'CBT #3' },
  { key: 'site_tour', name: 'Site tour' },
  { key: 'documents_verification', name: 'Documents verification' },
  { key: 'form_c', name: 'Form C' },
];
const PIPELINE = ['entry_registered', 'onboarding', 'ready_for_induction'];
/** The checklist item an event ticks: a CBT event says which of the three CBTs it is. */
const eventItem = (e: { kind: string; cbt_no?: number | null }) => e.kind === 'cbt' ? `cbt_${e.cbt_no ?? 1}` : e.kind === 'onboarding_session' ? 'physical_onboarding' : 'site_tour';

export interface SourceInput { referral_code?: string; campaign_slug?: string; walk_in?: boolean; received_by?: string }
export interface ResolvedSource {
  source: 'referral' | 'consultant_campaign' | 'triconna_ads' | 'walk_in' | 'organic';
  source_realtor_id: string | null; source_campaign_id: string | null; source_staff_id: string | null;
  referral_earner_type: 'associate' | 'consultant' | 'none';
  referral_earner_realtor_id: string | null; referral_earner_campaign_id: string | null;
  upline_id: string | null; ignored: string[];
}

@Injectable()
export class RealtorsService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private approvals: ApprovalsService, private outbox: OutboxService) {}

  onModuleInit() {
    this.approvals.register('realtor_source_correction', {
      onApproved: (req) => this.applySourceCorrection(req),
    });
    // Tri-Pay may answer a registration with its own ID for the realtor: keep it, so that the induction that follows names the same person.
    this.outbox.onSent('realtor.registered', async (p, answer) => {
      const ref = answer?.tripay_realtor_ref ?? answer?.data?.tripay_realtor_ref;
      if (typeof ref === 'string' && ref.trim() && p?.realtor_ref && !(await this.db.one(`SELECT 1 FROM realtors WHERE tripay_realtor_ref = $2 AND id <> $1`, [p.realtor_ref, ref.trim()]))) {   // an ID already held by another realtor is ignored, not forced
        await this.db.query(`UPDATE realtors SET tripay_realtor_ref = coalesce(tripay_realtor_ref, $2) WHERE id = $1`, [p.realtor_ref, ref.trim()]);
      }
    });
    // The induction must carry Tri-Pay's ID for the realtor. If Tri-Pay has not confirmed the registration yet, it waits (for up to a day), then goes anyway and Tri-Pay's answer tells us why not.
    this.outbox.prepare('realtor.inducted', async (p, row) => {
      const r: any = p?.realtor_ref ? await this.db.one(`SELECT tripay_realtor_ref FROM realtors WHERE id = $1`, [p.realtor_ref]) : null;
      const ref = r?.tripay_realtor_ref ?? p.tripay_realtor_ref ?? null;
      if (!ref && cfg.tripayBaseUrl && Date.now() - new Date(row.created_at).getTime() < 24 * 3600 * 1000) return { hold: 'Waiting for Tri-Pay to confirm it has registered this realtor' };
      return { ...p, tripay_realtor_ref: ref };
    });
  }

  /** What Tri-Pay is told when a realtor is created in Tri-OP, so that it can create the same person in its own system. */
  private registeredPayload(r: any, upline: any | null) {
    return {
      realtor_ref: r.id, name: r.name, phone: r.phone_norm, email: r.email ?? null, how_heard: r.how_heard ?? null, source: r.source,
      onboarding_batch: r.onboarding_batch ?? null, address: r.home_address ?? null,
      upline_ref: upline?.tripay_realtor_ref ?? null, upline_referral_code: upline?.referral_code ?? null,
      created_in: 'tri-op', registered_at: r.created_at,
    };
  }
  /** Tells Tri-Pay about a realtor created in Tri-OP. Safe to call again: a realtor is only ever queued once. */
  async announceToTriPay(r: any) {
    if (r.tripay_realtor_ref) return false;
    const upline = r.upline_id ? await this.db.one(`SELECT tripay_realtor_ref, referral_code FROM realtors WHERE id = $1`, [r.upline_id]) : null;
    await this.outbox.enqueue('realtor.registered', this.registeredPayload(r, upline), `realtor.registered:${r.id}`);
    return true;
  }
  /** Queues every realtor Tri-Pay has not been told about (for realtors who were created before the connection was set up). */
  async announceAllToTriPay() {
    const rows = await this.db.rows(`SELECT * FROM realtors WHERE tripay_realtor_ref IS NULL AND stage NOT IN ('exited') ORDER BY created_at`);
    let queued = 0;
    for (const r of rows) {
      const before = await this.db.one(`SELECT 1 FROM outbox WHERE idempotency_key = $1`, [`realtor.registered:${r.id}`]);
      if (before) continue;
      if (await this.announceToTriPay(r)) queued++;
    }
    return { queued, already_sent_or_known: rows.length - queued, total_without_tripay_id: rows.length };
  }

  // ───────── Source attribution (the link or code decides; "how did you hear" is marketing only) ─────────

  /** Precedence: a valid referral code, then a Consultant campaign link, then Triconna's own ads, then walk-in, else organic. */
  async resolveSource(input: SourceInput, actorId: string | null, excludeRealtorId?: string): Promise<ResolvedSource> {
    const ignored: string[] = [];
    const out: ResolvedSource = { source: 'organic', source_realtor_id: null, source_campaign_id: null, source_staff_id: null,
      referral_earner_type: 'none', referral_earner_realtor_id: null, referral_earner_campaign_id: null, upline_id: null, ignored };
    const ref = input.referral_code
      ? await this.db.one(`SELECT id FROM realtors WHERE referral_code = $1 AND stage IN ('inducted','maverick') AND ($2::uuid IS NULL OR id <> $2)`, [input.referral_code.trim().toUpperCase(), excludeRealtorId ?? null])
      : null;
    if (input.referral_code && !ref) ignored.push('referral_code');
    const camp = input.campaign_slug
      ? await this.db.one(`SELECT * FROM consultant_campaigns WHERE slug = $1 AND active AND (starts_on IS NULL OR starts_on <= current_date) AND (ends_on IS NULL OR ends_on >= current_date)`, [input.campaign_slug])
      : null;
    if (input.campaign_slug && !camp) ignored.push('campaign_slug');

    if (ref) return { ...out, source: 'referral', source_realtor_id: ref.id, referral_earner_type: 'associate', referral_earner_realtor_id: ref.id, upline_id: ref.id };
    if (camp?.kind === 'consultant') return { ...out, source: 'consultant_campaign', source_campaign_id: camp.id, referral_earner_type: 'consultant', referral_earner_campaign_id: camp.id };
    if (camp?.kind === 'brand') return { ...out, source: 'triconna_ads', source_campaign_id: camp.id };
    if (input.walk_in) return { ...out, source: 'walk_in', source_staff_id: input.received_by ?? actorId };
    return out;
  }

  // ───────── Registration (Form A) ─────────

  async register(input: { name: string; phone: string; email?: string; how_heard?: string; onboarding_batch?: string; address?: string; application?: Record<string, unknown> } & SourceInput, actorId: string | null) {
    const phone = normalizePhone(input.phone);
    if (!phone) throw new BadRequestException('A valid phone number is required');
    const existing = await this.db.one(`SELECT id, name, stage FROM realtors WHERE phone_norm = $1`, [phone]);
    if (existing) throw new ConflictException({ statusCode: 409, message: 'A realtor with this phone number is already registered', existing_id: existing.id, existing_name: existing.name, existing_stage: existing.stage });
    if (input.walk_in && !(input.received_by ?? actorId)) throw new BadRequestException('Walk-ins need the staff member who received them');
    const src = await this.resolveSource(input, actorId);
    const r = await this.db.one(
      `INSERT INTO realtors (company_id, name, phone, phone_norm, email, how_heard, onboarding_batch, upline_id, source, source_realtor_id, source_campaign_id, source_staff_id,
                             referral_earner_type, referral_earner_realtor_id, referral_earner_campaign_id, created_by, home_address, application)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb) RETURNING *`,
      [this.db.companyId, input.name, input.phone, phone, normalizeEmail(input.email), input.how_heard ?? null, input.onboarding_batch ?? null, src.upline_id, src.source,
        src.source_realtor_id, src.source_campaign_id, src.source_staff_id, src.referral_earner_type, src.referral_earner_realtor_id, src.referral_earner_campaign_id, actorId, input.address?.trim() || null, JSON.stringify(input.application ?? {})]);
    for (const i of ONBOARDING_ITEMS) await this.db.query(`INSERT INTO onboarding_items (realtor_id, company_id, item_key) VALUES ($1,$2,$3)`, [r.id, this.db.companyId, i.key]);
    await this.db.query(`INSERT INTO realtor_stage_history (company_id, realtor_id, from_stage, to_stage, actor_id) VALUES ($1,$2,NULL,'entry_registered',$3)`, [this.db.companyId, r.id, actorId]);
    await this.audit.record({ action: 'realtor.registered', entity: 'realtor', entityId: r.id, after: { name: r.name, source: r.source, earner: r.referral_earner_type, ignored: src.ignored } });
    await this.notifications.notifyRole('realtors_development', { type: 'realtor.registered', title: `New realtor registered: ${r.name}`, body: `Source: ${r.source}`, link: { realtor_id: r.id } });
    // A realtor created here is told to Tri-Pay straight away so that Tri-Pay holds the same person; one that came from Tri-Pay is already there.
    if ((input.application as any)?.created_in !== 'tri-pay') await this.announceToTriPay(r);
    return { ...r, ignored_inputs: src.ignored };
  }

  /**
   * Brings in realtors that already exist (from a spreadsheet). Each row keeps its real stage and level: an Associate or Maverick row arrives already
   * inducted with its checklist ticked; nobody is sent to Tri-Pay and no one is notified. Columns: name, phone, email, level (Associate or Maverick),
   * stage, onboarding_batch, address, how_heard, referral_code, tripay_realtor_ref, upline_phone, joined_on, and one optional column per onboarding step
   * (physical_onboarding, form_b, cbt_1, cbt_2, cbt_3, site_tour, documents_verification, form_c: yes, or the date it was done). A person in the pipeline arrives
   * with those steps ticked and, when no stage is given, in the stage the ticks imply. Rows with a phone already registered are skipped.
   */
  async importCsv(csv: string, actorId: string) {
    const rows = parseCsv(csv);
    if (rows.length > 2000) throw new BadRequestException('Import at most 2,000 realtors at a time');
    const summary = { total: rows.length, created: 0, duplicates: 0, failed: [] as { row: number; error: string }[] };
    const STAGES: Record<string, string> = { entry: 'entry_registered', 'entry registered': 'entry_registered', onboarding: 'onboarding', 'ready for induction': 'ready_for_induction', inducted: 'inducted', associate: 'inducted', maverick: 'maverick', inactive: 'inactive', exited: 'exited' };
    let n = 1;
    for (const r of rows) {
      n++;
      const res = await this.db.attempt(async () => {
        const name = (r.name ?? '').trim(); if (name.length < 2) throw new BadRequestException('Name is required');
        const phone = normalizePhone(r.phone); if (!phone) throw new BadRequestException('A valid phone number is required');
        if (await this.db.one(`SELECT id FROM realtors WHERE phone_norm = $1`, [phone])) return 'duplicate' as const;
        const level = (r.level ?? '').trim().toLowerCase();
        if (level && !['associate', 'maverick'].includes(level)) throw new BadRequestException('Level must be Associate or Maverick (or empty)');
        const stageIn = (r.stage ?? '').trim().toLowerCase();
        if (stageIn && !STAGES[stageIn]) throw new BadRequestException(`Unknown stage "${r.stage}"`);
        // Onboarding steps done so far: "yes" (done on the joined date, or today) or the date itself.
        const joinedOn = /^\d{4}-\d{2}-\d{2}$/.test((r.joined_on ?? '').trim()) ? r.joined_on.trim() : null;
        const ticks: Record<string, string | null> = {};
        for (const i of ONBOARDING_ITEMS) { const v = (r[i.key] ?? '').trim(); ticks[i.key] = !v ? null : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : /^(y|yes|true|1|done|x|✓)$/i.test(v) ? (joinedOn ?? today()) : null; }
        const doneCount = Object.values(ticks).filter(Boolean).length;
        const implied = doneCount === ONBOARDING_ITEMS.length ? 'ready_for_induction' : doneCount ? 'onboarding' : 'entry_registered';
        let stage = level === 'maverick' ? 'maverick' : level === 'associate' ? 'inducted' : stageIn ? STAGES[stageIn] : implied;
        if (level && stageIn && ['inactive', 'exited'].includes(STAGES[stageIn])) stage = STAGES[stageIn];
        const everInducted = ['inducted', 'maverick'].includes(stage) || (!!level && ['inactive', 'exited'].includes(stage));
        const before = ['inactive'].includes(stage) ? (level === 'maverick' ? 'maverick' : level === 'associate' ? 'inducted' : null) : null;
        const email = normalizeEmail(r.email); const code = r.referral_code?.trim().toUpperCase() || null; const ref = r.tripay_realtor_ref?.trim() || null;
        if (code && await this.db.one(`SELECT id FROM realtors WHERE referral_code = $1`, [code])) throw new ConflictException('Referral code already used');
        if (ref && await this.db.one(`SELECT id FROM realtors WHERE tripay_realtor_ref = $1`, [ref])) throw new ConflictException('Tri-Pay reference already used');
        const upline = r.upline_phone ? await this.db.one(`SELECT id FROM realtors WHERE phone_norm = $1`, [normalizePhone(r.upline_phone)]) : null;
        const joined = /^\d{4}-\d{2}-\d{2}$/.test((r.joined_on ?? '').trim()) ? r.joined_on.trim() : null;
        const row = await this.db.one(
          `INSERT INTO realtors (company_id, name, phone, phone_norm, email, how_heard, onboarding_batch, upline_id, source, referral_earner_type, stage, stage_before_inactive,
                                 inducted_at, tripay_realtor_ref, referral_code, created_by, home_address, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'organic','none',$9,$10, CASE WHEN $11::boolean THEN coalesce($12::date, now()) END, $13,$14,$15,$16, coalesce($12::timestamptz, now())) RETURNING id`,
          [this.db.companyId, name, r.phone, phone, email, r.how_heard?.trim() || null, r.onboarding_batch?.trim() || null, upline?.id ?? null, stage, before, everInducted, joined, ref, code, actorId, r.address?.trim() || null]);
        for (const i of ONBOARDING_ITEMS) { const when = everInducted ? (joined ?? today()) : ticks[i.key]; await this.db.query(`INSERT INTO onboarding_items (realtor_id, company_id, item_key, done_on, done_by) VALUES ($1,$2,$3,$4,$5)`, [row.id, this.db.companyId, i.key, when, when ? actorId : null]); }
        await this.db.query(`INSERT INTO realtor_stage_history (company_id, realtor_id, from_stage, to_stage, reason, actor_id) VALUES ($1,$2,NULL,$3,'Imported from an existing record',$4)`, [this.db.companyId, row.id, stage, actorId]);
        return 'created' as const;
      });
      if (!res.ok) summary.failed.push({ row: n, error: res.error?.response?.message ?? res.error?.message ?? 'Invalid row' });
      else if (res.value === 'duplicate') summary.duplicates++; else summary.created++;
    }
    await this.audit.record({ action: 'realtor.imported', entity: 'realtor', entityId: null as any, meta: { total: summary.total, created: summary.created, duplicates: summary.duplicates, failed: summary.failed.length } });
    return summary;
  }

  // ───────── Stage movement ─────────

  private async move(realtor: any, to: string, reason: string | null, actorId: string | null) {
    if (realtor.stage === to) return;
    await this.db.query(`UPDATE realtors SET stage = $2, stage_changed_at = now(), last_activity_at = now() WHERE id = $1`, [realtor.id, to]);
    await this.db.query(`INSERT INTO realtor_stage_history (company_id, realtor_id, from_stage, to_stage, reason, actor_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, realtor.id, realtor.stage, to, reason, actorId]);
    await this.audit.record({ action: 'realtor.stage_changed', entity: 'realtor', entityId: realtor.id, before: { stage: realtor.stage }, after: { stage: to }, meta: { reason } });
  }

  async checklist(realtorId: string) {
    const rows = await this.db.rows(`SELECT i.item_key, i.done_on, i.note, u.full_name AS done_by_name FROM onboarding_items i LEFT JOIN users u ON u.id = i.done_by WHERE i.realtor_id = $1`, [realtorId]);
    return ONBOARDING_ITEMS.map((def) => {
      const r = rows.find((x: any) => x.item_key === def.key);
      return { key: def.key, name: def.name, done: !!r?.done_on, done_on: r?.done_on ?? null, done_by: r?.done_by_name ?? null, note: r?.note ?? null };
    });
  }

  /** Ticks (or un-ticks) an item with its date; the stage follows the checklist automatically. */
  async setItem(realtorId: string, key: string, done: boolean, opts: { done_on?: string; note?: string }, actorId: string | null) {
    if (!ONBOARDING_ITEMS.some((i) => i.key === key)) throw new BadRequestException(`Unknown checklist item ${key}`);
    const r = await this.db.one(`SELECT * FROM realtors WHERE id = $1 FOR UPDATE`, [realtorId]);
    if (!r) throw new NotFoundException('Realtor not found');
    if (!PIPELINE.includes(r.stage)) throw new ConflictException(`The checklist is closed once a realtor is ${r.stage.replace('_', ' ')}`);
    if (r.induction_requested_at) throw new ConflictException('Induction has already been requested');
    await this.db.query(
      `UPDATE onboarding_items SET done_on = $3::date, done_by = $4, note = coalesce($5, note) WHERE realtor_id = $1 AND item_key = $2`,
      [realtorId, key, done ? opts.done_on ?? today() : null, done ? actorId : null, opts.note ?? null]);
    await this.db.query(`UPDATE realtors SET last_activity_at = now() WHERE id = $1`, [realtorId]);
    const items = await this.checklist(realtorId);
    const all = items.every((i) => i.done), any = items.some((i) => i.done);
    const target = all ? 'ready_for_induction' : any ? 'onboarding' : 'entry_registered';
    await this.move(r, target, `Checklist ${done ? 'ticked' : 'unticked'}: ${key}`, actorId);
    if (target === 'ready_for_induction' && r.stage !== target) {
      await this.notifications.notifyRole('tarp_admin', { type: 'realtor.ready', title: `${r.name} is ready for induction`, body: 'Approve Form C to induct them.', link: { realtor_id: r.id } });
    }
    return { stage: target, items };
  }

  /** Side states only; the pipeline moves by checklist and by Tri-Pay. */
  async setSideState(realtorId: string, to: 'inactive' | 'exited' | 'reactivate', reason: string, actorId: string | null) {
    const r = await this.db.one(`SELECT * FROM realtors WHERE id = $1 FOR UPDATE`, [realtorId]);
    if (!r) throw new NotFoundException('Realtor not found');
    if (to === 'reactivate') {
      if (r.stage !== 'inactive') throw new ConflictException('Only inactive realtors can be reactivated');
      await this.db.query(`UPDATE realtors SET stage_before_inactive = NULL WHERE id = $1`, [realtorId]);
      await this.move(r, r.stage_before_inactive ?? 'onboarding', reason, actorId);
      return { stage: r.stage_before_inactive ?? 'onboarding' };
    }
    if (r.stage === 'exited') throw new ConflictException('This realtor has already exited');
    if (to === 'inactive' && r.stage === 'inactive') throw new ConflictException('Already inactive');
    await this.db.query(`UPDATE realtors SET stage_before_inactive = $2 WHERE id = $1`, [realtorId, to === 'inactive' ? r.stage : null]);
    await this.move(r, to, reason, actorId);
    return { stage: to };
  }

  // ───────── Induction (Form C → Tri-Pay creates the Associate account and referral code) ─────────

  /** A referral code like Tri-Pay's own: the person's initials and six digits (DE893029). Never repeats. */
  async newReferralCode(name: string): Promise<string> {
    const initials = (name.normalize('NFD').replace(/[^A-Za-z ]/g, '').trim().split(/\s+/).filter(Boolean).map((w) => w[0]).join('').toUpperCase() + 'XX').slice(0, 2);
    for (let i = 0; i < 30; i++) {
      const code = initials + String(Math.floor(Math.random() * 900000) + 100000);
      if (!(await this.db.one(`SELECT 1 FROM realtors WHERE referral_code = $1`, [code]))) return code;
    }
    throw new ConflictException('Could not make a referral code. Try again.');
  }

  async induct(realtorId: string, actorId: string) {
    const r = await this.db.one(`SELECT * FROM realtors WHERE id = $1 FOR UPDATE`, [realtorId]);
    if (!r) throw new NotFoundException('Realtor not found');
    if (r.induction_requested_at) throw new ConflictException('Induction has already been requested');
    if (r.stage !== 'ready_for_induction') throw new UnprocessableEntityException('The onboarding checklist must be complete before Form C can be approved');
    // A realtor created in Tri-OP is inducted here at once: nothing waits for Tri-Pay. Tri-OP makes the referral code and tells Tri-Pay, which only has to record it.
    // A realtor who signed up in Tri-Pay still goes through Tri-Pay creating the Associate account, as before.
    if ((r.application as any)?.created_in !== 'tri-pay') {
      const upline0 = r.upline_id ? await this.db.one(`SELECT tripay_realtor_ref, referral_code FROM realtors WHERE id = $1`, [r.upline_id]) : null;
      const code = r.referral_code ?? await this.newReferralCode(r.name);
      await this.db.query(`UPDATE realtors SET induction_requested_at = now(), inducted_at = coalesce(inducted_at, now()), referral_code = $2, last_activity_at = now() WHERE id = $1`, [realtorId, code]);
      await this.move(r, 'inducted', 'Form C approved in Tri-OP', actorId);
      await this.outbox.enqueue('realtor.inducted', {
        realtor_ref: r.id, tripay_realtor_ref: r.tripay_realtor_ref ?? null, name: r.name, phone: r.phone_norm, email: r.email, source: r.source,
        referral_code: code, created_in: 'tri-op', inducted: true,
        upline_ref: upline0?.tripay_realtor_ref ?? null, upline_referral_code: upline0?.referral_code ?? null,
        referral_earner: { type: r.referral_earner_type, realtor_ref: r.referral_earner_realtor_id },
      }, `realtor.inducted:${r.id}`);
      await this.audit.record({ action: 'realtor.inducted', entity: 'realtor', entityId: r.id, meta: { form_c_approved_by: actorId, referral_code: code, created_in: 'tri-op' } });
      await this.notifications.notifyRole('tarp_admin', { type: 'realtor.inducted', title: `${r.name} is now an Associate`, body: `Referral code ${code}`, link: { realtor_id: r.id } });
      return { id: r.id, induction_requested: true, inducted: true, referral_code: code };
    }
    const upline = r.upline_id ? await this.db.one(`SELECT tripay_realtor_ref, referral_code FROM realtors WHERE id = $1`, [r.upline_id]) : null;
    await this.db.query(`UPDATE realtors SET induction_requested_at = now(), last_activity_at = now() WHERE id = $1`, [realtorId]);
    await this.outbox.enqueue('realtor.inducted', {
      realtor_ref: r.id, tripay_realtor_ref: r.tripay_realtor_ref ?? null, name: r.name, phone: r.phone_norm, email: r.email,
      source: r.source, upline_ref: upline?.tripay_realtor_ref ?? null, upline_referral_code: upline?.referral_code ?? null,
      referral_earner: { type: r.referral_earner_type, realtor_ref: r.referral_earner_realtor_id },
    }, `realtor.inducted:${r.id}`);
    await this.audit.record({ action: 'realtor.induction_requested', entity: 'realtor', entityId: r.id, meta: { form_c_approved_by: actorId } });
    return { id: r.id, induction_requested: true };
  }

  /**
   * A realtor who signed up in Tri-Pay (or had an account made for them there). Tri-OP records them so they go through onboarding here: the physical
   * session, the CBTs, documents and Form C. Until Form C is approved they are NOT inducted: their referral code is not valid on client forms and Tri-Pay
   * is told nothing more. Safe to repeat: the same Tri-Pay realtor (or phone number) is only ever recorded once.
   */
  async onTriPayRegistered(d: { realtor_ref?: string; tripay_realtor_ref: string; name?: string; phone?: string; email?: string; referral_code?: string; referred_by_code?: string; upline_referral_code?: string }) {
    if (!d.tripay_realtor_ref) throw new BadRequestException('tripay_realtor_ref is required');
    const phone = d.phone ? normalizePhone(d.phone) : null;
    let r: any = await this.db.one(`SELECT * FROM realtors WHERE tripay_realtor_ref = $1`, [d.tripay_realtor_ref]);
    if (!r && d.realtor_ref && /^[0-9a-f-]{36}$/i.test(d.realtor_ref)) r = await this.db.one(`SELECT * FROM realtors WHERE id = $1`, [d.realtor_ref]);   // a realtor we told Tri-Pay about
    if (!r && phone) r = await this.db.one(`SELECT * FROM realtors WHERE phone_norm = $1`, [phone]);
    let created = false;
    if (!r) {
      if (!d.name || !phone) throw new BadRequestException('name and phone are required for a realtor Tri-OP has not met yet');
      const reg = await this.register({ name: d.name, phone: d.phone!, email: d.email, how_heard: 'Tri-Pay sign-up', referral_code: d.referred_by_code ?? d.upline_referral_code, application: { created_in: 'tri-pay' } }, null);
      r = await this.db.one(`SELECT * FROM realtors WHERE id = $1`, [reg.id]); created = true;
    }
    const code = d.referral_code ? d.referral_code.trim().toUpperCase() : null;
    const free = code ? !(await this.db.one(`SELECT 1 FROM realtors WHERE referral_code = $1 AND id <> $2`, [code, r.id])) : false;
    await this.db.query(`UPDATE realtors SET tripay_realtor_ref = coalesce(tripay_realtor_ref, $2), referral_code = coalesce(referral_code, $3), email = coalesce(email, $4), last_activity_at = now() WHERE id = $1`,
      [r.id, d.tripay_realtor_ref, free ? code : null, d.email ? normalizeEmail(d.email) : null]);
    await this.audit.record({ action: 'realtor.linked_to_tripay', entity: 'realtor', entityId: r.id, meta: { tripay_realtor_ref: d.tripay_realtor_ref, created_from_tripay: created } });
    return { id: r.id, stage: r.stage, created };
  }

  /** Tri-Pay created the Associate account: record the referral code and move to Inducted. Safe to repeat. */
  async onAssociateCreated(d: { realtor_ref?: string; tripay_realtor_ref: string; referral_code: string; name?: string; phone?: string; email?: string }) {
    let r = d.realtor_ref ? await this.db.one(`SELECT * FROM realtors WHERE id = $1 FOR UPDATE`, [d.realtor_ref]) : null;
    r ??= d.tripay_realtor_ref ? await this.db.one(`SELECT * FROM realtors WHERE tripay_realtor_ref = $1 FOR UPDATE`, [d.tripay_realtor_ref]) : null;
    if (!r && d.name && d.phone) {
      // an account made in Tri-Pay for someone Tri-OP has not seen: record them for onboarding here. They are not an Associate until Form C is approved.
      return this.onTriPayRegistered(d);
    }
    if (!r) throw new NotFoundException(`Unknown realtor ${d.realtor_ref ?? d.tripay_realtor_ref}`);
    if (!['inducted', 'maverick'].includes(r.stage) && !r.induction_requested_at) {
      // Tri-Pay made the account before Tri-OP finished onboarding: keep the link and the code, but wait for Form C
      return this.onTriPayRegistered({ tripay_realtor_ref: d.tripay_realtor_ref, referral_code: d.referral_code });
    }
    if (['inducted', 'maverick'].includes(r.stage) && r.referral_code === d.referral_code.toUpperCase()) {
      if (!r.tripay_realtor_ref) await this.db.query(`UPDATE realtors SET tripay_realtor_ref = $2, last_activity_at = now() WHERE id = $1`, [r.id, d.tripay_realtor_ref]);
      return r;
    }
    if (['inducted', 'maverick'].includes(r.stage) && r.referral_code && r.referral_code !== d.referral_code.toUpperCase()) {
      // inducted in Tri-OP with its own code: Tri-Pay's account is linked, but the code on client forms stays the one Tri-OP issued
      await this.db.query(`UPDATE realtors SET tripay_realtor_ref = coalesce(tripay_realtor_ref, $2), last_activity_at = now() WHERE id = $1`, [r.id, d.tripay_realtor_ref]);
      await this.audit.record({ action: 'realtor.code_differs', entity: 'realtor', entityId: r.id, meta: { tripay_code: d.referral_code.toUpperCase(), kept: r.referral_code } });
      return r;
    }
    await this.db.query(`UPDATE realtors SET tripay_realtor_ref = $2, referral_code = $3, inducted_at = coalesce(inducted_at, now()) WHERE id = $1`,
      [r.id, d.tripay_realtor_ref, d.referral_code.toUpperCase()]);
    await this.move(r, 'inducted', 'Associate account created in Tri-Pay', null);
    await this.notifications.notifyRole('tarp_admin', { type: 'realtor.inducted', title: `${r.name} is now an Associate`, body: `Referral code ${d.referral_code.toUpperCase()}`, link: { realtor_id: r.id } });
    return r;
  }

  /** Changes made in Tri-Pay: the stage (inducted, maverick, inactive, exited) and/or the performance level (1, 2 or 3) it works out from sales. */
  async onTriPayStage(d: { tripay_realtor_ref: string; stage?: string; level?: number | string }) {
    if (d.stage === undefined && d.level === undefined) throw new BadRequestException('Send a stage, a level, or both');
    if (d.stage !== undefined && !['inducted', 'maverick', 'inactive', 'exited'].includes(d.stage)) throw new BadRequestException(`Unsupported stage ${d.stage}`);
    const level = d.level === undefined || d.level === null ? null : Number(d.level);
    if (d.level !== undefined && d.level !== null && !(Number.isInteger(level) && level! >= 1 && level! <= 3)) throw new BadRequestException('level must be 1, 2 or 3');
    const r = await this.db.one(`SELECT * FROM realtors WHERE tripay_realtor_ref = $1 FOR UPDATE`, [d.tripay_realtor_ref]);
    if (!r) throw new NotFoundException(`Unknown Tri-Pay realtor ${d.tripay_realtor_ref}`);
    if (level !== null && level !== r.tripay_level) {
      await this.db.query(`UPDATE realtors SET tripay_level = $2, last_activity_at = now() WHERE id = $1`, [r.id, level]);
      await this.audit.record({ action: 'realtor.level_changed', entity: 'realtor', entityId: r.id, before: { level: r.tripay_level }, after: { level }, meta: { source: 'tri-pay' } });
    }
    if (d.stage !== undefined) {
      if (d.stage === 'inactive' && r.stage !== 'inactive') await this.db.query(`UPDATE realtors SET stage_before_inactive = $2 WHERE id = $1`, [r.id, r.stage]);
      await this.move(r, d.stage, 'Changed in Tri-Pay', null);
    }
    return { id: r.id, stage: d.stage ?? r.stage, level: level ?? r.tripay_level ?? null };
  }

  // ───────── Source correction (obvious errors only: Operations Director approves, logged, Consultant notified) ─────────

  async requestSourceCorrection(realtorId: string, input: SourceInput & { reason: string }, user: { id: string }) {
    const r = await this.db.one(`SELECT * FROM realtors WHERE id = $1`, [realtorId]);
    if (!r) throw new NotFoundException('Realtor not found');
    const next = await this.resolveSource(input, user.id, realtorId);
    if (next.ignored.length) throw new BadRequestException(`These inputs are not valid: ${next.ignored.join(', ')}`);
    const same = next.source === r.source && next.source_realtor_id === r.source_realtor_id && next.source_campaign_id === r.source_campaign_id && next.source_staff_id === r.source_staff_id;
    if (same) throw new BadRequestException('That is already the recorded source');
    const req = await this.approvals.submit({
      docType: 'realtor_source_correction', docId: r.id, title: `Correct source for ${r.name}: ${r.source} → ${next.source}`, amountKobo: 0,
      payload: { realtor_id: r.id, next, reason: input.reason },
    }, user);
    await this.audit.record({ action: 'realtor.source_correction_requested', entity: 'realtor', entityId: r.id, meta: { reason: input.reason, to: next.source, request_id: req.id } });
    return { approval_request_id: req.id };
  }

  private async applySourceCorrection(req: ApprovalRequest) {
    const { realtor_id, next, reason } = req.payload as { realtor_id: string; next: ResolvedSource; reason: string };
    const r = await this.db.one(`SELECT * FROM realtors WHERE id = $1 FOR UPDATE`, [realtor_id]);
    if (!r) return;
    const before = { source: r.source, source_realtor_id: r.source_realtor_id, source_campaign_id: r.source_campaign_id, referral_earner_type: r.referral_earner_type, upline_id: r.upline_id };
    await this.db.query(`SELECT set_config('app.source_correction', 'on', true)`);
    await this.db.query(
      `UPDATE realtors SET source = $2, source_realtor_id = $3, source_campaign_id = $4, source_staff_id = $5, referral_earner_type = $6,
         referral_earner_realtor_id = $7, referral_earner_campaign_id = $8, upline_id = $9, source_locked_at = now() WHERE id = $1`,
      [realtor_id, next.source, next.source_realtor_id, next.source_campaign_id, next.source_staff_id, next.referral_earner_type,
        next.referral_earner_realtor_id, next.referral_earner_campaign_id, next.upline_id]);
    await this.db.query(`SELECT set_config('app.source_correction', 'off', true)`);
    const after = { source: next.source, source_realtor_id: next.source_realtor_id, source_campaign_id: next.source_campaign_id, referral_earner_type: next.referral_earner_type, upline_id: next.upline_id };
    await this.db.query(`INSERT INTO realtor_source_corrections (company_id, realtor_id, before, after, reason, approval_request_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, realtor_id, JSON.stringify(before), JSON.stringify(after), reason, req.id]);
    await this.audit.record({ action: 'realtor.source_corrected', entity: 'realtor', entityId: realtor_id, before, after, meta: { reason, approval: req.id } });
    // Notice to each Consultant whose attribution changed
    for (const campId of new Set([before.source_campaign_id, next.source_campaign_id].filter(Boolean) as string[])) {
      const c = await this.db.one(`SELECT * FROM consultant_campaigns WHERE id = $1`, [campId]);
      if (c?.kind === 'consultant' && c.consultant_contact) {
        await this.queueMessage({ channel: c.consultant_contact.includes('@') ? 'email' : 'sms', to: c.consultant_contact, subject: 'TARP recruit attribution updated',
          body: `The recorded source of recruit ${r.name} was corrected (${before.source} → ${next.source}). Reason: ${reason}.`, realtorId: realtor_id, relatedType: 'source_correction', relatedId: req.id });
      }
    }
  }

  // ───────── Campaigns (each has its own Form A link) ─────────

  async createCampaign(input: { kind: 'consultant' | 'brand'; name: string; consultant_name?: string; consultant_contact?: string; platform?: string; starts_on?: string; ends_on?: string; budget_kobo?: number; spend_kobo?: number }, actorId: string) {
    if (input.kind === 'consultant' && !input.consultant_name) throw new BadRequestException('Consultant campaigns need the consultant\'s name');
    const c = await this.db.one(
      `INSERT INTO consultant_campaigns (company_id, kind, name, consultant_name, consultant_contact, platform, starts_on, ends_on, budget_kobo, spend_kobo, slug, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, input.kind, input.name, input.consultant_name ?? null, input.consultant_contact ?? null, input.platform ?? null, input.starts_on ?? null, input.ends_on ?? null,
        input.budget_kobo ?? 0, input.spend_kobo ?? 0, randomBytes(5).toString('hex'), actorId]);
    await this.audit.record({ action: 'campaign.created', entity: 'campaign', entityId: c.id, after: { name: c.name, kind: c.kind, slug: c.slug } });
    return c;
  }

  /** Edits a campaign's details; its kind and Form A link (slug) never change, so recorded sources stay valid. */
  async updateCampaign(id: string, patch: Record<string, unknown>) {
    const before = await this.db.one(`SELECT * FROM consultant_campaigns WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Campaign not found');
    if (before.kind === 'consultant' && patch.consultant_name === null) throw new BadRequestException('Consultant campaigns need the consultant\'s name');
    const cols = ['name', 'consultant_name', 'consultant_contact', 'platform', 'starts_on', 'ends_on', 'budget_kobo', 'spend_kobo', 'active'];
    const sets: string[] = []; const p: any[] = [id];
    for (const k of cols) if (patch[k] !== undefined) { p.push(patch[k]); sets.push(`${k} = $${p.length}`); }
    if (!sets.length) return before;
    const c = await this.db.one(`UPDATE consultant_campaigns SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p);
    await this.audit.record({ action: 'campaign.updated', entity: 'campaign', entityId: id, before, after: c });
    return c;
  }

  // ───────── Events, invitations, attendance, reminders ─────────

  async createEvent(input: { kind: string; title: string; starts_at: string; ends_at?: string; location?: string; batch?: string; cbt_no?: number }, actorId: string) {
    const e = await this.db.one(`INSERT INTO realtor_events (company_id, kind, title, starts_at, ends_at, location, batch, created_by, cbt_no) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, input.kind, input.title, input.starts_at, input.ends_at ?? null, input.location ?? null, input.batch ?? null, actorId, input.kind === 'cbt' ? input.cbt_no ?? 1 : null]);
    if (input.batch) await this.invite(e.id, { batch: input.batch });
    return e;
  }

  async invite(eventId: string, who: { realtor_ids?: string[]; batch?: string; stage?: string }) {
    const e = await this.db.one(`SELECT * FROM realtor_events WHERE id = $1`, [eventId]);
    if (!e) throw new NotFoundException('Event not found');
    const ids = who.realtor_ids ?? (await this.db.rows<{ id: string }>(
      `SELECT id FROM realtors WHERE ($1::text IS NULL OR onboarding_batch = $1) AND ($2::text IS NULL OR stage = $2) AND stage IN ('entry_registered','onboarding','ready_for_induction')`,
      [who.batch ?? null, who.stage ?? null])).map((r) => r.id);
    if (!ids.length) return { invited: 0 };
    const added = await this.db.rows<{ realtor_id: string }>(
      `INSERT INTO realtor_event_invites (event_id, realtor_id, company_id) SELECT $1, id, $2 FROM realtors WHERE id = ANY($3::uuid[]) ON CONFLICT DO NOTHING RETURNING realtor_id`, [eventId, this.db.companyId, ids]);
    // Each new invitee gets an invitation (SMS, or email when there is no phone)
    await this.messageInvitees(e, added.map((a) => a.realtor_id), 'Invitation', 'you are invited to', 'event_invite');
    return { invited: added.length };
  }

  private async messageInvitees(e: any, realtorIds: string[], subject: string, lead: string, relatedType: string) {
    if (!realtorIds.length) return 0;
    const rs = await this.db.rows(`SELECT id, name, phone_norm, email FROM realtors WHERE id = ANY($1::uuid[])`, [realtorIds]);
    let n = 0;
    for (const r of rs) {
      const to = r.phone_norm ?? r.email; if (!to) continue;
      await this.queueMessage({ channel: r.phone_norm ? 'sms' : 'email', to, subject: `${subject}: ${e.title}`,
        body: `Hello ${r.name.split(' ')[0]}, ${lead} ${e.title} on ${new Date(e.starts_at).toUTCString()}${e.location ? ' at ' + e.location : ''}.`,
        realtorId: r.id, relatedType, relatedId: e.id });
      n++;
    }
    return n;
  }

  /** Sends a reminder now to every invitee who has not attended yet (the scheduled job also reminds the day before). */
  async remindEvent(eventId: string) {
    const e = await this.db.one(`SELECT * FROM realtor_events WHERE id = $1`, [eventId]);
    if (!e) throw new NotFoundException('Event not found');
    const ids = (await this.db.rows<{ realtor_id: string }>(`SELECT realtor_id FROM realtor_event_invites WHERE event_id = $1 AND status = 'invited'`, [eventId])).map((r) => r.realtor_id);
    const reminded = await this.messageInvitees(e, ids, 'Reminder', 'reminder:', 'event_reminder');
    await this.db.query(`UPDATE realtor_event_invites SET reminded_at = now() WHERE event_id = $1 AND status = 'invited'`, [eventId]);
    return { reminded };
  }

  /** Deletes an event nobody has attended yet (attendance ticks onboarding items, so such an event stays on record). */
  async deleteEvent(eventId: string) {
    const e = await this.db.one(`SELECT * FROM realtor_events WHERE id = $1`, [eventId]);
    if (!e) throw new NotFoundException('Event not found');
    const att = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM realtor_event_invites WHERE event_id = $1 AND status = 'attended'`, [eventId]);
    if (att!.n) throw new ConflictException('Attendance has been recorded for this event, so it cannot be deleted');
    await this.db.query(`DELETE FROM realtor_event_invites WHERE event_id = $1`, [eventId]);
    await this.db.query(`DELETE FROM realtor_events WHERE id = $1`, [eventId]);
    await this.audit.record({ action: 'realtor_event.deleted', entity: 'realtor_event', entityId: eventId, before: { title: e.title, starts_at: e.starts_at } });
    return { id: eventId, deleted: true };
  }

  /** Marks attendance; attending an onboarding session, CBT or site tour ticks the matching checklist item with the event date. */
  async markAttendance(eventId: string, attendance: { realtor_id: string; attended: boolean }[], actorId: string) {
    const e = await this.db.one(`SELECT * FROM realtor_events WHERE id = $1`, [eventId]);
    if (!e) throw new NotFoundException('Event not found');
    let ticked = 0;
    for (const a of attendance) {
      const u = await this.db.query(`UPDATE realtor_event_invites SET status = $3 WHERE event_id = $1 AND realtor_id = $2`, [eventId, a.realtor_id, a.attended ? 'attended' : 'absent']);
      if (!u.rowCount) throw new BadRequestException(`Realtor ${a.realtor_id} was not invited to this event`);
      if (a.attended) {
        const done = await this.db.one(`SELECT done_on FROM onboarding_items WHERE realtor_id = $1 AND item_key = $2`, [a.realtor_id, eventItem(e)]);
        const stage = (await this.db.one(`SELECT stage, induction_requested_at FROM realtors WHERE id = $1`, [a.realtor_id]))!;
        if (!done?.done_on && PIPELINE.includes(stage.stage) && !stage.induction_requested_at) {
          await this.setItem(a.realtor_id, eventItem(e), true, { done_on: new Date(e.starts_at).toISOString().slice(0, 10), note: `Attended: ${e.title}` }, actorId);
          ticked++;
        }
      }
    }
    return { recorded: attendance.length, checklist_items_ticked: ticked };
  }

  async eventsBetween(from: string, to: string) {
    return this.db.rows(
      `SELECT e.*, count(i.realtor_id)::int AS invited, count(*) FILTER (WHERE i.status = 'attended')::int AS attended
         FROM realtor_events e LEFT JOIN realtor_event_invites i ON i.event_id = e.id
        WHERE e.starts_at >= $1::date AND e.starts_at < ($2::date + 1) GROUP BY e.id ORDER BY e.starts_at`, [from, to]);
  }

  async queueMessage(m: { channel: 'sms' | 'email' | 'whatsapp'; to: string; subject?: string; body: string; realtorId?: string; relatedType?: string; relatedId?: string }) {
    await this.db.query(
      `INSERT INTO outbound_messages (company_id, channel, to_address, subject, body, realtor_id, related_type, related_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [this.db.companyId, m.channel, m.to, m.subject ?? null, m.body, m.realtorId ?? null, m.relatedType ?? null, m.relatedId ?? null, this.db.userId || null]);
  }

  /** RLT-07: template message to a stage, batch or source; every message is logged on the realtor's record. */
  async bulkMessage(input: { channel: 'sms' | 'email' | 'whatsapp'; subject?: string; body: string; stage?: string; batch?: string; source?: string; realtor_ids?: string[] }) {
    const rs = await this.db.rows(
      `SELECT id, name, phone_norm, email FROM realtors WHERE ($1::text IS NULL OR stage = $1) AND ($2::text IS NULL OR onboarding_batch = $2) AND ($3::text IS NULL OR source = $3)
         AND ($4::uuid[] IS NULL OR id = ANY($4::uuid[])) AND stage NOT IN ('exited') LIMIT 2000`, [input.stage ?? null, input.batch ?? null, input.source ?? null, input.realtor_ids ?? null]);
    let queued = 0, skipped = 0;
    for (const r of rs) {
      const to = input.channel === 'email' ? r.email : r.phone_norm;
      if (!to) { skipped++; continue; }
      await this.queueMessage({ channel: input.channel, to, subject: input.subject, body: input.body.replace(/\{\{\s*name\s*\}\}/gi, r.name.split(' ')[0]), realtorId: r.id, relatedType: 'bulk' });
      queued++;
    }
    await this.audit.record({ action: 'realtor.bulk_message', entity: 'realtor', meta: { channel: input.channel, queued, skipped, filter: { stage: input.stage, batch: input.batch, source: input.source, realtors: input.realtor_ids?.length } } });
    return { queued, skipped };
  }

  // ───────── Scheduled work ─────────

  /** Reminders for events in the next 24h (once per invitee) and follow-up tasks for realtors who stall at a stage (RLT-06). */
  async runJobs(): Promise<{ reminders: number; followups: number }> {
    let reminders = 0, followups = 0;
    const due = await this.db.rows(
      `SELECT i.event_id, i.realtor_id, e.title, e.starts_at, e.location, r.name, r.phone_norm, r.email
         FROM realtor_event_invites i JOIN realtor_events e ON e.id = i.event_id JOIN realtors r ON r.id = i.realtor_id
        WHERE i.status = 'invited' AND i.reminded_at IS NULL AND e.starts_at > now() AND e.starts_at < now() + interval '24 hours' FOR UPDATE OF i`);
    for (const d of due) {
      const to = d.phone_norm ?? d.email;
      if (to) {
        await this.queueMessage({ channel: d.phone_norm ? 'sms' : 'email', to, subject: `Reminder: ${d.title}`,
          body: `Hello ${d.name.split(' ')[0]}, reminder: ${d.title} on ${new Date(d.starts_at).toUTCString()}${d.location ? ' at ' + d.location : ''}.`,
          realtorId: d.realtor_id, relatedType: 'event_reminder', relatedId: d.event_id });
        reminders++;
      }
      await this.db.query(`UPDATE realtor_event_invites SET reminded_at = now() WHERE event_id = $1 AND realtor_id = $2`, [d.event_id, d.realtor_id]);
    }
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const days = Number(co?.settings?.realtor_stall_days ?? 14);
    const stalled = await this.db.rows(
      `SELECT r.id, r.name, r.stage FROM realtors r WHERE r.stage IN ('entry_registered','onboarding','ready_for_induction') AND r.last_activity_at < now() - ($1::text || ' days')::interval
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.linked_type = 'realtor' AND t.linked_id = r.id::text AND t.deleted_at IS NULL AND t.status IN ('open','in_progress'))`, [String(days)]);
    for (const s of stalled) {
      const a = await this.db.one<{ id: string }>(
        `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
          WHERE r.key IN ('realtors_development', 'tarp_admin') AND u.status = 'active'
          ORDER BY (r.key = 'realtors_development') DESC, (SELECT count(*) FROM tasks t WHERE t.assignee_id = u.id AND t.deleted_at IS NULL AND t.status IN ('open','in_progress')), u.id LIMIT 1`);
      await this.db.query(
        `INSERT INTO tasks (company_id, title, description, assignee_id, due_at, priority, linked_type, linked_id)
         VALUES ($1,$2,$3,$4, now() + interval '48 hours', 'normal', 'realtor', $5)`,
        [this.db.companyId, `Follow up stalled realtor: ${s.name}`, `No activity for ${days}+ days at stage ${s.stage}.`, a?.id ?? null, s.id]);
      await this.notifications.notify([a?.id], { type: 'realtor.stalled', title: `Realtor stalled: ${s.name}`, link: { realtor_id: s.id } });
      followups++;
    }
    return { reminders, followups };
  }

  // ───────── Reports (RLT-10, RLT-11) ─────────

  async recruitmentReport(from: string, to: string) {
    const [bySource, byCampaign, stageTime, attendance, status] = await Promise.all([
      this.db.rows(`SELECT source, count(*)::int AS recruits, count(*) FILTER (WHERE stage IN ('inducted','maverick') OR inducted_at IS NOT NULL)::int AS associates
                      FROM realtors WHERE created_at::date BETWEEN $1 AND $2 GROUP BY source ORDER BY recruits DESC`, [from, to]),
      this.db.rows(`SELECT c.id, c.name, c.kind, c.platform, c.budget_kobo, count(r.id)::int AS recruits,
                           count(r.id) FILTER (WHERE r.stage IN ('inducted','maverick') OR r.inducted_at IS NOT NULL)::int AS associates
                      FROM consultant_campaigns c LEFT JOIN realtors r ON r.source_campaign_id = c.id AND r.created_at::date BETWEEN $1 AND $2
                     GROUP BY c.id ORDER BY recruits DESC`, [from, to]),
      this.db.rows(`SELECT from_stage AS stage, round(avg(days)::numeric, 1) AS avg_days, count(*)::int AS transitions FROM (
                      SELECT h.to_stage AS from_stage, extract(epoch FROM (lead(h.at) OVER (PARTITION BY h.realtor_id ORDER BY h.id) - h.at)) / 86400 AS days
                        FROM realtor_stage_history h) t WHERE days IS NOT NULL GROUP BY from_stage`),
      this.db.one(`SELECT count(*)::int AS invited, count(*) FILTER (WHERE status = 'attended')::int AS attended FROM realtor_event_invites i JOIN realtor_events e ON e.id = i.event_id WHERE e.starts_at::date BETWEEN $1 AND $2`, [from, to]),
      this.db.one(`SELECT count(*) FILTER (WHERE stage IN ('entry_registered','onboarding','ready_for_induction','inducted','maverick'))::int AS active,
                          count(*) FILTER (WHERE stage = 'inactive')::int AS inactive, count(*) FILTER (WHERE stage = 'exited')::int AS exited FROM realtors`),
    ]);
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
    return {
      from, to,
      by_source: bySource.map((s: any) => ({ ...s, conversion_pct: pct(s.associates, s.recruits) })),
      by_campaign: byCampaign.map((c: any) => ({ ...c, conversion_pct: pct(c.associates, c.recruits), cost_per_recruit_kobo: c.recruits ? Math.round(c.budget_kobo / c.recruits) : null })),
      avg_days_per_stage: stageTime,
      attendance: { ...(attendance as any), rate_pct: pct((attendance as any).attended, (attendance as any).invited) },
      realtors: status,
    };
  }

  /** The monthly Consultant statement required by the TARP Consultancy Agreement: recruits and their sales. */
  async consultantStatement(campaignId: string, month: string) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('month must be YYYY-MM');
    const camp = await this.db.one(`SELECT * FROM consultant_campaigns WHERE id = $1 AND kind = 'consultant'`, [campaignId]);
    if (!camp) throw new NotFoundException('Consultant campaign not found');
    const start = `${month}-01`;
    const recruits = await this.db.rows(
      `SELECT r.id, r.name, r.stage, r.created_at::date AS registered_on, r.inducted_at,
              (r.created_at >= $2::date AND r.created_at < ($2::date + interval '1 month')) AS registered_this_month,
              count(s.id)::int AS sales_total, coalesce(sum(s.price_kobo),0)::bigint AS sales_value_total_kobo,
              count(s.id) FILTER (WHERE s.created_at >= $2::date AND s.created_at < ($2::date + interval '1 month'))::int AS sales_in_month,
              coalesce(sum(s.price_kobo) FILTER (WHERE s.created_at >= $2::date AND s.created_at < ($2::date + interval '1 month')),0)::bigint AS sales_value_in_month_kobo
         FROM realtors r LEFT JOIN sales s ON s.realtor_ref = r.tripay_realtor_ref AND r.tripay_realtor_ref IS NOT NULL AND s.status <> 'cancelled'
        WHERE r.referral_earner_campaign_id = $1 GROUP BY r.id ORDER BY r.created_at`, [campaignId, start]);
    return {
      campaign: { id: camp.id, name: camp.name, consultant: camp.consultant_name }, month,
      recruits_registered_this_month: recruits.filter((r: any) => r.registered_this_month).length,
      total_recruits: recruits.length,
      sales_in_month: recruits.reduce((n: number, r: any) => n + r.sales_in_month, 0),
      sales_value_in_month_kobo: recruits.reduce((n: number, r: any) => n + r.sales_value_in_month_kobo, 0),
      recruits,
    };
  }
}
