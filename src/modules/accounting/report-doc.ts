import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

/**
 * One report in a neutral shape (specification 19.1 and 20): a title, a period, columns and rows. The screen draws it, and the PDF and Excel files are made from the
 * same document, so what is downloaded is what was previewed.
 */
export interface RCol { key: string; label: string; type?: 'text' | 'money' | 'date' | 'int' | 'pct'; width?: number }
export interface RRow { cells: Record<string, any>; kind?: 'normal' | 'section' | 'sub' | 'total' | 'note'; indent?: number; link?: { account?: string; doc?: string; id?: string }; sumAbove?: boolean }
export interface ReportDoc {
  key: string; title: string; period: string; subtitle?: string; columns: RCol[]; rows: RRow[]; landscape?: boolean; notes?: string[];
  checks?: { label: string; ok: boolean; detail: string }[]; signoff?: boolean; filename: string; sheet: string;
}
export interface Frame { company: string; generatedBy: string; generatedAt: Date }

const PLUM = '#5B2A5E', INK = '#111111', MUTED = '#555555', LINE = '#BBBBBB';
/** The standard PDF fonts have no naira sign, so it is written NGN there. Excel and the screen show the sign. */
const pdfText = (s: string) => String(s ?? '').replace(/₦/g, 'NGN ').replace(/[·•]/g, '-').replace(/[^\u0000-ÿ–—‘’“”…]/g, '?');
export const naira = (k: number) => Math.round(k) / 100;
export const fmtMoney = (k: number | null | undefined, zeroDash = true) => {
  if (k == null || !Number.isFinite(k)) return '';
  if (k === 0) return zeroDash ? '–' : '0';
  const n = Math.round(Math.abs(k) / 100); const s = n.toLocaleString('en-NG');
  return k < 0 ? `(${s})` : s;
};
const longDate = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const cellText = (col: RCol, v: any) => {
  if (v == null || v === '') return '';
  if (col.type === 'money') return fmtMoney(Number(v));
  if (col.type === 'date') return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? longDate(String(v).slice(0, 10)) : String(v);
  if (col.type === 'pct') return Number(v).toFixed(1) + '%';
  if (col.type === 'int') return String(Number(v));
  return String(v);
};

/** Triconna_BalanceSheet_2026-10-31 style names (specification 19.1). */
export const fileName = (name: string, tail: string, ext: string) => `Triconna_${name.replace(/[^A-Za-z0-9]+/g, '')}_${tail}.${ext}`;

// ───────────────────────── PDF ─────────────────────────

function widths(doc: ReportDoc, total: number): number[] {
  const given = doc.columns.map((c) => c.width ?? (c.type === 'money' ? 0 : c.type === 'date' ? 0 : c.type === 'int' || c.type === 'pct' ? 0 : -1));
  const fixed: number[] = doc.columns.map((c) => (c.type === 'money' ? 95 : c.type === 'date' ? 62 : c.type === 'int' || c.type === 'pct' ? 55 : 0));
  const textCols = given.filter((g) => g === -1).length;
  const used = fixed.reduce((s, f, i) => s + (given[i] > 0 ? given[i] : f), 0);
  const per = textCols ? Math.max(60, (total - used) / textCols) : 0;
  const w = doc.columns.map((c, i) => (given[i] > 0 ? given[i] : fixed[i] || per));
  const sum = w.reduce((a, b) => a + b, 0);
  return sum > total ? w.map((x) => (x * total) / sum) : w;
}

/** Writes one report onto the PDF, starting on a new page. */
export function drawReport(pdf: PDFKit.PDFDocument, doc: ReportDoc, frame: Frame, first = false) {
  const layout = doc.landscape ? 'landscape' : 'portrait';
  if (first) { (pdf as any).options.layout = layout; } else pdf.addPage({ size: 'A4', layout, margin: 40 });
  const left = pdf.page.margins.left; const right = pdf.page.width - pdf.page.margins.right; const bottom = pdf.page.height - 60;
  const total = right - left; const w = widths(doc, total);
  const header = () => {
    pdf.font('Times-Bold').fontSize(12).fillColor(INK).text(pdfText(frame.company.toUpperCase()), left, 40, { width: total, align: 'center' });
    pdf.font('Times-Bold').fontSize(15).fillColor(PLUM).text(pdfText(doc.title), left, pdf.y + 2, { width: total, align: 'center' });
    pdf.font('Times-Roman').fontSize(10).fillColor(INK).text(pdfText(doc.period), left, pdf.y + 1, { width: total, align: 'center' });
    if (doc.subtitle) pdf.text(pdfText(doc.subtitle), left, pdf.y, { width: total, align: 'center' });
    pdf.font('Times-Italic').fontSize(9).fillColor(MUTED).text('All amounts in Nigerian Naira (NGN)', left, pdf.y + 1, { width: total, align: 'center' });
    pdf.moveDown(0.6);
  };
  const head = () => {
    let x = left; const y = pdf.y; pdf.font('Times-Bold').fontSize(9).fillColor(INK);
    doc.columns.forEach((c, i) => { pdf.text(pdfText(c.label), x + 2, y, { width: w[i] - 4, align: c.type && c.type !== 'text' && c.type !== 'date' ? 'right' : 'left' }); x += w[i]; });
    const ny = Math.max(pdf.y, y + 12); pdf.moveTo(left, ny).lineTo(right, ny).lineWidth(0.7).strokeColor(INK).stroke(); pdf.y = ny + 3;
  };
  header(); head();
  for (const r of doc.rows) {
    const bold = ['section', 'sub', 'total'].includes(r.kind ?? '');
    const texts = doc.columns.map((c, i) => (i === 0 && r.indent ? '   '.repeat(r.indent) : '') + pdfText(cellText(c, r.cells[c.key])));
    pdf.font(bold ? 'Times-Bold' : r.kind === 'note' ? 'Times-Italic' : 'Times-Roman').fontSize(9);
    const h = Math.max(...texts.map((t, i) => pdf.heightOfString(t || ' ', { width: w[i] - 4 }))) + 3;
    if (pdf.y + h > bottom) { pdf.addPage({ size: 'A4', layout, margin: 40 }); header(); head(); pdf.font(bold ? 'Times-Bold' : 'Times-Roman').fontSize(9); }
    const y = pdf.y; let x = left;
    if (r.kind === 'total') { pdf.moveTo(left, y - 1).lineTo(right, y - 1).lineWidth(0.4).strokeColor(LINE).stroke(); }
    doc.columns.forEach((c, i) => { pdf.fillColor(INK).text(texts[i], x + 2, y, { width: w[i] - 4, align: c.type && c.type !== 'text' && c.type !== 'date' ? 'right' : 'left' }); x += w[i]; });
    pdf.y = y + h;
  }
  if (doc.checks?.length) {
    pdf.moveDown(0.5); pdf.font('Times-Bold').fontSize(9).fillColor(INK).text('Checks', left, pdf.y);
    for (const c of doc.checks) pdf.font('Times-Roman').fontSize(9).text(pdfText(`${c.ok ? 'OK' : 'CHECK'}: ${c.label}. ${c.detail}`), left, pdf.y);
  }
  for (const n of doc.notes ?? []) { pdf.moveDown(0.3); pdf.font('Times-Italic').fontSize(8.5).fillColor(MUTED).text(pdfText(n), left, pdf.y, { width: total }); }
  if (doc.signoff) signoffLines(pdf, left, total);
}

export function signoffLines(pdf: PDFKit.PDFDocument, left: number, total: number) {
  if (pdf.y > pdf.page.height - 130) pdf.addPage();
  pdf.moveDown(2); pdf.fillColor(INK).font('Times-Roman').fontSize(9);
  const y = pdf.y; const third = total / 3;
  ['Prepared by', 'Reviewed by', 'Approved by'].forEach((t, i) => { const x = left + i * third; pdf.moveTo(x, y + 18).lineTo(x + third - 20, y + 18).lineWidth(0.5).strokeColor(INK).stroke(); pdf.text(t + '            Date', x, y + 21, { width: third - 20 }); });
  pdf.y = y + 40;
}

/** Footers are written last, when the number of pages is known: "Generated from TriOp by … · date · Page x of y". */
export function stampFooters(pdf: PDFKit.PDFDocument, frame: Frame) {
  const range = (pdf as any).bufferedPageRange(); const stamp = frame.generatedAt.toISOString().slice(0, 16).replace('T', ' ');
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i); const y = pdf.page.height - 38; const w = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
    pdf.font('Times-Roman').fontSize(8).fillColor(MUTED);
    const save = pdf.page.margins.bottom; pdf.page.margins.bottom = 0;
    pdf.text(pdfText(`Generated from TriOp by ${frame.generatedBy} · ${stamp} · Page ${i + 1} of ${range.count}`), pdf.page.margins.left, y, { width: w, align: 'center', lineBreak: false });
    pdf.page.margins.bottom = save;
  }
}

export async function renderPdf(docs: ReportDoc[], frame: Frame, extra?: (pdf: PDFKit.PDFDocument) => void): Promise<Buffer> {
  const pdf = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, layout: docs[0]?.landscape ? 'landscape' : 'portrait' });
  const chunks: Buffer[] = []; pdf.on('data', (d: Buffer) => chunks.push(d));
  const done = new Promise<Buffer>((res) => pdf.on('end', () => res(Buffer.concat(chunks))));
  let first = true;
  if (extra) { extra(pdf); first = false; }
  for (const d of docs) { drawReport(pdf, d, frame, first); first = false; }
  stampFooters(pdf, frame); pdf.end();
  return done;
}

// ───────────────────────── Excel ─────────────────────────

/** One sheet per report: the same title rows as the PDF, real numbers, a frozen header row, and totals as formulas. */
export function addSheet(wb: ExcelJS.Workbook, doc: ReportDoc, frame: Frame) {
  const ws = wb.addWorksheet(doc.sheet.slice(0, 31));
  ws.addRow([frame.company.toUpperCase()]).font = { bold: true, size: 12 };
  ws.addRow([doc.title]).font = { bold: true, size: 14, color: { argb: 'FF5B2A5E' } };
  ws.addRow([doc.period]); if (doc.subtitle) ws.addRow([doc.subtitle]);
  ws.addRow(['All amounts in Nigerian Naira (₦)']).font = { italic: true, color: { argb: 'FF555555' } };
  ws.addRow([]);
  const headRow = ws.addRow(doc.columns.map((c) => c.label)); headRow.font = { bold: true };
  headRow.eachCell((c) => { c.border = { bottom: { style: 'thin' } }; });
  const headNo = headRow.number; ws.views = [{ state: 'frozen', ySplit: headNo }];
  let blockStart = headNo + 1;
  for (const r of doc.rows) {
    const rowNo = ws.rowCount + 1;
    const values = doc.columns.map((c, i) => {
      const v = r.cells[c.key];
      if (c.type === 'money') {
        if (r.kind === 'total' && r.sumAbove && rowNo > blockStart) { const col = ws.getColumn(i + 1).letter; return { formula: `SUM(${col}${blockStart}:${col}${rowNo - 1})`, result: v == null ? 0 : naira(Number(v)) }; }
        return v == null || v === '' ? null : naira(Number(v));
      }
      if (c.type === 'int' || c.type === 'pct') return v == null || v === '' ? null : Number(v);
      if (c.type === 'date') return v ? String(v).slice(0, 10) : null;
      return i === 0 && r.indent ? '   '.repeat(r.indent) + (v ?? '') : v ?? null;
    });
    const row = ws.addRow(values as any);
    if (['section', 'sub', 'total'].includes(r.kind ?? '')) row.font = { bold: true };
    doc.columns.forEach((c, i) => { if (c.type === 'money') row.getCell(i + 1).numFmt = '#,##0.00;(#,##0.00);"–"'; if (c.type === 'pct') row.getCell(i + 1).numFmt = '0.0"%"'; });
    if (r.kind === 'total') row.eachCell((c) => { c.border = { top: { style: 'thin' } }; });
    if (['section', 'sub', 'total'].includes(r.kind ?? '')) blockStart = rowNo + 1;
  }
  for (const c of doc.checks ?? []) ws.addRow([`${c.ok ? 'OK' : 'CHECK'}: ${c.label}. ${c.detail}`]);
  for (const n of doc.notes ?? []) ws.addRow([n]).font = { italic: true };
  doc.columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.type === 'money' ? 18 : c.type === 'date' ? 13 : Math.max(14, Math.min(48, c.width ? c.width / 3 : 30)); });
  ws.addRow([]); ws.addRow([`Generated from TriOp by ${frame.generatedBy} · ${frame.generatedAt.toISOString().slice(0, 16).replace('T', ' ')}`]).font = { size: 8, color: { argb: 'FF555555' } };
  return ws;
}

export async function renderXlsx(docs: ReportDoc[], frame: Frame, before?: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook(); wb.creator = 'TriOp'; wb.created = frame.generatedAt;
  if (before) before(wb);
  for (const d of docs) addSheet(wb, d, frame);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ───────────────────────── Official receipt ─────────────────────────

export interface ReceiptData { company: string; receiptNo: string; date: string; client: string; contract: string; plot: string; amount_kobo: number; method: string; bank: string; reference: string; balance_after_kobo: number; price_kobo: number; paid_to_date_kobo: number; issuedBy: string }

/** The official receipt (specification 10.2): one A5-style page. The standard PDF fonts have no naira sign, so it is written NGN. */
export async function renderReceiptPdf(r: ReceiptData): Promise<Buffer> {
  const pdf = new PDFDocument({ size: 'A5', margin: 40 }); const chunks: Buffer[] = []; pdf.on('data', (d: Buffer) => chunks.push(d)); const done = new Promise<Buffer>((res) => pdf.on('end', () => res(Buffer.concat(chunks))));
  const w = pdf.page.width - 80; const money = (k: number) => 'NGN ' + (Math.round(k) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  pdf.font('Times-Bold').fontSize(13).fillColor(INK).text(pdfText(r.company.toUpperCase()), 40, 40, { width: w, align: 'center' });
  pdf.font('Times-Bold').fontSize(17).fillColor(PLUM).text('OFFICIAL RECEIPT', 40, pdf.y + 4, { width: w, align: 'center' });
  pdf.font('Times-Roman').fontSize(10).fillColor(INK).text(pdfText(`No. ${r.receiptNo}`), 40, pdf.y + 2, { width: w, align: 'center' });
  pdf.moveTo(40, pdf.y + 8).lineTo(40 + w, pdf.y + 8).lineWidth(0.6).strokeColor(INK).stroke(); pdf.y += 18;
  const row = (k: string, v: string) => { const y = pdf.y; pdf.font('Times-Bold').fontSize(10).text(k, 40, y, { width: 110 }); pdf.font('Times-Roman').fontSize(10).text(pdfText(v), 155, y, { width: w - 115 }); pdf.y = Math.max(pdf.y, y + 14); };
  row('Date', longDate(r.date)); row('Received from', r.client); row('For', `${r.contract} · ${r.plot}`); row('Amount received', money(r.amount_kobo)); row('Paid by', `${r.method}${r.bank ? ' into ' + r.bank : ''}`); if (r.reference) row('Reference', r.reference);
  pdf.moveDown(0.6); row('Contract price', money(r.price_kobo)); row('Paid to date', money(r.paid_to_date_kobo)); row('Balance remaining', money(r.balance_after_kobo));
  pdf.moveDown(2); pdf.font('Times-Italic').fontSize(9).fillColor(MUTED).text(pdfText(`Thank you. Issued by ${r.issuedBy}. Generated from TriOp ${new Date().toISOString().slice(0, 16).replace('T', ' ')}.`), 40, pdf.y, { width: w, align: 'center' });
  pdf.end(); return done;
}

// ───────────────────────── Payment voucher ─────────────────────────

export interface VoucherData {
  company: string; voucherNo: string; date: string; payee: string; paidFrom: string; method: string; reference: string; refs: string[];
  lines: { description: string; account?: string; estate?: string; amount_kobo: number }[];
  gross_kobo: number; wht_kobo: number; charge_kobo: number; net_kobo: number; narration?: string;
  preparedBy: string; approvedBy: string[]; paidBy?: string; tin?: string; bankDetails?: string;
}

/** The payment voucher (specification 9.3): what was paid, to whom, from which bank, who prepared and approved it, and space to sign. One A4 page. */
export async function renderVoucherPdf(v: VoucherData): Promise<Buffer> {
  const pdf = new PDFDocument({ size: 'A4', margin: 44 }); const chunks: Buffer[] = []; pdf.on('data', (d: Buffer) => chunks.push(d)); const done = new Promise<Buffer>((res) => pdf.on('end', () => res(Buffer.concat(chunks))));
  const w = pdf.page.width - 88; const money = (k: number) => 'NGN ' + (Math.round(k) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  pdf.font('Times-Bold').fontSize(14).fillColor(INK).text(pdfText(v.company.toUpperCase()), 44, 44, { width: w, align: 'center' });
  pdf.font('Times-Bold').fontSize(18).fillColor(PLUM).text('PAYMENT VOUCHER', 44, pdf.y + 4, { width: w, align: 'center' });
  pdf.font('Times-Roman').fontSize(11).fillColor(INK).text(pdfText(`No. ${v.voucherNo}`), 44, pdf.y + 2, { width: w, align: 'center' });
  pdf.moveTo(44, pdf.y + 8).lineTo(44 + w, pdf.y + 8).lineWidth(0.6).strokeColor(INK).stroke(); pdf.y += 20;
  const row = (k: string, val: string) => { if (!val) return; const y = pdf.y; pdf.font('Times-Bold').fontSize(10.5).fillColor(INK).text(k, 44, y, { width: 120 }); pdf.font('Times-Roman').fontSize(10.5).text(pdfText(val), 168, y, { width: w - 124 }); pdf.y = Math.max(pdf.y, y + 16); };
  row('Date', longDate(v.date)); row('Paid to', v.payee); row('TIN', v.tin ?? ''); row('Bank details', v.bankDetails ?? ''); row('Paid from', v.paidFrom); row('Method', v.method); row('Bank reference', v.reference); row('For', v.refs.join(' · '));
  pdf.y += 8;
  // lines
  const x0 = 44, cDesc = w - 120, cAmt = 120;
  const hy = pdf.y; pdf.rect(x0, hy, w, 18).fill(PLUM); pdf.fillColor('#FFFFFF').font('Times-Bold').fontSize(10).text('Description', x0 + 6, hy + 4, { width: cDesc - 10 }); pdf.text('Amount', x0 + cDesc, hy + 4, { width: cAmt - 6, align: 'right' }); pdf.y = hy + 24;
  pdf.fillColor(INK).font('Times-Roman').fontSize(10);
  for (const l of v.lines) {
    const y = pdf.y; const text = [l.description, [l.account, l.estate].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
    pdf.text(pdfText(text), x0 + 6, y, { width: cDesc - 10 }); const h = pdf.y - y; pdf.text(money(l.amount_kobo), x0 + cDesc, y, { width: cAmt - 6, align: 'right' }); pdf.y = y + Math.max(h, 14) + 4;
    pdf.moveTo(x0, pdf.y - 2).lineTo(x0 + w, pdf.y - 2).lineWidth(0.3).strokeColor('#BBBBBB').stroke();
  }
  const tot = (k: string, val: string, bold = false) => { const y = pdf.y; pdf.font(bold ? 'Times-Bold' : 'Times-Roman').fontSize(bold ? 11 : 10).fillColor(INK).text(k, x0 + 6, y, { width: cDesc - 10, align: 'right' }); pdf.text(val, x0 + cDesc, y, { width: cAmt - 6, align: 'right' }); pdf.y = y + (bold ? 18 : 15); };
  pdf.y += 4; tot('Total', money(v.gross_kobo)); if (v.wht_kobo) tot('Less withholding tax', '(' + money(v.wht_kobo) + ')'); if (v.charge_kobo) tot('Bank charge (from the same bank)', money(v.charge_kobo));
  pdf.moveTo(x0 + cDesc - 140, pdf.y).lineTo(x0 + w, pdf.y).lineWidth(0.6).strokeColor(INK).stroke(); pdf.y += 4; tot('Net paid from the bank', money(v.net_kobo), true);
  if (v.narration) { pdf.y += 6; pdf.font('Times-Italic').fontSize(10).fillColor(MUTED).text(pdfText(v.narration), 44, pdf.y, { width: w }); }
  // signatures
  pdf.y = Math.max(pdf.y + 40, 560);
  const sig = (label: string, name: string, x: number) => { pdf.moveTo(x, pdf.y).lineTo(x + 150, pdf.y).lineWidth(0.5).strokeColor(INK).stroke(); pdf.font('Times-Bold').fontSize(9.5).fillColor(INK).text(label, x, pdf.y + 3, { width: 150 }); pdf.font('Times-Roman').fontSize(9.5).text(pdfText(name || ' '), x, pdf.y + 16, { width: 150 }); };
  const y0 = pdf.y; sig('Prepared by', v.preparedBy, 44); pdf.y = y0; sig('Approved by', v.approvedBy.join(', '), 44 + 175); pdf.y = y0; sig('Received by (signature and date)', '', 44 + 350);
  pdf.font('Times-Italic').fontSize(8.5).fillColor(MUTED).text(pdfText(`${v.paidBy ? 'Paid by ' + v.paidBy + '. ' : ''}Generated from TriOp ${new Date().toISOString().slice(0, 16).replace('T', ' ')}.`), 44, 780, { width: w, align: 'center' });
  pdf.end(); return done;
}
