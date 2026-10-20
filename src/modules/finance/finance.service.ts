import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { InventoryService } from '../inventory/inventory.service';
import { LedgerService } from './ledger.service';

/**
 * Client payments, collections, commissions, requisitions and manual journals.
 * Rule from the Brief: nothing counts as paid until Finance confirms; confirmation posts to the ledger.
 */
@Injectable()
export class FinanceService implements OnModuleInit {
  constructor(
    private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService,
    private notifications: NotificationsService, private numbering: NumberingService, private outbox: OutboxService,
    private inventory: InventoryService, private files: FilesService, private policy: PolicyService,
  ) {}

  onModuleInit() {
    this.files.registerOwner('client_payment', async (user) => this.policy.can(user, 'finance', 'view'));
    this.approvals.register('offline_payment', {
      onApproved: async (req) => {
        const pay = await this.db.one(`SELECT * FROM client_payments WHERE id = $1`, [req.doc_id]);
        if (!pay || pay.status !== 'pending') return;
        await this.confirmPayment(pay.id, { receipt_ref: null });
        const sale = await this.db.one(`SELECT sale_no FROM sales WHERE id = $1`, [pay.sale_id]);
        // Push to Tri-Pay so the client's plan stays accurate (FIN-03)
        await this.outbox.enqueue('offline_payment.recorded',
          { sale_ref: sale!.sale_no, payment_ref: pay.external_ref, amount_kobo: pay.amount_kobo, channel: pay.channel, paid_on: pay.paid_on },
          `offline_payment.recorded:${pay.id}`);
      },
      onRejected: async (req, c) => { await this.db.query(`UPDATE client_payments SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [req.doc_id, c ?? 'Rejected']); },
      onReturned: async (req, c) => { await this.db.query(`UPDATE client_payments SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [req.doc_id, `Returned: ${c}`]); },
    });
    this.approvals.register('expense_requisition', {
      onApproved: async (req) => {
        await this.db.query(`UPDATE expense_requisitions SET status = 'approved' WHERE id = $1`, [req.doc_id]);
        await this.notifications.notifyRole('finance_officer', { type: 'requisition.approved', title: `Requisition approved for payment: ${req.title}`, link: { requisition_id: req.doc_id } });
      },
      onRejected: async (req) => { await this.db.query(`UPDATE expense_requisitions SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE expense_requisitions SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
    });
    this.approvals.register('manual_journal', {
      onApproved: async (req) => {
        const mj = await this.db.one(`SELECT * FROM manual_journals WHERE id = $1`, [req.doc_id]);
        await this.ledger.post({ date: mj.entry_date, memo: mj.memo, sourceType: 'manual_journal', sourceId: mj.id, lines: mj.lines });
        await this.db.query(`UPDATE manual_journals SET status = 'posted' WHERE id = $1`, [mj.id]);
      },
      onRejected: async (req) => { await this.db.query(`UPDATE manual_journals SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE manual_journals SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
    });
  }

  // ───────── Tri-Pay payment state ─────────

  private async saleByRef(ref: string) {
    const s = await this.db.one(`SELECT * FROM sales WHERE sale_no = $1 OR tripay_ref = $1`, [ref]);
    if (!s) throw new NotFoundException(`Unknown sale reference ${ref}`);
    return s;
  }

  async publishPlan(p: { sale_ref: string; installments: { due_date: string; amount_kobo: number }[]; tripay_ref?: string }) {
    const sale = await this.saleByRef(p.sale_ref);
    const total = p.installments.reduce((s, i) => s + i.amount_kobo, 0);
    if (total !== sale.price_kobo) throw new UnprocessableEntityException(`Installments total ${total} but the sale price is ${sale.price_kobo}`);
    const paid = await this.db.one(`SELECT coalesce(sum(paid_kobo),0)::bigint AS n FROM sale_installments WHERE sale_id = $1`, [sale.id]);
    if (paid!.n > 0) throw new ConflictException('A plan with payments allocated cannot be replaced');
    await this.db.query(`DELETE FROM sale_installments WHERE sale_id = $1`, [sale.id]);
    let seq = 1;
    for (const i of [...p.installments].sort((a, b) => a.due_date.localeCompare(b.due_date))) {
      await this.db.query(`INSERT INTO sale_installments (company_id, sale_id, seq, due_date, amount_kobo) VALUES ($1,$2,$3,$4,$5)`,
        [this.db.companyId, sale.id, seq++, i.due_date, i.amount_kobo]);
    }
    if (p.tripay_ref) await this.db.query(`UPDATE sales SET tripay_ref = $2 WHERE id = $1`, [sale.id, p.tripay_ref]);
    // Opening payments imported from legacy sheets are applied FIFO by confirmPayment; nothing else to do here.
    await this.audit.record({ action: 'plan.published', entity: 'sale', entityId: sale.id, meta: { installments: p.installments.length } });
    return { sale_id: sale.id, installments: p.installments.length };
  }

  async recordPending(p: { payment_id: string; sale_ref: string; amount_kobo: number; proof_url?: string; paid_on?: string; channel?: string }) {
    const sale = await this.saleByRef(p.sale_ref);
    const row = await this.db.one(
      `INSERT INTO client_payments (company_id, sale_id, external_ref, amount_kobo, channel, proof_url, paid_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (company_id, external_ref) DO NOTHING RETURNING *`,
      [this.db.companyId, sale.id, p.payment_id, p.amount_kobo, p.channel ?? 'tripay', p.proof_url ?? null, p.paid_on ?? today()]);
    if (row) {
      await this.notifications.notifyRole('finance_officer', { type: 'payment.pending', title: `Payment awaiting confirmation: ${sale.sale_no}`, critical: true, link: { payment_id: row.id, sale_id: sale.id } });
    }
    return row ?? (await this.db.one(`SELECT * FROM client_payments WHERE external_ref = $1`, [p.payment_id]));
  }

  async rejectPayment(p: { payment_id: string; reason?: string }) {
    const pay = await this.db.one(`SELECT * FROM client_payments WHERE external_ref = $1 FOR UPDATE`, [p.payment_id]);
    if (!pay) throw new NotFoundException('Unknown payment');
    if (pay.status === 'confirmed') throw new ConflictException('A confirmed payment cannot be rejected');
    await this.db.query(`UPDATE client_payments SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [pay.id, p.reason ?? 'Rejected by Finance']);
    await this.audit.record({ action: 'payment.rejected', entity: 'client_payment', entityId: pay.id, meta: { reason: p.reason } });
    return { id: pay.id, status: 'rejected' };
  }

  /** Confirms a payment: marks it paid, allocates FIFO to installments, updates the sale and plot, posts the ledger. Idempotent. */
  async confirmPayment(paymentId: string, opts: { receipt_ref?: string | null; confirmed_at?: string }) {
    const pay = await this.db.one(`SELECT * FROM client_payments WHERE id = $1 FOR UPDATE`, [paymentId]);
    if (!pay) throw new NotFoundException('Payment not found');
    if (pay.status === 'confirmed') return { payment: pay, already: true };
    if (pay.status === 'rejected') throw new ConflictException('A rejected payment cannot be confirmed');
    const sale = await this.db.one(`SELECT * FROM sales WHERE id = $1 FOR UPDATE`, [pay.sale_id]);
    const remaining = sale.price_kobo - sale.paid_kobo;
    if (pay.amount_kobo > remaining) throw new UnprocessableEntityException(`Payment of ${pay.amount_kobo} exceeds the outstanding balance of ${remaining}`);

    const confirmed = await this.db.one(
      `UPDATE client_payments SET status = 'confirmed', confirmed_at = coalesce($2::timestamptz, now()), receipt_ref = $3 WHERE id = $1 RETURNING *`,
      [paymentId, opts.confirmed_at ?? null, opts.receipt_ref ?? null]);

    let left = pay.amount_kobo;
    const open = await this.db.rows(`SELECT * FROM sale_installments WHERE sale_id = $1 AND paid_kobo < amount_kobo ORDER BY seq FOR UPDATE`, [sale.id]);
    for (const i of open) {
      if (left <= 0) break;
      const take = Math.min(left, i.amount_kobo - i.paid_kobo);
      await this.db.query(`UPDATE sale_installments SET paid_kobo = paid_kobo + $2 WHERE id = $1`, [i.id, take]);
      left -= take;
    }
    const paid = sale.paid_kobo + pay.amount_kobo;
    const done = paid >= sale.price_kobo;
    await this.db.query(`UPDATE sales SET paid_kobo = $2, status = $3 WHERE id = $1`, [sale.id, paid, done ? 'completed' : sale.status]);
    await this.ledger.postEvent('payment.confirmed', {
      date: pay.paid_on ?? today(), amountKobo: pay.amount_kobo, sourceType: 'client_payment', sourceId: pay.id,
      memo: `Payment ${pay.external_ref} for ${sale.sale_no}`,
    });
    if (done) {
      const plot = await this.db.one(`SELECT status FROM plots WHERE id = $1`, [sale.plot_id]);
      if (plot?.status === 'allocated') await this.inventory.transition(sale.plot_id, 'fully_paid', `Sale ${sale.sale_no} fully paid`);
    }
    await this.audit.record({ action: 'payment.confirmed', entity: 'client_payment', entityId: pay.id, after: { sale_no: sale.sale_no, amount_kobo: pay.amount_kobo, fully_paid: done } });
    await this.notifications.notify([sale.officer_id], { type: 'payment.confirmed', title: `Payment confirmed for ${sale.sale_no}`, link: { sale_id: sale.id } });
    return { payment: confirmed, already: false, fully_paid: done };
  }

  async confirmDeposit(reservationId: string) {
    await this.db.query(`UPDATE reservations SET deposit_confirmed = true WHERE id = $1 AND status = 'active'`, [reservationId]);
  }

  async upsertCommission(p: { commission_id: string; sale_ref?: string; realtor_ref: string; amount_kobo: number }) {
    const sale = p.sale_ref ? await this.saleByRef(p.sale_ref) : null;
    return this.db.one(
      `INSERT INTO commission_payouts (company_id, external_ref, sale_id, realtor_ref, amount_kobo) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, external_ref) DO UPDATE SET amount_kobo = EXCLUDED.amount_kobo
         WHERE commission_payouts.status = 'calculated' RETURNING *`,
      [this.db.companyId, p.commission_id, sale?.id ?? null, p.realtor_ref, p.amount_kobo]);
  }

  /** Approved by the Operations Director on the embedded Tri-Pay screen; Tri-OP posts the payable. */
  async approveCommission(p: { commission_id: string; approved_by?: string }) {
    const c = await this.db.one(`SELECT * FROM commission_payouts WHERE external_ref = $1 FOR UPDATE`, [p.commission_id]);
    if (!c) throw new NotFoundException('Unknown commission');
    if (c.status !== 'calculated') return c;
    await this.db.query(`UPDATE commission_payouts SET status = 'approved', approved_by_ref = $2, approved_at = now() WHERE id = $1`, [c.id, p.approved_by ?? null]);
    await this.ledger.postEvent('commission.approved', { amountKobo: c.amount_kobo, sourceType: 'commission', sourceId: c.id, memo: `Commission ${c.external_ref} for realtor ${c.realtor_ref}` });
    await this.audit.record({ action: 'commission.approved', entity: 'commission', entityId: c.id, meta: { approved_by: p.approved_by, amount_kobo: c.amount_kobo } });
    return { ...c, status: 'approved' };
  }

  async payCommission(id: string) {
    const c = await this.db.one(`SELECT * FROM commission_payouts WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Commission not found');
    if (c.status !== 'approved') throw new ConflictException(`Only approved commissions can be paid (this one is ${c.status})`);
    await this.ledger.post({ memo: `Commission payout ${c.external_ref} to realtor ${c.realtor_ref}`, sourceType: 'commission_paid', sourceId: c.id,
      lines: [{ account_code: '2200', debit_kobo: c.amount_kobo }, { account_code: '1010', credit_kobo: c.amount_kobo }] });
    await this.db.query(`UPDATE commission_payouts SET status = 'paid' WHERE id = $1`, [id]);
    await this.outbox.enqueue('commission.paid', { commission_id: c.external_ref, realtor_ref: c.realtor_ref, amount_kobo: c.amount_kobo, paid_on: today() }, `commission.paid:${c.id}`);
    await this.audit.record({ action: 'commission.paid', entity: 'commission', entityId: id, meta: { amount_kobo: c.amount_kobo } });
    return { id, status: 'paid' };
  }

  // ───────── Offline payments (FIN-03) ─────────

  async recordOffline(input: { sale_id: string; amount_kobo: number; channel: 'cash' | 'bank_lodgement'; paid_on?: string; note?: string; proof_file?: string }, actor: Pick<AuthUser, 'id'>) {
    const sale = await this.db.one(`SELECT * FROM sales WHERE id = $1`, [input.sale_id]);
    if (!sale) throw new NotFoundException('Sale not found');
    if (input.amount_kobo > sale.price_kobo - sale.paid_kobo) throw new UnprocessableEntityException('Amount exceeds the outstanding balance');
    if (input.proof_file) await this.files.assertUsable(input.proof_file, actor);          // before a number is used
    const ref = await this.numbering.next('offline_payment', 'OFF');
    const pay = await this.db.one(
      `INSERT INTO client_payments (company_id, sale_id, external_ref, amount_kobo, channel, paid_on) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, sale.id, ref, input.amount_kobo, input.channel, input.paid_on ?? today()]);
    if (input.proof_file) {
      await this.files.attach(input.proof_file, 'client_payment', pay.id, actor);
      pay.proof_url = input.proof_file;
      await this.db.query(`UPDATE client_payments SET proof_url = $2 WHERE id = $1`, [pay.id, input.proof_file]);
    }
    const req = await this.approvals.submit({ docType: 'offline_payment', docId: pay.id, title: `Offline ${input.channel.replace('_', ' ')} ${ref} for ${sale.sale_no}`, amountKobo: input.amount_kobo, payload: { note: input.note } }, actor);
    return { payment: pay, approval_request_id: req.id };
  }

  // ───────── Collections (FIN-06) ─────────

  async aging(asOf = today()) {
    const rows = await this.db.rows(
      `SELECT i.id, i.seq, i.due_date, (i.amount_kobo - i.paid_kobo) AS outstanding_kobo, s.id AS sale_id, s.sale_no, s.officer_id,
              c.id AS client_id, c.name AS client_name, c.phone, ($1::date - i.due_date) AS days_overdue
         FROM sale_installments i JOIN sales s ON s.id = i.sale_id JOIN clients c ON c.id = s.client_id
        WHERE i.paid_kobo < i.amount_kobo AND s.status = 'active' ORDER BY i.due_date`, [asOf]);
    const bucket = (d: number) => (d <= 0 ? 'current' : d <= 30 ? '0_30' : d <= 60 ? '31_60' : d <= 90 ? '61_90' : '90_plus');
    const buckets: Record<string, { count: number; total_kobo: number }> = {};
    for (const k of ['current', '0_30', '31_60', '61_90', '90_plus']) buckets[k] = { count: 0, total_kobo: 0 };
    const items = rows.map((r: any) => ({ ...r, bucket: bucket(r.days_overdue) }));
    for (const r of items) { buckets[r.bucket].count++; buckets[r.bucket].total_kobo += r.outstanding_kobo; }
    const overdue = items.filter((r: any) => r.days_overdue > 0);
    return { as_of: asOf, buckets, overdue_total_kobo: overdue.reduce((s: number, r: any) => s + r.outstanding_kobo, 0), items };
  }

  /** Creates a follow-up task per overdue installment and escalates stale ones (assignee → line manager → department head). */
  async runCollections(): Promise<{ created: number; escalated: number }> {
    const a = await this.aging();
    let created = 0, escalated = 0;
    for (const i of a.items.filter((x: any) => x.days_overdue > 0)) {
      const existing = await this.db.one(`SELECT id, escalation_level, created_at FROM tasks WHERE linked_type = 'installment' AND linked_id = $1 AND status IN ('open','in_progress')`, [i.id]);
      if (!existing) {
        const fallback = await this.db.one(`SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.key = 'company_executive' LIMIT 1`);
        const assignee = i.officer_id ?? fallback?.user_id ?? null;
        await this.db.query(
          `INSERT INTO tasks (company_id, title, description, assignee_id, due_at, priority, linked_type, linked_id)
           VALUES ($1,$2,$3,$4, now() + interval '48 hours', 'high', 'installment', $5)`,
          [this.db.companyId, `Follow up overdue installment: ${i.client_name} (${i.sale_no})`,
            `Installment ${i.seq} was due ${i.due_date}; ${i.outstanding_kobo} kobo outstanding.`, assignee, i.id]);
        await this.notifications.notify([assignee], { type: 'collections.overdue', title: `Overdue installment: ${i.client_name}`, link: { sale_id: i.sale_id } });
        created++;
      } else {
        const level = i.days_overdue >= 7 ? 2 : i.days_overdue >= 3 ? 1 : 0;
        if (level > existing.escalation_level) {
          const t = await this.db.one(`SELECT assignee_id FROM tasks WHERE id = $1`, [existing.id]);
          const mgr = await this.db.one(`SELECT u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [t?.assignee_id]);
          await this.notifications.notify([level === 1 ? mgr?.line_manager_id : mgr?.head_user_id], {
            type: 'collections.escalated', title: `Escalation: ${i.client_name} is ${i.days_overdue} days overdue`, critical: true, link: { sale_id: i.sale_id } });
          await this.db.query(`UPDATE tasks SET escalation_level = $2 WHERE id = $1`, [existing.id, level]);
          escalated++;
        }
      }
    }
    return { created, escalated };
  }

  // ───────── Requisitions & manual journals ─────────

  async createRequisition(input: { title: string; justification?: string; items: any[]; amount_kobo: number; expense_account_code?: string }, user: { id: string; departmentId: string | null }) {
    const reqNo = await this.numbering.next('requisition', 'REQ');
    const row = await this.db.one(
      `INSERT INTO expense_requisitions (company_id, req_no, department_id, requested_by, title, justification, items, amount_kobo, expense_account_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, reqNo, user.departmentId, user.id, input.title, input.justification ?? null, JSON.stringify(input.items), input.amount_kobo, input.expense_account_code ?? '5200']);
    const approval = await this.approvals.submit({ docType: 'expense_requisition', docId: row.id, title: `${reqNo}: ${input.title}`, amountKobo: input.amount_kobo }, user);
    return { ...row, approval_request_id: approval.id };
  }

  async payRequisition(id: string) {
    const r = await this.db.one(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (r.status !== 'approved') throw new ConflictException(`Only approved requisitions can be paid (this one is ${r.status})`);
    await this.ledger.postEvent('expense.paid', { amountKobo: r.amount_kobo, sourceType: 'requisition', sourceId: r.id, memo: `${r.req_no}: ${r.title}`, debitAccount: r.expense_account_code });
    await this.db.query(`UPDATE expense_requisitions SET status = 'paid', paid_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'requisition.paid', entity: 'requisition', entityId: id, meta: { amount_kobo: r.amount_kobo } });
    await this.notifications.notify([r.requested_by], { type: 'requisition.paid', title: `Requisition ${r.req_no} has been paid`, link: { requisition_id: id } });
    return { id, status: 'paid' };
  }

  async createManualJournal(input: { entry_date: string; memo: string; lines: any[] }, actor: { id: string }) {
    const debit = input.lines.reduce((s, l) => s + (l.debit_kobo ?? 0), 0);
    const credit = input.lines.reduce((s, l) => s + (l.credit_kobo ?? 0), 0);
    if (debit !== credit) throw new BadRequestException(`Journal does not balance: ${debit} debit vs ${credit} credit`);
    const row = await this.db.one(`INSERT INTO manual_journals (company_id, entry_date, memo, lines, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [this.db.companyId, input.entry_date, input.memo, JSON.stringify(input.lines), actor.id]);
    const req = await this.approvals.submit({ docType: 'manual_journal', docId: row.id, title: `Manual journal: ${input.memo}`, amountKobo: debit }, actor);
    return { ...row, approval_request_id: req.id };
  }
}
