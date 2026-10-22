import { BadRequestException } from '@nestjs/common';
import { parse as parseCsvSync } from 'csv-parse/sync';
import * as ExcelJS from 'exceljs';

export type Row = Record<string, string>;
export interface Sheet { name: string; header: string[]; rows: Row[]; rowNos: number[] }

/** "Plot No." becomes plot_no. Headers from spreadsheets vary, so every importer matches on these simplified names. */
export const keyOf = (h: string) => String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

function cellText(v: any): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v) return (v.richText as any[]).map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return cellText(v.text);
    if ('error' in v) return '';
    return '';
  }
  return String(v).trim();
}

/** Reads a CSV or Excel file into sheets of rows keyed by simplified header names. Blank rows are dropped. Excel files give one sheet per tab. */
export async function readTable(file: { originalname: string; buffer: Buffer } | undefined): Promise<Sheet[]> {
  if (!file?.buffer?.length) throw new BadRequestException('Choose a CSV or Excel file');
  const name = file.originalname.toLowerCase();
  const isZip = file.buffer[0] === 0x50 && file.buffer[1] === 0x4b;
  if (name.endsWith('.xlsx') || isZip) {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(file.buffer as any); } catch { throw new BadRequestException('That Excel file could not be read. Save it as .xlsx or CSV and try again.'); }
    const sheets: Sheet[] = [];
    wb.eachSheet((ws) => {
      const grid: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row, n) => { const cells: string[] = []; for (let c = 1; c <= row.cellCount; c++) cells.push(cellText(row.getCell(c).value)); grid[n] = cells; });
      sheets.push(toSheet(ws.name, grid));
    });
    return sheets.filter((s) => s.header.length);
  }
  if (name.endsWith('.xls')) throw new BadRequestException('Old .xls files are not supported. Save the file as .xlsx or CSV.');
  let records: string[][];
  try {
    records = parseCsvSync(file.buffer.toString('utf8').replace(/^﻿/, ''), { relax_column_count: true, skip_empty_lines: true, bom: true, trim: true, relax_quotes: true }) as string[][];
  } catch (e: any) { throw new BadRequestException(`That CSV could not be read: ${e.message}`); }
  const grid: string[][] = [[]]; records.forEach((r, i) => { grid[i + 1] = r.map((x) => String(x ?? '').trim()); });
  return [toSheet('Sheet1', grid)];
}

function toSheet(name: string, grid: string[][]): Sheet {
  // The header is the first row with at least two filled cells (spreadsheets often have a title above it)
  let h = grid.findIndex((r) => r && r.filter((x) => x).length >= 2);
  if (h < 0) h = grid.findIndex((r) => r && r.some((x) => x));
  if (h < 0) return { name, header: [], rows: [], rowNos: [] };
  const header = grid[h].map(keyOf);
  const rows: Row[] = [], rowNos: number[] = [];
  for (let i = h + 1; i < grid.length; i++) {
    const r = grid[i]; if (!r || !r.some((x) => x)) continue;
    const o: Row = {}; header.forEach((k, j) => { if (k && o[k] === undefined) o[k] = r[j] ?? ''; });
    rows.push(o); rowNos.push(i);
  }
  return { name, header: header.filter(Boolean), rows, rowNos };
}

/** The first non-empty value among the given header names. */
export const pick = (r: Row, ...names: string[]) => { for (const n of names) { const v = r[n]; if (v !== undefined && v !== '') return v; } return ''; };

/** Naira text to kobo: "₦1,500,000", "1500000.50", "N2.5m" → integer kobo; null when it is not an amount. */
export function koboOf(text: string): number | null {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || /^(-|n\/a|na|nil|none)$/.test(t)) return t ? 0 : null;
  const m = t.replace(/[,₦\s]|ngn|^n(?=\d)/g, '').match(/^(-?\d+(?:\.\d+)?)(k|m|b)?$/);
  if (!m) return null;
  const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : m[2] === 'b' ? 1e9 : 1;
  return Math.round(Number(m[1]) * mult * 100);
}

/** 2026-10-21, 21/10/2026 and 21-Oct-2026 → "2026-10-21"; Excel serial numbers too. */
export function dateOf(text: string): string | null {
  const t = String(text ?? '').trim(); if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return valid(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); if (m) return valid(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = t.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})[ -,]*(\d{2,4})$/);
  if (m) { const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].slice(0, 3).toLowerCase()); if (mon >= 0) return valid(+m[3] < 100 ? 2000 + +m[3] : +m[3], mon + 1, +m[1]); }
  if (/^\d{5}$/.test(t)) { const d = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000); return d.toISOString().slice(0, 10); }
  return null;
}
function valid(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
}

/** "20 & 25" → ["20", "25"]. The allocation sheet puts several plots in one cell; each becomes its own row. */
export function splitCell(text: string, commas = true): string[] {
  return String(text ?? '').split(commas ? /\s*(?:&|\+|\band\b|,|;|\n)\s*/i : /\s*(?:&|\+|\band\b|;|\n)\s*/i).map((s) => s.trim()).filter(Boolean);
}

export function truthy(text: string): boolean {
  const t = String(text ?? '').trim().toLowerCase();
  return !!t && !/^(no|n|false|0|nil|none|pending|not yet|-|x?no)$/.test(t);
}

export function csvEscape(v: unknown): string {
  const s = v == null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (cols: string[], rows: Record<string, unknown>[]) => '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvEscape(r[c])).join(','))].join('\r\n') + '\r\n';

export async function toXlsx(sheetName: string, cols: string[], rows: Record<string, unknown>[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook(); wb.created = new Date();
  const ws = wb.addWorksheet(sheetName.slice(0, 30));
  ws.columns = cols.map((c) => ({ header: c, key: c, width: Math.min(40, Math.max(12, c.length + 4)) }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(Object.fromEntries(cols.map((c) => [c, r[c] instanceof Date ? (r[c] as Date).toISOString() : typeof r[c] === 'object' && r[c] !== null ? JSON.stringify(r[c]) : r[c]])));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}
