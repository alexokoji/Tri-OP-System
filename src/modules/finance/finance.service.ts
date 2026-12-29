import { CxRelationshipService } from '../cx/relationship.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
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
import { ReceivablesService } from '../accounting/receivables.service';
import { BudgetsService } from './budgets.service';
import { CollectionsService } from './collections.service';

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
    private collections: CollectionsService, private budgets: BudgetsService, private cxRel: CxRelationshipService, private receivables: ReceivablesService,
  ) {}

  onModuleInit() {
    this.files.registerOwner('client_payment', async (user) => this.policy.can(user, 'finance', 'view'));
    this.files.registerOwner('requisition', (user, id) => this.canOpenRequisitionFile(user, id));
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
        const d = String(mj.entry_date).slice(0, 10); const nextMonth = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 1)).toISOString().slice(0, 10);   // the first day of the next month
        await this.db.query(`UPDATE manual_journals SET status = 'posted', reverse_on = CASE WHEN kind = 'reversing' THEN $2::date ELSE NULL END WHERE id = $1`, [mj.id, nextMonth]);
        if (mj.kind === 'recurring') {
          const dueNext = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), Math.min(+d.slice(8, 10), new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) + 1, 0)).getUTCDate()))).toISOString().slice(0, 10);
          if (!mj.repeat_until || dueNext <= String(mj.repeat_until).slice(0, 10))
            await this.db.query(`INSERT INTO recurring_templates (company_id, kind, name, frequency, next_date, end_date, payload, created_by) VALUES ($1,'journal',$2,'monthly',$3,$4,$5,$6)`,
              [this.db.companyId, mj.memo.slice(0, 100), dueNext, mj.repeat_until ?? null, JSON.stringify({ memo: mj.memo, lines: mj.lines, _anchor: +d.slice(8, 10) }), mj.created_by]);
        }
      },
      onRejected: async (req) => { await this.db.query(`UPDATE manual_journals SET status = 'rejected' WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE manual_journals SET status = 'returned' WHERE id = $1`, [req.doc_id]); },
    });
  }

  // ───────── Tri-Pay payment state ─────────

  private async saleByRef(ref: string) {
    const rows = await this.db.rows(`SELECT * FROM sales WHERE sale_no = $1 OR tripay_ref = $1 ORDER BY (sale_no = $1) DESC, sale_no LIMIT 2`, [ref]);
    if (!rows.length) throw new NotFoundException(`Unknown sale reference ${ref}`);
    if (rows.length > 1 && rows[0].sale_no !== ref) throw new ConflictException(`${ref} covers several sales. Send it as purchase_ref to split a payment across them, or use one sale number.`);
    return rows[0];
  }

  /**
   * One Tri-Pay payment for a whole purchase (several plots, one combined schedule). It is shared across the purchase's sales in proportion to what each
   * still owes, so the plots move together. Each part is recorded as its own payment, `<payment_id>:<sale_no>`, so a retried event changes nothing.
   */
  async confirmPurchasePayment(p: { payment_id: string; purchase_ref: string; amount_kobo: number; paid_on?: string; receipt_ref?: string | null; confirmed_at?: string }) {
    return this.splitPurchasePayment(p, true);
  }

  /** The same split, but only recorded as waiting for confirmation (Tri-Pay has the proof under review): Finance then confirms each part in Tri-OP. */
  async recordPendingPurchasePayment(p: { payment_id: string; purchase_ref: string; amount_kobo: number; paid_on?: string }) {
    return this.splitPurchasePayment(p, false);
  }

  private async splitPurchasePayment(p: { payment_id: string; purchase_ref: string; amount_kobo: number; paid_on?: string; receipt_ref?: string | null; confirmed_at?: string }, confirm: boolean) {
    const sales = await this.db.rows(`SELECT id, sale_no, price_kobo, paid_kobo FROM sales WHERE tripay_ref = $1 AND status = 'active' ORDER BY sale_no`, [p.purchase_ref]);
    if (!sales.length) throw new NotFoundException(`No open sales for purchase_ref ${p.purchase_ref}`);
    if (!Number.isInteger(p.amount_kobo) || p.amount_kobo <= 0) throw new BadRequestException('amount_kobo must be a positive whole number');
    const owed = sales.map((s: any) => Number(s.price_kobo) - Number(s.paid_kobo));
    const total = owed.reduce((a: number, b: number) => a + b, 0);
    const again = await this.db.one(`SELECT 1 FROM client_payments WHERE external_ref LIKE $1`, [`${p.payment_id}:%`]);
    if (!again && p.amount_kobo > total) throw new UnprocessableEntityException(`Payment of ${p.amount_kobo} exceeds the outstanding balance of ${total} for this purchase`);
    const share = owed.map((o: number) => Math.floor((p.amount_kobo * o) / total));
    let left = p.amount_kobo - share.reduce((a: number, b: number) => a + b, 0);
    for (let i = 0; left > 0; i = (i + 1) % sales.length) if (share[i] < owed[i]) { share[i]++; left--; }
    const parts: any[] = [];
    for (const [i, s] of sales.entries()) {
      if (!share[i]) continue;
      const ref = `${p.payment_id}:${s.sale_no}`;
      let pay = await this.db.one(`SELECT id FROM client_payments WHERE external_ref = $1`, [ref]);
      if (!pay) pay = await this.recordPending({ payment_id: ref, sale_ref: s.sale_no, amount_kobo: share[i], paid_on: p.paid_on });
      if (confirm) await this.confirmPayment(pay.id, { receipt_ref: p.receipt_ref, confirmed_at: p.confirmed_at });
      parts.push({ sale_ref: s.sale_no, amount_kobo: share[i] });
    }
    return { purchase_ref: p.purchase_ref, payment_id: p.payment_id, split: parts };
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

    // an official receipt number for money the company recorded itself (Tri-Pay sends its own)
    const receiptRef = opts.receipt_ref ?? pay.receipt_ref ?? (pay.channel === 'tripay' ? null : await this.numbering.next('receipt', 'RCT', { date: pay.paid_on ?? today(), pad: 4 }));
    const target = await this.receivables.paymentTarget(sale.id);          // a deposit until the sale is recognised, then it reduces the receivable
    const confirmed = await this.db.one(
      `UPDATE client_payments SET status = 'confirmed', confirmed_at = coalesce($2::timestamptz, now()), receipt_ref = $3, held_as_deposit = $4 WHERE id = $1 RETURNING *`,
      [paymentId, opts.confirmed_at ?? null, receiptRef, target.deposit]);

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
      memo: `Payment ${pay.external_ref} for ${sale.sale_no}`, debitAccount: pay.bank_code ?? undefined, creditAccount: target.account,
    });
    if (target.deposit) await this.receivables.afterDeposit(sale.id, pay.amount_kobo, pay.paid_on ?? today());
    if (done) {
      const plot = await this.db.one(`SELECT status FROM plots WHERE id = $1`, [sale.plot_id]);
      if (plot?.status === 'allocated') await this.inventory.transition(sale.plot_id, 'fully_paid', `Sale ${sale.sale_no} fully paid`);
    }
    await this.audit.record({ action: 'payment.confirmed', entity: 'client_payment', entityId: pay.id, after: { sale_no: sale.sale_no, amount_kobo: pay.amount_kobo, fully_paid: done } });
    await this.notifications.notify([sale.officer_id], { type: 'payment.confirmed', title: `Payment confirmed for ${sale.sale_no}`, link: { sale_id: sale.id } });
    await this.cxRel.onPaymentConfirmed(sale.id, done);      // CX hears of a first or final payment; the documentation clock starts on the final one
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

  /**
   * A commission read from Tri-Pay's API (not an event): keep it, then follow its status. calculated stays awaiting approval; approved posts the payable here;
   * paid also records the payout, without telling Tri-Pay (it paid it). The sale is found by the sale number or by Tri-Pay's purchase reference; a
   * multi-plot purchase links to its first sale. Safe to repeat.
   */
  async ingestTriPayCommission(p: { id: string; realtor_ref: string; amount_kobo: number; sale_ref?: string | null; status?: string | null; kind?: string | null; rate_pct?: number | null; base_kobo?: number | null; source_realtor_ref?: string | null }) {
    const sale = p.sale_ref ? await this.db.one(`SELECT id FROM sales WHERE sale_no = $1 OR tripay_ref = $1 ORDER BY (sale_no = $1) DESC, sale_no LIMIT 1`, [p.sale_ref]) : null;
    const kind = /up|refer/i.test(p.kind ?? '') ? 'upline' : /direct|sale|own/i.test(p.kind ?? '') ? 'direct' : null;
    const note = await this.commissionCheck(kind, p.realtor_ref, p.amount_kobo, p.rate_pct ?? null, p.base_kobo ?? null, sale?.id ?? null, p.source_realtor_ref ?? null, p.id, p.sale_ref ?? null);
    await this.db.query(
      `INSERT INTO commission_payouts (company_id, external_ref, sale_id, realtor_ref, amount_kobo, kind, rate_pct, base_kobo, source_realtor_ref, check_note, sale_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (company_id, external_ref) DO UPDATE SET sale_id = coalesce(commission_payouts.sale_id, EXCLUDED.sale_id), kind = coalesce(EXCLUDED.kind, commission_payouts.kind), rate_pct = coalesce(EXCLUDED.rate_pct, commission_payouts.rate_pct),
         base_kobo = coalesce(EXCLUDED.base_kobo, commission_payouts.base_kobo), source_realtor_ref = coalesce(EXCLUDED.source_realtor_ref, commission_payouts.source_realtor_ref), check_note = EXCLUDED.check_note, sale_ref = coalesce(commission_payouts.sale_ref, EXCLUDED.sale_ref),
         amount_kobo = CASE WHEN commission_payouts.status = 'calculated' THEN EXCLUDED.amount_kobo ELSE commission_payouts.amount_kobo END`,
      [this.db.companyId, p.id, sale?.id ?? null, p.realtor_ref, p.amount_kobo, kind, p.rate_pct ?? null, p.base_kobo ?? null, p.source_realtor_ref ?? null, note, p.sale_ref ?? null]);
    if (kind === 'direct' && (sale?.id || p.sale_ref)) {      // an upline award that arrived before the realtor's own commission is checked again now that the level of the sale is known
      const ups = await this.db.rows(`SELECT external_ref, realtor_ref, amount_kobo, rate_pct, base_kobo, source_realtor_ref, sale_ref FROM commission_payouts WHERE kind = 'upline' AND ((sale_id IS NOT NULL AND sale_id = $1) OR (sale_ref IS NOT NULL AND sale_ref = $2))`, [sale?.id ?? null, p.sale_ref ?? null]);
      for (const u of ups) await this.db.query(`UPDATE commission_payouts SET check_note = $2 WHERE external_ref = $1`, [u.external_ref, await this.commissionCheck('upline', u.realtor_ref, Number(u.amount_kobo), u.rate_pct != null ? Number(u.rate_pct) : null, u.base_kobo != null ? Number(u.base_kobo) : null, sale?.id ?? null, u.source_realtor_ref, u.external_ref, u.sale_ref)]);
    }
    const st = String(p.status ?? '').toLowerCase();
    if (st === 'approved' || st === 'paid') await this.approveCommission({ commission_id: p.id, approved_by: 'tri-pay' });
    if (st === 'paid') {
      const c = await this.db.one(`SELECT id, status FROM commission_payouts WHERE external_ref = $1`, [p.id]);
      if (c && c.status === 'approved') await this.payCommission(c.id, { fromTriPay: true });
    }
    return { id: p.id, status: st };
  }

  /**
   * The policy: the realtor who made the sale earns their level's rate (Level 1, 2, 3) of the sale, and the upline who referred that realtor earns the referral rate
   * IN ADDITION, from the same sale: the two are separate amounts and never share one rate. Once the realtor is at Level 3 (the top rate) the upline earns nothing from them.
   * Returns a plain sentence when Tri-Pay's commission differs from that, else null.
   */
  async commissionCheck(kind: string | null, realtorRef: string, amountKobo: number, ratePct: number | null, baseKobo: number | null, saleId: string | null = null, sourceRef: string | null = null, ownId: string | null = null, saleRef: string | null = null): Promise<string | null> {
    const co: any = await this.db.one(`SELECT settings->'commission_rates' AS r FROM companies WHERE id = $1`, [this.db.companyId]);
    const rates = { level_1: Number(co?.r?.level_1 ?? 10), level_2: Number(co?.r?.level_2 ?? 12), level_3: Number(co?.r?.level_3 ?? 15), referral: Number(co?.r?.referral ?? 3) };
    if (kind === 'upline') {
      // an upline earns nothing from a realtor who has reached the top rate (Level 3): decided by the rate their own commission on that sale was paid at, else by their level now
      const direct: any = (saleId || saleRef) ? await this.db.one(`SELECT rate_pct, realtor_ref FROM commission_payouts WHERE kind = 'direct' AND external_ref <> $1 AND ((sale_id IS NOT NULL AND sale_id = $2) OR (sale_ref IS NOT NULL AND sale_ref = $3)) ORDER BY created_at LIMIT 1`, [ownId ?? '', saleId, saleRef]) : null;
      let atTop = false;
      if (direct?.rate_pct != null) atTop = Number(direct.rate_pct) >= rates.level_3 - 0.01;
      else { const src: any = (sourceRef ?? direct?.realtor_ref) ? await this.db.one(`SELECT tripay_level FROM realtors WHERE tripay_realtor_ref = $1`, [sourceRef ?? direct?.realtor_ref]) : null; atTop = Number(src?.tripay_level ?? 0) === 3; }
      if (atTop) return `This upline commission should not exist: the realtor who made the sale is at ${rates.level_3}% (Level 3), and an upline earns nothing from a Level 3 realtor.`;
    }
    const rate = ratePct ?? (baseKobo && baseKobo > 0 ? Math.round((amountKobo / baseKobo) * 10000) / 100 : null);
    if (rate === null || !kind) return null;
    let expected: number; let label: string;
    if (kind === 'upline') { expected = rates.referral; label = 'upline referral'; }
    else {
      const r: any = await this.db.one(`SELECT stage, tripay_level FROM realtors WHERE tripay_realtor_ref = $1`, [realtorRef]);
      if (r?.tripay_level == null && r?.stage !== 'maverick') {
        // Tri-OP does not know this realtor's level yet: any of the three level rates is acceptable, anything else is not
        const ok = [rates.level_1, rates.level_2, rates.level_3].some((x) => Math.abs(rate - x) <= 0.01);
        return ok ? null : `Tri-Pay used ${rate}%, which is not one of the level rates (${rates.level_1}%, ${rates.level_2}% or ${rates.level_3}%).`;
      }
      const lvl = Number(r?.tripay_level ?? 2);
      expected = lvl === 3 ? rates.level_3 : lvl === 2 ? rates.level_2 : rates.level_1; label = `Level ${lvl}`;
    }
    return Math.abs(rate - expected) > 0.01 ? `Tri-Pay used ${rate}% but the policy for ${label} is ${expected}%.` : null;
  }

  /** Approved by the Operations Director on the embedded Tri-Pay screen; Tri-OP posts the payable. */
  async approveCommission(p: { commission_id: string; approved_by?: string }) {
    const c = await this.db.one(`SELECT * FROM commission_payouts WHERE external_ref = $1 FOR UPDATE`, [p.commission_id]);
    if (!c) throw new NotFoundException('Unknown commission');
    if (c.status !== 'calculated') return c;
    await this.db.query(`UPDATE commission_payouts SET status = 'approved', approved_by_ref = $2, approved_at = now() WHERE id = $1`, [c.id, p.approved_by ?? null]);
    // commission already accrued when the sale was recognised is not expensed twice
    const toExpense = await this.receivables.commissionStillToExpense(c.sale_id, Number(c.amount_kobo));
    if (toExpense > 0) await this.ledger.postEvent('commission.approved', { amountKobo: toExpense, sourceType: 'commission', sourceId: c.id, memo: `Commission ${c.external_ref} for realtor ${c.realtor_ref}` });
    await this.audit.record({ action: 'commission.approved', entity: 'commission', entityId: c.id, meta: { approved_by: p.approved_by, amount_kobo: c.amount_kobo } });
    return { ...c, status: 'approved' };
  }

  async payCommission(id: string, opts: { fromTriPay?: boolean } = {}) {
    const c = await this.db.one(`SELECT * FROM commission_payouts WHERE id = $1 FOR UPDATE`, [id]);
    if (!c) throw new NotFoundException('Commission not found');
    if (c.status !== 'approved') throw new ConflictException(`Only approved commissions can be paid (this one is ${c.status})`);
    await this.ledger.post({ memo: `Commission payout ${c.external_ref} to realtor ${c.realtor_ref}`, sourceType: 'commission_paid', sourceId: c.id,
      lines: [{ account_code: '2040', debit_kobo: c.amount_kobo }, { account_code: '1010', credit_kobo: c.amount_kobo }] });
    await this.db.query(`UPDATE commission_payouts SET status = 'paid' WHERE id = $1`, [id]);
    if (!opts.fromTriPay) await this.outbox.enqueue('commission.paid', { commission_id: c.external_ref, realtor_ref: c.realtor_ref, amount_kobo: c.amount_kobo, paid_on: today() }, `commission.paid:${c.id}`);
    await this.audit.record({ action: 'commission.paid', entity: 'commission', entityId: id, meta: { amount_kobo: c.amount_kobo } });
    return { id, status: 'paid' };
  }

  // ───────── Offline payments (FIN-03) ─────────

  async recordOffline(input: { sale_id: string; amount_kobo: number; channel: 'cash' | 'bank_lodgement'; paid_on?: string; note?: string; proof_file?: string; bank_code?: string; bank_reference?: string }, actor: Pick<AuthUser, 'id'>) {
    const sale = await this.db.one(`SELECT * FROM sales WHERE id = $1`, [input.sale_id]);
    if (!sale) throw new NotFoundException('Sale not found');
    if (input.amount_kobo > sale.price_kobo - sale.paid_kobo) throw new UnprocessableEntityException('Amount exceeds the outstanding balance');
    if (input.proof_file) await this.files.assertUsable(input.proof_file, actor);          // before a number is used
    if (input.bank_code) {
      const bank = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [input.bank_code]);
      if (!bank || !['bank', 'cash'].includes(bank.sub_type)) throw new UnprocessableEntityException(`${input.bank_code} is not a bank or cash account in the chart`);
    }
    const ref = await this.numbering.next('offline_payment', 'OFF');
    const pay = await this.db.one(
      `INSERT INTO client_payments (company_id, sale_id, external_ref, amount_kobo, channel, paid_on, bank_code, bank_reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, sale.id, ref, input.amount_kobo, input.channel, input.paid_on ?? today(), input.bank_code ?? null, input.bank_reference ?? null, actor.id]);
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

  /** The collections sweep (follow-up tasks, escalation, default review): see CollectionsService. */
  async runCollections(): Promise<{ created: number; escalated: number; default_reviews: number; broken_promises: number }> {
    return this.collections.sweep();
  }

  // ───────── Requisitions & manual journals ─────────

  async createRequisition(input: { title: string; justification?: string; items: any[]; amount_kobo: number; expense_account_code?: string; category?: string; quote_file?: string; kind?: string; estate_id?: string | null }, user: { id: string; departmentId: string | null }) {
    const kind = input.kind ?? 'supplier_payment';
    if (kind === 'cash_advance') await this.assertNoOpenAdvance(user.id);
    if (input.estate_id && !(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [input.estate_id]))) throw new UnprocessableEntityException('That estate does not exist');
    if (input.quote_file) await this.files.assertUsable(input.quote_file, user);          // before a number is used
    const reqNo = await this.numbering.next('requisition', 'REQ', { pad: 4 });
    const category = (input.category ?? /^Category: (.+)$/m.exec(input.justification ?? '')?.[1] ?? '').trim() || null;
    const budgetCheck = await this.budgets.checkRequisition(user.departmentId, category, input.amount_kobo);          // before this one is counted: a warning, never a block
    const row = await this.db.one(
      `INSERT INTO expense_requisitions (company_id, req_no, department_id, requested_by, title, justification, items, amount_kobo, expense_account_code, category, kind, estate_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, reqNo, user.departmentId, user.id, input.title, input.justification ?? null, JSON.stringify(input.items), input.amount_kobo, input.expense_account_code ?? '6200', category, kind, input.estate_id ?? null]);
    if (input.quote_file) await this.attachQuote(row.id, input.quote_file, user);
    const approval = await this.approvals.submit({ docType: 'expense_requisition', docId: row.id, title: `${reqNo}: ${input.title}`, amountKobo: input.amount_kobo }, user);
    return { ...(await this.requisitionRow(row.id)), approval_request_id: approval.id, budget_check: budgetCheck };
  }

  /** The requester (or Finance) edits a requisition until it is approved. The approval starts again on the new details, so the right people see the right amount. */
  async updateRequisition(id: string, input: { title?: string; justification?: string; items?: any[]; amount_kobo?: number; expense_account_code?: string; category?: string; kind?: string; estate_id?: string | null }, user: AuthUser) {
    const r = await this.db.one<any>(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (r.requested_by !== user.id && !this.policy.can(user, 'requisitions', 'pay')) throw new ForbiddenException('Only the person who raised the requisition, or Finance, can edit it');
    if (!['pending', 'returned'].includes(r.status)) throw new ConflictException(`A requisition can be edited until it is approved (this one is ${r.status})`);
    const kind = input.kind ?? r.kind;
    if (kind === 'cash_advance' && r.kind !== 'cash_advance') await this.assertNoOpenAdvance(r.requested_by);
    if (input.estate_id && !(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [input.estate_id]))) throw new UnprocessableEntityException('That estate does not exist');
    const amount = input.amount_kobo ?? Number(r.amount_kobo);
    const category = input.category !== undefined ? input.category.trim() || null : r.category;
    const row = await this.db.one<any>(
      `UPDATE expense_requisitions SET title = $2, justification = $3, items = $4, amount_kobo = $5, expense_account_code = $6, category = $7, kind = $8, estate_id = $9, status = 'pending' WHERE id = $1 RETURNING *`,
      [id, input.title ?? r.title, input.justification !== undefined ? input.justification : r.justification, JSON.stringify(input.items ?? r.items), amount, input.expense_account_code ?? r.expense_account_code, category, kind, input.estate_id !== undefined ? input.estate_id : r.estate_id]);
    const approval = await this.approvals.restart({ docType: 'expense_requisition', docId: id, title: `${row.req_no}: ${row.title}`, amountKobo: amount }, { id: r.requested_by });
    await this.audit.record({ action: 'requisition.edited', entity: 'requisition', entityId: id, before: { amount_kobo: Number(r.amount_kobo), title: r.title, kind: r.kind }, after: { amount_kobo: amount, title: row.title, kind }, meta: { by: user.id } });
    return { ...(await this.requisitionRow(id)), approval_request_id: approval.id };
  }

  private async attachQuote(requisitionId: string, ref: string, user: Pick<AuthUser, 'id'>) {
    const f = await this.files.attach(ref, 'requisition', requisitionId, user);
    const entry = { file_id: f.id, name: f.name, content_type: f.content_type, size_bytes: f.size_bytes, attached_by: user.id, attached_at: new Date().toISOString() };
    await this.db.query(`UPDATE expense_requisitions SET attachments = attachments || $2::jsonb WHERE id = $1`, [requisitionId, JSON.stringify([entry])]);
    await this.audit.record({ action: 'requisition.quote_attached', entity: 'requisition', entityId: requisitionId, meta: { file: f.name, size_bytes: f.size_bytes } });
    return entry;
  }

  /** The requester (or Finance) adds a quote to a requisition that is still open for decision or has been returned. */
  async addRequisitionQuote(id: string, ref: string, user: AuthUser) {
    const r = await this.db.one(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (r.requested_by !== user.id && !this.policy.can(user, 'requisitions', 'pay')) throw new ForbiddenException('Only the person who raised the requisition, or Finance, can attach a quote');
    if (!['pending', 'returned'].includes(r.status)) throw new ConflictException(`A quote cannot be added to a ${r.status} requisition`);
    if ((r.attachments ?? []).length >= 5) throw new ConflictException('A requisition can carry up to 5 files');
    await this.attachQuote(id, ref, user);
    return this.requisitionRow(id);
  }

  decorate(r: any) {
    return { ...r, attachments: (r.attachments ?? []).map((a: any) => ({ ...a, download_url: this.files.link(`file:${a.file_id}`) })) };
  }

  async requisitionRow(id: string) {
    const r = await this.db.one(
      `SELECT r.*, u.full_name AS requester_name, coalesce(d.name, ud.name) AS department_name, coalesce(r.department_id, u.department_id) AS effective_department_id,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'expense_requisition' AND a.doc_id = r.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM expense_requisitions r JOIN users u ON u.id = r.requested_by
         LEFT JOIN departments d ON d.id = r.department_id LEFT JOIN departments ud ON ud.id = u.department_id WHERE r.id = $1`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    return this.decorate(r);
  }

  /** One requisition with how it sits against its department's budget line. */
  async requisitionDetail(id: string, user: AuthUser) {
    const scope = this.policy.scope(user, 'requisitions', 'view');
    if (!scope) throw new ForbiddenException('Missing permission requisitions.view');
    const sc = this.policy.scopeSql(user, scope, 'r.requested_by', 2);
    const ok = await this.db.one(`SELECT 1 AS x FROM expense_requisitions r WHERE r.id = $1 AND ${sc.sql}`, [id, ...sc.params]);
    if (!ok) throw new NotFoundException('Requisition not found');
    const r = await this.requisitionRow(id);
    const category = r.category ?? (r.expense_account_code === '6100' ? 'Marketing' : r.expense_account_code === '6010' ? 'Salaries' : 'Other');
    const check = await this.budgets.checkRequisition(r.effective_department_id, category, 0, new Date(r.created_at).toISOString().slice(0, 10));
    return { ...r, budget_check: check };
  }

  /** The approval limits by amount, from the chains configured in Admin (who must approve at each band). */
  async requisitionLimits(amountKobo?: number) {
    const chains = await this.db.rows(`SELECT min_amount_kobo, max_amount_kobo, steps FROM approval_chains WHERE doc_type = 'expense_requisition' AND active ORDER BY min_amount_kobo`);
    const roles = new Map((await this.db.rows(`SELECT key, name FROM roles`)).map((r: any) => [r.key, r.name]));
    const bands = chains.map((c: any) => ({
      min_kobo: c.min_amount_kobo, max_kobo: c.max_amount_kobo,
      steps: c.steps.map((s: any) => ({ name: s.name, role: s.role ?? null, role_name: s.role ? (roles.get(s.role) ?? s.role) : null, line_manager: !!s.line_manager })),
    }));
    const match = amountKobo === undefined ? null : bands.find((b: any) => b.min_kobo <= amountKobo && (b.max_kobo === null || amountKobo < b.max_kobo)) ?? null;
    return { bands, for_amount: match };
  }

  private async canOpenRequisitionFile(user: AuthUser, id: string): Promise<boolean> {
    const r = await this.db.one(`SELECT requested_by FROM expense_requisitions WHERE id = $1`, [id]);
    if (!r) return false;
    if (r.requested_by === user.id || this.policy.can(user, 'finance', 'view') || this.policy.can(user, 'requisitions', 'pay') || this.policy.can(user, 'accounting', 'view')) return true;
    const reqs = await this.db.rows(`SELECT steps FROM approval_requests WHERE doc_type = 'expense_requisition' AND doc_id = $1`, [id]);
    const mgr = (await this.db.one(`SELECT line_manager_id FROM users WHERE id = $1`, [r.requested_by]))?.line_manager_id;
    return reqs.some((q: any) => q.steps.some((s: any) => (s.role && user.roles.includes(s.role)) || (s.line_manager && mgr === user.id)));
  }

  /** Someone with an advance still open after the allowed days cannot raise another until it is retired (specification 8.1). */
  private async assertNoOpenAdvance(userId: string) {
    const s = (await this.db.one<{ settings: any }>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {};
    const days = Number(s.advance_retire_days ?? 14);
    const old = await this.db.one<any>(`SELECT req_no FROM expense_requisitions WHERE requested_by = $1 AND kind = 'cash_advance' AND status = 'paid' AND paid_at < now() - ($2::int * interval '1 day') ORDER BY paid_at LIMIT 1`, [userId, days]);
    if (old) throw new ConflictException(`Advance ${old.req_no} was paid more than ${days} days ago and has not been retired. Retire it before asking for another.`);
  }

  async payRequisition(id: string, paidFromCode?: string) {
    const r = await this.db.one(`SELECT * FROM expense_requisitions WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Requisition not found');
    if (!['approved', 'in_progress'].includes(r.status)) throw new ConflictException(`Only approved requisitions can be paid (this one is ${r.status})`);
    let from = paidFromCode ?? null;
    if (from) {
      const a = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [from]);
      if (!a || a.sub_type !== 'bank') throw new UnprocessableEntityException(`${from} is not a bank account in the chart`);
    }
    if (r.kind === 'cash_advance') {
      // The advance is an asset: the staff member owes the company receipts or cash back (specification 8.1)
      await this.ledger.post({ memo: `Advance ${r.req_no}: ${r.title}`, sourceType: 'requisition', sourceId: r.id,
        lines: [{ account_code: '1110', debit_kobo: Number(r.amount_kobo), memo: r.req_no, estate_id: r.estate_id }, { account_code: from ?? '1010', credit_kobo: Number(r.amount_kobo), memo: r.req_no }] });
    } else {
      // Each item is charged to its own expense account (specification 8.1: the account on each item, which Finance can change); an older requisition with no accounts on its items is charged whole to the requisition's account.
      const items: any[] = Array.isArray(r.items) ? r.items : [];
      const byAccount = new Map<string, number>();
      for (const it of items) { const k = Math.round(Number(it.quantity) * Number(it.unit_cost_kobo)); if (k > 0) byAccount.set(it.account_code ?? r.expense_account_code, (byAccount.get(it.account_code ?? r.expense_account_code) ?? 0) + k); }
      const itemTotal = [...byAccount.values()].reduce((a, b) => a + b, 0);
      if (byAccount.size > 1 && itemTotal === Number(r.amount_kobo)) {
        await this.ledger.post({ memo: `${r.req_no}: ${r.title}`, sourceType: 'requisition', sourceId: r.id,
          lines: [...[...byAccount.entries()].map(([code, kobo]) => ({ account_code: code, debit_kobo: kobo, memo: r.req_no, estate_id: r.estate_id })), { account_code: from ?? '1010', credit_kobo: Number(r.amount_kobo), memo: r.req_no }] });
      } else {
        const code = byAccount.size === 1 && itemTotal === Number(r.amount_kobo) ? [...byAccount.keys()][0] : r.expense_account_code;
        await this.ledger.postEvent('expense.paid', { amountKobo: r.amount_kobo, sourceType: 'requisition', sourceId: r.id, memo: `${r.req_no}: ${r.title}`, debitAccount: code, creditAccount: from ?? undefined });
      }
    }
    await this.db.query(`UPDATE expense_requisitions SET status = 'paid', paid_at = now(), paid_from_code = $2 WHERE id = $1`, [id, from ?? '1010']);
    const who = await this.db.one(`SELECT coalesce($2::uuid, department_id) AS department_id FROM users WHERE id = $1`, [r.requested_by, r.department_id]);
    await this.budgets.afterSpend(who?.department_id ?? null, r.category ?? (r.expense_account_code === '6100' ? 'Marketing' : r.expense_account_code === '6010' ? 'Salaries' : 'Other'), r.amount_kobo);
    await this.audit.record({ action: 'requisition.paid', entity: 'requisition', entityId: id, meta: { amount_kobo: r.amount_kobo } });
    await this.notifications.notify([r.requested_by], { type: 'requisition.paid', title: `Requisition ${r.req_no} has been paid`, link: { requisition_id: id } });
    return { id, status: 'paid' };
  }

  /** The journal's lines checked against the rules: balanced when it is sent, accounts that exist, and no posting to a control account without the override. */
  private async checkJournalLines(lines: any[], user: AuthUser, balanced: boolean) {
    if (!lines?.length) throw new BadRequestException('Add the journal lines');
    const debit = lines.reduce((s, l) => s + (l.debit_kobo ?? 0), 0), credit = lines.reduce((s, l) => s + (l.credit_kobo ?? 0), 0);
    if (balanced && (debit !== credit || debit <= 0)) throw new BadRequestException(`Journal does not balance: ${debit} debit vs ${credit} credit`);
    for (const l of lines) if ((l.debit_kobo ?? 0) > 0 && (l.credit_kobo ?? 0) > 0) throw new BadRequestException('A line has a debit or a credit, not both');
    const codes = [...new Set(lines.map((l) => l.account_code))];
    const accts = await this.db.rows<any>(`SELECT code, name, is_control FROM accounts WHERE code = ANY($1::text[]) AND active`, [codes]);
    const missing = codes.filter((c) => !accts.some((a: any) => a.code === c));
    if (missing.length) throw new UnprocessableEntityException(`Account ${missing.join(', ')} does not exist in this company's chart of accounts`);
    const control = accts.filter((a: any) => a.is_control);
    if (control.length && !this.policy.can(user, 'accounting', 'reopen')) throw new UnprocessableEntityException(`${control.map((a: any) => a.code + ' ' + a.name).join(', ')} ${control.length === 1 ? 'is a control account' : 'are control accounts'}. It can only be posted from its own screen (receivables, payables, inventory or fixed assets), not by a manual journal. An executive can override this.`);
    return debit;
  }

  async createManualJournal(input: { entry_date: string; memo: string; reference?: string | null; kind?: 'normal' | 'recurring' | 'reversing'; repeat_until?: string | null; lines: any[]; draft?: boolean }, actor: AuthUser) {
    const debit = await this.checkJournalLines(input.lines, actor, !input.draft);
    const row = await this.db.one(`INSERT INTO manual_journals (company_id, entry_date, memo, lines, created_by, status, reference, kind, repeat_until) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, input.entry_date, input.memo, JSON.stringify(input.lines), actor.id, input.draft ? 'draft' : 'pending', input.reference?.trim() || null, input.kind ?? 'normal', input.repeat_until ?? null]);
    if (input.draft) return row;
    const req = await this.approvals.submit({ docType: 'manual_journal', docId: row.id, title: `Manual journal: ${input.memo}`, amountKobo: debit }, actor);
    return { ...row, approval_request_id: req.id };
  }

  private async journalFor(id: string, actor: AuthUser) {
    const j = await this.db.one<any>(`SELECT * FROM manual_journals WHERE id = $1 FOR UPDATE`, [id]);
    if (!j) throw new NotFoundException('Journal not found');
    if (j.created_by !== actor.id && !this.policy.can(actor, 'accounting', 'post')) throw new ForbiddenException('Only the person who wrote this journal, or Finance, can change it');
    return j;
  }

  /** A draft (or a returned journal) is edited, and can then be submitted. */
  async updateManualJournal(id: string, input: { entry_date?: string; memo?: string; reference?: string | null; kind?: 'normal' | 'recurring' | 'reversing'; repeat_until?: string | null; lines?: any[] }, actor: AuthUser) {
    const j = await this.journalFor(id, actor);
    if (!['draft', 'returned'].includes(j.status)) throw new ConflictException(`A ${j.status} journal cannot be edited`);
    const lines = input.lines ?? j.lines; await this.checkJournalLines(lines, actor, false);
    return this.db.one(`UPDATE manual_journals SET entry_date = $2, memo = $3, reference = $4, kind = $5, repeat_until = $6, lines = $7 WHERE id = $1 RETURNING *`,
      [id, input.entry_date ?? j.entry_date, input.memo ?? j.memo, input.reference !== undefined ? input.reference?.trim() || null : j.reference, input.kind ?? j.kind, input.repeat_until !== undefined ? input.repeat_until : j.repeat_until, JSON.stringify(lines)]);
  }

  async submitManualJournal(id: string, actor: AuthUser) {
    const j = await this.journalFor(id, actor);
    if (!['draft', 'returned'].includes(j.status)) throw new ConflictException(`A ${j.status} journal cannot be submitted`);
    const debit = await this.checkJournalLines(j.lines, actor, true);
    await this.db.query(`UPDATE manual_journals SET status = 'pending' WHERE id = $1`, [id]);
    const req = await this.approvals.submit({ docType: 'manual_journal', docId: id, title: `Manual journal: ${j.memo}`, amountKobo: debit }, actor);
    return { id, status: 'pending', approval_request_id: req.id };
  }

  /** Only a draft can be deleted: anything that was submitted stays on the record. */
  async deleteManualJournal(id: string, actor: AuthUser) {
    const j = await this.journalFor(id, actor);
    if (j.status !== 'draft') throw new ConflictException('Only a draft can be deleted. A journal that was submitted stays on the record.');
    await this.db.query(`DELETE FROM manual_journals WHERE id = $1`, [id]);
    await this.audit.record({ action: 'manual_journal.draft_deleted', entity: 'manual_journal', entityId: id, before: { memo: j.memo } });
    return { id, deleted: true };
  }

  /** Reversing journals: on the first day of the next month the opposite entry posts by itself. */
  async runReversals(): Promise<number> {
    const due = await this.db.rows<any>(`SELECT m.id, j.id AS journal_id, m.reverse_on FROM manual_journals m JOIN journals j ON j.source_type = 'manual_journal' AND j.source_id = m.id::text WHERE m.kind = 'reversing' AND m.status = 'posted' AND m.reversed_journal_id IS NULL AND m.reverse_on <= $1::date`, [today()]);
    let n = 0;
    for (const d of due) {
      const r = await this.db.attempt(async () => { const rev = await this.ledger.reverse(d.journal_id, 'Reversing journal', String(d.reverse_on).slice(0, 10)); await this.db.query(`UPDATE manual_journals SET reversed_journal_id = $2 WHERE id = $1`, [d.id, rev.id]); });
      if (r.ok) n++;
    }
    return n;
  }
}
