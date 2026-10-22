import { BadRequestException, Injectable, NotFoundException, OnModuleInit, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { parse as parseCsv } from 'csv-parse/sync';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { localTime } from './attendance.service';

export interface ImportMapping { employee?: string; datetime?: string; date?: string; time?: string; direction?: string; device?: string }
export interface ImportInput { file_ref: string; dry_run?: boolean; mode?: 'office' | 'remote' | 'field'; mapping?: ImportMapping }

type Cell = string | number | Date | null | undefined;
const MAX_ROWS = 50000;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Column names biometric devices and their software commonly use, in the order they are tried. */
const SYNONYMS: Record<keyof ImportMapping, string[]> = {
  employee: ['employee no', 'employee number', 'employee id', 'emp no', 'emp id', 'emp code', 'employee code', 'staff no', 'staff id', 'staff number', 'person id', 'user id', 'userid', 'badge', 'badge no', 'card no', 'enroll no', 'id', 'no'],
  datetime: ['timestamp', 'date time', 'datetime', 'punch time', 'punch date time', 'check time', 'checktime', 'log time', 'time stamp', 'event time', 'transaction time', 'clock time'],
  date: ['date', 'punch date', 'log date', 'work date', 'day'],
  time: ['time', 'punch', 'punch in out time', 'log time of day', 'clock'],
  direction: ['direction', 'in out', 'inout', 'state', 'status', 'punch type', 'check type', 'type', 'event', 'punch state', 'attendance status'],
  device: ['device', 'device name', 'device id', 'terminal', 'terminal id', 'machine', 'location', 'reader', 'door'],
};

/** Turns the many shapes of a date or time cell into wall-clock parts (the device writes local time). */
export function parseStamp(v: Cell): { date?: string; minutes?: number; seconds?: number } | null {
  if (v === null || v === undefined || v === '') return null;
  const parts = (d: Date) => ({ date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), seconds: d.getUTCSeconds() });
  if (v instanceof Date) return isNaN(v.getTime()) ? null : parts(v);
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) return parts(new Date(Math.round((v - 25569) * 864e5)));          // Excel serial day
    if (v > 0 && v < 1) { const m = Math.round(v * 1440); return { minutes: m, seconds: Math.round(v * 86400) % 60 }; }
    return null;
  }
  const s = String(v).trim();
  let date: string | undefined, rest = s;
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(.*))?$/.exec(s);
  if (m) { date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; rest = m[4] ?? ''; }
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[T\s]+(.*))?$/.exec(s))) {
    let a = Number(m[1]), b = Number(m[2]); const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (a <= 12 && b > 12) [a, b] = [b, a];          // 10/25/2026 is month first; otherwise day first (DD/MM/YYYY)
    date = `${y}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`; rest = m[4] ?? '';
  }
  let minutes: number | undefined, seconds = 0;
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(am|pm)?\s*(?:z|[+-]\d{2}:?\d{2})?$/i.exec(rest.trim());
  if (rest.trim() && !t) return null;
  if (t) {
    let h = Number(t[1]); const mi = Number(t[2]); seconds = Number(t[3] ?? 0);
    if (t[4]) { const pm = t[4].toLowerCase() === 'pm'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    if (h > 23 || mi > 59) return null;
    minutes = h * 60 + mi;
  }
  if (!date && minutes === undefined) return null;
  if (date) { const d = new Date(date + 'T00:00:00Z'); if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) return null; }
  return { date, minutes, seconds };
}

const directionOf = (v: Cell): 'in' | 'out' | null => {
  const s = norm(String(v ?? ''));
  if (!s) return null;
  if (/^(0|i|in|c in|check in|checkin|clock in|clockin|entry|enter|arrive|arrival|duty on|on duty)$/.test(s) || /\bin\b/.test(s) && !/\bout\b/.test(s)) return 'in';
  if (/^(1|o|out|c out|check out|checkout|clock out|clockout|exit|leave|departure|duty off|off duty)$/.test(s) || /\bout\b/.test(s)) return 'out';
  return null;
};

interface ParsedRow { row: number; cells: Record<string, Cell> }
interface Plan { employee_id: string; user_id: string | null; employee_no: string; name: string; date: string; clock_in: string; clock_out: string | null; late_minutes: number; flags: string[];
  action: 'create' | 'update' | 'unchanged'; existing_id?: string }

/**
 * HR-06 Biometric import. A device log (CSV or Excel) of punches is matched to staff by employee number and turned into attendance
 * records: the first punch of the day is the clock-in and the last the clock-out (or the In/Out column when the device gives one), and
 * lateness is measured against the resumption time. Each raw punch is stored once, so importing the same log again changes nothing.
 * A dry run reports what would happen without saving.
 */
@Injectable()
export class BiometricImportService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private files: FilesService, private policy: PolicyService) {}

  onModuleInit() {
    this.files.registerOwner('attendance_import', async (user) => this.policy.can(user, 'hr', 'edit'));
  }

  private async settings() {
    const s = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    return { work_start: String(s.work_start ?? '08:30'), grace: Number(s.late_grace_minutes ?? 0), offset: Number(s.utc_offset_minutes ?? 60) };
  }

  // ───────── Reading the file ─────────

  private async readCells(buf: Buffer, name: string): Promise<{ headers: string[]; rows: ParsedRow[] }> {
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    let table: Cell[][];
    if (ext === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      try { await wb.xlsx.load(buf as any); } catch { throw new UnprocessableEntityException('That Excel file could not be read. Save it as .xlsx or CSV and try again.'); }
      const ws = wb.worksheets[0];
      if (!ws) throw new UnprocessableEntityException('The workbook has no sheets');
      table = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const out: Cell[] = [];
        row.eachCell({ includeEmpty: true }, (c, col) => {
          let v: any = c.value;
          if (v && typeof v === 'object' && !(v instanceof Date)) v = 'result' in v ? v.result : 'richText' in v ? v.richText.map((r: any) => r.text).join('') : 'text' in v ? v.text : String(v);
          out[col - 1] = v as Cell;
        });
        table.push(out);
      });
    } else if (ext === 'xls') {
      throw new UnprocessableEntityException('Old .xls files are not supported. Save the log as .xlsx or CSV.');
    } else {
      const text = buf.toString('utf8').replace(/^﻿/, '');
      const first = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
      const delimiter = [',', '\t', ';', '|'].map((d) => ({ d, n: first.split(d).length })).sort((a, b) => b.n - a.n)[0].d;
      try { table = parseCsv(text, { delimiter, relax_column_count: true, skip_empty_lines: true, trim: true, bom: true }) as string[][]; }
      catch (e: any) { throw new UnprocessableEntityException('That file could not be read as CSV: ' + (e.message ?? e)); }
    }
    table = table.filter((r) => r.some((c) => c !== null && c !== undefined && String(c).trim() !== ''));
    if (table.length < 2) throw new UnprocessableEntityException('The file needs a header row and at least one punch');
    if (table.length - 1 > MAX_ROWS) throw new PayloadTooLargeException(`Import up to ${MAX_ROWS} rows at a time`);
    const seen = new Map<string, number>();
    const headers = table[0].map((h, i) => {
      const base = String(h ?? '').trim() || `Column ${i + 1}`;
      const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
      return n > 1 ? `${base} (${n})` : base;
    });
    const rows = table.slice(1).map((r, i) => ({ row: i + 2, cells: Object.fromEntries(headers.map((h, ci) => [h, r[ci]])) as Record<string, Cell> }));
    return { headers, rows };
  }

  /** Picks the column for each field from the headers, unless the caller named them. */
  private resolveMapping(headers: string[], given: ImportMapping = {}, sample: ParsedRow[]): ImportMapping {
    const out: ImportMapping = {};
    for (const k of Object.keys(SYNONYMS) as (keyof ImportMapping)[]) {
      const g = given[k];
      if (g) { if (!headers.includes(g)) throw new BadRequestException(`The file has no column called "${g}"`); out[k] = g; continue; }
      const byName = SYNONYMS[k].map((syn) => headers.find((h) => norm(h) === syn && !Object.values(out).includes(h))).find(Boolean);
      if (byName) out[k] = byName;
    }
    // A column that matched as date-and-time but holds only times, next to a date column, is the time
    if (out.datetime && out.date && !sample.some((r) => parseStamp(r.cells[out.datetime!])?.date)) { out.time = out.datetime; delete out.datetime; }
    // A single date-and-time column wins over separate ones; an ambiguous "Time" column that holds full stamps is the date-time.
    if (!out.datetime && out.time && sample.some((r) => parseStamp(r.cells[out.time!])?.date)) { out.datetime = out.time; delete out.time; }
    if (out.datetime) { delete out.date; delete out.time; }
    return out;
  }

  // ───────── Matching and planning ─────────

  private matchEmployee(value: Cell, byNo: Map<string, any>, byDigits: Map<number, any[]>) {
    const raw = String(value ?? '').trim();
    if (!raw) return { error: 'No employee number' };
    const exact = byNo.get(raw.toLowerCase());
    if (exact) return { emp: exact };
    if (/^\d+$/.test(raw)) {
      const hits = byDigits.get(Number(raw)) ?? [];
      if (hits.length === 1) return { emp: hits[0] };
      if (hits.length > 1) return { error: `Employee number ${raw} matches more than one person. Use the full number.` };
    }
    return { error: `No employee with number ${raw}` };
  }

  async run(user: AuthUser, input: ImportInput) {
    const dry = !!input.dry_run;
    const file = await this.files.download(user, fileIdFrom(input.file_ref));
    const sha = createHash('sha256').update(file.data).digest('hex');
    const { headers, rows } = await this.readCells(file.data, file.name);
    const mapping = this.resolveMapping(headers, input.mapping, rows.slice(0, 50));
    if (!mapping.employee) throw new UnprocessableEntityException('Could not find the employee number column. Choose it from the list.');
    if (!mapping.datetime && !mapping.date) throw new UnprocessableEntityException('Could not find the date and time column. Choose it from the list.');
    const st = await this.settings();
    const mode = input.mode ?? 'office';
    const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

    const emps = await this.db.rows(`SELECT id, employee_no, full_name, user_id, status, start_date, end_date FROM employees`);
    const byNo = new Map<string, any>(emps.map((e: any) => [String(e.employee_no).toLowerCase(), e]));
    const byDigits = new Map<number, any[]>();
    for (const e of emps) { const m = /(\d+)$/.exec(e.employee_no); if (m) byDigits.set(Number(m[1]), [...(byDigits.get(Number(m[1])) ?? []), e]); }

    // 1. Read every row into a punch
    const errors: { row: number; message: string }[] = [];
    let errorCount = 0;
    const bad = (row: number, message: string) => { errorCount++; if (errors.length < 200) errors.push({ row, message }); };
    const nowMs = Date.now();
    const punches: { emp: any; at: Date; local: string; minutes: number; dir: 'in' | 'out' | null; device: string | null; row: number }[] = [];
    const inFile = new Set<string>(); let fileDuplicates = 0;
    for (const r of rows) {
      const m = this.matchEmployee(r.cells[mapping.employee], byNo, byDigits);
      if (!m.emp) { bad(r.row, m.error!); continue; }
      let date: string | undefined, minutes: number | undefined, seconds = 0;
      if (mapping.datetime) { const p = parseStamp(r.cells[mapping.datetime]); date = p?.date; minutes = p?.minutes; seconds = p?.seconds ?? 0; }
      else {
        const d = parseStamp(r.cells[mapping.date!]); date = d?.date;
        if (mapping.time) { const t = parseStamp(r.cells[mapping.time]); minutes = t?.minutes; seconds = t?.seconds ?? 0; if (!date && t?.date) date = t.date; } else if (d?.minutes !== undefined) { minutes = d.minutes; seconds = d.seconds ?? 0; }
      }
      if (!date || minutes === undefined) { bad(r.row, 'The date or time could not be read'); continue; }
      const at = new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60000 + seconds * 1000 - st.offset * 60000);
      if (at.getTime() > nowMs + 5 * 60000) { bad(r.row, 'This punch is in the future'); continue; }
      if (m.emp.status === 'exited' && m.emp.end_date && date > m.emp.end_date) { bad(r.row, `${m.emp.full_name} had already exited on ${date}`); continue; }
      if (date < m.emp.start_date) { bad(r.row, `${m.emp.full_name} had not started on ${date}`); continue; }
      if (!m.emp.user_id) { bad(r.row, `${m.emp.full_name} has no Tri-OP login linked, so attendance cannot be recorded`); continue; }
      const key = `${m.emp.id}|${at.toISOString()}`;
      if (inFile.has(key)) { fileDuplicates++; continue; }
      inFile.add(key);
      const dir = mapping.direction ? directionOf(r.cells[mapping.direction]) : null;
      punches.push({ emp: m.emp, at, local: date, minutes: minutes + Math.floor(seconds / 60), dir, device: mapping.device ? String(r.cells[mapping.device] ?? '').trim() || null : null, row: r.row });
    }

    if (!punches.length) throw new UnprocessableEntityException(`Nothing in this file could be imported. ${errors[0] ? 'First problem, row ' + errors[0].row + ': ' + errors[0].message : ''}`.trim());

    // 2. Which punches were imported before
    let known = new Set<string>(); let earlier: { employee_id: string; at: Date; dir: 'in' | 'out' | null }[] = [];
    if (punches.length) {
      const ids = [...new Set(punches.map((p) => p.emp.id))];
      const lo = new Date(Math.min(...punches.map((p) => p.at.getTime())) - 36 * 3600e3).toISOString(), hi = new Date(Math.max(...punches.map((p) => p.at.getTime())) + 36 * 3600e3).toISOString();
      const old = await this.db.rows(`SELECT employee_id, punched_at, direction FROM attendance_punches WHERE employee_id = ANY($1::uuid[]) AND punched_at BETWEEN $2 AND $3`, [ids, lo, hi]);
      earlier = old.map((o: any) => ({ employee_id: o.employee_id, at: new Date(o.punched_at), dir: o.direction }));
      known = new Set(earlier.map((o) => `${o.employee_id}|${o.at.toISOString()}`));
    }
    const fresh = punches.filter((p) => !known.has(`${p.emp.id}|${p.at.toISOString()}`));
    const duplicates = punches.length - fresh.length + fileDuplicates;

    // 3. One attendance record per person per day, from the new punches together with those imported earlier
    const days = new Map<string, { emp: any; date: string; ins: Date[]; outs: Date[]; all: Date[] }>();
    const add = (emp: any, date: string, at: Date, dir: 'in' | 'out' | null) => {
      const d = days.get(`${emp.id}|${date}`) ?? { emp, date, ins: [], outs: [], all: [] };
      d.all.push(at); if (dir === 'in') d.ins.push(at); else if (dir === 'out') d.outs.push(at);
      days.set(`${emp.id}|${date}`, d);
    };
    const touched = new Set(punches.map((p) => `${p.emp.id}|${p.local}`));
    for (const p of fresh) add(p.emp, p.local, p.at, p.dir);
    for (const p of punches) if (!days.has(`${p.emp.id}|${p.local}`)) days.set(`${p.emp.id}|${p.local}`, { emp: p.emp, date: p.local, ins: [], outs: [], all: [] });
    for (const o of earlier) {
      const emp = emps.find((e: any) => e.id === o.employee_id); const date = localTime(o.at, st.offset).date;
      if (emp && touched.has(`${emp.id}|${date}`)) add(emp, date, o.at, o.dir);
    }
    const existing = days.size
      ? await this.db.rows(`SELECT * FROM attendance_entries WHERE (employee_id, work_date) IN (SELECT (x->>0)::uuid, (x->>1)::date FROM jsonb_array_elements($1::jsonb) x)`, [JSON.stringify([...days.values()].map((d) => [d.emp.id, d.date]))])
      : [];
    const leave = days.size
      ? await this.db.rows(`SELECT employee_id, start_date, end_date FROM leave_requests WHERE status = 'approved' AND employee_id = ANY($1::uuid[])`, [[...new Set([...days.values()].map((d) => d.emp.id))]])
      : [];
    const todayLocal = localTime(new Date(), st.offset).date;
    const plans: Plan[] = [];
    for (const d of days.values()) {
      const sorted = [...d.all].sort((a, b) => a.getTime() - b.getTime());
      const directed = d.ins.length > 0;
      const clockIn = directed ? new Date(Math.min(...d.ins.map((x) => x.getTime()))) : sorted[0];
      const outs = (directed ? d.outs : sorted.slice(1)).filter((x) => x.getTime() - clockIn.getTime() >= 60000);
      const clockOut = outs.length ? new Date(Math.max(...outs.map((x) => x.getTime()))) : null;
      const ex = existing.find((x: any) => x.employee_id === d.emp.id && x.work_date === d.date);
      const late = Math.max(0, localTime(clockIn, st.offset).minutes - (toMin(st.work_start) + st.grace));
      const onLeave = leave.some((l: any) => l.employee_id === d.emp.id && d.date >= l.start_date && d.date <= l.end_date);
      const base = { employee_id: d.emp.id, user_id: d.emp.user_id, employee_no: d.emp.employee_no, name: d.emp.full_name, date: d.date };
      if (!ex) {
        const flags = ['imported', ...(late > 0 ? ['late'] : []), ...(onLeave ? ['on_leave'] : []), ...(!clockOut && d.date < todayLocal ? ['missed_clock_out'] : [])];
        plans.push({ ...base, clock_in: clockIn.toISOString(), clock_out: clockOut?.toISOString() ?? null, late_minutes: late, flags, action: 'create' });
        continue;
      }
      const imported = (ex.flags as string[]).includes('imported');
      const keepIn = imported ? clockIn : new Date(ex.clock_in);                                    // a clock-in tapped by the person is kept
      const nextOut = clockOut && (!ex.clock_out || imported) && clockOut.getTime() > keepIn.getTime() ? clockOut : ex.clock_out ? new Date(ex.clock_out) : null;
      const changed = keepIn.getTime() !== new Date(ex.clock_in).getTime() || (nextOut?.getTime() ?? null) !== (ex.clock_out ? new Date(ex.clock_out).getTime() : null);
      const lateNow = imported ? late : ex.late_minutes;
      const flags = [...new Set([...(ex.flags as string[]).filter((f) => !(imported && f === 'late') && !(nextOut && f === 'missed_clock_out')), ...(imported && late > 0 ? ['late'] : [])])];
      plans.push({ ...base, clock_in: keepIn.toISOString(), clock_out: nextOut?.toISOString() ?? null, late_minutes: lateNow, flags, action: changed ? 'update' : 'unchanged', existing_id: ex.id });
    }
    plans.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

    const report: any = {
      dry_run: dry, file_name: file.name, headers, mapping, rows_total: rows.length, rows_valid: punches.length + fileDuplicates, employees_matched: new Set(punches.map((p) => p.emp.id)).size,
      punches_new: fresh.length, duplicates, days_created: plans.filter((p) => p.action === 'create').length, days_updated: plans.filter((p) => p.action === 'update').length,
      days_unchanged: plans.filter((p) => p.action === 'unchanged').length, late_days: plans.filter((p) => p.action !== 'unchanged' && p.late_minutes > 0).length,
      error_count: errorCount, errors,
      preview: plans.filter((p) => p.action !== 'unchanged').slice(0, 25).map((p) => ({ employee_no: p.employee_no, name: p.name, date: p.date, clock_in: p.clock_in, clock_out: p.clock_out, late_minutes: p.late_minutes, action: p.action })),
    };
    if (dry) return report;

    // 4. Save
    const imp = await this.db.one(
      `INSERT INTO attendance_imports (company_id, file_name, file_sha256, mode, rows_total, punches_new, duplicates, days_created, days_updated, days_unchanged, error_count, errors, mapping, imported_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [this.db.companyId, file.name, sha, mode, rows.length, fresh.length, duplicates, report.days_created, report.days_updated, report.days_unchanged, errorCount, JSON.stringify(errors), JSON.stringify(mapping), user.id]);
    if (fresh.length) {
      await this.db.query(
        `INSERT INTO attendance_punches (company_id, import_id, employee_id, punched_at, direction, device)
         SELECT $1, $2, e, a, d, v FROM unnest($3::uuid[], $4::timestamptz[], $5::text[], $6::text[]) AS t(e, a, d, v) ON CONFLICT DO NOTHING`,
        [this.db.companyId, imp!.id, fresh.map((p) => p.emp.id), fresh.map((p) => p.at.toISOString()), fresh.map((p) => p.dir), fresh.map((p) => p.device)]);
    }
    const note = `Biometric import ${file.name}`;
    for (const p of plans) {
      if (p.action === 'create') {
        await this.db.query(
          `INSERT INTO attendance_entries (company_id, employee_id, user_id, work_date, clock_in, clock_out, mode, verified, verification, late_minutes, flags, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true,'biometric',$8,$9,$10) ON CONFLICT (employee_id, work_date) DO NOTHING`,
          [this.db.companyId, p.employee_id, p.user_id, p.date, p.clock_in, p.clock_out, mode, p.late_minutes, p.flags, note]);
      } else if (p.action === 'update') {
        await this.db.query(`UPDATE attendance_entries SET clock_in = $2, clock_out = $3, late_minutes = $4, flags = $5 WHERE id = $1`, [p.existing_id, p.clock_in, p.clock_out, p.late_minutes, p.flags]);
      }
    }
    await this.files.attach(input.file_ref, 'attendance_import', imp!.id, user).catch(() => undefined);
    await this.audit.record({ action: 'attendance.biometric_imported', entity: 'attendance_import', entityId: imp!.id, meta: { file: file.name, rows: rows.length, new_punches: fresh.length, duplicates, days_created: report.days_created, days_updated: report.days_updated, errors: errorCount } });
    return { ...report, import_id: imp!.id };
  }

  // ───────── History ─────────

  async history() {
    return this.db.rows(
      `SELECT i.id, i.file_name, i.mode, i.rows_total, i.punches_new, i.duplicates, i.days_created, i.days_updated, i.days_unchanged, i.error_count, i.created_at, u.full_name AS imported_by_name
         FROM attendance_imports i LEFT JOIN users u ON u.id = i.imported_by ORDER BY i.created_at DESC LIMIT 100`);
  }

  async one(id: string) {
    const r = await this.db.one(`SELECT i.*, u.full_name AS imported_by_name FROM attendance_imports i LEFT JOIN users u ON u.id = i.imported_by WHERE i.id = $1`, [id]);
    if (!r) throw new NotFoundException('Import not found');
    return r;
  }

  template() {
    return 'Employee No,Date Time,Direction,Device\nEMP-2027-0001,2026-10-05 08:12:00,IN,Main gate\nEMP-2027-0001,2026-10-05 17:34:00,OUT,Main gate\n';
  }
}

function fileIdFrom(ref: string) {
  const m = /^file:([0-9a-f-]{36})$/i.exec(ref);
  if (!m) throw new BadRequestException('Upload the log file first, then give its file reference');
  return m[1];
}
