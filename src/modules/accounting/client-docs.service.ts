import { ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { MessagingService } from '../../platform/messaging/messaging.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { Frame, ReceiptData, fileName, renderPdf, renderReceiptPdf } from './report-doc';
import { ReportsService } from './reports.service';

/** What a client is sent (specification 10.2 and 10.4): the official receipt and the statement of account, as PDF files and by email. */
@Injectable()
export class ClientDocsService implements OnModuleInit {
  constructor(private db: DbService, private reports: ReportsService, private files: FilesService, private messaging: MessagingService, private policy: PolicyService, private audit: AuditService) {}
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
