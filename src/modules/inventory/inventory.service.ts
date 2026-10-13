import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { MilestonesService } from '../cx/milestones.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';

export const PLOT_TRANSITIONS: Record<string, string[]> = {
  available: ['reserved', 'allocated', 'withheld'],
  reserved: ['available', 'allocated', 'withheld'],
  allocated: ['fully_paid', 'revoked'],
  fully_paid: ['documented', 'revoked'],
  documented: [],
  withheld: ['available'],
  revoked: ['available'],
};

@Injectable()
export class InventoryService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private milestones: MilestonesService) {}

  async company() {
    return this.db.one<{ settings: any }>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
  }

  /** The only way a plot changes status: locks the row, validates the move, logs history and audit together. */
  async transition(plotId: string, to: string, reason?: string) {
    const plot = await this.db.one(`SELECT * FROM plots WHERE id = $1 FOR UPDATE`, [plotId]);
    if (!plot) throw new NotFoundException('Plot not found');
    if (plot.status === to) return plot;
    if (!PLOT_TRANSITIONS[plot.status]?.includes(to)) {
      throw new UnprocessableEntityException(`A plot cannot move from ${plot.status} to ${to}`);
    }
    await this.db.query(`UPDATE plots SET status = $2 WHERE id = $1`, [plotId, to]);
    await this.db.query(
      `INSERT INTO plot_status_history (company_id, plot_id, from_status, to_status, reason, actor_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [this.db.companyId, plotId, plot.status, to, reason ?? null, this.db.userId || null]);
    await this.audit.record({ action: 'plot.status_changed', entity: 'plot', entityId: plotId, before: { status: plot.status }, after: { status: to }, meta: { reason } });
    await this.milestones.onPlotStatus(plotId, to);
    return { ...plot, status: to };
  }

  async reserve(plotId: string, input: { lead_id?: string; client_id?: string; days?: number }, actorId: string) {
    const co = await this.company();
    const days = input.days ?? Number(co?.settings?.reservation_days ?? 7);
    const plot = await this.db.one(`SELECT * FROM plots WHERE id = $1 FOR UPDATE`, [plotId]);
    if (!plot) throw new NotFoundException('Plot not found');
    if (plot.status !== 'available') throw new ConflictException(`Plot ${plot.plot_number} is ${plot.status}, not available`);
    const r = await this.db.attempt(() => this.db.one(
      `INSERT INTO reservations (company_id, plot_id, lead_id, client_id, expires_at, created_by)
       VALUES ($1,$2,$3,$4, now() + ($5 || ' days')::interval, $6) RETURNING *`,
      [this.db.companyId, plotId, input.lead_id ?? null, input.client_id ?? null, String(days), actorId]));
    if (!r.ok) throw new ConflictException('This plot already has an active reservation');
    await this.transition(plotId, 'reserved', `Reserved for ${days} days`);
    if (input.lead_id) {
      await this.db.query(`UPDATE leads SET stage_key = 'reserved', last_activity_at = now() WHERE id = $1 AND stage_key NOT IN ('won','lost')`, [input.lead_id]);
    }
    await this.audit.record({ action: 'reservation.created', entity: 'reservation', entityId: r.value.id, after: r.value });
    return r.value;
  }

  async releaseReservation(id: string, reason = 'Released manually') {
    const r = await this.db.one(`SELECT * FROM reservations WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Reservation not found');
    if (r.status !== 'active') throw new ConflictException(`Reservation is already ${r.status}`);
    await this.db.query(`UPDATE reservations SET status = 'released' WHERE id = $1`, [id]);
    await this.transition(r.plot_id, 'available', reason);
    await this.audit.record({ action: 'reservation.released', entity: 'reservation', entityId: id, meta: { reason } });
    return { id, status: 'released' };
  }

  /** INV-03: holds without a confirmed deposit expire automatically. Returns how many were released. */
  async expireReservations(): Promise<number> {
    const due = await this.db.rows(
      `SELECT * FROM reservations WHERE status = 'active' AND NOT deposit_confirmed AND expires_at < now() FOR UPDATE`);
    for (const r of due) {
      await this.db.query(`UPDATE reservations SET status = 'expired' WHERE id = $1`, [r.id]);
      await this.transition(r.plot_id, 'available', 'Reservation expired without deposit');
      const lead = r.lead_id ? await this.db.one(`SELECT assigned_to FROM leads WHERE id = $1`, [r.lead_id]) : null;
      await this.notifications.notify([lead?.assigned_to, r.created_by], {
        type: 'reservation.expired', title: 'A plot reservation expired', link: { plot_id: r.plot_id, reservation_id: r.id },
      });
    }
    return due.length;
  }

  async estatesWithCounts() {
    return this.db.rows(
      `SELECT e.*, count(p.id)::int AS plots,
         count(p.id) FILTER (WHERE p.status = 'available')::int AS available,
         count(p.id) FILTER (WHERE p.status = 'reserved')::int AS reserved,
         count(p.id) FILTER (WHERE p.status = 'allocated')::int AS allocated,
         count(p.id) FILTER (WHERE p.status IN ('fully_paid','documented'))::int AS sold_paid
       FROM estates e LEFT JOIN plots p ON p.estate_id = e.id GROUP BY e.id ORDER BY e.name`);
  }
}
