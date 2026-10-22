import { parse } from 'csv-parse/sync';

/** Reading the CSV files used to bring past CAVE results and training records into Tri-OP (LND-10). Pure functions, no database. */

export type ImportKind = 'results' | 'training';
export const MAX_IMPORT_ROWS = 5000;

const ALIASES: Record<string, string[]> = {
  email: ['email', 'staff email', 'work email', 'e-mail'],
  employee_no: ['employee no', 'employee number', 'employee_no', 'staff no', 'staff number', 'staff id', 'emp no'],
  name: ['name', 'staff name', 'employee', 'full name', 'employee name', 'staff'],
  exam: ['exam', 'assessment', 'test', 'exam title', 'assessment title', 'cave exam', 'paper'],
  training: ['training', 'training title', 'course', 'programme', 'program', 'title', 'training programme'],
  programme: ['programme', 'program', 'programme title', 'theme'],
  quarter: ['quarter', 'period', 'qtr'],
  score: ['score', 'mark', 'marks', 'result', 'percentage', 'scored'],
  max_score: ['max score', 'max_score', 'out of', 'total', 'maximum', 'total marks', 'max'],
  pass_mark: ['pass mark', 'pass_mark', 'pass'],
  date: ['date', 'sat on', 'date sat', 'exam date', 'sat_on', 'held on'],
  completed_on: ['completed on', 'completed', 'completion date', 'date completed', 'date', 'completed_on'],
  hours: ['hours', 'duration', 'training hours'],
  provider: ['provider', 'facilitator', 'trainer', 'institution'],
  notes: ['notes', 'note', 'remarks', 'comment', 'comments'],
};

const clean = (h: string) => h.replace(/^﻿/, '').trim().toLowerCase().replace(/[_\s]+/g, ' ');

export interface RawRow { row: number; [k: string]: string | number }

/** Reads CSV text into rows keyed by our own column names, whatever the file calls them (see ALIASES). Row numbers count the header as row 1. */
export function readCsv(text: string, kind: ImportKind): { rows: RawRow[]; columns: string[]; unknown: string[] } {
  let records: string[][];
  try { records = parse(text.replace(/^﻿/, ''), { relax_column_count: true, skip_empty_lines: true, trim: true, bom: true }) as string[][]; }
  catch (e: any) { throw new Error(`The file could not be read as CSV: ${e.message}`); }
  if (records.length < 2) throw new Error('The file needs a header row and at least one row of data');
  const head = records[0].map(clean);
  const wantTitle = kind === 'results' ? 'exam' : 'training';
  const map: (string | null)[] = head.map((h) => {
    if (kind === 'training' && ALIASES.completed_on.includes(h)) return 'completed_on';
    if (kind === 'results' && ALIASES.date.includes(h)) return 'date';
    for (const [key, names] of Object.entries(ALIASES)) {
      if (key === 'date' || key === 'completed_on') continue;
      if (key === 'programme' && kind === 'training') continue;                    // for training the programme column is the title
      if (key === 'training' && kind === 'results') continue;
      if (names.includes(h)) return key;
    }
    return null;
  });
  const columns = [...new Set(map.filter((m): m is string => !!m))];
  const unknown = head.filter((_, i) => !map[i]);
  const rows: RawRow[] = records.slice(1).map((r, i) => {
    const o: RawRow = { row: i + 2 };
    map.forEach((k, c) => { if (k && o[k] === undefined && r[c] !== undefined && r[c] !== '') o[k] = r[c]; });
    return o;
  });
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(`At most ${MAX_IMPORT_ROWS} rows can be imported at once; split the file`);
  if (!columns.some((c) => ['email', 'employee_no', 'name'].includes(c))) throw new Error('The file needs a column that says who each row is for: Email, Employee number or Name');
  if (!columns.includes(wantTitle)) throw new Error(kind === 'results' ? 'The file needs an Exam (or Assessment) column' : 'The file needs a Training (or Course) column');
  if (kind === 'results' && !columns.includes('score')) throw new Error('The file needs a Score column');
  return { rows, columns, unknown };
}

/** 2025-Q3, Q3 2025, 2025 Q3 or a date inside the quarter. */
export function toQuarter(v: unknown, date?: string | null): string | null {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})\s*-?\s*Q([1-4])$/i.exec(s); if (m) return `${m[1]}-Q${m[2]}`;
  m = /^Q([1-4])\s*[-/ ]?\s*(\d{4})$/i.exec(s); if (m) return `${m[2]}-Q${m[1]}`;
  if (!s && date) return `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
  return null;
}

/** YYYY-MM-DD, DD/MM/YYYY or DD-MM-YYYY (day first, as it is written in Nigeria) to YYYY-MM-DD; null when it is not a real date. */
export function toDate(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let y: number, mo: number, d: number, m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** "72", "72%" or "72.5" to a number; null when it is not one. */
export function toNumber(v: unknown): number | null {
  const s = String(v ?? '').trim().replace(/%$/, '').replace(/,/g, '');
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/** The sample file offered for download. */
export const TEMPLATES: Record<ImportKind, string> = {
  results: 'Email,Exam,Quarter,Score,Max score,Date,Programme\nsales1@triconna.demo,CAVE Q3 2025,2025-Q3,68,100,2025-09-26,CAVE 2025 Q3\nstaff@triconna.demo,CAVE Q3 2025,2025-Q3,54,100,2025-09-26,CAVE 2025 Q3\n',
  training: 'Email,Training,Quarter,Completed on,Score,Hours,Provider,Notes\nsales1@triconna.demo,Customer care basics,2025-Q2,2025-05-16,82,6,CIDA,Attended all sessions\nstaff@triconna.demo,Fire safety,2025-Q2,2025-06-02,,2,External trainer,\n',
};
