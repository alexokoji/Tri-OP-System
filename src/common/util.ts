import { BadRequestException } from '@nestjs/common';

/** Normalises a Nigerian phone number to E.164 (+234…); strips the "p:" prefix seen in legacy sheets. */
export function normalizePhone(raw?: string | null): string | null {
  if (!raw) return null;
  let s = String(raw).trim().replace(/^p:/i, '').replace(/[\s\-().]/g, '');
  if (!s) return null;
  if (s.startsWith('+')) return /^\+\d{8,15}$/.test(s) ? s : null;
  if (s.startsWith('00')) s = '+' + s.slice(2);
  else if (s.startsWith('234')) s = '+' + s;
  else if (s.startsWith('0')) s = '+234' + s.slice(1);
  else if (/^\d{10}$/.test(s)) s = '+234' + s;
  else s = '+' + s;
  return /^\+\d{8,15}$/.test(s) ? s : null;
}

export const normalizeEmail = (e?: string | null) => (e ? e.trim().toLowerCase() : null);

/** Financial year named by the calendar year it ends in (start month 7 → 1 Jul 2026 – 30 Jun 2027 is FY2027). */
export function fiscalYear(date: string | Date, startMonth: number): number {
  const d = typeof date === 'string' ? new Date(date + 'T00:00:00Z') : date;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  return startMonth === 1 ? y : m >= startMonth ? y + 1 : y;
}

export function periodBounds(date: string, startMonth: number) {
  const d = new Date(date + 'T00:00:00Z');
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const start = new Date(Date.UTC(y, m, 1));
  const end = new Date(Date.UTC(y, m + 1, 0));
  const monthIndex = ((m + 1 - startMonth + 12) % 12) + 1;
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  return { fy: fiscalYear(date, startMonth), monthIndex, start: iso(start), end: iso(end) };
}

export const today = () => new Date().toISOString().slice(0, 10);

export function assertKobo(n: unknown, field = 'amount_kobo'): number {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new BadRequestException(`${field} must be a non-negative integer number of kobo`);
  }
  return n;
}

export function pageOf(q: { page?: number; page_size?: number }) {
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const size = Math.min(Math.max(Math.trunc(n(q.page_size, 25)), 1), 200);
  const page = Math.max(Math.trunc(n(q.page, 1)), 1);
  return { limit: size, offset: (page - 1) * size, page, size };
}

/** Tiny CSV parser (quoted fields, commas, newlines) for lead / data imports. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQ = false;
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** Short department codes used in staff IDs (TR-SLS-FSTA-012). Departments with other names get the first three letters. */
const DEPT_CODES: Record<string, string> = { marketing: 'MKT', finance: 'FIN', 'customer experience': 'CMX', 'realtors development': 'RGD', director: 'DIR', directors: 'DIR', executive: 'DIR', operations: 'OPS', sales: 'SLS', hr: 'HRM', 'human resources': 'HRM' };
export const defaultDeptCode = (name: string) => DEPT_CODES[name.trim().toLowerCase()] ?? name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase();
