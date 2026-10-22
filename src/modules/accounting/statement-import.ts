import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { parse as parseCsv } from 'csv-parse/sync';
import * as ExcelJS from 'exceljs';

/** Bank statement files (CSV or Excel) turned into rows of text, a column mapping, and clean transactions. */

export interface ParsedFile { kind: 'csv' | 'xlsx'; headers: string[]; rows: string[][]; header_row: number; sheet?: string }
export interface Mapping {
  date: string; description: string; reference?: string; balance?: string;
  /** one signed amount column, or separate debit and credit columns */
  amount?: string; debit?: string; credit?: string;
  /** true when the file shows money out as positive amounts */
  invert?: boolean;
  date_format?: 'DMY' | 'MDY' | 'YMD';
}
export interface StatementLine { row: number; txn_date: string; description: string; reference: string | null; amount_kobo: number; balance_kobo: number | null }
export interface LineError { row: number; message: string }

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

const cellText = (v: any): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r: any) => r.text).join('');
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return cellText(v.text);
    return '';
  }
  return String(v).trim();
};

/** Reads a CSV or Excel file into rows of text. The header row is the first row with at least two non-empty cells that contains letters, unless one is given. */
export async function readStatement(buffer: Buffer, fileName: string, opts: { header_row?: number; sheet?: string } = {}): Promise<ParsedFile> {
  const isXlsx = /\.xlsx$/i.test(fileName) || (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b);
  let rows: string[][];
  let sheetName: string | undefined;
  if (isXlsx) {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buffer as any); } catch { throw new BadRequestException('That Excel file could not be read. Save it as .xlsx or CSV and try again.'); }
    const ws = (opts.sheet ? wb.getWorksheet(opts.sheet) : undefined) ?? wb.worksheets[0];
    if (!ws) throw new BadRequestException('The Excel file has no sheets');
    sheetName = ws.name;
    rows = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const out: string[] = [];
      for (let c = 1; c <= row.cellCount; c++) out.push(cellText(row.getCell(c).value));
      rows.push(out);
    });
  } else {
    if (/\.xls$/i.test(fileName)) throw new BadRequestException('Old .xls files are not supported. Save the statement as .xlsx or CSV.');
    try {
      rows = parseCsv(buffer.toString('utf8'), { bom: true, relax_column_count: true, skip_empty_lines: true, trim: true, relax_quotes: true }) as string[][];
    } catch (e: any) { throw new BadRequestException(`That CSV could not be read: ${e.message}`); }
  }
  rows = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  if (!rows.length) throw new BadRequestException('The file is empty');
  const looksLikeHeader = (r: string[]) => r.filter((c) => String(c).trim()).length >= 2 && r.some((c) => /[A-Za-z]/.test(c));
  const idx = opts.header_row !== undefined ? opts.header_row - 1 : Math.max(0, rows.findIndex(looksLikeHeader));
  if (idx < 0 || idx >= rows.length) throw new BadRequestException('The header row is outside the file');
  const headers = rows[idx].map((h, i) => (String(h).trim() || `Column ${i + 1}`));
  return { kind: isXlsx ? 'xlsx' : 'csv', headers, rows: rows.slice(idx + 1).map((r) => headers.map((_, i) => String(r[i] ?? '').trim())), header_row: idx + 1, sheet: sheetName };
}

/** Best guess at which column is which, from the header names. */
export function suggestMapping(headers: string[]): Partial<Mapping> {
  const find = (re: RegExp, not?: RegExp) => headers.find((h) => re.test(h) && !(not && not.test(h)));
  const m: Partial<Mapping> = {
    date: find(/trans(action)?\s*date|posting\s*date|post\s*date|value\s*date|^date$|date/i),
    description: find(/narrat|descri|particular|detail|remark/i),
    reference: find(/reference|ref\.?\b|cheque|chq|txn\s*id|transaction\s*id|session/i),
    balance: find(/balance/i),
    debit: find(/debit|withdraw|money\s*out|^dr\b/i),
    credit: find(/credit|deposit|money\s*in|^cr\b/i),
  };
  if (!m.debit || !m.credit) { delete m.debit; delete m.credit; m.amount = find(/^amount|amount$|^value$/i, /balance/i); }
  for (const k of Object.keys(m) as (keyof Mapping)[]) if (!m[k]) delete m[k];
  return m;
}

export function parseAmountKobo(raw: string): number | null {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bDR\b|\bD$/i.test(s)) neg = true;
  s = s.replace(/\b(CR|DR)\b/gi, '').replace(/[₦N$,\s]/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const kobo = Math.round(Number(s) * 100);
  return neg ? -kobo : kobo;
}

export function parseDate(raw: string, fmt: 'DMY' | 'MDY' | 'YMD' = 'DMY'): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const iso = (y: number, m: number, d: number) => {
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null;
    return dt.toISOString().slice(0, 10);
  };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-\s/.]([A-Za-z]{3,9})[-\s/.,]*(\d{2,4})$/);
  const monthNo = m ? (MONTHS[m[2].toLowerCase().slice(0, 4)] ?? MONTHS[m[2].toLowerCase().slice(0, 3)]) : undefined;
  if (m && monthNo) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    return iso(y, monthNo, +m[1]);
  }
  m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
  if (m) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    if (fmt === 'MDY') return iso(y, +m[1], +m[2]);
    if (fmt === 'YMD') return null;
    return iso(y, +m[2], +m[1]);
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) {                       // Excel serial day number
    const dt = new Date(Math.round((Number(s) - 25569) * 86400000));
    return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  return null;
}

/** Applies the mapping to every row; returns the lines that could be read and the reasons for the ones that could not. */
export function mapRows(file: ParsedFile, mapping: Mapping): { lines: StatementLine[]; errors: LineError[] } {
  const col = (name?: string) => (name ? file.headers.indexOf(name) : -1);
  const need = (name: string | undefined, label: string) => {
    if (!name) throw new BadRequestException(`Choose which column holds the ${label}`);
    const i = col(name);
    if (i < 0) throw new BadRequestException(`The column "${name}" (${label}) is not in the file`);
    return i;
  };
  const iDate = need(mapping.date, 'date'), iDesc = need(mapping.description, 'description');
  const iRef = col(mapping.reference), iBal = col(mapping.balance);
  let iAmt = -1, iDr = -1, iCr = -1;
  if (mapping.amount) iAmt = need(mapping.amount, 'amount');
  else if (mapping.debit || mapping.credit) { iDr = col(mapping.debit); iCr = col(mapping.credit); if (iDr < 0 && iCr < 0) throw new BadRequestException('Choose the debit and credit columns'); }
  else throw new BadRequestException('Choose the amount column, or the debit and credit columns');
  const lines: StatementLine[] = []; const errors: LineError[] = [];
  file.rows.forEach((r, n) => {
    const row = file.header_row + n + 1;
    const date = parseDate(r[iDate], mapping.date_format ?? 'DMY');
    if (!date) { errors.push({ row, message: `Date "${r[iDate]}" was not understood` }); return; }
    const desc = r[iDesc]?.trim();
    if (!desc) { errors.push({ row, message: 'The description is empty' }); return; }
    let amount: number | null;
    if (iAmt >= 0) { amount = parseAmountKobo(r[iAmt]); if (amount !== null && mapping.invert) amount = -amount; }
    else {
      const dr = iDr >= 0 ? parseAmountKobo(r[iDr]) : null, cr = iCr >= 0 ? parseAmountKobo(r[iCr]) : null;
      amount = dr === null && cr === null ? null : Math.abs(cr ?? 0) - Math.abs(dr ?? 0);
    }
    if (amount === null) { errors.push({ row, message: 'The amount was not understood' }); return; }
    if (amount === 0) { errors.push({ row, message: 'The amount is zero' }); return; }
    lines.push({ row, txn_date: date, description: desc.slice(0, 300), reference: iRef >= 0 && r[iRef] ? r[iRef].slice(0, 120) : null, amount_kobo: amount, balance_kobo: iBal >= 0 ? parseAmountKobo(r[iBal]) : null });
  });
  return { lines, errors };
}

/**
 * Duplicate protection: the same account, date, amount, description and reference give the same fingerprint, so importing a file again
 * (or an overlapping file) never creates the line twice. Two genuinely identical lines in one file are told apart by their order.
 */
export function fingerprints(accountId: string, lines: StatementLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = [accountId, l.txn_date, l.amount_kobo, l.description.toLowerCase().replace(/\s+/g, ' '), (l.reference ?? '').toLowerCase()].join('|');
    const n = seen.get(base) ?? 0; seen.set(base, n + 1);
    return createHash('sha1').update(`${base}|${n}`).digest('hex');
  });
}
