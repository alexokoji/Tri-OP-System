import PDFDocument from 'pdfkit';
import * as QRCode from 'qrcode';
import { decodeEntities } from './templates';

export interface PdfInput {
  company: { name: string; address?: string | null; phone?: string | null; email?: string | null };
  title: string; html: string; code: string; referenceNo?: string | null; issuedAt: Date; verifyUrl: string; status: 'valid' | 'void'; issuedBy?: string | null;
}

const GREEN = '#008C38', INK = '#111111', MUTED = '#555566', LINE = '#cfe0cd';

/** The standard PDF fonts have no naira sign or other non-Latin symbols, so they are written out. */
function pdfText(s: string): string {
  return s.replace(/₦/g, 'NGN ').replace(/[·•]/g, '-').replace(/[^\u0000-ÿ–—‘’“”…]/g, '?');
}

interface Run { text: string; bold: boolean; italic: boolean }
type Block = { kind: 'p' | 'h' | 'li'; runs: Run[]; level?: number; bullet?: string } | { kind: 'hr' } | { kind: 'table'; rows: { cells: string[]; head: boolean }[] };

/** Reads the small subset of HTML that templates may contain into blocks of styled text. */
export function htmlToBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let runs: Run[] = []; let bold = 0, italic = 0; let kind: 'p' | 'h' | 'li' = 'p'; let level = 0; const lists: { ordered: boolean; n: number }[] = []; let bullet = '';
  let table: { rows: { cells: string[]; head: boolean }[] } | null = null; let cell: string | null = null; let row: { cells: string[]; head: boolean } | null = null; let isHead = false;
  const flush = () => {
    const text = runs.map((r) => r.text).join('').trim();
    if (text) blocks.push({ kind, runs: trimRuns(runs), level, bullet });
    runs = []; kind = 'p'; level = 0; bullet = '';
  };
  const re = /<(\/?)([a-z0-9]+)[^>]*>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[3] !== undefined) {
      const t = decodeEntities(m[3]).replace(/\s+/g, ' ');
      if (cell !== null) cell += t; else if (t.trim() || runs.length) runs.push({ text: t, bold: bold > 0 || kind === 'h', italic: italic > 0 });
      continue;
    }
    const close = m[1] === '/'; const tag = m[2].toLowerCase();
    switch (tag) {
      case 'b': case 'strong': bold += close ? -1 : 1; break;
      case 'i': case 'em': italic += close ? -1 : 1; break;
      case 'br': if (cell !== null) cell += '\n'; else runs.push({ text: '\n', bold: false, italic: false }); break;
      case 'p': case 'div': case 'small': if (tag !== 'small') flush(); break;
      case 'h1': case 'h2': case 'h3': case 'h4': flush(); if (!close) { kind = 'h'; level = Number(tag[1]); } break;
      case 'ul': case 'ol': flush(); if (!close) lists.push({ ordered: tag === 'ol', n: 0 }); else lists.pop(); break;
      case 'li': flush(); if (!close) { kind = 'li'; const l = lists[lists.length - 1]; bullet = l?.ordered ? `${++l.n}.` : '-'; } break;
      case 'hr': flush(); blocks.push({ kind: 'hr' }); break;
      case 'table': flush(); if (!close) table = { rows: [] }; else if (table) { blocks.push({ kind: 'table', rows: table.rows }); table = null; } break;
      case 'thead': isHead = !close; break;
      case 'tr': if (!close) row = { cells: [], head: isHead }; else if (row && table) { table.rows.push(row); row = null; } break;
      case 'td': case 'th': if (!close) { cell = ''; if (tag === 'th' && row) row.head = true; } else if (cell !== null && row) { row.cells.push(cell.trim()); cell = null; } break;
      default: break;
    }
  }
  flush();
  return blocks;
}

function trimRuns(runs: Run[]): Run[] {
  const out = runs.map((r) => ({ ...r }));
  while (out.length && !out[0].text.trim()) out.shift();
  while (out.length && !out[out.length - 1].text.trim()) out.pop();
  if (out.length) { out[0].text = out[0].text.replace(/^\s+/, ''); out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, ''); }
  return out;
}

export async function renderDocumentPdf(input: PdfInput): Promise<Buffer> {
  const qr = await QRCode.toBuffer(input.verifyUrl, { type: 'png', margin: 1, width: 240, errorCorrectionLevel: 'M' });
  const doc = new PDFDocument({ size: 'A4', margins: { top: 54, bottom: 72, left: 54, right: 54 }, bufferPages: true, info: { Title: pdfText(input.title), Author: pdfText(input.company.name), Subject: `Verification code ${input.code}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const left = doc.page.margins.left, width = doc.page.width - left - doc.page.margins.right;

  // Letterhead: company on the left, QR code and its code on the right
  doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(18).text(pdfText(input.company.name), left, 54, { width: width - 110 });
  doc.fillColor(MUTED).font('Helvetica').fontSize(9);
  for (const line of [input.company.address, input.company.phone, input.company.email].filter(Boolean) as string[]) doc.text(pdfText(line), left, doc.y, { width: width - 110 });
  doc.image(qr, left + width - 84, 50, { width: 84, height: 84 });
  doc.fillColor(MUTED).fontSize(8).text(input.code, left + width - 100, 136, { width: 116, align: 'center' });
  doc.moveTo(left, 150).lineTo(left + width, 150).lineWidth(1.5).strokeColor(GREEN).stroke();
  doc.y = 168;

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(15).text(pdfText(input.title), left, doc.y, { width });
  doc.moveDown(0.8);

  for (const b of htmlToBlocks(input.html)) {
    if (b.kind === 'hr') { doc.moveTo(left, doc.y + 4).lineTo(left + width, doc.y + 4).lineWidth(0.5).strokeColor(LINE).stroke(); doc.moveDown(0.8); continue; }
    if (b.kind === 'table') { drawTable(doc, b.rows, left, width); continue; }
    const size = b.kind === 'h' ? ({ 1: 16, 2: 14, 3: 12.5, 4: 11.5 } as Record<number, number>)[b.level ?? 3] ?? 12 : 11;
    const indent = b.kind === 'li' ? 16 : 0;
    if (b.kind === 'li') doc.font('Helvetica').fontSize(size).fillColor(INK).text(b.bullet ?? '-', left, doc.y, { width: 14, continued: false, lineBreak: false });
    const startY = doc.y;
    if (b.kind === 'li') doc.y = startY;
    const runs = b.runs;
    runs.forEach((r, i) => {
      doc.font(r.bold ? (r.italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : r.italic ? 'Helvetica-Oblique' : 'Helvetica').fontSize(size).fillColor(INK);
      const last = i === runs.length - 1;
      doc.text(pdfText(r.text), i === 0 ? left + indent : undefined, i === 0 ? doc.y : undefined, { width: width - indent, continued: !last, lineGap: 2 });
    });
    doc.moveDown(0.7);
  }

  // Footer on every page: code, register number, issue date and the verification address
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    const y = doc.page.height - 58;
    doc.moveTo(left, y - 6).lineTo(left + width, y - 6).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.fillColor(MUTED).font('Helvetica').fontSize(8)
      .text(pdfText(`Reference ${input.code}${input.referenceNo ? ' · ' + input.referenceNo : ''} · Issued ${input.issuedAt.toISOString().slice(0, 10)}${input.issuedBy ? ' by ' + input.issuedBy : ''}`), left, y, { width, lineBreak: false })
      .text(pdfText(`Verify this document: scan the QR code or visit ${input.verifyUrl}`), left, y + 12, { width, lineBreak: false })
      .text(`Page ${i - range.start + 1} of ${range.count}`, left, y + 24, { width, align: 'right', lineBreak: false });
    if (input.status === 'void') {
      doc.save().rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] }).fillColor('#b00020').opacity(0.18).font('Helvetica-Bold').fontSize(90)
        .text('VOID', 0, doc.page.height / 2 - 50, { width: doc.page.width, align: 'center', lineBreak: false }).restore();
    }
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}

function drawTable(doc: PDFKit.PDFDocument, rows: { cells: string[]; head: boolean }[], left: number, width: number) {
  if (!rows.length) return;
  const cols = Math.max(...rows.map((r) => r.cells.length));
  const cw = width / cols;
  doc.fontSize(10);
  for (const r of rows) {
    doc.font(r.head ? 'Helvetica-Bold' : 'Helvetica');
    const h = Math.max(...r.cells.map((c) => doc.heightOfString(pdfText(c), { width: cw - 10 })), 12) + 8;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
    const y = doc.y;
    r.cells.forEach((c, i) => {
      doc.rect(left + i * cw, y, cw, h).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.fillColor(INK).text(pdfText(c), left + i * cw + 5, y + 4, { width: cw - 10 });
    });
    doc.y = y + h;
  }
  doc.moveDown(0.8);
}
