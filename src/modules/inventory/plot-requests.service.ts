import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalRequest, ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { LedgerService } from '../finance/ledger.service';
import { ReceivablesService } from '../accounting/receivables.service';
import { InventoryService } from './inventory.service';
import { spread } from './plans';

export type RequestType = 'transfer' | 'restructure' | 'revocation';
export const REQUEST_TYPES: RequestType[] = ['transfer', 'restructure', 'revocation'];
const NGN = 100;

/** Approval chains for the three kinds of change. Created for a company the first time one is needed, then editable like any other chain. */
export const REQUEST_CHAINS: { doc_type: RequestType; min: number; max: number | null; steps: { name: string; role: string }[] }[] = [
  { doc_type: 'transfer', min: 0, max: null, steps: [{ name: 'Operations Director approval', role: 'operations_director' }] },
  { doc_type: 'restructure', min: 0, max: null, steps: [{ name: 'Operations Director approval', role: 'operations_director' }] },
  { doc_type: 'revocation', min: 0, max: 1_000_000 * NGN, steps: [{ name: 'Operations Director approval', role: 'operations_director' }] },
  { doc_type: 'revocation', min: 1_000_000 * NGN, max: null, steps: [{ name: 'Operations Director approval', role: 'operations_director' }, { name: 'Executive approval', role: 'company_executive' }] },
];
const LETTER: Record<RequestType, string> = { transfer: 'allocation', restructure: 'restructure', revocation: 'revocation' };
const LABEL: Record<RequestType, string> = { transfer: 'Plot transfer', restructure: 'Plan restructure', revocation: 'Revocation' };

/**
 * Brief section 7, workflow 3: a plot transfer, restructure or revocation is requested, reviewed, approved through the approvals engine,
 * applied, pushed to Tri-Pay through the outbox, and followed by a letter. Nothing changes until the last approver says yes.
 */
@Injectable()
export class PlotRequestsService implements OnModuleInit {
  constructor(
    private db: DbService, private audit: AuditService, private approvals: ApprovalsService, private notifications: NotificationsService,
    private numbering: NumberingService, private outbox: OutboxService, private ledger: LedgerService, private inventory: InventoryService, private receivables: ReceivablesService,
  ) {}

  onModuleInit() {
    for (const type of REQUEST_TYPES) {
      this.approvals.register(type, {
        onApproved: (req) => this.onApproved(type, req),
        onRejected: (req, c) => this.close(req, 'rejected', c),
        onReturned: (req, c) => this.close(req, 'returned', c),
      });
    }
  }

  private async ensureChains(type: RequestType) {
    if (await this.db.one(`SELECT 1 FROM approval_chains WHERE doc_type = $1`, [type])) return;
    for (const c of REQUEST_CHAINS.filter((x) => x.doc_type === type)) {
      await this.db.query(`INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps) VALUES ($1,$2,$3,$4,$5)`, [this.db.companyId, c.doc_type, c.min, c.max, JSON.stringify(c.steps)]);
    }
  }

  private readonly select = `SELECT r.*, s.sale_no, s.price_kobo, s.paid_kobo, s.status AS sale_status, s.plot_id, p.plot_number, e.name AS estate_name,
      fc.name AS from_client_name, tc.name AS to_client_name, u.full_name AS requested_by_name
    FROM sale_requests r JOIN sales s ON s.id = r.sale_id JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id
    LEFT JOIN clients fc ON fc.id = s.client_id LEFT JOIN clients tc ON tc.id = r.to_client_id LEFT JOIN users u ON u.id = r.requested_by`;

  /** `scope` is the caller's row filter over the sale's officer (alias s.officer_id), parameters numbered from $1. */
  async list(q: { sale_id?: string; status?: string; type?: string }, scope: { sql: string; params: any[] } = { sql: 'TRUE', params: [] }) {
    const w = [scope.sql]; const p: any[] = [...scope.params];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.sale_id) add('r.sale_id = ?', q.sale_id);
    if (q.status) add('r.status = ?', q.status);
    if (q.type) add('r.type = ?', q.type);
    return this.db.rows(`${this.select} WHERE ${w.join(' AND ')} ORDER BY r.created_at DESC LIMIT 300`, p);
  }

  /** The sale must be one the caller may act on (their row filter over s.officer_id). */
  async assertSale(saleId: string, scope: { sql: string; params: any[] }) {
    if (!(await this.db.one(`SELECT 1 FROM sales s WHERE s.id = $${scope.params.length + 1} AND ${scope.sql}`, [...scope.params, saleId]))) throw new NotFoundException('Sale not found');
  }

  async get(id: string, scope: { sql: string; params: any[] } = { sql: 'TRUE', params: [] }) {
    const r = await this.db.one(`${this.select} WHERE r.id = $${scope.params.length + 1} AND ${scope.sql}`, [...scope.params, id]);
    if (!r) throw new NotFoundException('Request not found');
    const approval = r.approval_id ? await this.db.one(`SELECT id, status, current_step, steps FROM approval_requests WHERE id = $1`, [r.approval_id]) : null;
    return { ...r, approval };
  }

  /** Raises a request and sends it for approval. Validates everything that can already be known, so approvers only see requests that can be applied. */
  async create(saleId: string, dto: { type: RequestType; reason: string; to_client_id?: string; plan_ref?: string; refund_kobo?: number; charges_kobo?: number; refund_from_code?: string; release_plot?: boolean }, user: Pick<AuthUser, 'id'>) {
    const sale = await this.db.one(
      `SELECT s.*, c.name AS client_name, p.plot_number, p.estate_id, e.name AS estate_name FROM sales s JOIN clients c ON c.id = s.client_id
         JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.id = $1 FOR UPDATE OF s`, [saleId]);
    if (!sale) throw new NotFoundException('Sale not found');
    if (!['active', 'completed'].includes(sale.status)) throw new ConflictException(`Sale ${sale.sale_no} is ${sale.status}, so it cannot be changed`);
    if (await this.db.one(`SELECT 1 FROM sale_requests WHERE sale_id = $1 AND status = 'pending'`, [saleId])) throw new ConflictException(`A change to ${sale.sale_no} is already waiting for approval`);

    let toClient: any = null, plan: any = null, refund = 0, title = '';
    if (dto.type === 'transfer') {
      if (!dto.to_client_id) throw new BadRequestException('Choose the client the plot is transferred to');
      if (dto.to_client_id === sale.client_id) throw new BadRequestException('The plot already belongs to this client');
      toClient = await this.db.one(`SELECT id, name FROM clients WHERE id = $1 AND deleted_at IS NULL`, [dto.to_client_id]);
      if (!toClient) throw new NotFoundException('Client not found');
      title = `Transfer ${sale.sale_no} to ${toClient.name}`;
    } else if (dto.type === 'restructure') {
      if (!dto.plan_ref) throw new BadRequestException('Choose the new payment plan');
      plan = await this.db.one(`SELECT * FROM estate_plans WHERE estate_id = $1 AND plan_ref = $2 AND active`, [sale.estate_id, dto.plan_ref]);
      if (!plan) throw new BadRequestException('That payment plan is not one of this estate\'s plans');
      if (!plan.months) throw new BadRequestException('Choose an instalment plan to restructure to');
      if (sale.price_kobo - sale.paid_kobo <= 0) throw new ConflictException('This sale is fully paid, so there is nothing to restructure');
      title = `Restructure ${sale.sale_no} to ${plan.name}`;
    } else {
      const charges = dto.charges_kobo ?? 0;
      if (charges > sale.paid_kobo) throw new UnprocessableEntityException('The charges cannot be more than the client has paid');
      refund = dto.refund_kobo ?? sale.paid_kobo - charges;                       // the refund is what was paid, less the charges the contract allows
      if (refund > sale.paid_kobo) throw new UnprocessableEntityException('The refund cannot be more than the client has paid');
      if (refund + charges > sale.paid_kobo) throw new UnprocessableEntityException('The refund and the charges together cannot be more than the client has paid');
      if (dto.refund_from_code) { const b = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [dto.refund_from_code]); if (!b || b.sub_type !== 'bank') throw new UnprocessableEntityException('Choose a bank account for the refund'); }
      title = `Revoke ${sale.sale_no}`;
    }

    const requestNo = await this.numbering.next('sale_request', 'PRQ');
    const row = await this.db.one(
      `INSERT INTO sale_requests (company_id, request_no, sale_id, type, reason, to_client_id, new_plan_ref, new_plan_name, refund_kobo, release_plot, requested_by, letter_type, charges_kobo, refund_from_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [this.db.companyId, requestNo, saleId, dto.type, dto.reason, toClient?.id ?? null, plan?.plan_ref ?? null, plan?.name ?? null, refund, dto.release_plot ?? true, user.id, LETTER[dto.type], dto.type === 'revocation' ? (dto.charges_kobo ?? 0) : 0, dto.refund_from_code ?? null]);
    await this.ensureChains(dto.type);
    const ap = await this.approvals.submit({
      docType: dto.type, docId: saleId, title, amountKobo: refund,
      payload: { request_id: row!.id, request_no: requestNo, reason: dto.reason, toClient: toClient?.id, refund: refund / NGN, refund_kobo: refund, plan_ref: plan?.plan_ref, plan_name: plan?.name, release_plot: dto.release_plot ?? true, link: '#/approvals' },
    }, user);
    await this.db.query(`UPDATE sale_requests SET approval_id = $2 WHERE id = $1`, [row!.id, ap.id]);
    await this.audit.record({ action: 'sale_request.created', entity: 'sale', entityId: saleId, after: { request_no: requestNo, type: dto.type, reason: dto.reason, refund_kobo: refund } });
    return this.get(row!.id);
  }

  private async close(req: ApprovalRequest, status: 'rejected' | 'returned', note?: string) {
    const rid = req.payload?.request_id;
    if (!rid) return;
    await this.db.query(`UPDATE sale_requests SET status = $2, decided_at = now(), decision_note = $3 WHERE id = $1 AND status = 'pending'`, [rid, status, note ?? null]);
    await this.audit.record({ action: `sale_request.${status}`, entity: 'sale', entityId: req.doc_id, meta: { request_id: rid, note } });
  }

  private async onApproved(type: RequestType, req: ApprovalRequest) {
    const rid = req.payload?.request_id;
    const r = rid ? await this.db.one(`SELECT * FROM sale_requests WHERE id = $1 FOR UPDATE`, [rid]) : null;
    if (!r || r.status !== 'pending') return;
    const sale = await this.db.one(
      `SELECT s.*, p.plot_number, p.estate_id, p.id AS pid, p.status AS plot_status, e.name AS estate_name, e.tripay_estate_ref
         FROM sales s JOIN plots p ON p.id = s.plot_id JOIN estates e ON e.id = p.estate_id WHERE s.id = $1 FOR UPDATE OF s`, [r.sale_id]);
    if (!sale || !['active', 'completed'].includes(sale.status)) throw new ConflictException('The sale has changed since this was requested, so it cannot be applied');
    const result = type === 'transfer' ? await this.applyTransfer(r, sale) : type === 'restructure' ? await this.applyRestructure(r, sale) : await this.applyRevocation(r, sale);
    await this.db.query(`UPDATE sale_requests SET status = 'applied', decided_at = now(), applied_at = now(), result = $2 WHERE id = $1`, [r.id, JSON.stringify(result)]);
    await this.audit.record({ action: `sale_request.applied`, entity: 'sale', entityId: sale.id, meta: { request_no: r.request_no, type, ...result } });
    const finance = type === 'revocation' && r.refund_kobo > 0;
    await this.notifications.notify([r.requested_by, sale.officer_id], {
      type: `sale_request.applied`, title: `${LABEL[type]} approved and applied: ${sale.sale_no}`, body: 'The letter is ready to be issued.', link: { sale_id: sale.id, request_id: r.id },
    });
    if (finance) {
      await this.notifications.notifyRole('finance_officer', {
        type: 'sale_request.refund', title: `Refund due on revoked sale ${sale.sale_no}`, body: `Refund approved: ${(r.refund_kobo / NGN).toLocaleString('en-NG', { minimumFractionDigits: 2 })} naira. It is paid from Tri-Pay.`, critical: true, link: { sale_id: sale.id },
      });
    }
  }

  private async partyOf(clientId: string) {
    const c = await this.db.one(`SELECT id, name, phone_norm, email FROM clients WHERE id = $1`, [clientId]);
    return { id: c!.id, name: c!.name, phone: c!.phone_norm, email: c!.email };
  }

  private plotRef(sale: any) {
    return { id: sale.plot_id, number: sale.plot_number, estate_ref: sale.tripay_estate_ref, estate: sale.estate_name };
  }

  private async applyTransfer(r: any, sale: any) {
    const to = await this.db.one(`SELECT id, name FROM clients WHERE id = $1 AND deleted_at IS NULL`, [r.to_client_id]);
    if (!to) throw new ConflictException('The client receiving the plot no longer exists');
    const from = await this.partyOf(sale.client_id);
    await this.db.query(`UPDATE sales SET client_id = $2 WHERE id = $1`, [sale.id, to.id]);
    // a hold or inspection belongs to the person, not the plot: nothing else follows the sale
    const note = (who: string) => `Plot ${sale.plot_number} (${sale.sale_no}) ${who}. Request ${r.request_no}.`;
    await this.db.query(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id) VALUES ($1,$2,'note',$3,$4)`, [this.db.companyId, from.id, note(`transferred to ${to.name}`), r.requested_by]);
    await this.db.query(`INSERT INTO interactions (company_id, client_id, type, summary, actor_id) VALUES ($1,$2,'note',$3,$4)`, [this.db.companyId, to.id, note(`transferred from ${from.name}`), r.requested_by]);
    await this.outbox.enqueue('plot.transferred', {
      sale_ref: sale.sale_no, request_ref: r.request_no, plot: this.plotRef(sale), from_client: from, to_client: await this.partyOf(to.id), reason: r.reason,
    }, `plot.transferred:${r.id}`);
    return { from_client_id: from.id, to_client_id: to.id };
  }

  private async applyRestructure(r: any, sale: any) {
    const plan = await this.db.one(`SELECT * FROM estate_plans WHERE estate_id = $1 AND plan_ref = $2`, [sale.estate_id, r.new_plan_ref]);
    if (!plan || !plan.months) throw new ConflictException('The new payment plan is no longer available');
    const remaining = sale.price_kobo - sale.paid_kobo;
    if (remaining <= 0) throw new ConflictException('This sale is now fully paid, so there is nothing to restructure');
    // keep what has been paid: part-paid instalments shrink to the paid amount, unpaid ones are replaced by the new plan
    await this.db.query(`UPDATE sale_installments SET amount_kobo = paid_kobo WHERE sale_id = $1 AND paid_kobo > 0 AND paid_kobo < amount_kobo`, [sale.id]);
    await this.db.query(`DELETE FROM sale_installments WHERE sale_id = $1 AND paid_kobo = 0`, [sale.id]);
    let seq = (await this.db.one<{ n: number }>(`SELECT coalesce(max(seq), 0)::int AS n FROM sale_installments WHERE sale_id = $1`, [sale.id]))!.n;
    const added = spread(remaining, plan.months, today());
    for (const row of added) {
      await this.db.query(`INSERT INTO sale_installments (company_id, sale_id, seq, due_date, amount_kobo) VALUES ($1,$2,$3,$4,$5)`, [this.db.companyId, sale.id, ++seq, row.due_date, row.amount_kobo]);
    }
    await this.db.query(`UPDATE sales SET plan_ref = $2, plan_name = $3, plan_months = $4 WHERE id = $1`, [sale.id, plan.plan_ref, `${plan.name} (restructured)`, plan.months]);
    const schedule = await this.db.rows(`SELECT seq, due_date, amount_kobo, paid_kobo FROM sale_installments WHERE sale_id = $1 ORDER BY seq`, [sale.id]);
    await this.outbox.enqueue('plan.restructured', {
      sale_ref: sale.sale_no, request_ref: r.request_no, plan_ref: plan.plan_ref, plan: plan.name, balance_kobo: remaining, reason: r.reason,
      installments: schedule.map((i: any) => ({ due_date: i.due_date, amount_kobo: i.amount_kobo, paid_kobo: i.paid_kobo })),
    }, `plan.restructured:${r.id}`);
    return { plan_ref: plan.plan_ref, balance_kobo: remaining, new_installments: added.length };
  }

  private async applyRevocation(r: any, sale: any) {
    const refund = r.refund_kobo as number;
    if (refund > sale.paid_kobo) throw new UnprocessableEntityException('The refund is more than the client has paid');
    const outstanding = sale.price_kobo - sale.paid_kobo; const charges = Number(r.charges_kobo ?? 0); const bank = r.refund_from_code ?? '1010';
    // the unpaid part of the receivable is written off; the refund leaves the bank; the contract's charges are kept as other income. What the client paid beyond that stays as income.
    if (!sale.recognised_at) {
      // never recognised: the client's money is a deposit, so the refund leaves the deposit account and what is kept becomes income
      await this.receivables.revokeUnrecognised(sale, refund, r.id, { charges, bank });
    } else {
      if (outstanding > 0) {
        await this.ledger.post({ date: today(), memo: `Revocation ${sale.sale_no}: reverse outstanding receivable`, sourceType: 'sale_revocation', sourceId: r.id,
          lines: [{ account_code: '4010', debit_kobo: outstanding }, { account_code: '1100', credit_kobo: outstanding }] });
      }
      if (refund > 0) {
        await this.ledger.post({ date: today(), memo: `Refund ${sale.sale_no}`, sourceType: 'sale_refund', sourceId: r.id,
          lines: [{ account_code: '4010', debit_kobo: refund }, { account_code: bank, credit_kobo: refund }] });
      }
      if (charges > 0) {
        await this.ledger.post({ date: today(), memo: `Cancellation charges ${sale.sale_no}`, sourceType: 'sale_charges', sourceId: r.id, lines: [{ account_code: '4010', debit_kobo: charges }, { account_code: '4030', credit_kobo: charges }] });
      }
      // the plot goes back into inventory at the cost that was taken out when it was sold
      if (Number(sale.cost_posted_kobo) > 0) {
        await this.ledger.post({ date: today(), memo: `Plot ${sale.plot_number} back in inventory (${sale.sale_no} revoked)`, sourceType: 'sale_cost_return', sourceId: r.id, lines: [{ account_code: '1200', debit_kobo: Number(sale.cost_posted_kobo), estate_id: sale.estate_id }, { account_code: '5010', credit_kobo: Number(sale.cost_posted_kobo), estate_id: sale.estate_id }] });
        await this.db.query(`UPDATE sales SET cost_posted_kobo = 0 WHERE id = $1`, [sale.id]);
      }
    }
    await this.db.query(`UPDATE sales SET status = 'revoked' WHERE id = $1`, [sale.id]);
    await this.db.query(`UPDATE sale_installments SET amount_kobo = paid_kobo WHERE sale_id = $1 AND paid_kobo > 0 AND paid_kobo < amount_kobo`, [sale.id]);
    await this.db.query(`DELETE FROM sale_installments WHERE sale_id = $1 AND paid_kobo = 0`, [sale.id]);
    await this.db.query(`DELETE FROM plot_titles WHERE plot_id = $1`, [sale.plot_id]);
    const reason = `Sale ${sale.sale_no} revoked`;
    if (['allocated', 'fully_paid', 'documented'].includes(sale.plot_status)) await this.inventory.transition(sale.plot_id, 'revoked', reason);
    let released = false;
    if (r.release_plot && (await this.db.one(`SELECT status FROM plots WHERE id = $1`, [sale.plot_id]))!.status === 'revoked') {
      await this.inventory.transition(sale.plot_id, 'available', `${reason}: plot released for sale`);
      released = true;
    }
    await this.outbox.enqueue('plot.revoked', {
      sale_ref: sale.sale_no, request_ref: r.request_no, plot: this.plotRef(sale), client: await this.partyOf(sale.client_id),
      paid_kobo: sale.paid_kobo, refund_kobo: refund, outstanding_written_off_kobo: outstanding, reason: r.reason, plot_released: released,
    }, `plot.revoked:${r.id}`);
    return { refund_kobo: refund, charges_kobo: charges, outstanding_written_off_kobo: outstanding, plot_released: released };
  }

  /** Records that the letter for an applied request has been issued through the documents register (its code is kept on the request). */
  async recordLetter(id: string, code: string) {
    const r = await this.db.one(`SELECT * FROM sale_requests WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Request not found');
    if (r.status !== 'applied') throw new ConflictException('The letter can be issued once the request is approved and applied');
    await this.db.query(`UPDATE sale_requests SET letter_status = 'issued', letter_code = $2, letter_issued_at = now() WHERE id = $1`, [id, code]);
    await this.audit.record({ action: 'sale_request.letter_issued', entity: 'sale', entityId: r.sale_id, meta: { request_no: r.request_no, letter_type: r.letter_type, code } });
    return this.get(id);
  }
}
