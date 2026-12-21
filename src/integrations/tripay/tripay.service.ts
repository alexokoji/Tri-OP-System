import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { CrmService } from '../../modules/crm/crm.service';
import { CxService } from '../../modules/cx/cx.service';
import { RealtorsService } from '../../modules/realtors/realtors.service';
import { FinanceService } from '../../modules/finance/finance.service';
import { EstatePlansService } from '../../modules/inventory/estate-plans.service';

export interface TriPayEvent { event_id: string; type: string; company_code: string; data: any }

/**
 * Inbound events from Tri-Pay (the payments product). Signed and idempotent on event_id;
 * each event is applied inside the owning company's tenant transaction.
 * Contract draft: docs/integration-contract-tripay.md
 */
@Injectable()
export class TriPayIngestService {
  private log = new Logger('TriPay');
  constructor(private db: DbService, private finance: FinanceService, private crm: CrmService, private realtors: RealtorsService, private cx: CxService, private estatePlans: EstatePlansService) {}

  async ingest(ev: TriPayEvent): Promise<{ status: 'processed' | 'duplicate'; type: string }> {
    if (!ev?.event_id || !ev.type || !ev.company_code) throw new BadRequestException('event_id, type and company_code are required');
    const company = (await this.db.system(`SELECT id FROM companies WHERE code = $1`, [ev.company_code])).rows[0];
    if (!company) throw new BadRequestException(`Unknown company_code ${ev.company_code}`);

    const stored = (await this.db.system(
      `INSERT INTO inbound_events (source, event_id, type, company_id, payload) VALUES ('tripay',$1,$2,$3,$4)
       ON CONFLICT (source, event_id) DO UPDATE SET source = inbound_events.source RETURNING id, status`,
      [ev.event_id, ev.type, company.id, JSON.stringify(ev.data ?? {})])).rows[0];
    if (stored.status === 'processed') return { status: 'duplicate', type: ev.type };

    try {
      await this.db.runInTenant(company.id, undefined, () => this.apply(ev.type, ev.data ?? {}));
      await this.db.system(`UPDATE inbound_events SET status = 'processed', processed_at = now(), error = NULL WHERE id = $1`, [stored.id]);
      return { status: 'processed', type: ev.type };
    } catch (e: any) {
      await this.db.system(`UPDATE inbound_events SET status = 'failed', error = $2 WHERE id = $1`, [stored.id, String(e?.response?.message ?? e?.message ?? e).slice(0, 500)]);
      this.log.warn(`Event ${ev.event_id} (${ev.type}) failed: ${e?.message}`);
      throw e;   // non-2xx so Tri-Pay retries; a retry reprocesses failed events
    }
  }

  private async apply(type: string, d: any) {
    switch (type) {
      case 'plan.published': return this.finance.publishPlan(d);
      case 'payment.pending': return this.finance.recordPending(d);
      case 'payment.confirmed': {
        if (d.purchase_ref && !d.sale_ref) return this.finance.confirmPurchasePayment(d);   // one payment for a whole purchase: shared across its sales
        let pay = await this.db.one(`SELECT id FROM client_payments WHERE external_ref = $1`, [d.payment_id]);
        if (!pay) pay = await this.finance.recordPending({ payment_id: d.payment_id, sale_ref: d.sale_ref, amount_kobo: d.amount_kobo, paid_on: d.paid_on });
        return this.finance.confirmPayment(pay.id, { receipt_ref: d.receipt_ref, confirmed_at: d.confirmed_at });
      }
      case 'payment.rejected': return this.finance.rejectPayment(d);
      case 'deposit.confirmed': return this.finance.confirmDeposit(d.reservation_id);
      case 'commission.calculated': return this.finance.upsertCommission(d);
      case 'commission.approved': {
        await this.finance.upsertCommission(d);
        return this.finance.approveCommission(d);
      }
      case 'realtor.lead_submitted':
        return this.crm.capture({ name: d.name, phone: d.phone, email: d.email, source: 'realtor', campaign: d.campaign, realtor_ref: d.realtor_ref, property_interest: d.property_interest }, null);
      case 'ticket.created': return this.cx.ingestTriPay(d);
      case 'realtor.registered': return this.realtors.onTriPayRegistered(d);
      case 'associate.created': return this.realtors.onAssociateCreated(d);
      case 'realtor.stage_changed': return this.realtors.onTriPayStage(d);
      case 'plan.template.synced': case 'plan.template.removed': case 'estate.prices.synced': return this.estatePlans.applyEvent(type, d);   // INV-05
      default: throw new BadRequestException(`Unsupported event type ${type}`);
    }
  }
}
