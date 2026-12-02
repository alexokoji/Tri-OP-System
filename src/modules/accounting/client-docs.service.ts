import { ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { Frame, ReceiptData, VoucherData, fileName, renderPdf, renderReceiptPdf, renderVoucherPdf } from './report-doc';
import { NumberingService } from '../../platform/numbering.service';
import { ReportsService } from './reports.service';

/** What a client is sent (specification 10.2 and 10.4): the official receipt and the statement of account, as PDF files and by email. */
@Injectable()
export class ClientDocsService implements OnModuleInit {
  constructor(private db: DbService, private reports: ReportsService, private files: FilesService, private messaging: MessagingService, private policy: PolicyService, private audit: AuditService, private numbering: NumberingService) {}
  onModuleInit() { this.files.registerOwner('client_document', async (u) => this.policy.can(u, 'accounting', 'view')); }

  private async company() { return (await this.db.one<any>(`SELECT name FROM companies WHERE id = $1`, [this.db.companyId]))!.name as string; }

  async receiptData(paymentId: string, user: AuthUser): Promise<{ data: ReceiptData; email: string | null; clientId: string }> {
    const p = await this.db.one<any>(
      `SELECT cp.id, cp.status, cp.amount_kobo, cp.receipt_ref, cp.external_ref, cp.channel, cp.bank_reference, cp.bank_code, coalesce(cp.paid_on, cp.confirmed_at::date)::text AS on_date, cp.created_at,
              s.sale_no, s.price_kobo, s.id AS sale_id, c.id AS client_id, c.name AS client, c.email, pl.plot_number, e.name AS estate, a.name AS bank_name
         FROM client_payments cp JOIN sales s ON s.id = cp.sale_id JOIN clients c ON c.id = s.client_id JOIN plots pl ON pl.id = s.plot_id JOIN estates e ON e.id = pl.estate_id LEFT JOIN accounts a ON a.code = cp.bank_code WHERE cp.id = $1`, [paymentId]);
    if (!p) throw new NotFoundException('Receipt not found');
    if (p.status !== 'confirmed') throw new ConflictException('An official receipt is issued once the payment is confirmed');
    const upto = await this.db.one<{ n: string }>(`SELECT coalesce(sum(amount_kobo),0)::bigint AS n FROM client_payments WHERE sale_id = $1 AND status = 'confirmed' AND (coalesce(paid_on, confirmed_at::date), created_at) <= ($2::date, $3::timestamptz)`, [p.sale_id, p.on_date, p.created_at]);
    const paid = Number(upto!.n); const method = p.channel === 'tripay' ? 'Tri-Pay' : p.channel === 'cash' ? 'Cash' : 'Bank';
    return { clientId: p.client_id, email: p.email ?? null, data: { company: await this.company(), receiptNo: p.receipt_ref ?? p.external_ref, date: p.on_date, client: p.client, contract: p.sale_no, plot: `Plot ${p.plot_number}, ${p.estate}`, amount_kobo: Number(p.amount_kobo), method, bank: p.bank_code ? `${p.bank_code} ${p.bank_name ?? ''}`.trim() : '', reference: p.bank_reference ?? '', balance_after_kobo: Number(p.price_kobo) - paid, price_kobo: Number(p.price_kobo), paid_to_date_kobo: paid, issuedBy: user.fullName ?? 'TriOp' } };
  }

  /** Who signed a document off: the people who approved its request, in order. */
  private async approvers(docTypes: string[], docId: string): Promise<string[]> {
    const rows = await this.db.rows<any>(`SELECT DISTINCT ON (u.id) u.full_name, a.at FROM approval_actions a JOIN approval_requests r ON r.id = a.request_id JOIN users u ON u.id = a.actor_id
       WHERE r.doc_type = ANY($1::text[]) AND r.doc_id = $2 AND a.decision = 'approve' ORDER BY u.id, a.at`, [docTypes, docId]);
    return rows.sort((x: any, y: any) => +new Date(x.at) - +new Date(y.at)).map((r: any) => r.full_name);
  }

  /** The voucher for one payment to a supplier. Payments made before vouchers existed get their number the first time one is asked for. */
  async billPaymentVoucher(paymentId: string) {
    const p = await this.db.one<any>(
      `SELECT p.*, b.id AS bill_id, b.bill_no, b.vendor_invoice_no, b.description, b.net_kobo AS bill_net, b.wht_kobo AS bill_wht, v.name AS vendor, v.tin, v.bank_name AS v_bank, v.bank_account_no AS v_acct,
              ba.name AS bank_name, ba.ledger_account_code AS bank_code, cu.full_name AS prepared_by, pu.full_name AS paid_by_name
         FROM bill_payments p JOIN bills b ON b.id = p.bill_id JOIN vendors v ON v.id = b.vendor_id LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id LEFT JOIN users cu ON cu.id = p.created_by LEFT JOIN users pu ON pu.id = p.paid_by
        WHERE p.id = $1`, [paymentId]);
    if (!p) throw new NotFoundException('Payment not found');
    if (p.status !== 'paid') throw new ConflictException('A payment voucher is issued once the payment has been made');
    let no = p.voucher_no as string | null;
    if (!no) { no = await this.numbering.next('payment_voucher', 'PV', { date: String(p.paid_on).slice(0, 10), pad: 4 }); await this.db.query(`UPDATE bill_payments SET voucher_no = $2 WHERE id = $1`, [p.id, no]); }
    const net = Number(p.amount_kobo); const wht = Number(p.bill_net) > 0 ? Math.round(net * Number(p.bill_wht) / Number(p.bill_net)) : 0;
    const data: VoucherData = {
      company: await this.company(), voucherNo: no, date: String(p.paid_on).slice(0, 10), payee: p.vendor, tin: p.tin ?? undefined, bankDetails: [p.v_bank, p.v_acct].filter(Boolean).join(' · ') || undefined,
      paidFrom: p.bank_name ? `${p.bank_name} (${p.bank_code})` : '', method: 'Bank transfer', reference: p.reference ?? '', refs: [p.bill_no, p.vendor_invoice_no ? `Supplier invoice ${p.vendor_invoice_no}` : ''].filter(Boolean),
      lines: [{ description: p.description, amount_kobo: net + wht }], gross_kobo: net + wht, wht_kobo: wht, charge_kobo: 0, net_kobo: net,
      preparedBy: p.prepared_by ?? '', approvedBy: await this.approvers(['bill'], p.bill_id), paidBy: p.paid_by_name ?? undefined,
    };
    return data;
  }

  /** The voucher for one bank payment (keyed in from the Bank tab). */
  async bankPaymentVoucher(paymentId: string) {
    const p = await this.db.one<any>(`SELECT p.*, a.name AS bank_name, u.full_name AS prepared_by FROM bank_payments p JOIN accounts a ON a.code = p.paid_from_code JOIN users u ON u.id = p.created_by WHERE p.id = $1`, [paymentId]);
    if (!p) throw new NotFoundException('Payment not found');
    if (p.status !== 'approved') throw new ConflictException('A payment voucher is issued once the payment has been approved and posted');
    const lines = await this.db.rows<any>(`SELECT l.*, a.name AS account_name, e.name AS estate FROM bank_payment_lines l JOIN accounts a ON a.code = l.account_code LEFT JOIN estates e ON e.id = l.estate_id WHERE l.payment_id = $1 ORDER BY l.id`, [paymentId]);
    const wht = Number(p.wht_kobo), charge = Number(p.bank_charge_kobo), total = Number(p.total_kobo);
    const data: VoucherData = {
      company: await this.company(), voucherNo: p.payment_no, date: String(p.pay_date).slice(0, 10), payee: p.payee, paidFrom: `${p.bank_name} (${p.paid_from_code})`, method: ({ transfer: 'Bank transfer', cheque: 'Cheque', pos: 'POS or card', cash_withdrawal: 'Cash withdrawal' } as Record<string, string>)[p.method] ?? String(p.method).replace(/_/g, ' '), reference: p.bank_reference ?? '',
      refs: [], lines: lines.map((l) => ({ description: l.description || l.account_name, account: `${l.account_code} ${l.account_name}`, estate: l.estate ?? undefined, amount_kobo: Number(l.amount_kobo) })),
      gross_kobo: total, wht_kobo: wht, charge_kobo: charge, net_kobo: total - wht + charge, narration: p.note ?? undefined, preparedBy: p.prepared_by, approvedBy: await this.approvers(['bank_payment', 'bank_payment_md'], paymentId),
    };
    return data;
  }

  async billPaymentVoucherPdf(paymentId: string) { const d = await this.billPaymentVoucher(paymentId); return { buf: await renderVoucherPdf(d), name: fileName('PaymentVoucher', d.voucherNo, 'pdf') }; }
  async bankPaymentVoucherPdf(paymentId: string) { const d = await this.bankPaymentVoucher(paymentId); return { buf: await renderVoucherPdf(d), name: fileName('PaymentVoucher', d.voucherNo, 'pdf') }; }

  async receiptPdf(paymentId: string, user: AuthUser) { const r = await this.receiptData(paymentId, user); return { buf: await renderReceiptPdf(r.data), name: fileName('Receipt', r.data.receiptNo, 'pdf') }; }

  async statementPdf(q: { client_id?: string; sale_id?: string; from?: string; to?: string }, user: AuthUser) {
    const doc = await this.reports.build('statement_of_account', { client_id: q.client_id, sale_id: q.sale_id, from: q.from, to: q.to });
    const frame: Frame = { company: await this.company(), generatedBy: user.fullName ?? 'TriOp', generatedAt: new Date() };
    return { buf: await renderPdf([doc], frame), name: doc.filename.replace('{ext}', 'pdf'), doc };
  }

  /** Puts a generated PDF on file and queues it as an email attachment to the client. Nothing is sent when the client has no email address. */
  private async queueEmail(clientId: string, email: string | null, subject: string, body: string, buf: Buffer, name: string, related: { type: string; id: string }, user: AuthUser) {
    if (!email) throw new UnprocessableEntityException('This client has no email address on file. Add one on the client\'s record first.');
    const up = await this.files.upload(user, { originalname: name, buffer: buf, size: buf.length }, 'client_document');
    await this.files.attach(up.ref, 'client_document', related.id, user);
    const m = await this.messaging.queue({ channel: 'email', to: email, subject, body, clientId, relatedType: related.type, relatedId: related.id, attachments: [{ file_id: up.id }] });
    await this.audit.record({ action: 'client_document.emailed', entity: related.type, entityId: related.id, meta: { to: email, file: name, by: user.id } });
    return { queued: true, message_id: m.id, to: email };
  }

  /** Any report, as a PDF, emailed to an address the accountant types (specification 19: PDF, Excel, Print, Email). */
  async emailReport(doc: { title: string; period: string; filename: string; key: string }, buf: Buffer, to: string, note: string | undefined, user: AuthUser) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new UnprocessableEntityException('Enter a full email address, like name@company.com');
    const name = doc.filename.replace('{ext}', 'pdf');
    const up = await this.files.upload(user, { originalname: name, buffer: buf, size: buf.length }, 'client_document');
    await this.files.attach(up.ref, 'client_document', up.id, user);
    const m = await this.messaging.queue({ channel: 'email', to, subject: `${doc.title} · ${doc.period}`, body: `${note?.trim() ? note.trim() + '\n\n' : ''}${doc.title} (${doc.period}) is attached.\n\n${await this.company()}`, relatedType: 'report', relatedId: doc.key, attachments: [{ file_id: up.id }] } as any);
    await this.audit.record({ action: 'report.emailed', entity: 'report', entityId: doc.key, meta: { to, file: name, by: user.id } });
    return { queued: true, message_id: m.id, to };
  }

  async emailReceipt(paymentId: string, user: AuthUser) {
    const r = await this.receiptData(paymentId, user); const pdf = await this.receiptPdf(paymentId, user);
    return this.queueEmail(r.clientId, r.email, `Official receipt ${r.data.receiptNo}`, `Dear ${r.data.client},\n\nThank you for your payment of ${(r.data.amount_kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} naira for ${r.data.plot}. Your official receipt ${r.data.receiptNo} is attached.\n\nBalance remaining on ${r.data.contract}: ${(r.data.balance_after_kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} naira.\n\n${r.data.company}`, pdf.buf, pdf.name, { type: 'client_payment', id: paymentId }, user);
  }

  async emailStatement(q: { client_id?: string; sale_id?: string; from?: string; to?: string }, user: AuthUser) {
    const pdf = await this.statementPdf(q, user);
    const client = await this.db.one<any>(`SELECT id, name, email FROM clients WHERE id = $1`, [q.client_id ?? (await this.db.one<any>(`SELECT client_id FROM sales WHERE id = $1`, [q.sale_id]))?.client_id]);
    if (!client) throw new NotFoundException('Client not found');
    return this.queueEmail(client.id, client.email, 'Your statement of account', `Dear ${client.name},\n\nYour statement of account is attached.\n\n${await this.company()}`, pdf.buf, pdf.name, { type: 'client', id: client.id }, user);
  }
}
