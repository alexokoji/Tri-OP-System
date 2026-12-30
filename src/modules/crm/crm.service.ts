import { ReceivablesService } from '../accounting/receivables.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { normalizeEmail, normalizePhone, parseCsv, today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { InventoryService } from '../inventory/inventory.service';
import { LedgerService } from '../finance/ledger.service';
import { EstatePlansService } from '../inventory/estate-plans.service';
import { buildSchedule, planTotal } from '../inventory/plans';
import { randomBytes } from 'node:crypto';
import { cfg } from '../../config';

export interface LeadInput {
  name: string; phone?: string; email?: string; source?: string; campaign?: string; budget_kobo?: number;
  property_interest?: string; assigned_to?: string; realtor_ref?: string; location?: string; ready_for_inspection?: boolean;
  /** Marketing: the campaign (id, or its code in `campaign`) and tracking link (code) the lead came from. */
  campaign_id?: string; link_code?: string;
}

@Injectable()
export class CrmService {
  constructor(
    private db: DbService, private audit: AuditService, private notifications: NotificationsService, private numbering: NumberingService,
    private outbox: OutboxService, private inventory: InventoryService, private ledger: LedgerService, private plans: EstatePlansService, private receivables: ReceivablesService,
  ) {}

  /** Least-loaded active sales executive (CRM-06 default rule); deterministic tie-break on id. */
  private async pickExecutive(excludeUserId?: string): Promise<string | null> {
    const r = await this.db.one<{ id: string }>(
      `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE r.key = 'sales_executive' AND u.status = 'active' AND ($1::uuid IS NULL OR u.id <> $1)
        ORDER BY (SELECT count(*) FROM leads l WHERE l.assigned_to = u.id AND l.deleted_at IS NULL AND l.stage_key NOT IN ('won','lost')), u.id LIMIT 1`, [excludeUserId ?? null]);
    return r?.id ?? null;
  }

  async capture(input: LeadInput, actorId?: string | null, opts: { noContact?: boolean } = {}) {
    const phone = normalizePhone(input.phone), email = normalizeEmail(input.email);
    if (!phone && !email && !opts.noContact) throw new BadRequestException('A phone number or an email address is required');
    if (input.phone && !phone) throw new BadRequestException('Phone number is not valid');

    const dup = await this.db.one(
      `SELECT id, realtor_ref, protection_until, assigned_to FROM leads WHERE deleted_at IS NULL AND (($1::text IS NOT NULL AND phone_norm = $1) OR ($2::text IS NOT NULL AND email_norm = $2))
        ORDER BY created_at LIMIT 1`, [phone, email]);
    const existingClient = phone ? await this.db.one(`SELECT id FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [phone]) : null;
    const co = await this.inventory.company();
    const mode = co?.settings?.assignment_mode ?? 'round_robin';
    const protectedDup = !!(dup && input.realtor_ref && dup.realtor_ref !== input.realtor_ref && dup.protection_until && new Date(dup.protection_until) > new Date());
    const assigned = input.assigned_to ?? (protectedDup ? null : mode === 'manual' ? null : await this.pickExecutive());
    const protectionDays = Number(co?.settings?.realtor_protection_days ?? 30);

    // Marketing attribution: a tracking link's code, or a campaign code typed in the campaign field, ties the lead to a marketing campaign.
    let campaignId: string | null = null, linkId: string | null = null, campaignText = input.campaign ?? null;
    if (input.link_code) {
      const k = await this.db.one(`SELECT k.id, k.campaign_id, c.code, c.name FROM mkt_links k JOIN mkt_campaigns c ON c.id = k.campaign_id WHERE k.code = upper($1)`, [input.link_code.trim()]);
      if (k) { linkId = k.id; campaignId = k.campaign_id; campaignText = campaignText ?? k.code; }
    }
    if (!campaignId && input.campaign_id) campaignId = (await this.db.one(`SELECT id FROM mkt_campaigns WHERE id = $1`, [input.campaign_id]))?.id ?? null;
    if (!campaignId && input.campaign) {
      const c = await this.db.one(`SELECT id FROM mkt_campaigns WHERE (upper(code) = upper($1) OR lower(name) = lower($1)) AND archived_at IS NULL ORDER BY (upper(code) = upper($1)) DESC LIMIT 1`, [input.campaign.trim()]);
      campaignId = c?.id ?? null;
    }
    const lead = await this.db.one(
      `INSERT INTO leads (company_id, name, phone, phone_norm, email, email_norm, source, campaign, budget_kobo, property_interest, assigned_to,
                          realtor_ref, protection_until, duplicate_of, client_id, created_by, next_followup_at, location, ready_for_inspection, campaign_id, link_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $12::text IS NULL THEN NULL ELSE now() + ($13 || ' days')::interval END, $14,$15,$16, now() + interval '24 hours', $17, $18, $19, $20)
       RETURNING *`,
      [this.db.companyId, input.name, input.phone ?? null, phone, input.email ?? null, email, input.source ?? 'manual', campaignText,
        input.budget_kobo ?? null, input.property_interest ?? null, assigned, input.realtor_ref ?? null, String(protectionDays),
        dup?.id ?? null, existingClient?.id ?? null, actorId ?? null, input.location?.trim() || null, input.ready_for_inspection ?? null, campaignId, linkId]);
    await this.db.query(`INSERT INTO lead_stage_history (company_id, lead_id, from_stage, to_stage, actor_id) VALUES ($1,$2,NULL,'new',$3)`, [this.db.companyId, lead.id, actorId ?? null]);
    await this.audit.record({ action: 'lead.created', entity: 'lead', entityId: lead.id, after: { name: lead.name, source: lead.source, assigned_to: assigned, duplicate_of: dup?.id ?? null } });
    if (assigned) await this.notifications.notify([assigned], { type: 'lead.assigned', title: `New lead assigned: ${lead.name}`, link: { lead_id: lead.id } });
    return { ...lead, is_duplicate: !!dup, existing_client: !!existingClient, protection_conflict: protectedDup };
  }

  async importCsv(csv: string, actorId: string) {
    const rows = parseCsv(csv);
    const summary = { total: rows.length, created: 0, duplicates: 0, failed: [] as { row: number; error: string }[] };
    let n = 1;
    for (const r of rows) {
      n++;
      const res = await this.db.attempt(() => this.capture({
        name: r.name, phone: r.phone, email: r.email, source: r.source || 'csv_import', campaign: r.campaign || undefined,
        budget_kobo: r.budget_naira ? Math.round(Number(r.budget_naira) * 100) : undefined, property_interest: r.property_interest || undefined,
      }, actorId));
      if (!res.ok) summary.failed.push({ row: n, error: res.error?.response?.message ?? res.error?.message ?? 'Invalid row' });
      else { summary.created++; if (res.value.is_duplicate) summary.duplicates++; }
    }
    return summary;
  }

  async changeStage(leadId: string, stageKey: string, reason: string | undefined, actorId: string) {
    const lead = await this.db.one(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [leadId]);
    if (!lead) throw new NotFoundException('Lead not found');
    const stage = await this.db.one(`SELECT * FROM pipeline_stages WHERE key = $1`, [stageKey]);
    if (!stage) throw new BadRequestException(`Unknown pipeline stage ${stageKey}`);
    if (['won'].includes(lead.stage_key) || (lead.stage_key === 'lost' && stageKey === 'lost')) throw new ConflictException(`Lead is already ${lead.stage_key}`);
    if (stage.is_won) throw new UnprocessableEntityException('Use the convert endpoint to win a lead (it creates the sale)');
    if (stage.is_lost && !reason) throw new BadRequestException('Losing a lead requires a reason');
    await this.db.query(`UPDATE leads SET stage_key = $2, lost_reason = $3, last_activity_at = now() WHERE id = $1`, [leadId, stageKey, stage.is_lost ? reason : null]);
    await this.db.query(`INSERT INTO lead_stage_history (company_id, lead_id, from_stage, to_stage, reason, actor_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, leadId, lead.stage_key, stageKey, reason ?? null, actorId]);
    await this.audit.record({ action: 'lead.stage_changed', entity: 'lead', entityId: leadId, before: { stage: lead.stage_key }, after: { stage: stageKey }, meta: { reason } });
    return { id: leadId, stage_key: stageKey };
  }

  /** CRM-07: one transaction links client, plot, plan and realtor, posts the receivable and queues the sale for Tri-Pay. */
  async convert(leadId: string, input: { plot_id: string; plan_ref?: string; plan_name?: string; price_kobo?: number; deposit_kobo?: number; realtor_ref?: string }, actorId: string) {
    const lead = await this.db.one(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [leadId]);
    if (!lead) throw new NotFoundException('Lead not found');
    if (lead.stage_key === 'won') throw new ConflictException('This lead has already been converted');
    if (lead.stage_key === 'lost') throw new ConflictException('A lost lead cannot be converted; reopen it first');
    const plot = await this.db.one(`SELECT p.*, e.tripay_estate_ref, e.name AS estate_name FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1 FOR UPDATE OF p`, [input.plot_id]);
    if (!plot) throw new NotFoundException('Plot not found');
    const hold = await this.db.one(`SELECT * FROM reservations WHERE plot_id = $1 AND status = 'active'`, [plot.id]);
    if (plot.status === 'reserved' && hold?.lead_id !== lead.id) throw new ConflictException('This plot is reserved for someone else');
    if (plot.status !== 'available' && plot.status !== 'reserved') throw new ConflictException(`Plot ${plot.plot_number} is ${plot.status} and cannot be sold`);

    let client = lead.phone_norm ? await this.db.one(`SELECT * FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [lead.phone_norm]) : null;
    client ??= await this.db.one(
      `INSERT INTO clients (company_id, name, phone, phone_norm, email, assigned_officer_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, lead.name, lead.phone, lead.phone_norm, lead.email, lead.assigned_to ?? actorId]);

    const sale = await this.book(client, plot, hold, { ...input, realtor_ref: input.realtor_ref ?? lead.realtor_ref ?? undefined }, lead.id, lead.assigned_to ?? actorId);
    await this.db.query(`UPDATE leads SET stage_key = 'won', client_id = $2, last_activity_at = now() WHERE id = $1`, [lead.id, client.id]);
    await this.db.query(`INSERT INTO lead_stage_history (company_id, lead_id, from_stage, to_stage, actor_id) VALUES ($1,$2,$3,'won',$4)`, [this.db.companyId, lead.id, lead.stage_key, actorId]);
    return { sale, client };
  }

  /**
   * Hands a sale over to Tri-Pay: the person is made a client if they are still a lead and a "subscription"
   * (the form, the estate and the plots they chose) is saved under its own id. Tri-Pay's checkout opens on that id; the payment plan is chosen there,
   * Tri-Pay saves the sale and calls back with POST /api/v1/purchases, and only then do the sales exist here (and the lead is marked won).
   * Answers connected:false, and changes nothing, when Tri-Pay's checkout address is not set, so the caller can book the sale here instead.
   */
  async startCheckout(input: { lead_id?: string; client_id?: string; estate_id: string; plot_ids: string[]; officer_id?: string; realtor_id?: string; inspection_code?: string }, actorId: string) {
    const base = cfg.tripayCheckoutUrl;
    if (!base) return { connected: false as const };
    if (!input.lead_id && !input.client_id) throw new BadRequestException('Choose a lead or a client');
    const lead = input.lead_id ? await this.db.one(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [input.lead_id]) : null;
    if (input.lead_id && !lead) throw new NotFoundException('Lead not found');
    if (lead?.stage_key === 'won') throw new ConflictException('This lead has already been converted');
    if (lead?.stage_key === 'lost') throw new ConflictException('A lost lead cannot be sold to; reopen it first');
    let client = input.client_id ? await this.db.one(`SELECT * FROM clients WHERE id = $1 AND deleted_at IS NULL`, [input.client_id]) : lead?.client_id ? await this.db.one(`SELECT * FROM clients WHERE id = $1 AND deleted_at IS NULL`, [lead.client_id]) : null;
    if (input.client_id && !client) throw new NotFoundException('Client not found');
    client ??= lead.phone_norm ? await this.db.one(`SELECT * FROM clients WHERE phone_norm = $1 AND deleted_at IS NULL`, [lead.phone_norm]) : null;
    // The inspection comes first. A returning client who has already inspected this estate needs nothing (a new code is made for this purchase); anyone else must give the
    // code of an inspection that was done in this estate, or go and inspect before the sale can go to Tri-Pay.
    const estateRow: any = await this.db.one(`SELECT id, name FROM estates WHERE id = $1`, [input.estate_id]);
    if (!estateRow) throw new NotFoundException('Estate not found');
    // records Tri-OP itself made for a purchase are not visits: only a visit that was booked and recorded as done counts as an inspection
    const GENERATED_NOT = `(coalesce(i.outcome, '') NOT LIKE 'Subscription form completed in Tri-OP%' AND coalesce(i.outcome, '') NOT LIKE 'Repeat purchase:%')`;
    const mineSql = `((i.client_id IS NOT NULL AND i.client_id = $2) OR (i.lead_id IS NOT NULL AND i.lead_id = $3) OR (i.client_id IS NULL AND i.lead_id IN (SELECT id FROM leads WHERE client_id = $2))
      OR i.lead_id IN (SELECT id FROM leads WHERE phone_norm = ANY($4::text[])) OR i.client_id IN (SELECT id FROM clients WHERE phone_norm = ANY($4::text[])))`;
    // the same person is found by phone number too: a website booking can sit on another lead or client record for them
    const who: any[] = [input.estate_id, client?.id ?? null, lead?.id ?? null, [client?.phone_norm, lead?.phone_norm].filter(Boolean)];
    let inspection: any = null;
    const entered = (input.inspection_code ?? '').trim().toUpperCase();
    if (entered) {
      inspection = await this.db.one(`SELECT i.* FROM site_inspections i WHERE i.inspection_code = $1`, [entered]);
      if (!inspection) throw new UnprocessableEntityException('That inspection code is not known. Check it with the client.');
      if (!(await this.db.one(`SELECT 1 FROM site_inspections i WHERE i.id = $5 AND $1::uuid IS NOT NULL AND ${mineSql}`, [...who, inspection.id]))) throw new UnprocessableEntityException('That inspection code belongs to someone else.');
      if (inspection.estate_id !== input.estate_id) throw new UnprocessableEntityException(`That inspection was for a different estate, not ${estateRow.name}. The client must inspect ${estateRow.name} first.`);
      if (/^(Subscription form completed in Tri-OP|Repeat purchase:)/.test(inspection.outcome ?? '')) throw new UnprocessableEntityException('That code was made for a purchase, not for an inspection visit. Use the code the client was given when the inspection was booked.');
      if (inspection.status === 'cancelled') throw new UnprocessableEntityException('That inspection was cancelled.');
      if (inspection.status !== 'completed') throw new UnprocessableEntityException(`That inspection has not been done yet (booked for ${String(inspection.scheduled_date).slice(0, 10)}). The sale can go to payment after the visit is recorded as done.`);
    } else {
      inspection = await this.db.one(`SELECT i.* FROM site_inspections i WHERE i.estate_id = $1 AND i.status = 'completed' AND ${GENERATED_NOT} AND ${mineSql} ORDER BY i.completed_at DESC NULLS LAST, i.created_at DESC LIMIT 1`, who);
    }
    if (!inspection) {
      const pending: any = await this.db.one(`SELECT i.inspection_code, i.scheduled_date FROM site_inspections i WHERE i.estate_id = $1 AND i.status = 'scheduled' AND ${mineSql} ORDER BY i.scheduled_date LIMIT 1`, who);
      return { connected: true as const, inspection_required: true as const, estate: estateRow.name, booked_code: pending?.inspection_code ?? null, booked_for: pending ? String(pending.scheduled_date).slice(0, 10) : null,
        message: pending ? `${lead?.name ?? client?.name} has an inspection booked for ${String(pending.scheduled_date).slice(0, 10)} (code ${pending.inspection_code}). The sale can continue once the visit is recorded as done.`
          : `${lead?.name ?? client?.name} has not inspected ${estateRow.name} yet. Book the inspection first; the sale continues after the visit.` };
    }
    client ??= await this.db.one(`INSERT INTO clients (company_id, name, phone, phone_norm, email, assigned_officer_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, lead.name, lead.phone, lead.phone_norm, lead.email, lead.assigned_to ?? actorId]);
    const plotIds = [...new Set(input.plot_ids)];
    if (!plotIds.length) throw new BadRequestException('Choose at least one plot');
    // The referral: Tri-Pay reads it from the client's form (code, realtor, and the realtor's Tri-Pay ID). The realtor chosen on the sale form is saved there like a website customer's code.
    const profile: any = (await this.db.one(`SELECT profile FROM clients WHERE id = $1`, [client.id]))?.profile ?? {};
    let realtorId: string | null = input.realtor_id ?? (typeof profile.referral === 'object' ? profile.referral?.realtor_id : null) ?? null;
    if (realtorId) {
      const r: any = await this.db.one(`SELECT id, name, referral_code, stage, tripay_realtor_ref FROM realtors WHERE id = $1`, [realtorId]);
      if (!r) throw new NotFoundException('Realtor not found');
      if (!r.referral_code || !['inducted', 'maverick'].includes(r.stage)) throw new UnprocessableEntityException(`${r.name} is not an inducted realtor with a referral code yet, so Tri-Pay cannot accept them as the referrer. Induct them first, or choose "No realtor".`);
      if (!r.tripay_realtor_ref) throw new UnprocessableEntityException(`Tri-Pay has not confirmed ${r.name} yet (it has no Tri-Pay ID), so its checkout would reject the referral. Press "Send realtors to Tri-Pay" in Admin → Integrations once Tri-Pay accepts realtors, or choose "No realtor".`);
      if (profile.referral?.realtor_id !== r.id) await this.db.query(`UPDATE clients SET profile = coalesce(profile, '{}'::jsonb) || jsonb_build_object('referral', $2::jsonb) WHERE id = $1`, [client.id, JSON.stringify({ code: String(r.referral_code).toUpperCase(), realtor_id: r.id, name: r.name })]);
    }
    // Tri-Pay's checkout needs every chosen plot to have a size and a price; say plainly which one is missing instead of letting the checkout page fail
    const incomplete = await this.db.rows(`SELECT plot_number, size_sqm, price_kobo FROM plots WHERE id = ANY($1::uuid[]) AND (coalesce(price_kobo, 0) <= 0 OR coalesce(size_sqm, 0) <= 0) ORDER BY plot_number`, [plotIds]);
    if (incomplete.length) throw new UnprocessableEntityException(`Tri-Pay cannot price ${incomplete.map((p: any) => `plot ${p.plot_number} (${Number(p.price_kobo ?? 0) <= 0 ? 'no price' : 'no size'})`).join(', ')}. Set the price and size in Inventory, then try again.`);
    // Exactly what a website customer's form looks like to Tri-Pay: the plots stay available (a plot the person was holding is let go so the checkout sees it as available);
    // Tri-Pay's purchase is what takes them off the market. A plot held for someone else, or already sold, is refused.
    for (const id of plotIds) {
      const plot = await this.db.one(`SELECT * FROM plots WHERE id = $1 FOR UPDATE`, [id]);
      if (!plot) throw new NotFoundException('Plot not found');
      if (plot.estate_id !== input.estate_id) throw new BadRequestException('All plots must be in the same estate');
      const hold = await this.db.one(`SELECT * FROM reservations WHERE plot_id = $1 AND status = 'active'`, [id]);
      if (hold) {
        const mine = hold.client_id === client.id || (!!lead && hold.lead_id === lead.id);
        if (!mine) throw new ConflictException(`Plot ${plot.plot_number} is reserved for someone else`);
        await this.inventory.releaseReservation(hold.id, 'Sent to Tri-Pay checkout');
      } else if (plot.status !== 'available') throw new ConflictException(`Plot ${plot.plot_number} is ${plot.status} and cannot be sold`);
    }
    // The subscription is the inspection record Tri-Pay's checkout opens. An inspection that has not bought anything yet is used as it is (with the plots now chosen);
    // one that already led to a purchase gives a new subscription with a new code, marked as a repeat visit, so every purchase has its own inspection code.
    const spent = await this.db.one(`SELECT 1 FROM audit_log WHERE action = 'sale.created_via_api' AND meta->>'inspection_code' = $1 LIMIT 1`, [inspection.inspection_code]);
    let sub: any = inspection;
    const reusable: any = spent ? await this.db.one(
      `SELECT i.id, i.inspection_code FROM site_inspections i WHERE i.client_id = $1 AND i.estate_id = $2 AND i.status = 'completed' AND i.outcome LIKE 'Repeat purchase:%'
          AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'sale.created_via_api' AND a.meta->>'inspection_code' = i.inspection_code) ORDER BY i.created_at DESC LIMIT 1`, [client.id, input.estate_id]) : null;
    if (reusable) { sub = reusable; await this.db.query(`UPDATE site_inspections SET interest_plot_ids = $2::uuid[] WHERE id = $1`, [reusable.id, plotIds]); }
    else if (spent) {
      let code = '';
      for (let n = 0; n < 20 && !code; n++) {
        const pick = (k: number) => Array.from(randomBytes(k), (b) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('');
        const c = `INS-${pick(4)}-${pick(4)}`; if (!(await this.db.one(`SELECT 1 FROM site_inspections WHERE inspection_code = $1`, [c]))) code = c;
      }
      if (!code) throw new ConflictException('Could not make a subscription code. Try again.');
      sub = await this.db.one(
        `INSERT INTO site_inspections (company_id, lead_id, client_id, estate_id, scheduled_date, scheduled_time, officer_id, status, result, outcome, created_by, completed_at, completed_by, inspection_code, mode, source, interest_plot_ids)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'completed','interested',$8,$9,$10,$9,$11,$12,'staff',$13) RETURNING id, inspection_code`,
        [this.db.companyId, lead?.id ?? null, client.id, input.estate_id, String(inspection.scheduled_date).slice(0, 10), inspection.scheduled_time, input.officer_id ?? inspection.officer_id ?? lead?.assigned_to ?? client.assigned_officer_id ?? actorId,
          `Repeat purchase: this estate was already inspected on ${String(inspection.completed_at ?? inspection.scheduled_date).slice(0, 10)} (code ${inspection.inspection_code}). New code for this purchase.`, actorId, inspection.completed_at ?? new Date().toISOString(), code, inspection.mode, plotIds]);
    } else {
      await this.db.query(`UPDATE site_inspections SET interest_plot_ids = $2::uuid[], client_id = coalesce(client_id, $3) WHERE id = $1`, [inspection.id, plotIds, client.id]);
    }
    if (lead) {
      await this.db.query(`UPDATE leads SET client_id = $2, last_activity_at = now() WHERE id = $1`, [lead.id, client.id]);
    }
    // Exactly what the website form stores: the chosen plots, their prices as they stand now, the total, and whether the client was referred. Tri-Pay's checkout reads these from the form.
    const found: any[] = await this.db.rows(`SELECT p.id, p.plot_number, b.name AS block, p.size_sqm::float AS size_sqm, p.price_kobo FROM plots p LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE p.id = ANY($1::uuid[])`, [plotIds]);
    const chosen = plotIds.map((pid) => found.find((r) => r.id === pid)).filter(Boolean);
    const cur: any = (await this.db.one(`SELECT profile FROM clients WHERE id = $1`, [client.id]))?.profile ?? {};
    const extra: Record<string, any> = { ...(cur.website_form?.extra ?? {}) };
    for (const k of Object.keys(extra)) if (/^plot_\d+_(id|number|block|size_sqm|price_kobo)$/.test(k) || ['plots_total_kobo', 'plots_quantity', 'currency', 'referred', 'referral_code'].includes(k)) delete extra[k];
    chosen.forEach((pl, i) => { const n = i + 1; extra[`plot_${n}_id`] = pl.id; extra[`plot_${n}_number`] = pl.plot_number; extra[`plot_${n}_block`] = pl.block ?? null; extra[`plot_${n}_size_sqm`] = pl.size_sqm; extra[`plot_${n}_price_kobo`] = Number(pl.price_kobo); });
    extra.plots_total_kobo = chosen.reduce((t, pl) => t + Number(pl.price_kobo), 0); extra.plots_quantity = chosen.length; extra.currency = 'NGN';
    const refCode = typeof cur.referral === 'object' ? cur.referral?.code : null;
    extra.referred = refCode ? 'yes' : 'no'; if (refCode) extra.referral_code = String(refCode).toUpperCase();
    await this.db.query(`UPDATE clients SET profile = $2::jsonb WHERE id = $1`, [client.id, JSON.stringify({ ...cur, website_form: { ...(cur.website_form ?? {}), extra } })]);
    await this.audit.record({ action: 'sale.sent_to_tripay', entity: 'client', entityId: client.id, meta: { subscription_id: sub.id, estate_id: input.estate_id, plots: plotIds.length, lead_id: lead?.id ?? null, repeat: !!spent, inspection_code: sub.inspection_code } });
    const checkout_url = `${base.replace(/[?&]$/, '')}${base.includes('?') ? '&' : '?'}id=${sub.id}`;
    return { connected: true as const, subscription_id: sub.id, inspection_code: sub.inspection_code, client_id: client.id, checkout_url, plots: plotIds.length };
  }

  /** A sale for an existing client (no lead to convert): same booking as a conversion. */
  async saleForClient(clientId: string, input: { plot_id: string; plan_ref?: string; plan_name?: string; price_kobo?: number; deposit_kobo?: number; deposit_pct?: number; realtor_ref?: string; months?: number; interest_pct?: number; installments?: { due_date: string; amount_kobo: number }[] }, officerId: string) {
    const client = await this.db.one(`SELECT * FROM clients WHERE id = $1 AND deleted_at IS NULL`, [clientId]);
    if (!client) throw new NotFoundException('Client not found');
    const plot = await this.db.one(`SELECT p.*, e.tripay_estate_ref, e.name AS estate_name FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1 FOR UPDATE OF p`, [input.plot_id]);
    if (!plot) throw new NotFoundException('Plot not found');
    const hold = await this.db.one(`SELECT * FROM reservations WHERE plot_id = $1 AND status = 'active'`, [plot.id]);
    if (plot.status === 'reserved' && hold?.client_id !== client.id) throw new ConflictException('This plot is reserved for someone else');
    if (plot.status !== 'available' && plot.status !== 'reserved') throw new ConflictException(`Plot ${plot.plot_number} is ${plot.status} and cannot be sold`);
    const sale = await this.book(client, plot, hold, input, null, officerId);
    return { sale, client };
  }

  /**
   * CRM-07 / FIN-01: links client, plot, plan and realtor, allocates the plot, posts the receivable and queues the sale for Tri-Pay.
   * When the plan is one of the estate's synced templates, the price (list price plus the plan's uplift) and the payment schedule come from it,
   * and the sale keeps its own copy of the price and the plan terms, so later price changes never touch it.
   */
  private async book(client: any, plot: any, hold: any, input: { plan_ref?: string; plan_name?: string; price_kobo?: number; deposit_kobo?: number; deposit_pct?: number; realtor_ref?: string; months?: number; interest_pct?: number; installments?: { due_date: string; amount_kobo: number }[] }, leadId: string | null, officerId: string) {
    // Tri-Pay may send the terms the client actually chose (months, interest, the price with interest, its own instalments): those are the truth. Otherwise the synced plan is used.
    const given = input.months !== undefined || input.interest_pct !== undefined || input.installments !== undefined || (input.price_kobo !== undefined && !!input.plan_ref);
    let plan: any = null;
    try { plan = await this.plans.resolve(plot.estate_id, input.plan_ref); } catch (e) { if (!given) throw e; }
    const list = plot.price_kobo;
    const months: number | null = input.months ?? plan?.months ?? null;
    const interest: number | null = input.interest_pct ?? (plan ? Number(plan.uplift_pct) : null);
    const expected = interest !== null ? planTotal(list, interest) : list;
    if (input.price_kobo !== undefined && input.interest_pct !== undefined && Math.abs(input.price_kobo - planTotal(list, input.interest_pct)) > 10_000) {
      throw new UnprocessableEntityException(`The price ${input.price_kobo} kobo does not match the list price ${list} kobo with ${input.interest_pct}% interest (${planTotal(list, input.interest_pct)} kobo expected).`);
    }
    const price = input.price_kobo ?? expected;
    const start = today();
    // an initial deposit set on the estate is a share of the list price, paid before the plan was chosen; the plan (with its interest) spreads the rest
    const depPct = input.deposit_pct !== undefined && input.deposit_pct !== null ? Number(input.deposit_pct) : plan ? Number(plan.deposit_pct) : null;
    const fixedDeposit = input.deposit_pct !== undefined && input.deposit_pct !== null ? Math.round((list * Number(input.deposit_pct)) / 100 / 100) * 100 : undefined;
    let schedule: { due_date: string; amount_kobo: number; label: string }[] = [];
    if (input.installments?.length) {
      const sum = input.installments.reduce((t, r) => t + r.amount_kobo, 0);
      if (sum !== price) throw new UnprocessableEntityException(`The instalments add up to ${sum} kobo but the price is ${price} kobo.`);
      schedule = input.installments.map((r, i) => ({ due_date: r.due_date, amount_kobo: r.amount_kobo, label: i === 0 && fixedDeposit ? 'Initial deposit' : `Instalment ${fixedDeposit ? i : i + 1} of ${fixedDeposit ? input.installments!.length - 1 : input.installments!.length}` }));
    } else if (months !== null && (plan || input.months !== undefined)) {
      schedule = buildSchedule(price, { months, deposit_pct: depPct ?? 0, uplift_pct: interest ?? 0 }, start, fixedDeposit);
    }
    const deposit = schedule.length ? (schedule[0]?.label === 'Initial deposit' ? schedule[0].amount_kobo : 0) : (input.deposit_kobo ?? (depPct ? Math.round((price * depPct) / 100 / 100) * 100 : 0));
    const saleNo = await this.numbering.next('sale', 'SAL');
    const realtor = input.realtor_ref ?? null;
    const sale = await this.db.attempt(() => this.db.one(
      `INSERT INTO sales (company_id, sale_no, client_id, plot_id, lead_id, plan_ref, plan_name, price_kobo, deposit_kobo, realtor_ref, officer_id,
                          list_price_kobo, plan_months, plan_deposit_pct, plan_uplift_pct)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, saleNo, client.id, plot.id, leadId, input.plan_ref ?? null, plan?.name ?? input.plan_name ?? null, price, deposit, realtor, officerId,
        list, months, schedule.length ? depPct : null, interest]));
    if (!sale.ok) throw new ConflictException('This plot already belongs to an active sale');

    for (const [i, r] of schedule.entries()) {
      await this.db.query(`INSERT INTO sale_installments (company_id, sale_id, seq, due_date, amount_kobo) VALUES ($1,$2,$3,$4,$5)`, [this.db.companyId, sale.value.id, i + 1, r.due_date, r.amount_kobo]);
    }
    if (hold) await this.db.query(`UPDATE reservations SET status = 'converted', client_id = $2 WHERE id = $1`, [hold.id, client.id]);
    await this.inventory.transition(plot.id, 'allocated', `Sold under ${saleNo}`);
    await this.receivables.onBooked(sale.value.id);          // income now, or a deposit liability until allocation (the company's setting)
    await this.outbox.enqueue('sale.created', {
      sale_ref: saleNo, client: { name: client.name, phone: client.phone_norm, email: client.email },
      plot: { id: plot.id, number: plot.plot_number, estate_ref: plot.tripay_estate_ref, estate: plot.estate_name, size_sqm: plot.size_sqm },
      plan_ref: input.plan_ref ?? null, price_kobo: price, deposit_kobo: deposit, realtor_ref: realtor,
      ...(schedule.length ? { list_price_kobo: list, interest_pct: interest, months, installments: schedule.map((r) => ({ due_date: r.due_date, amount_kobo: r.amount_kobo })) } : {}),
    }, `sale.created:${sale.value.id}`);
    await this.audit.record({ action: 'sale.created', entity: 'sale', entityId: sale.value.id, after: {
      sale_no: saleNo, client_id: client.id, plot_id: plot.id, price_kobo: price, plan_ref: input.plan_ref ?? null, installments: schedule.length,
      price_overridden: input.price_kobo !== undefined && input.price_kobo !== expected, interest_pct: interest, months } });
    await this.notifications.notifyRole('finance_officer', { type: 'sale.created', title: `New sale ${saleNo}: ${client.name}`, link: { sale_id: sale.value.id } });
    return sale.value;
  }

  /** Soft delete of a lead (CRM). A lead that still holds a plot reservation must be released first. */
  async softDeleteLead(id: string, actorId: string) {
    const lead = await this.db.one(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!lead) throw new NotFoundException('Lead not found');
    if (await this.db.one(`SELECT 1 FROM reservations WHERE lead_id = $1 AND status = 'active'`, [id])) throw new ConflictException(`${lead.name} holds a plot reservation. Release it first.`);
    await this.db.query(`UPDATE leads SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, actorId]);
    await this.audit.record({ action: 'lead.deleted', entity: 'lead', entityId: id, before: { name: lead.name, stage: lead.stage_key, assigned_to: lead.assigned_to } });
    return { id, deleted: true };
  }

  /** Soft delete of a client. A client with a live sale cannot be deleted: transfer or revoke the sale first. */
  async softDeleteClient(id: string, actorId: string) {
    const client = await this.db.one(`SELECT * FROM clients WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!client) throw new NotFoundException('Client not found');
    if (await this.db.one(`SELECT 1 FROM sales WHERE client_id = $1 AND status IN ('active','completed')`, [id])) throw new ConflictException(`${client.name} has a live sale. Transfer or revoke it before deleting the client.`);
    if (await this.db.one(`SELECT 1 FROM reservations WHERE client_id = $1 AND status = 'active'`, [id])) throw new ConflictException(`${client.name} holds a plot reservation. Release it first.`);
    await this.db.query(`UPDATE clients SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, actorId]);
    await this.audit.record({ action: 'client.deleted', entity: 'client', entityId: id, before: { name: client.name, phone: client.phone } });
    return { id, deleted: true };
  }

  /** CRM-06: untouched leads are reassigned after N hours. */
  async reassignStale(hours: number): Promise<number> {
    const stale = await this.db.rows(
      `SELECT id, assigned_to, name FROM leads WHERE deleted_at IS NULL AND stage_key NOT IN ('won','lost') AND assigned_to IS NOT NULL
         AND last_activity_at < now() - ($1 || ' hours')::interval FOR UPDATE`, [String(hours)]);
    let moved = 0;
    for (const l of stale) {
      const next = await this.pickExecutive(l.assigned_to);
      if (!next) continue;
      await this.db.query(`UPDATE leads SET assigned_to = $2, last_activity_at = now() WHERE id = $1`, [l.id, next]);
      await this.audit.record({ action: 'lead.reassigned', entity: 'lead', entityId: l.id, before: { assigned_to: l.assigned_to }, after: { assigned_to: next }, meta: { reason: `Untouched for ${hours}h` } });
      await this.notifications.notify([l.assigned_to, next], { type: 'lead.reassigned', title: `Lead reassigned (untouched ${hours}h): ${l.name}`, link: { lead_id: l.id } });
      moved++;
    }
    return moved;
  }
}
