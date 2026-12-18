import { assertTaxPeriodOpen, taxCodeRate } from '../finance/finance.support';
import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { NumberingService } from '../../platform/numbering.service';
import { LedgerService } from '../finance/ledger.service';
import { ACC, AccountingSetupService, pctOf, vatInside } from './setup.service';

export const addDaysIso = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export interface VendorInput {
  name: string; category?: string | null; contact_name?: string | null; email?: string | null; phone?: string | null; address?: string | null; tin?: string | null;
  payment_terms_days?: number; wht_applies?: boolean; bank_name?: string | null; bank_account_no?: string | null; bank_account_name?: string | null; performance_notes?: string | null;
}
export interface BillLineInput { description: string; quantity: number; unit_cost_kobo: number; expense_account_code?: string; tax_code?: string }
export interface BillInput {
  vendor_id: string; vendor_invoice_no?: string | null; description: string; bill_date: string; due_date?: string; department_id?: string | null; vat_applies: boolean; lines: BillLineInput[];
}

const BANK_FIELDS = ['bank_name', 'bank_account_no', 'bank_account_name'] as const;

/**
 * Accounts payable (ACC-02): the vendor database, bills with lines, scheduled and made payments, the vendor statement,
 * and the receivables summary for non-property income. Bills post expense and payable when approved; payments post payable against the bank.
 */
@Injectable()
export class PayablesService implements OnModuleInit {
  constructor(
    private db: DbService, private ledger: LedgerService, private audit: AuditService, private approvals: ApprovalsService,
    private notifications: NotificationsService, private numbering: NumberingService, private setup: AccountingSetupService,
  ) {}

  onModuleInit() {
    this.approvals.register('vendor', {
      onApproved: async (req) => { await this.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), updated_at = now() WHERE id = $1 AND status = 'pending'`, [req.doc_id]); },
      onRejected: async (req) => { await this.db.query(`UPDATE vendors SET status = 'rejected', updated_at = now() WHERE id = $1`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE vendors SET status = 'returned', updated_at = now() WHERE id = $1`, [req.doc_id]); },
    });
    this.approvals.register('vendor_bill', {
      onApproved: async (req) => { await this.postBill(req.doc_id); },
      onRejected: async (req) => { await this.db.query(`UPDATE bills SET status = 'rejected' WHERE id = $1 AND status = 'pending'`, [req.doc_id]); },
      onReturned: async (req) => { await this.db.query(`UPDATE bills SET status = 'returned' WHERE id = $1 AND status = 'pending'`, [req.doc_id]); },
    });
  }

  // ───────── Vendors ─────────

  async listVendors(q: { status?: string } = {}) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.status) { p.push(q.status); w.push(`v.status = $${p.length}`); }
    return this.db.rows(
      `SELECT v.*, u.full_name AS created_by_name,
              coalesce((SELECT sum(b.net_kobo - b.paid_kobo) FROM bills b WHERE b.vendor_id = v.id AND b.status = 'approved'), 0)::bigint AS payable_kobo,
              (SELECT count(*)::int FROM bills b WHERE b.vendor_id = v.id) AS bill_count,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'vendor' AND a.doc_id = v.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM vendors v LEFT JOIN users u ON u.id = v.created_by WHERE ${w.join(' AND ')} ORDER BY v.name`, p);
  }

  async getVendor(id: string) {
    const v = await this.db.one(
      `SELECT v.*, u.full_name AS created_by_name,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'vendor' AND a.doc_id = v.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM vendors v LEFT JOIN users u ON u.id = v.created_by WHERE v.id = $1`, [id]);
    if (!v) throw new NotFoundException('Supplier not found');
    const prices = await this.db.rows(`SELECT * FROM vendor_prices WHERE vendor_id = $1 ORDER BY recorded_on DESC, created_at DESC LIMIT 100`, [id]);
    const outstanding = await this.db.one(`SELECT coalesce(sum(net_kobo - paid_kobo),0)::bigint AS n FROM bills WHERE vendor_id = $1 AND status = 'approved'`, [id]);
    return { ...v, prices, payable_kobo: outstanding!.n };
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const dup = await this.db.one(`SELECT id FROM vendors WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)`, [name, exceptId ?? null]);
    if (dup) throw new ConflictException('A supplier with this name already exists');
  }

  /** Suppliers a person has put forward themselves, with where each one stands. */
  async listMyVendors(user: AuthUser) {
    return this.db.rows(`SELECT id, vendor_no, name, category, status, created_at FROM vendors WHERE created_by = $1 ORDER BY created_at DESC LIMIT 100`, [user.id]);
  }

  async createVendor(input: VendorInput, user: AuthUser) {
    await this.setup.ensure();
    await this.assertNameFree(input.name);
    const vendorNo = await this.numbering.next('vendor', 'VND');
    const v = await this.db.one(
      `INSERT INTO vendors (company_id, vendor_no, name, category, contact_name, email, phone, address, tin, payment_terms_days, wht_applies, bank_name, bank_account_no, bank_account_name, performance_notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [this.db.companyId, vendorNo, input.name, input.category ?? null, input.contact_name ?? null, input.email ?? null, input.phone ?? null, input.address ?? null, input.tin ?? null,
        input.payment_terms_days ?? 14, input.wht_applies ?? false, input.bank_name ?? null, input.bank_account_no ?? null, input.bank_account_name ?? null, input.performance_notes ?? null, user.id]);
    // Suppliers are approved by Finance, so a finance officer who enters one has nobody to wait for. Anyone else's supplier goes to Finance.
    if (await this.approvals.coversChain('vendor', 0, user)) {
      await this.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), updated_at = now() WHERE id = $1`, [v!.id]);
      await this.audit.record({ action: 'vendor.created', entity: 'vendor', entityId: v!.id, after: { vendor_no: vendorNo, name: input.name }, meta: { approved_on_entry: true, by: user.id } });
      return { ...(await this.getVendor(v!.id)), approval_request_id: null };
    }
    const req = await this.approvals.submit({ docType: 'vendor', docId: v!.id, title: `New vendor ${vendorNo}: ${input.name}`, amountKobo: 0, payload: { vendor_no: vendorNo } }, user);
    await this.audit.record({ action: 'vendor.created', entity: 'vendor', entityId: v!.id, after: { vendor_no: vendorNo, name: input.name } });
    return { ...v, approval_request_id: req.id };
  }

  /** Contact and pricing notes change freely. Changed bank details, or editing a returned or rejected vendor, go through approval again before the vendor can be paid. */
  async updateVendor(id: string, patch: Partial<VendorInput>, user: AuthUser) {
    const before = await this.db.one(`SELECT * FROM vendors WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Supplier not found');
    if (patch.name && patch.name !== before.name) await this.assertNameFree(patch.name, id);
    const bankChanged = BANK_FIELDS.some((f) => patch[f] !== undefined && (patch[f] ?? null) !== (before[f] ?? null));
    const needsApproval = ['returned', 'rejected'].includes(before.status) || (bankChanged && before.status === 'approved');
    // A finance officer's own changes are approved as they are made (they are the approver); other people's go back to Finance.
    const selfApproved = needsApproval && await this.approvals.coversChain('vendor', 0, user);
    const resubmit = needsApproval && !selfApproved;
    const cols = ['name', 'category', 'contact_name', 'email', 'phone', 'address', 'tin', 'payment_terms_days', 'wht_applies', 'bank_name', 'bank_account_no', 'bank_account_name', 'performance_notes'];
    const sets: string[] = []; const p: any[] = [id];
    for (const c of cols) if ((patch as any)[c] !== undefined) { p.push((patch as any)[c]); sets.push(`${c} = $${p.length}`); }
    if (resubmit) sets.push(`status = 'pending'`); else if (selfApproved && before.status !== 'approved') sets.push(`status = 'approved'`, 'approved_at = now()');
    if (!sets.length) return this.getVendor(id);
    await this.db.query(`UPDATE vendors SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, p);
    let approvalId: string | undefined;
    if (resubmit) {
      await this.setup.ensure();
      const req = await this.approvals.submit({ docType: 'vendor', docId: id, title: `${bankChanged && before.status === 'approved' ? 'Bank details changed' : 'Vendor resubmitted'} ${before.vendor_no}: ${patch.name ?? before.name}`, amountKobo: 0, payload: { vendor_no: before.vendor_no, bank_changed: bankChanged } }, user);
      approvalId = req.id;
    }
    const after = await this.db.one(`SELECT * FROM vendors WHERE id = $1`, [id]);
    await this.audit.record({ action: 'vendor.updated', entity: 'vendor', entityId: id, before, after, meta: { bank_details_changed: bankChanged, resubmitted: resubmit, approved_on_entry: selfApproved } });
    return { ...(await this.getVendor(id)), approval_request_id: approvalId };
  }

  /** Removes a supplier nobody has dealt with yet. One that has been billed or paid is suspended instead, so the books keep their history. */
  async deleteVendor(id: string, user: AuthUser) {
    const v = await this.db.one<any>(`SELECT * FROM vendors WHERE id = $1 FOR UPDATE`, [id]);
    if (!v) throw new NotFoundException('Supplier not found');
    const used = await this.db.one(`SELECT 1 FROM bills WHERE vendor_id = $1 LIMIT 1`, [id]);
    if (used) throw new ConflictException('This supplier already has bills, so it cannot be deleted. Suspend it instead.');
    await this.db.query(`UPDATE approval_requests SET status = 'rejected', decided_at = now() WHERE doc_type = 'vendor' AND doc_id = $1 AND status = 'pending'`, [id]);
    await this.db.query(`DELETE FROM vendor_prices WHERE vendor_id = $1`, [id]);
    await this.db.query(`DELETE FROM vendors WHERE id = $1`, [id]);
    await this.audit.record({ action: 'vendor.deleted', entity: 'vendor', entityId: id, before: { vendor_no: v.vendor_no, name: v.name }, meta: { by: user.id } });
    return { deleted: true };
  }

  async setVendorSuspended(id: string, suspended: boolean, reason: string | undefined, user: AuthUser) {
    const v = await this.db.one(`SELECT * FROM vendors WHERE id = $1 FOR UPDATE`, [id]);
    if (!v) throw new NotFoundException('Supplier not found');
    if (suspended) {
      if (v.status !== 'approved') throw new ConflictException(`Only an approved supplier can be suspended (this one is ${v.status})`);
      await this.db.query(`UPDATE vendors SET status = 'suspended', updated_at = now() WHERE id = $1`, [id]);
    } else {
      if (v.status !== 'suspended') throw new ConflictException('This supplier is not suspended');
      await this.db.query(`UPDATE vendors SET status = 'approved', updated_at = now() WHERE id = $1`, [id]);
    }
    await this.audit.record({ action: suspended ? 'vendor.suspended' : 'vendor.reinstated', entity: 'vendor', entityId: id, meta: { reason, by: user.id } });
    return this.getVendor(id);
  }

  async addPrice(vendorId: string, input: { item: string; quantity: number; unit_cost_kobo: number; recorded_on?: string; note?: string }, user: AuthUser) {
    const v = await this.db.one(`SELECT id FROM vendors WHERE id = $1`, [vendorId]);
    if (!v) throw new NotFoundException('Supplier not found');
    const row = await this.db.one(
      `INSERT INTO vendor_prices (company_id, vendor_id, item, quantity, unit_cost_kobo, recorded_on, source, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,'manual',$7,$8) RETURNING *`,
      [this.db.companyId, vendorId, input.item, input.quantity, input.unit_cost_kobo, input.recorded_on ?? today(), input.note ?? null, user.id]);
    await this.audit.record({ action: 'vendor.price_recorded', entity: 'vendor', entityId: vendorId, after: { item: input.item, unit_cost_kobo: input.unit_cost_kobo } });
    return row;
  }

  /** What was billed and paid for a vendor, in date order with a running balance (positive = we owe the vendor). */
  async vendorStatement(vendorId: string, from?: string, to?: string) {
    const vendor = await this.db.one(`SELECT id, vendor_no, name, email, phone, tin, bank_name, bank_account_no, status FROM vendors WHERE id = $1`, [vendorId]);
    if (!vendor) throw new NotFoundException('Supplier not found');
    const bills = await this.db.rows(`SELECT id, bill_no, vendor_invoice_no, description, bill_date, net_kobo FROM bills WHERE vendor_id = $1 AND status IN ('approved','paid') ORDER BY bill_date, created_at`, [vendorId]);
    const pays = await this.db.rows(
      `SELECT p.id, p.paid_on, p.amount_kobo, p.reference, b.bill_no FROM bill_payments p JOIN bills b ON b.id = p.bill_id WHERE b.vendor_id = $1 AND p.status = 'paid' ORDER BY p.paid_on, p.created_at`, [vendorId]);
    const all = [
      ...bills.map((b: any) => ({ date: b.bill_date, kind: 'bill', ref: b.bill_no, description: b.description + (b.vendor_invoice_no ? ` (invoice ${b.vendor_invoice_no})` : ''), debit_kobo: 0, credit_kobo: b.net_kobo })),
      ...pays.map((p: any) => ({ date: p.paid_on, kind: 'payment', ref: p.reference || p.bill_no, description: `Payment for ${p.bill_no}`, debit_kobo: p.amount_kobo, credit_kobo: 0 })),
    ].sort((a, b) => (a.date === b.date ? (a.kind === b.kind ? 0 : a.kind === 'bill' ? -1 : 1) : a.date < b.date ? -1 : 1));
    let balance = 0; let opening = 0;
    const lines: any[] = [];
    for (const e of all) {
      balance += e.credit_kobo - e.debit_kobo;
      if (from && e.date < from) { opening = balance; continue; }
      if (to && e.date > to) continue;
      lines.push({ ...e, balance_kobo: balance });
    }
    return {
      vendor, from: from ?? null, to: to ?? null, opening_balance_kobo: opening, lines,
      total_billed_kobo: lines.reduce((s, l) => s + l.credit_kobo, 0), total_paid_kobo: lines.reduce((s, l) => s + l.debit_kobo, 0),
      closing_balance_kobo: lines.length ? lines[lines.length - 1].balance_kobo : opening,
    };
  }

  // ───────── Bills ─────────

  private async accountTypes(codes: string[]) {
    const rows = await this.db.rows<{ code: string; type: string }>(`SELECT code, type FROM accounts WHERE code = ANY($1::text[]) AND active`, [codes]);
    const m = new Map(rows.map((r) => [r.code, r.type]));
    for (const c of codes) {
      if (!m.has(c)) throw new UnprocessableEntityException(`Account ${c} does not exist in this company's chart of accounts`);
      if (!['expense', 'asset'].includes(m.get(c)!)) throw new UnprocessableEntityException(`Account ${c} is not an expense or asset account, so a bill cannot be charged to it`);
    }
  }

  private async computeBill(input: BillInput, vendor: any) {
    const rates = await this.setup.rates();
    const lines = input.lines.map((l, i) => ({ position: i + 1, description: l.description, quantity: l.quantity, unit_cost_kobo: l.unit_cost_kobo, amount_kobo: Math.round(l.quantity * l.unit_cost_kobo), expense_account_code: l.expense_account_code || '6200' }));
    const amount = lines.reduce((s, l) => s + l.amount_kobo, 0);
    if (amount <= 0) throw new UnprocessableEntityException('The bill total must be more than zero');
    await this.accountTypes([...new Set(lines.map((l) => l.expense_account_code))]);
    // a line with a tax code (Standard, Exempt, Zero-rated) uses that code's rate on the bill date; a line with none follows the bill's VAT setting
    let vat = 0;
    for (const [i, l] of input.lines.entries()) {
      const rate = l.tax_code ? await taxCodeRate(this.db, l.tax_code, input.bill_date) : input.vat_applies ? rates.vat_rate : 0;
      (lines[i] as any).tax_code = l.tax_code ?? null; vat += pctOf(lines[i].amount_kobo, rate);
    }
    const wht = vendor.wht_applies ? pctOf(amount, rates.wht_rate) : 0;
    return { lines, amount, vat, wht, net: amount + vat - wht };
  }

  private async writeLines(billId: string, lines: any[]) {
    await this.db.query(`DELETE FROM bill_lines WHERE bill_id = $1`, [billId]);
    for (const l of lines) {
      await this.db.query(
        `INSERT INTO bill_lines (company_id, bill_id, position, description, quantity, unit_cost_kobo, amount_kobo, expense_account_code, tax_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [this.db.companyId, billId, l.position, l.description, l.quantity, l.unit_cost_kobo, l.amount_kobo, l.expense_account_code, l.tax_code ?? null]);
    }
  }

  private async assertVendorBillable(vendor: any) {
    if (!vendor) throw new NotFoundException('Supplier not found');
    if (vendor.status !== 'approved') throw new UnprocessableEntityException(`${vendor.name} is ${vendor.status === 'pending' ? 'still waiting for approval' : vendor.status}, so bills cannot be raised for them yet`);
  }

  private async assertInvoiceNoFree(vendorId: string, no: string | null | undefined, exceptBillId?: string) {
    if (!no) return;
    const dup = await this.db.one(`SELECT bill_no FROM bills WHERE vendor_id = $1 AND lower(btrim(vendor_invoice_no)) = lower(btrim($2)) AND status NOT IN ('void', 'rejected') AND ($3::uuid IS NULL OR id <> $3)`, [vendorId, no, exceptBillId ?? null]);
    if (dup) throw new ConflictException(`This supplier invoice number was already entered on ${dup.bill_no}. The same supplier invoice cannot be entered twice.`);
  }

  async createBill(input: BillInput, user: AuthUser) {
    await this.setup.ensure();
    const vendor = await this.db.one(`SELECT * FROM vendors WHERE id = $1`, [input.vendor_id]);
    await this.assertVendorBillable(vendor);
    await this.assertInvoiceNoFree(vendor.id, input.vendor_invoice_no);
    const c = await this.computeBill(input, vendor);
    await assertTaxPeriodOpen(this.db, input.bill_date, { vat: c.vat > 0, wht: c.wht > 0 });
    const due = input.due_date ?? addDaysIso(input.bill_date, vendor.payment_terms_days);
    if (due < input.bill_date) throw new UnprocessableEntityException('The due date cannot be before the bill date');
    const billNo = await this.numbering.next('bill', 'BILL', { date: input.bill_date, pad: 4 });
    const bill = await this.db.one(
      `INSERT INTO bills (company_id, bill_no, vendor_id, vendor_invoice_no, description, bill_date, due_date, department_id, amount_kobo, vat_kobo, wht_kobo, net_kobo, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [this.db.companyId, billNo, vendor.id, input.vendor_invoice_no ?? null, input.description, input.bill_date, due, input.department_id ?? user.departmentId ?? null, c.amount, c.vat, c.wht, c.net, user.id]);
    await this.writeLines(bill!.id, c.lines);
    const req = await this.approvals.submit({ docType: 'vendor_bill', docId: bill!.id, title: `${billNo}: ${vendor.name}`, amountKobo: c.amount + c.vat, payload: { bill_no: billNo, vendor: vendor.name } }, user);
    await this.audit.record({ action: 'bill.created', entity: 'bill', entityId: bill!.id, after: { bill_no: billNo, vendor: vendor.name, amount_kobo: c.amount, vat_kobo: c.vat, wht_kobo: c.wht, net_kobo: c.net } });
    return { ...bill, approval_request_id: req.id };
  }

  /** Edit a bill that was returned for changes, then send it for approval again. */
  async reviseBill(id: string, input: BillInput, user: AuthUser) {
    const bill = await this.db.one(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [id]);
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status !== 'returned') throw new ConflictException(`Only a bill returned for changes can be edited (this one is ${bill.status})`);
    if (bill.created_by !== user.id) throw new ConflictException('Only the person who entered the bill can revise it');
    const vendor = await this.db.one(`SELECT * FROM vendors WHERE id = $1`, [input.vendor_id]);
    await this.assertVendorBillable(vendor);
    await this.assertInvoiceNoFree(vendor.id, input.vendor_invoice_no, id);
    const c = await this.computeBill(input, vendor);
    const due = input.due_date ?? addDaysIso(input.bill_date, vendor.payment_terms_days);
    if (due < input.bill_date) throw new UnprocessableEntityException('The due date cannot be before the bill date');
    await this.db.query(
      `UPDATE bills SET vendor_id = $2, vendor_invoice_no = $3, description = $4, bill_date = $5, due_date = $6, department_id = $7, amount_kobo = $8, vat_kobo = $9, wht_kobo = $10, net_kobo = $11, status = 'pending' WHERE id = $1`,
      [id, vendor.id, input.vendor_invoice_no ?? null, input.description, input.bill_date, due, input.department_id ?? bill.department_id, c.amount, c.vat, c.wht, c.net]);
    await this.writeLines(id, c.lines);
    const req = await this.approvals.submit({ docType: 'vendor_bill', docId: id, title: `${bill.bill_no}: ${vendor.name} (revised)`, amountKobo: c.amount + c.vat, payload: { bill_no: bill.bill_no, vendor: vendor.name } }, user);
    await this.audit.record({ action: 'bill.revised', entity: 'bill', entityId: id, after: { amount_kobo: c.amount, net_kobo: c.net } });
    return { ...(await this.getBill(id)), approval_request_id: req.id };
  }

  async voidBill(id: string, reason: string) {
    const bill = await this.db.one(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [id]);
    if (!bill) throw new NotFoundException('Bill not found');
    if (!['pending', 'returned', 'rejected'].includes(bill.status)) {
      throw new ConflictException(bill.status === 'void' ? 'This bill is already void' : `A ${bill.status} bill is already in the ledger. Reverse its journal from the Journals tab instead.`);
    }
    await this.db.query(`UPDATE bills SET status = 'void', void_reason = $2 WHERE id = $1`, [id, reason]);
    await this.audit.record({ action: 'bill.voided', entity: 'bill', entityId: id, meta: { reason } });
    return { id, status: 'void' };
  }

  async listBills(q: { status?: string; vendor_id?: string; overdue?: boolean } = {}) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.status) { p.push(q.status); w.push(`b.status = $${p.length}`); }
    if (q.vendor_id) { p.push(q.vendor_id); w.push(`b.vendor_id = $${p.length}`); }
    if (q.overdue) w.push(`b.status = 'approved' AND b.due_date < current_date`);
    return this.db.rows(
      `SELECT b.*, v.name AS vendor_name, v.vendor_no, u.full_name AS created_by_name, (b.net_kobo - b.paid_kobo) AS outstanding_kobo,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'vendor_bill' AND a.doc_id = b.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id,
              coalesce((SELECT sum(p.amount_kobo) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'scheduled'), 0)::bigint AS scheduled_kobo
         FROM bills b JOIN vendors v ON v.id = b.vendor_id LEFT JOIN users u ON u.id = b.created_by
        WHERE ${w.join(' AND ')} ORDER BY b.due_date, b.bill_no LIMIT 1000`, p);
  }

  async getBill(id: string) {
    const b = await this.db.one(
      `SELECT b.*, v.name AS vendor_name, v.vendor_no, v.status AS vendor_status, v.bank_name, v.bank_account_no, u.full_name AS created_by_name, (b.net_kobo - b.paid_kobo) AS outstanding_kobo,
              (SELECT a.id FROM approval_requests a WHERE a.doc_type = 'vendor_bill' AND a.doc_id = b.id::text ORDER BY a.created_at DESC LIMIT 1) AS approval_id
         FROM bills b JOIN vendors v ON v.id = b.vendor_id LEFT JOIN users u ON u.id = b.created_by WHERE b.id = $1`, [id]);
    if (!b) throw new NotFoundException('Bill not found');
    const lines = await this.db.rows(`SELECT l.*, a.name AS account_name FROM bill_lines l LEFT JOIN accounts a ON a.code = l.expense_account_code WHERE l.bill_id = $1 ORDER BY l.position`, [id]);
    const payments = await this.db.rows(`SELECT p.*, ba.name AS bank_account_name FROM bill_payments p LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id WHERE p.bill_id = $1 ORDER BY p.created_at`, [id]);
    return { ...b, lines, payments };
  }

  /** Posts an approved bill: expense (and input VAT) against accounts payable, with withholding tax set aside. Called by the approvals engine. */
  private async postBill(id: string) {
    const b = await this.db.one(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [id]);
    if (!b || b.status !== 'pending') return;
    const vendor = await this.db.one(`SELECT name FROM vendors WHERE id = $1`, [b.vendor_id]);
    const lines = await this.db.rows(`SELECT * FROM bill_lines WHERE bill_id = $1 ORDER BY position`, [id]);
    const byAccount = new Map<string, number>();
    for (const l of lines) byAccount.set(l.expense_account_code, (byAccount.get(l.expense_account_code) ?? 0) + l.amount_kobo);
    const date = b.bill_date > today() ? today() : b.bill_date;
    const journalLines: any[] = [...byAccount.entries()].map(([code, amt]) => ({ account_code: code, debit_kobo: amt, memo: b.description }));
    if (b.vat_kobo) journalLines.push({ account_code: ACC.VAT_INPUT, debit_kobo: b.vat_kobo, memo: 'Input VAT' });
    journalLines.push({ account_code: ACC.AP, credit_kobo: b.net_kobo, memo: vendor!.name });
    if (b.wht_kobo) journalLines.push({ account_code: ACC.WHT_PAYABLE, credit_kobo: b.wht_kobo, memo: 'Withholding tax deducted' });
    await this.ledger.post({ date, memo: `Bill ${b.bill_no} · ${vendor!.name}`, sourceType: 'bill', sourceId: id, lines: journalLines });
    await this.db.query(`UPDATE bills SET status = 'approved', approved_at = now() WHERE id = $1`, [id]);
    for (const l of lines) {
      await this.db.query(`INSERT INTO vendor_prices (company_id, vendor_id, item, quantity, unit_cost_kobo, recorded_on, source, bill_id) VALUES ($1,$2,$3,$4,$5,$6,'bill',$7)`,
        [this.db.companyId, b.vendor_id, l.description, l.quantity, l.unit_cost_kobo, b.bill_date, id]);
    }
    await this.audit.record({ action: 'bill.approved', entity: 'bill', entityId: id, after: { bill_no: b.bill_no, net_kobo: b.net_kobo } });
  }

  // ───────── Payments ─────────

  private async bankAccount(id: string) {
    const ba = await this.db.one(`SELECT * FROM bank_accounts WHERE id = $1`, [id]);
    if (!ba) throw new NotFoundException('Bank account not found');
    if (!ba.active) throw new UnprocessableEntityException('That bank account is not active');
    return ba;
  }

  /** Amount of an approved bill that is neither paid nor already scheduled. */
  private async unscheduled(bill: any) {
    const s = await this.db.one(`SELECT coalesce(sum(amount_kobo),0)::bigint AS n FROM bill_payments WHERE bill_id = $1 AND status = 'scheduled'`, [bill.id]);
    return bill.net_kobo - bill.paid_kobo - s!.n;
  }

  async schedulePayment(billId: string, input: { scheduled_for: string; amount_kobo?: number; bank_account_id: string }, user: AuthUser) {
    const bill = await this.db.one(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [billId]);
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status !== 'approved') throw new ConflictException(`Only an approved bill can be scheduled for payment (this one is ${bill.status})`);
    await this.bankAccount(input.bank_account_id);
    const free = await this.unscheduled(bill);
    const amount = input.amount_kobo ?? free;
    if (amount <= 0 || amount > free) throw new UnprocessableEntityException(free <= 0 ? 'This bill is fully paid or already fully scheduled' : `The amount cannot be more than ${free} kobo, the part of this bill not yet paid or scheduled`);
    const row = await this.db.one(
      `INSERT INTO bill_payments (company_id, bill_id, amount_kobo, scheduled_for, bank_account_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, billId, amount, input.scheduled_for, input.bank_account_id, user.id]);
    await this.audit.record({ action: 'bill.payment_scheduled', entity: 'bill', entityId: billId, after: { amount_kobo: amount, scheduled_for: input.scheduled_for } });
    return row;
  }

  async cancelPayment(paymentId: string) {
    const p = await this.db.one(`SELECT * FROM bill_payments WHERE id = $1 FOR UPDATE`, [paymentId]);
    if (!p) throw new NotFoundException('Payment not found');
    if (p.status !== 'scheduled') throw new ConflictException(`A ${p.status} payment cannot be cancelled`);
    await this.db.query(`UPDATE bill_payments SET status = 'cancelled' WHERE id = $1`, [paymentId]);
    await this.audit.record({ action: 'bill.payment_cancelled', entity: 'bill', entityId: p.bill_id, meta: { payment_id: paymentId, amount_kobo: p.amount_kobo } });
    return { id: paymentId, status: 'cancelled' };
  }

  async listPayments(q: { status?: string } = {}) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.status) { p.push(q.status); w.push(`p.status = $${p.length}`); }
    return this.db.rows(
      `SELECT p.*, b.bill_no, b.net_kobo AS bill_net_kobo, b.due_date, v.id AS vendor_id, v.name AS vendor_name, ba.name AS bank_account_name
         FROM bill_payments p JOIN bills b ON b.id = p.bill_id JOIN vendors v ON v.id = b.vendor_id LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
        WHERE ${w.join(' AND ')} ORDER BY p.scheduled_for, p.created_at LIMIT 500`, p);
  }

  /** Marks a scheduled payment paid: posts payable against the bank account's ledger account. */
  async markPaid(paymentId: string, input: { paid_on?: string; reference?: string; bank_account_id?: string }, user: AuthUser) {
    const pay = await this.db.one(`SELECT * FROM bill_payments WHERE id = $1 FOR UPDATE`, [paymentId]);
    if (!pay) throw new NotFoundException('Payment not found');
    if (pay.status !== 'scheduled') throw new ConflictException(`This payment is already ${pay.status}`);
    return this.settle(pay, input, user);
  }

  /** Pays (part of) an approved bill straight away. */
  async payNow(billId: string, input: { amount_kobo?: number; bank_account_id: string; paid_on?: string; reference?: string }, user: AuthUser) {
    const bill = await this.db.one(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [billId]);
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status !== 'approved') throw new ConflictException(`Only an approved bill can be paid (this one is ${bill.status})`);
    await this.bankAccount(input.bank_account_id);
    const free = await this.unscheduled(bill);
    const amount = input.amount_kobo ?? free;
    if (amount <= 0 || amount > free) throw new UnprocessableEntityException(free <= 0 ? 'This bill is fully paid or already fully scheduled' : `The amount cannot be more than ${free} kobo, the part of this bill not yet paid or scheduled`);
    const pay = await this.db.one(
      `INSERT INTO bill_payments (company_id, bill_id, amount_kobo, scheduled_for, bank_account_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, billId, amount, input.paid_on ?? today(), input.bank_account_id, user.id]);
    return this.settle(pay, input, user);
  }

  private async settle(pay: any, input: { paid_on?: string; reference?: string; bank_account_id?: string }, user: AuthUser) {
    const bill = await this.db.one(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [pay.bill_id]);
    if (!bill || bill.status !== 'approved') throw new ConflictException(`This bill is ${bill?.status ?? 'missing'}, so it cannot be paid`);
    const vendor = await this.db.one(`SELECT * FROM vendors WHERE id = $1`, [bill.vendor_id]);
    if (vendor!.status !== 'approved') throw new UnprocessableEntityException(`${vendor!.name} is ${vendor!.status === 'pending' ? 'waiting for re-approval of their details' : vendor!.status}, so they cannot be paid now`);
    const ba = await this.bankAccount(input.bank_account_id ?? pay.bank_account_id);
    if (pay.amount_kobo > bill.net_kobo - bill.paid_kobo) throw new UnprocessableEntityException('The payment is more than the amount still owed on this bill');
    const paidOn = input.paid_on ?? today();
    if (paidOn < bill.bill_date) throw new UnprocessableEntityException('A bill cannot be paid before its bill date');
    const { journal } = await this.ledger.post({
      date: paidOn, memo: `Payment of ${bill.bill_no} to ${vendor!.name}`, sourceType: 'bill_payment', sourceId: pay.id,
      lines: [{ account_code: ACC.AP, debit_kobo: pay.amount_kobo, memo: vendor!.name }, { account_code: ba.ledger_account_code, credit_kobo: pay.amount_kobo, memo: input.reference ?? bill.bill_no }],
    });
    const voucherNo = await this.numbering.next('payment_voucher', 'PV', { date: paidOn, pad: 4 });
    await this.db.query(`UPDATE bill_payments SET status = 'paid', paid_on = $2, reference = $3, journal_id = $4, paid_by = $5, bank_account_id = $6, voucher_no = $7 WHERE id = $1`,
      [pay.id, paidOn, input.reference ?? null, journal.id, user.id, ba.id, voucherNo]);
    const paid = bill.paid_kobo + pay.amount_kobo;
    await this.db.query(`UPDATE bills SET paid_kobo = $2, status = $3, paid_at = CASE WHEN $3 = 'paid' THEN now() ELSE paid_at END WHERE id = $1`, [bill.id, paid, paid >= bill.net_kobo ? 'paid' : 'approved']);
    await this.audit.record({ action: 'bill.paid', entity: 'bill', entityId: bill.id, after: { payment_id: pay.id, amount_kobo: pay.amount_kobo, journal_no: journal.journal_no, fully_paid: paid >= bill.net_kobo } });
    await this.notifications.notify([bill.created_by], { type: 'bill.paid', title: `Bill ${bill.bill_no} paid to ${vendor!.name}`, link: { bill_id: bill.id } });
    return { payment_id: pay.id, voucher_no: voucherNo, bill_id: bill.id, bill_status: paid >= bill.net_kobo ? 'paid' : 'approved', paid_kobo: paid, journal_id: journal.id, journal_no: journal.journal_no };
  }

  // ───────── Receivables for non-property income (reads the finance area's invoices) ─────────

  async receivables(asOf = today()) {
    const reg = await this.db.one<{ t: string | null }>(`SELECT to_regclass('invoices')::text AS t`);
    const empty = { as_of: asOf, available: false, total_kobo: 0, overdue_kobo: 0, count: 0, buckets: { current: { count: 0, total_kobo: 0 }, '1_30': { count: 0, total_kobo: 0 }, '31_60': { count: 0, total_kobo: 0 }, '61_90': { count: 0, total_kobo: 0 }, '90_plus': { count: 0, total_kobo: 0 } } as Record<string, { count: number; total_kobo: number }>, items: [] as any[] };
    if (!reg?.t) return empty;
    const rows = await this.db.rows(
      `SELECT id, invoice_no, customer_name, income_type, issue_date, due_date, total_kobo, paid_kobo, status, ($1::date - due_date) AS days_overdue
         FROM invoices WHERE status IN ('issued','part_paid') AND total_kobo > paid_kobo ORDER BY due_date`, [asOf]);
    const bucket = (d: number) => (d <= 0 ? 'current' : d <= 30 ? '1_30' : d <= 60 ? '31_60' : d <= 90 ? '61_90' : '90_plus');
    const items = rows.map((r: any) => ({ ...r, outstanding_kobo: r.total_kobo - r.paid_kobo, days_overdue: Math.max(0, r.days_overdue), bucket: bucket(r.days_overdue) }));
    for (const i of items) { empty.buckets[i.bucket].count++; empty.buckets[i.bucket].total_kobo += i.outstanding_kobo; }
    return {
      ...empty, available: true, count: items.length, items,
      total_kobo: items.reduce((s: number, i: any) => s + i.outstanding_kobo, 0),
      overdue_kobo: items.filter((i: any) => i.days_overdue > 0).reduce((s: number, i: any) => s + i.outstanding_kobo, 0),
    };
  }

  /** Payables aging: what is owed to vendors, by how late it is. */
  async payablesAging(asOf = today()) {
    const rows = await this.db.rows(
      `SELECT b.id, b.bill_no, b.due_date, (b.net_kobo - b.paid_kobo) AS outstanding_kobo, v.name AS vendor_name, ($1::date - b.due_date) AS days_overdue
         FROM bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.status = 'approved' ORDER BY b.due_date`, [asOf]);
    const bucket = (d: number) => (d <= 0 ? 'current' : d <= 30 ? '1_30' : d <= 60 ? '31_60' : d <= 90 ? '61_90' : '90_plus');
    const buckets: Record<string, { count: number; total_kobo: number }> = {};
    for (const k of ['current', '1_30', '31_60', '61_90', '90_plus']) buckets[k] = { count: 0, total_kobo: 0 };
    const items = rows.map((r: any) => ({ ...r, days_overdue: Math.max(0, r.days_overdue), bucket: bucket(r.days_overdue) }));
    for (const i of items) { buckets[i.bucket].count++; buckets[i.bucket].total_kobo += i.outstanding_kobo; }
    return { as_of: asOf, buckets, total_kobo: items.reduce((s: number, i: any) => s + i.outstanding_kobo, 0), items };
  }

  /** Total of vendor-bill VAT helpers shared with the tax schedule. */
  static vatInside = vatInside;
}
