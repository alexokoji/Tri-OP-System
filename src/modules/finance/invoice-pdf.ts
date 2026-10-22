import PDFDocument from 'pdfkit';

/** The built-in PDF fonts have no naira sign, so amounts are written with the currency code. */
const naira = (kobo: number) => 'NGN ' + (kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INCOME_LABEL: Record<string, string> = { facility_management: 'Facility management', consultancy: 'Consultancy', rent: 'Rent', other: 'Other income' };
const METHOD_LABEL: Record<string, string> = { bank_transfer: 'Bank transfer', cash: 'Cash', cheque: 'Cheque', pos: 'POS' };

function collect(doc: InstanceType<typeof PDFDocument>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

export interface InvoicePdfData {
  company: string;
  invoice: { invoice_no: string | null; status: string; customer_name: string; customer_ref: string | null; income_type: string; description: string | null; issue_date: string | null; due_date: string; subtotal_kobo: number; vat_rate: number; vat_kobo: number; total_kobo: number; paid_kobo: number; void_reason: string | null };
  lines: { description: string; quantity: number; unit_price_kobo: number; amount_kobo: number }[];
}

/** A plain, printable invoice. Bank details are not invented here: the company adds them to its letterhead or templates. */
export function renderInvoicePdf(d: InvoicePdfData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Invoice ${d.invoice.invoice_no ?? 'draft'}`, Author: d.company } });
  const i = d.invoice;
  doc.font('Helvetica-Bold').fontSize(18).text(d.company, 50, 50);
  doc.font('Helvetica').fontSize(10).fillColor('#555').text(INCOME_LABEL[i.income_type] ?? i.income_type, 50, 74);
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(24).text('INVOICE', 350, 50, { width: 195, align: 'right' });
  doc.font('Helvetica').fontSize(10).text(i.invoice_no ?? 'DRAFT (not yet issued)', 350, 80, { width: 195, align: 'right' });
  if (i.status === 'void' || i.status === 'draft') doc.font('Helvetica-Bold').fontSize(12).fillColor('#b00020').text(i.status === 'void' ? 'VOID' : 'DRAFT', 350, 96, { width: 195, align: 'right' }).fillColor('#000');

  doc.font('Helvetica-Bold').fontSize(10).text('Bill to', 50, 130);
  doc.font('Helvetica').text(i.customer_name, 50, 144);
  if (i.customer_ref) doc.fillColor('#555').text(i.customer_ref, 50, 158).fillColor('#000');
  doc.font('Helvetica').text(`Issued: ${i.issue_date ?? '-'}`, 350, 130, { width: 195, align: 'right' });
  doc.text(`Due: ${i.due_date}`, 350, 144, { width: 195, align: 'right' });

  let y = 200;
  doc.font('Helvetica-Bold').fontSize(10);
  doc.text('Description', 50, y); doc.text('Qty', 300, y, { width: 40, align: 'right' }); doc.text('Unit price', 350, y, { width: 90, align: 'right' }); doc.text('Amount', 450, y, { width: 95, align: 'right' });
  y += 16; doc.moveTo(50, y).lineTo(545, y).strokeColor('#999').stroke(); y += 8;
  doc.font('Helvetica');
  for (const l of d.lines) {
    const h = doc.heightOfString(l.description, { width: 240 });
    if (y + h > 740) { doc.addPage(); y = 50; }
    doc.text(l.description, 50, y, { width: 240 });
    doc.text(String(Number(l.quantity)), 300, y, { width: 40, align: 'right' });
    doc.text(naira(l.unit_price_kobo), 350, y, { width: 90, align: 'right' });
    doc.text(naira(l.amount_kobo), 450, y, { width: 95, align: 'right' });
    y += Math.max(h, 14) + 6;
  }
  doc.moveTo(50, y).lineTo(545, y).strokeColor('#999').stroke(); y += 10;
  const row = (label: string, value: string, bold = false) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(label, 330, y, { width: 110, align: 'right' }); doc.text(value, 450, y, { width: 95, align: 'right' }); y += 16; };
  row('Subtotal', naira(i.subtotal_kobo));
  if (i.vat_kobo > 0) row(`VAT (${Number(i.vat_rate)}%)`, naira(i.vat_kobo));
  row('Total', naira(i.total_kobo), true);
  if (i.paid_kobo > 0) { row('Paid', naira(i.paid_kobo)); row('Balance due', naira(i.total_kobo - i.paid_kobo), true); }
  if (i.description) { y += 12; doc.font('Helvetica-Bold').text('Notes', 50, y); y += 14; doc.font('Helvetica').text(i.description, 50, y, { width: 495 }); }
  if (i.void_reason) { y += 24; doc.fillColor('#b00020').text(`Voided: ${i.void_reason}`, 50, y, { width: 495 }).fillColor('#000'); }
  doc.font('Helvetica').fontSize(8).fillColor('#777').text('Property payment receipts and client statements are issued by Tri-Pay.', 50, 780, { width: 495, align: 'center' });
  return collect(doc);
}

export interface ReceiptPdfData {
  company: string; receipt_no: string; invoice_no: string; customer_name: string; amount_kobo: number; method: string; paid_on: string; reference: string | null; balance_kobo: number; total_kobo: number;
}

export function renderReceiptPdf(d: ReceiptPdfData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A5', margin: 40, info: { Title: `Receipt ${d.receipt_no}`, Author: d.company } });
  doc.font('Helvetica-Bold').fontSize(16).text(d.company, 40, 40);
  doc.font('Helvetica-Bold').fontSize(20).text('RECEIPT', 40, 40, { width: 330, align: 'right' });
  doc.font('Helvetica').fontSize(10).text(d.receipt_no, 40, 66, { width: 330, align: 'right' });
  let y = 110;
  const line = (label: string, value: string) => { doc.font('Helvetica').fillColor('#555').text(label, 40, y, { width: 120 }); doc.fillColor('#000').text(value, 170, y, { width: 200 }); y += 20; };
  line('Received from', d.customer_name);
  line('For invoice', d.invoice_no);
  line('Date paid', d.paid_on);
  line('Method', METHOD_LABEL[d.method] ?? d.method);
  if (d.reference) line('Reference', d.reference);
  y += 6; doc.moveTo(40, y).lineTo(370, y).strokeColor('#999').stroke(); y += 12;
  doc.font('Helvetica-Bold').fontSize(14).text('Amount received', 40, y); doc.text(naira(d.amount_kobo), 170, y, { width: 200, align: 'right' });
  y += 30; doc.font('Helvetica').fontSize(10).text(`Invoice total ${naira(d.total_kobo)}. Balance after this payment: ${naira(d.balance_kobo)}.`, 40, y, { width: 330 });
  doc.fontSize(8).fillColor('#777').text('This receipt covers an invoice for other income. Property payment receipts are issued by Tri-Pay.', 40, 340, { width: 330, align: 'center' });
  return collect(doc);
}
