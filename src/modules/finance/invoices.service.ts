import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { companyConfig, daysBetween, addDaysIso, ensureChain, vatRatePct, taxCodeRate, assertTaxPeriodOpen } from './finance.support';
import { renderInvoicePdf, renderReceiptPdf } from './invoice-pdf';
import { LedgerService } from './ledger.service';

export interface InvoiceLineInput { description: string; quantity?: number; unit_price_kobo: number; tax_code?: string }
export interface InvoiceInput {
  customer_name: string; customer_ref?: string | null; income_type: 'facility_management' | 'consultancy' | 'rent' | 'other'; description?: string | null;
  terms_days?: number; due_date?: string; add_vat?: boolean; lines: InvoiceLineInput[];
}

/**
 * Invoices for other income (facility management, consultancy, rent). Property payments and receipts stay in Tri-Pay.
 * Issuing posts the receivable and the income to the ledger; a payment is recorded by one finance officer and confirmed
 * by a second one (the approvals engine), and only then does it post and reduce the balance.
 */
@Injectable()
export class InvoicesService implements OnModuleInit {
  constructor(
    private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService,
    private notifications: NotificationsService, private numbering: NumberingService, private files: FilesService, private policy: PolicyService,
  ) {}

  onModuleInit() {
    this.files.registerOwner('invoice_payment', async (user) => this.policy.can(user, 'invoices', 'view'));
    this.approvals.register('invoice_payment', {
      onApproved: async (req) => { await this.confirmPayment(req.doc_id); },
      onRejected: async (req, c) => { await this.refusePayment(req.doc_id, c ?? 'Rejected'); },
      onReturned: async (req, c) => { await this.refusePayment(req.doc_id, `Returned: ${c ?? ''}`); },
    });
  }

  // ───────── Reading ─────────

  async list(f: { status?: string; income_type?: string; q?: string; overdue?: boolean; from?: string; to?: string } = {}) {
    const p: any[] = [today()]; const w = ['TRUE'];
    if (f.status === 'open') w.push(`i.status IN ('issued', 'part_paid')`);
    else if (f.status) { p.push(f.status); w.push(`i.status = $${p.length}`); }
    if (f.income_type) { p.push(f.income_type); w.push(`i.income_type = $${p.length}`); }
    if (f.q) { p.push(`%${f.q.toLowerCase()}%`); w.push(`(lower(i.customer_name) LIKE $${p.length} OR lower(coalesce(i.invoice_no, '')) LIKE $${p.length} OR lower(coalesce(i.customer_ref, '')) LIKE $${p.length})`); }
    if (f.overdue) w.push(`i.status IN ('issued', 'part_paid') AND i.due_date < $1::date`);
    if (f.from) { p.push(f.from); w.push(`i.issue_date >= $${p.length}`); }
    if (f.to) { p.push(f.to); w.push(`i.issue_date <= $${p.length}`); }
    const rows = await this.db.rows(
      `SELECT i.*, u.full_name AS created_by_name,
              (i.status IN ('issued', 'part_paid') AND i.due_date < $1::date) AS overdue,
              CASE WHEN i.status IN ('issued', 'part_paid') AND i.due_date < $1::date THEN ($1::date - i.due_date) ELSE 0 END AS days_overdue,
              (SELECT count(*)::int FROM invoice_payments ip WHERE ip.invoice_id = i.id AND ip.status = 'pending') AS pending_payments
         FROM invoices i LEFT JOIN users u ON u.id = i.created_by
        WHERE ${w.join(' AND ')} ORDER BY coalesce(i.issue_date, i.created_at::date) DESC, i.created_at DESC LIMIT 500`, p);
    return { data: rows.map((r: any) => ({ ...r, balance_kobo: r.total_kobo - r.paid_kobo })) };
  }

  private async load(id: string, lock = false) {
    const inv = await this.db.one(`SELECT * FROM invoices WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
    if (!inv) throw new NotFoundException('Invoice not found');
    return inv;
  }

  async get(id: string) {
    const inv = await this.load(id);
    const lines = await this.db.rows(`SELECT seq, description, quantity, unit_price_kobo, amount_kobo, tax_code FROM invoice_lines WHERE invoice_id = $1 ORDER BY seq`, [id]);
    const payments = await this.db.rows(
      `SELECT ip.*, u.full_name AS recorded_by_name, ar.id AS approval_id, ar.status AS approval_status
         FROM invoice_payments ip LEFT JOIN users u ON u.id = ip.recorded_by
         LEFT JOIN LATERAL (SELECT a.id, a.status FROM approval_requests a WHERE a.doc_type = 'invoice_payment' AND a.doc_id = ip.id::text ORDER BY a.created_at DESC LIMIT 1) ar ON TRUE
        WHERE ip.invoice_id = $1 ORDER BY ip.created_at`, [id]);
    const journal = await this.db.one(`SELECT id, journal_no FROM journals WHERE source_type = 'invoice' AND source_id = $1`, [id]);
    const t = today();
    const open = ['issued', 'part_paid'].includes(inv.status);
    return {
      ...inv, balance_kobo: inv.total_kobo - inv.paid_kobo, overdue: open && inv.due_date < t, days_overdue: open && inv.due_date < t ? daysBetween(inv.due_date, t) : 0,
      lines, payments: payments.map((x: any) => ({ ...x, proof_url: x.proof_file ? this.files.link(x.proof_file) : null })), journal_no: journal?.journal_no ?? null,
    };
  }

  /** What is owed, in the usual buckets by days past due. Invoices not yet due are "current". */
  async aging(asOf = today()) {
    const rows = await this.db.rows(
      `SELECT id, invoice_no, customer_name, income_type, issue_date, due_date, total_kobo, paid_kobo, (total_kobo - paid_kobo) AS outstanding_kobo, ($1::date - due_date) AS days_overdue
         FROM invoices WHERE status IN ('issued', 'part_paid') ORDER BY due_date`, [asOf]);
    const bucket = (d: number) => (d <= 0 ? 'current' : d <= 30 ? '0_30' : d <= 60 ? '31_60' : d <= 90 ? '61_90' : '90_plus');
    const buckets: Record<string, { count: number; total_kobo: number }> = {};
    for (const k of ['current', '0_30', '31_60', '61_90', '90_plus']) buckets[k] = { count: 0, total_kobo: 0 };
    const items = rows.map((r: any) => ({ ...r, bucket: bucket(r.days_overdue) }));
    for (const r of items) { buckets[r.bucket].count++; buckets[r.bucket].total_kobo += r.outstanding_kobo; }
    return {
      as_of: asOf, buckets, items,
      outstanding_total_kobo: items.reduce((s: number, r: any) => s + r.outstanding_kobo, 0),
      overdue_total_kobo: items.filter((r: any) => r.days_overdue > 0).reduce((s: number, r: any) => s + r.outstanding_kobo, 0),
    };
  }

  // ───────── Writing ─────────

  private async figures(lines: InvoiceLineInput[], addVat: boolean) {
    if (!lines.length) throw new UnprocessableEntityException('An invoice needs at least one line');
    const cfg = await companyConfig(this.db);
    const rate = addVat ? vatRatePct(cfg.settings) : 0;
    const computed = lines.map((l, idx) => ({ seq: idx + 1, description: l.description.trim(), quantity: l.quantity ?? 1, unit_price_kobo: l.unit_price_kobo, amount_kobo: Math.round((l.quantity ?? 1) * l.unit_price_kobo), tax_code: l.tax_code ?? null }));
    const subtotal = computed.reduce((s, l) => s + l.amount_kobo, 0);
    // a line with a tax code uses that code's rate (Exempt and Zero-rated are 0%); a line with none follows the invoice's VAT setting
    let vat = 0; let shown = rate;
    for (const l of computed) { const r = l.tax_code ? await taxCodeRate(this.db, l.tax_code, today()) : rate; vat += Math.round(l.amount_kobo * r / 100); if (l.tax_code && r > shown) shown = r; }
    return { computed, subtotal, vat, rate: vat > 0 ? shown : 0, total: subtotal + vat };
  }

  private async writeLines(invoiceId: string, computed: { seq: number; description: string; quantity: number; unit_price_kobo: number; amount_kobo: number; tax_code?: string | null }[]) {
    await this.db.query(`DELETE FROM invoice_lines WHERE invoice_id = $1`, [invoiceId]);
    for (const l of computed) {
      await this.db.query(`INSERT INTO invoice_lines (company_id, invoice_id, seq, description, quantity, unit_price_kobo, amount_kobo, tax_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [this.db.companyId, invoiceId, l.seq, l.description, l.quantity, l.unit_price_kobo, l.amount_kobo, l.tax_code ?? null]);
    }
  }

  async create(input: InvoiceInput, user: Pick<AuthUser, 'id'>) {
    const f = await this.figures(input.lines, input.add_vat ?? false);
    const terms = input.terms_days ?? 14;
    const due = input.due_date ?? addDaysIso(today(), terms);
    const inv = await this.db.one(
      `INSERT INTO invoices (company_id, customer_name, customer_ref, income_type, description, due_date, terms_days, subtotal_kobo, vat_rate, vat_kobo, total_kobo, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [this.db.companyId, input.customer_name.trim(), input.customer_ref ?? null, input.income_type, input.description ?? null, due, terms, f.subtotal, f.rate, f.vat, f.total, user.id]);
    await this.writeLines(inv!.id, f.computed);
    await this.audit.record({ action: 'invoice.created', entity: 'invoice', entityId: inv!.id, after: { customer: input.customer_name, total_kobo: f.total, income_type: input.income_type } });
    return this.get(inv!.id);
  }

  async update(id: string, input: Partial<InvoiceInput>) {
    const cur = await this.load(id, true);
    if (cur.status !== 'draft') throw new ConflictException('Only a draft can be changed. Void an issued invoice and raise a new one.');
    const lines = input.lines ?? (await this.db.rows(`SELECT description, quantity, unit_price_kobo, tax_code FROM invoice_lines WHERE invoice_id = $1 ORDER BY seq`, [id])).map((l: any) => ({ description: l.description, quantity: Number(l.quantity), unit_price_kobo: l.unit_price_kobo, tax_code: l.tax_code ?? undefined }));
    const addVat = input.add_vat ?? cur.vat_rate > 0;
    const f = await this.figures(lines, addVat);
    const terms = input.terms_days ?? cur.terms_days;
    const due = input.due_date ?? (input.terms_days !== undefined ? addDaysIso(today(), terms) : cur.due_date);
    await this.db.query(
      `UPDATE invoices SET customer_name = $2, customer_ref = $3, income_type = $4, description = $5, due_date = $6, terms_days = $7, subtotal_kobo = $8, vat_rate = $9, vat_kobo = $10, total_kobo = $11, updated_at = now() WHERE id = $1`,
      [id, input.customer_name?.trim() ?? cur.customer_name, input.customer_ref !== undefined ? input.customer_ref : cur.customer_ref, input.income_type ?? cur.income_type,
        input.description !== undefined ? input.description : cur.description, due, terms, f.subtotal, f.rate, f.vat, f.total]);
    await this.writeLines(id, f.computed);
    await this.audit.record({ action: 'invoice.updated', entity: 'invoice', entityId: id, before: { total_kobo: cur.total_kobo }, after: { total_kobo: f.total } });
    return this.get(id);
  }

  async deleteDraft(id: string) {
    const cur = await this.load(id, true);
    if (cur.status !== 'draft') throw new ConflictException('Only a draft can be deleted. An issued invoice is voided with a reason.');
    await this.db.query(`DELETE FROM invoice_lines WHERE invoice_id = $1`, [id]);
    await this.db.query(`DELETE FROM invoices WHERE id = $1`, [id]);
    await this.audit.record({ action: 'invoice.draft_deleted', entity: 'invoice', entityId: id, before: { customer: cur.customer_name, total_kobo: cur.total_kobo } });
    return { id, deleted: true };
  }

  async issue(id: string, user: Pick<AuthUser, 'id'>, issueDate = today()) {
    const inv = await this.load(id, true);
    if (inv.status !== 'draft') throw new ConflictException(`This invoice is already ${inv.status.replace('_', ' ')}`);
    if (inv.total_kobo <= 0) throw new UnprocessableEntityException('An invoice with no amount cannot be issued');
    if (issueDate > today()) throw new UnprocessableEntityException('An invoice cannot be issued for a future date');
    if (inv.due_date < issueDate) throw new UnprocessableEntityException('The due date is before the issue date. Change the due date first.');
    await assertTaxPeriodOpen(this.db, issueDate, { vat: inv.vat_kobo > 0 });
    const no = await this.numbering.next('invoice', 'INV', { date: issueDate, pad: 5 });
    await this.db.query(`UPDATE invoices SET invoice_no = $2, issue_date = $3, status = 'issued', issued_by = $4, issued_at = now(), updated_at = now() WHERE id = $1`, [id, no, issueDate, user.id]);
    // Receivable then income (and VAT payable), in the same transaction: a closed period refuses it and the number is not used.
    const lines: { account_code: string; debit_kobo?: number; credit_kobo?: number; memo?: string }[] = [
      { account_code: '1100', debit_kobo: inv.total_kobo, memo: `Receivable ${no}` },
      { account_code: '4030', credit_kobo: inv.subtotal_kobo, memo: `Income ${no}` },
    ];
    if (inv.vat_kobo > 0) lines.push({ account_code: '2100', credit_kobo: inv.vat_kobo, memo: `VAT ${no}` });
    await this.ledger.post({ date: issueDate, memo: `Invoice ${no}: ${inv.customer_name}`, sourceType: 'invoice', sourceId: id, lines });
    await this.audit.record({ action: 'invoice.issued', entity: 'invoice', entityId: id, after: { invoice_no: no, total_kobo: inv.total_kobo, due_date: inv.due_date } });
    return this.get(id);
  }

  async void(id: string, reason: string, user: Pick<AuthUser, 'id'>) {
    const inv = await this.load(id, true);
    if (inv.status === 'draft') throw new ConflictException('A draft is deleted, not voided');
    if (inv.status === 'void') throw new ConflictException('This invoice is already void');
    if (inv.paid_kobo > 0) throw new ConflictException('Payments have been received on this invoice, so it cannot be voided. Raise a credit through accounting instead.');
    const pending = await this.db.one(`SELECT count(*)::int AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'pending'`, [id]);
    if (pending!.n > 0) throw new ConflictException('A payment on this invoice is waiting for a second officer. Reject it first.');
    const j = await this.db.one(`SELECT id FROM journals WHERE source_type = 'invoice' AND source_id = $1`, [id]);
    if (j) await this.ledger.reverse(j.id, `Invoice ${inv.invoice_no} voided: ${reason}`);
    await this.db.query(`UPDATE invoices SET status = 'void', void_reason = $2, voided_by = $3, voided_at = now(), updated_at = now() WHERE id = $1`, [id, reason, user.id]);
    await this.audit.record({ action: 'invoice.voided', entity: 'invoice', entityId: id, meta: { invoice_no: inv.invoice_no, reason, total_kobo: inv.total_kobo } });
    return this.get(id);
  }

  /** A payment outside Tri-Pay: it waits for a second finance officer, then posts. */
  async recordPayment(id: string, input: { amount_kobo: number; method?: 'bank_transfer' | 'cash' | 'cheque' | 'pos'; paid_on?: string; reference?: string; note?: string; proof_file?: string }, user: Pick<AuthUser, 'id'>) {
    const inv = await this.load(id, true);
    if (!['issued', 'part_paid'].includes(inv.status)) throw new ConflictException(`A payment cannot be recorded on a ${inv.status.replace('_', ' ')} invoice`);
    const pending = await this.db.one(`SELECT coalesce(sum(amount_kobo), 0)::bigint AS n FROM invoice_payments WHERE invoice_id = $1 AND status = 'pending'`, [id]);
    const room = inv.total_kobo - inv.paid_kobo - pending!.n;
    if (input.amount_kobo > room) throw new UnprocessableEntityException(room <= 0 ? 'This invoice is already covered by payments waiting for approval' : `The amount is more than the balance of ${room} kobo (including payments waiting for approval)`);
    const paidOn = input.paid_on ?? today();
    if (paidOn > today()) throw new UnprocessableEntityException('The payment date cannot be in the future');
    if (inv.issue_date && paidOn < inv.issue_date) throw new UnprocessableEntityException('The payment date is before the invoice was issued');
    if (input.proof_file) await this.files.assertUsable(input.proof_file, user);
    const pay = await this.db.one(
      `INSERT INTO invoice_payments (company_id, invoice_id, amount_kobo, method, paid_on, reference, note, proof_file, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [this.db.companyId, id, input.amount_kobo, input.method ?? 'bank_transfer', paidOn, input.reference ?? null, input.note ?? null, input.proof_file ?? null, user.id]);
    if (input.proof_file) await this.files.attach(input.proof_file, 'invoice_payment', pay!.id, user);
    await ensureChain(this.db, 'invoice_payment', [{ name: 'Second officer', role: 'finance_officer' }]);
    const req = await this.approvals.submit({ docType: 'invoice_payment', docId: pay!.id, title: `Payment on invoice ${inv.invoice_no}: ${inv.customer_name}`, amountKobo: input.amount_kobo, payload: { invoice_id: id } }, user);
    await this.audit.record({ action: 'invoice.payment_recorded', entity: 'invoice', entityId: id, after: { payment_id: pay!.id, amount_kobo: input.amount_kobo, method: pay!.method } });
    return { payment: pay, approval_request_id: req.id };
  }

  /** Called when the second officer approves: confirms the payment, posts bank against receivable, updates the invoice. */
  async confirmPayment(paymentId: string) {
    const pay = await this.db.one(`SELECT * FROM invoice_payments WHERE id = $1 FOR UPDATE`, [paymentId]);
    if (!pay || pay.status !== 'pending') return;
    const inv = await this.load(pay.invoice_id, true);
    if (inv.status === 'void' || inv.status === 'draft') throw new ConflictException('The invoice is no longer open for payment');
    const paid = inv.paid_kobo + pay.amount_kobo;
    if (paid > inv.total_kobo) throw new UnprocessableEntityException('This payment is more than the balance of the invoice now');
    const receipt = await this.numbering.next('invoice_receipt', 'IRC', { date: pay.paid_on });
    await this.db.query(`UPDATE invoice_payments SET status = 'confirmed', confirmed_at = now(), receipt_no = $2 WHERE id = $1`, [paymentId, receipt]);
    await this.ledger.post({
      date: pay.paid_on, memo: `Receipt ${receipt} for invoice ${inv.invoice_no}`, sourceType: 'invoice_payment', sourceId: paymentId,
      lines: [{ account_code: pay.method === 'cash' ? '1050' : '1010', debit_kobo: pay.amount_kobo }, { account_code: '1100', credit_kobo: pay.amount_kobo }],
    });
    await this.db.query(`UPDATE invoices SET paid_kobo = $2, status = $3, updated_at = now() WHERE id = $1`, [inv.id, paid, paid >= inv.total_kobo ? 'paid' : 'part_paid']);
    await this.audit.record({ action: 'invoice.payment_confirmed', entity: 'invoice', entityId: inv.id, after: { payment_id: paymentId, receipt_no: receipt, amount_kobo: pay.amount_kobo, paid_kobo: paid } });
    await this.notifications.notify([pay.recorded_by], { type: 'invoice.payment_confirmed', title: `Payment confirmed for invoice ${inv.invoice_no}`, link: { invoice_id: inv.id } });
  }

  async refusePayment(paymentId: string, reason: string) {
    const pay = await this.db.one(`SELECT * FROM invoice_payments WHERE id = $1 FOR UPDATE`, [paymentId]);
    if (!pay || pay.status !== 'pending') return;
    await this.db.query(`UPDATE invoice_payments SET status = 'rejected', reject_reason = $2 WHERE id = $1`, [paymentId, reason]);
    await this.audit.record({ action: 'invoice.payment_rejected', entity: 'invoice', entityId: pay.invoice_id, meta: { payment_id: paymentId, reason } });
  }

  // ───────── Documents ─────────

  async pdf(id: string) {
    const inv = await this.get(id);
    const cfg = await companyConfig(this.db);
    const buf = await renderInvoicePdf({
      company: cfg.name,
      invoice: { invoice_no: inv.invoice_no, status: inv.status, customer_name: inv.customer_name, customer_ref: inv.customer_ref, income_type: inv.income_type, description: inv.description, issue_date: inv.issue_date, due_date: inv.due_date, subtotal_kobo: inv.subtotal_kobo, vat_rate: Number(inv.vat_rate), vat_kobo: inv.vat_kobo, total_kobo: inv.total_kobo, paid_kobo: inv.paid_kobo, void_reason: inv.void_reason },
      lines: inv.lines.map((l: any) => ({ ...l, quantity: Number(l.quantity) })),
    });
    return { data: buf, name: `${inv.invoice_no ?? 'invoice-draft'}.pdf` };
  }

  async receiptPdf(invoiceId: string, paymentId: string) {
    const inv = await this.get(invoiceId);
    const pay = inv.payments.find((p: any) => p.id === paymentId);
    if (!pay) throw new NotFoundException('Payment not found');
    if (pay.status !== 'confirmed') throw new BadRequestException('A receipt is issued once the second officer has confirmed the payment');
    const cfg = await companyConfig(this.db);
    const confirmedAfter = inv.payments.filter((p: any) => p.status === 'confirmed' && p.confirmed_at <= pay.confirmed_at).reduce((s: number, p: any) => s + p.amount_kobo, 0);
    const buf = await renderReceiptPdf({
      company: cfg.name, receipt_no: pay.receipt_no, invoice_no: inv.invoice_no, customer_name: inv.customer_name, amount_kobo: pay.amount_kobo, method: pay.method,
      paid_on: pay.paid_on, reference: pay.reference, total_kobo: inv.total_kobo, balance_kobo: inv.total_kobo - confirmedAfter,
    });
    return { data: buf, name: `${pay.receipt_no}.pdf` };
  }
}
