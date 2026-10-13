import { BadRequestException, Injectable } from '@nestjs/common';
import { decryptJson } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { Sensitive } from './hr.service';
import { eachDay, isWeekend } from './leave.service';

/** Payroll inputs for the payroll provider (HR-07). Tri-OP does not run payroll: no tax, pension or payslips. */
@Injectable()
export class PayrollService {
  constructor(private db: DbService, private audit: AuditService) {}

  async inputs(month: string, actorEmail: string) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('month must be YYYY-MM');
    const start = `${month}-01`;
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const emps = await this.db.rows(
      `SELECT e.id, e.employee_no, e.full_name, e.start_date, e.end_date, d.name AS department, s.ciphertext
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employee_sensitive s ON s.employee_id = e.id
        WHERE e.start_date <= $2::date AND (e.end_date IS NULL OR e.end_date >= $1::date) ORDER BY e.employee_no`, [start, end]);
    const hol = new Set((await this.db.rows<{ holiday_date: string }>(`SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [start, end])).map((h) => h.holiday_date));
    const att = await this.db.rows(`SELECT employee_id, count(*)::int AS present, count(*) FILTER (WHERE late_minutes > 0)::int AS late FROM attendance_entries WHERE work_date BETWEEN $1 AND $2 GROUP BY employee_id`, [start, end]);
    const unpaid = await this.db.rows(
      `SELECT r.employee_id, r.start_date, r.end_date, r.half_day FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
        WHERE r.status = 'approved' AND NOT t.paid AND r.start_date <= $2::date AND r.end_date >= $1::date`, [start, end]);
    const adj = await this.db.rows(`SELECT employee_id, kind, label, amount_kobo FROM payroll_adjustments WHERE month = $1`, [month]);
    const rows = emps.map((e: any) => {
      const sens = e.ciphertext ? decryptJson<Sensitive>(e.ciphertext) : {};
      const from = e.start_date > start ? e.start_date : start, to = e.end_date && e.end_date < end ? e.end_date : end;
      const workingDays = eachDay(from, to).filter((d) => !isWeekend(d) && !hol.has(d)).length;
      const unpaidDays = unpaid.filter((u: any) => u.employee_id === e.id).reduce((n: number, u: any) => {
        if (u.half_day) return n + 0.5;
        return n + eachDay(u.start_date < from ? from : u.start_date, u.end_date > to ? to : u.end_date).filter((d) => !isWeekend(d) && !hol.has(d)).length;
      }, 0);
      const a = att.find((x: any) => x.employee_id === e.id);
      const mine = adj.filter((x: any) => x.employee_id === e.id);
      const allowances = mine.filter((x: any) => x.kind === 'allowance').reduce((n: number, x: any) => n + x.amount_kobo, 0);
      const deductions = mine.filter((x: any) => x.kind === 'deduction').reduce((n: number, x: any) => n + x.amount_kobo, 0);
      return {
        employee_no: e.employee_no, name: e.full_name, department: e.department, bank_name: sens.bank_name ?? null, account_number: sens.account_number ?? null,
        base_salary_kobo: sens.salary_kobo ?? null, working_days: workingDays, days_present: a?.present ?? 0, late_count: a?.late ?? 0, unpaid_leave_days: unpaidDays,
        allowances_kobo: allowances, deductions_kobo: deductions, allowance_items: mine.filter((x: any) => x.kind === 'allowance').map((x: any) => x.label),
        deduction_items: mine.filter((x: any) => x.kind === 'deduction').map((x: any) => x.label),
      };
    });
    await this.audit.record({ action: 'payroll.inputs_exported', entity: 'payroll', entityId: month, meta: { employees: rows.length, by: actorEmail } });
    return { month, employees: rows.length, rows };
  }

  toCsv(rows: Record<string, unknown>[]): string {
    if (!rows.length) return '';
    const cols = Object.keys(rows[0]);
    const cell = (v: unknown) => { const s = Array.isArray(v) ? v.join('; ') : v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
  }
}
