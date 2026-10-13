import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';

const TEXT: Record<string, (v: { name: string; plot: string; estate: string; sale: string }) => string> = {
  allocated: (v) => `Dear ${v.name}, plot ${v.plot} at ${v.estate} has been allocated to you (sale ${v.sale}). Thank you for choosing Triconna.`,
  fully_paid: (v) => `Dear ${v.name}, your payment for plot ${v.plot} at ${v.estate} is complete (sale ${v.sale}). Congratulations!`,
  documented: (v) => `Dear ${v.name}, the documents for plot ${v.plot} at ${v.estate} are ready (sale ${v.sale}). Please contact us to collect them.`,
};
const MILESTONE_FOR_STATUS: Record<string, string> = { allocated: 'allocated', fully_paid: 'fully_paid', documented: 'documented' };
const NPS_AT = new Set(['allocated', 'documented']);

/** CX-05 and CX-04: tells clients at key milestones, and asks the NPS question at allocation and when documents are ready. */
@Injectable()
export class MilestonesService {
  constructor(private db: DbService, private audit: AuditService) {}

  async queue(m: { channel: 'sms' | 'email'; to: string; subject?: string; body: string; clientId?: string | null; ticketId?: string | null; relatedType: string; relatedId?: string }) {
    await this.db.query(
      `INSERT INTO outbound_messages (company_id, channel, to_address, subject, body, related_type, related_id, client_id, ticket_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [this.db.companyId, m.channel, m.to, m.subject ?? null, m.body, m.relatedType, m.relatedId ?? null, m.clientId ?? null, m.ticketId ?? null, this.db.userId || null]);
  }

  /** Called whenever a plot changes status. Sent once per sale and milestone, however often it is retried. */
  async onPlotStatus(plotId: string, status: string): Promise<void> {
    const milestone = MILESTONE_FOR_STATUS[status];
    if (!milestone) return;
    const s = await this.db.one(
      `SELECT s.id, s.sale_no, c.id AS client_id, c.name, c.phone_norm, c.email, p.plot_number, e.name AS estate
         FROM sales s JOIN clients c ON c.id = s.client_id JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE s.plot_id = $1 AND s.status IN ('active','completed') LIMIT 1`, [plotId]);
    if (!s) return;
    const channels: string[] = [];
    const body = TEXT[milestone]({ name: s.name.split(' ')[0], plot: s.plot_number, estate: s.estate, sale: s.sale_no });
    const done = await this.db.attempt(() => this.db.query(`INSERT INTO client_notifications (company_id, client_id, sale_id, milestone) VALUES ($1,$2,$3,$4)`, [this.db.companyId, s.client_id, s.id, milestone]));
    if (!done.ok) return;      // already told
    const nps = NPS_AT.has(milestone) ? await this.createNps(s.client_id, s.id, milestone) : null;
    const company = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const link = nps ? ` How likely are you to recommend us (0-10)? ${company?.settings?.public_base_url ?? ''}/nps/${nps}` : '';
    if (s.phone_norm) { await this.queue({ channel: 'sms', to: s.phone_norm, body: body + link, clientId: s.client_id, relatedType: 'milestone', relatedId: s.id }); channels.push('sms'); }
    if (s.email) { await this.queue({ channel: 'email', to: s.email, subject: 'An update on your Triconna purchase', body: body + link, clientId: s.client_id, relatedType: 'milestone', relatedId: s.id }); channels.push('email'); }
    await this.db.query(`UPDATE client_notifications SET channels = $2 WHERE sale_id = $1 AND milestone = $3`, [s.id, channels, milestone]);
    await this.audit.record({ action: 'client.milestone_notified', entity: 'sale', entityId: s.id, meta: { milestone, channels } });
  }

  private async createNps(clientId: string, saleId: string, milestone: string): Promise<string> {
    const token = randomBytes(18).toString('base64url');
    await this.db.query(`INSERT INTO nps_surveys (company_id, client_id, sale_id, milestone, token) VALUES ($1,$2,$3,$4,$5)`, [this.db.companyId, clientId, saleId, milestone, token]);
    return token;
  }
}
