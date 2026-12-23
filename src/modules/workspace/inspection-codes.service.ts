import { normalizePhone } from '../../common/util';
import { Injectable, NotFoundException } from '@nestjs/common';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { CLIENT_COLS, registrationChecklist, shapeClient } from '../crm/client-profile';
import { CatalogService } from './catalog.service';

/**
 * What an inspection code opens. The website and Tri-Pay hold a code; this returns who it belongs to, what they inspected and chose, their
 * history, and whether they have inspected (the gate for payment). Identification numbers are only ever shown masked.
 */
@Injectable()
export class InspectionCodesService {
  constructor(private db: DbService, private catalog: CatalogService) {}

  private static CODE = /^INS-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

  /** The link Tri-Pay's checkout opens for this form: its unique id is the inspection's id. Empty until TRIPAY_CHECKOUT_URL is set. */
  static checkoutUrl(id: string): string | null { return cfg.tripayCheckoutUrl ? `${cfg.tripayCheckoutUrl.replace(/[?&]$/, '')}${cfg.tripayCheckoutUrl.includes('?') ? '&' : '?'}id=${id}` : null; }

  /**
   * The submitted subscription form, by its unique id (the id Tri-Pay receives on the checkout link). Everything the customer gave, what they chose,
   * their referral code, and whether they may pay. The same answer as the inspection code lookup, with the form's own id and checkout link added.
   */
  /** Phone numbers leave Tri-OP as +234…, however they were typed. */
  static e164(v: any) { return typeof v === 'string' && v.trim() ? (normalizePhone(v) ?? v) : v ?? null; }

  /**
   * The person's details the way Tri-Pay's checkout reads them: blank answers as null, phone numbers as +234…, and the means of identification as a type and a masked number.
   * A client whose only identification is the NIN (the usual case when staff fill the form) shows as type "nin" with the NIN's masked number.
   */
  static checkoutProfile(p: any) {
    const out: any = InspectionCodesService.blanksToNull(p);
    out.alternate_phone = InspectionCodesService.e164(out.alternate_phone);
    if (out.next_of_kin) out.next_of_kin = { ...out.next_of_kin, phone: InspectionCodesService.e164(out.next_of_kin.phone) };
    const labels: Record<string, string> = { 'national id (nin slip)': 'nin', "driver's licence": 'drivers_license', 'international passport': 'passport', "voter's card": 'voters_card', other: 'other' };
    if (out.id_type) out.id_type = labels[String(out.id_type).toLowerCase()] ?? out.id_type;
    if (!out.id_number_masked && out.nin_masked) { out.id_number_masked = out.nin_masked; out.id_type = 'nin'; }
    else if (!out.id_type && out.nin_masked) out.id_type = 'nin';
    return out;
  }

  /** A form filled in by staff keeps unanswered fields as empty text; the website form leaves them out. Tri-Pay reads both the same way: empty means "not given" (null). */
  static blanksToNull<T>(v: T): T {
    if (v === '') return null as any;
    if (Array.isArray(v) || v === null || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v as any).map(([k, x]) => [k, InspectionCodesService.blanksToNull(x)])) as T;
  }

  static dropBlanks(extra: Record<string, any> | null | undefined) {
    if (!extra) return extra ?? null;
    const out: Record<string, any> = Object.fromEntries(Object.entries(extra).filter(([, x]) => x !== '' && x !== undefined));
    if (out.work_phone) out.work_phone = InspectionCodesService.e164(out.work_phone);
    return out;
  }

  /**
   * The initial deposit set on the estate: a percentage of the chosen plots' total that the buyer pays first. The installment plan then spreads the balance.
   * Null when the estate has none set or no plots are chosen yet. Rounded to whole naira.
   */
  static deposit(pct: number | null | undefined, plots: any[]) {
    const n = Number(pct ?? 0); if (!(n > 0) || !plots.length) return null;
    const total = plots.reduce((t, pl) => t + Number(pl.price_kobo), 0); const kobo = Math.round((total * n) / 100 / 100) * 100;
    return { pct: n, kobo, total_kobo: total, balance_kobo: total - kobo };
  }

  /** The deposit also goes into the form's extra answers (initial_deposit_pct, initial_deposit_kobo). */
  static withDeposit(extra: Record<string, any> | null | undefined, dep: { pct: number; kobo: number } | null) {
    return dep ? { ...(extra ?? {}), initial_deposit_pct: dep.pct, initial_deposit_kobo: dep.kobo } : extra ?? null;
  }

  /** An older form was saved before the chosen plots were written into it: fill them in from the plots the subscription holds, in the same keys the website form uses. */
  static withPlots(extra: Record<string, any> | null | undefined, plots: any[], referral: any) {
    if (!plots.length) return extra ?? null;
    // always rebuilt from the plots the subscription holds right now, in the order of chosen_plots, so the form's own list of plots, its total and
    // chosen_plots can never disagree (Tri-Pay compares them: "the subscription has changed")
    const ex: Record<string, any> = { ...(extra ?? {}) };
    for (const k of Object.keys(ex)) if (/^plot_\d+_(id|number|block|size_sqm|price_kobo)$/.test(k) || ['plot_ids', 'chosen_plots', 'estate', 'estate_id', 'estate_code', 'plots_total_kobo', 'plots_quantity', 'currency', 'referred', 'referral_code'].includes(k)) delete ex[k];
    plots.forEach((pl, i) => { const n = i + 1; ex[`plot_${n}_id`] = pl.id; ex[`plot_${n}_number`] = pl.plot_number; ex[`plot_${n}_block`] = pl.block ?? null; ex[`plot_${n}_size_sqm`] = pl.size_sqm; ex[`plot_${n}_price_kobo`] = Number(pl.price_kobo); });
    const money = (kobo: number) => `NGN ${Math.round(kobo / 100).toLocaleString('en-US')}`;
    ex.plot_ids = plots.map((pl) => pl.id).join(',');
    ex.chosen_plots = plots.map((pl) => `${pl.plot_number} (${[pl.block, `${pl.size_sqm} sqm`, money(Number(pl.price_kobo))].filter(Boolean).join(', ')})`).join(', ');
    ex.estate = plots[0].estate_name; ex.estate_id = plots[0].estate_id; ex.estate_code = plots[0].estate_code;
    ex.plots_total_kobo = plots.reduce((t, pl) => t + Number(pl.price_kobo), 0); ex.plots_quantity = plots.length; ex.currency = 'NGN';
    const code = referral && typeof referral === 'object' ? referral.code : null; ex.referred = code ? 'yes' : 'no'; if (code) ex.referral_code = String(code).toUpperCase();
    return ex;
  }

  async bySubscriptionId(id: string) {
    const row: any = await this.db.one(`SELECT inspection_code FROM site_inspections WHERE id = $1`, [id]);
    if (!row) throw new NotFoundException('Unknown subscription');
    return this.lookup(row.inspection_code);
  }

  async lookup(raw: string) {
    const code = String(raw || '').trim().toUpperCase();
    if (!InspectionCodesService.CODE.test(code)) throw new NotFoundException('Unknown inspection code');
    const i: any = await this.db.one(
      `SELECT i.*, e.code AS estate_code, e.name AS estate_name, u.full_name AS officer_name FROM site_inspections i JOIN estates e ON e.id = i.estate_id LEFT JOIN users u ON u.id = i.officer_id WHERE i.inspection_code = $1`, [code]);
    if (!i) throw new NotFoundException('Unknown inspection code');

    const lead: any = i.lead_id ? await this.db.one(`SELECT id, name, phone, email, location, ready_for_inspection, budget_kobo, client_id, source, campaign, created_at FROM leads WHERE id = $1`, [i.lead_id]) : null;
    const clientId = i.client_id ?? lead?.client_id ?? null;
    const client: any = clientId ? shapeClient(await this.db.one(`SELECT ${CLIENT_COLS} FROM clients c WHERE c.id = $1 AND c.deleted_at IS NULL`, [clientId])) : null;
    const p = client?.profile ?? {};

    const [history, purchases, estate, plots] = await Promise.all([
      this.db.rows(
        `SELECT s.inspection_code AS code, s.status, s.result, s.mode, s.scheduled_date, s.scheduled_time, e.name AS estate_name, e.code AS estate_code, s.completed_at
           FROM site_inspections s JOIN estates e ON e.id = s.estate_id
          WHERE s.id <> $1 AND (($2::uuid IS NOT NULL AND s.client_id = $2) OR ($3::uuid IS NOT NULL AND s.lead_id = $3)) ORDER BY s.scheduled_date DESC LIMIT 50`, [i.id, clientId, i.lead_id]),
      clientId ? this.db.rows(
        `SELECT s.id, s.sale_no, s.status, s.price_kobo, s.paid_kobo, (s.price_kobo - s.paid_kobo) AS balance_kobo, s.plan_name, s.created_at, pl.plot_number, e.name AS estate_name, e.code AS estate_code
           FROM sales s JOIN plots pl ON pl.id = s.plot_id JOIN estates e ON e.id = pl.estate_id WHERE s.client_id = $1 ORDER BY s.created_at DESC`, [clientId]) : Promise.resolve([]),
      this.catalog.estate(i.estate_id),
      this.catalog.plotsByIds([...new Set([...(i.interest_plot_ids ?? []), ...(i.plot_id ? [i.plot_id] : [])])]),
    ]);

    const refRealtor: any = p.referral?.realtor_id ? await this.db.one(`SELECT tripay_realtor_ref FROM realtors WHERE id = $1`, [p.referral.realtor_id]) : null;
    const checklist = client ? registrationChecklist(p) : { client_registered: false, identification: false, next_of_kin: false, passport_photo: false, id_document: false, terms_signed: false };
    const inspected = i.status === 'completed';
    return { data: {
      initial_deposit: InspectionCodesService.deposit(estate?.initial_deposit_pct, plots),
      subscription_id: i.id, client_id: client?.id ?? null, checkout_url: InspectionCodesService.checkoutUrl(i.id), submitted_at: i.created_at,
      code, inspected, can_proceed_to_payment: inspected,
      inspection: { id: i.id, status: i.status, result: i.result, mode: i.mode, source: i.source, scheduled_date: i.scheduled_date, scheduled_time: i.scheduled_time, completed_at: i.completed_at, cancel_reason: i.cancel_reason, officer_name: i.officer_name, notes_for_client: null },
      person: client
        ? { type: 'client', id: client.id, name: client.name, phone: InspectionCodesService.e164(client.phone), email: client.email || null, address: client.address || null,
            profile: InspectionCodesService.checkoutProfile({ title: p.title, gender: p.gender, date_of_birth: p.date_of_birth, marital_status: p.marital_status, nationality: p.nationality, state_of_origin: p.state_of_origin, occupation: p.occupation, employer: p.employer, alternate_phone: p.alternate_phone, id_type: p.id_type, id_number_masked: p.id_number_masked, nin_masked: p.nin_masked, next_of_kin: p.next_of_kin ?? null }) }
        : { type: 'lead', id: lead?.id ?? null, name: lead?.name ?? null, phone: lead?.phone ?? null, email: lead?.email ?? null, location: lead?.location ?? null, profile: null },
      referral: p.referral ? { code: p.referral.code ?? null, realtor_id: p.referral.realtor_id ?? null, tripay_realtor_ref: refRealtor?.tripay_realtor_ref ?? null, realtor_name: p.referral.name ?? null } : null,
      form: p.website_form ? { terms_accepted: !!p.website_form.terms_accepted, signature_name: p.website_form.signature_name ?? null, signed_on: p.website_form.signed_on ?? null, extra: InspectionCodesService.withDeposit(InspectionCodesService.withPlots(InspectionCodesService.dropBlanks(p.website_form.extra), plots, p.referral), InspectionCodesService.deposit(estate?.initial_deposit_pct, plots)) } : null,
      registration: checklist,
      estate,
      chosen_plots: plots,
      history: { inspections: history, purchases },
    } };
  }
}
