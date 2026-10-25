'use strict';
/* ----- payroll export (HR-07, P2) ----- */
function hrPayroll() {
  const month = UI.payMonth || monthKey(today()); const pin = PAYIN[month]; if (!pin && perm('hr', 'payroll')) loadPayroll(month).then(() => render());
  const byNo = Object.fromEntries(DB.q('employees').map(e => [e.no, e]));
  const rows = () => ((PAYIN[month] && PAYIN[month].rows) || []).map(r => { const e = byNo[r.employee_no] || {}; const lv = DB.q('leaves').filter(l => l.empId === e.id && l.status === 'approved' && monthKey(l.from) === month); return { ...e, id: e.id, no: r.employee_no, name: r.name, dept: r.department || '', grade: e.grade || '', salary: naira(r.base_salary_kobo), present: r.days_present, late: r.late_count, leaveDays: sum(lv, l => l.days), unpaid: r.unpaid_leave_days, allowance: naira(r.allowances_kobo), deduction: naira(r.deductions_kobo) }; });
  const r0 = rows();
  return pplKpis([
    tile({ cls: 'lime', ic: 'users', title: 'Staff in this export', value: r0.length, sub: monthLabel(month) }),
    tile({ cls: '', ic: 'wallet', title: 'Base salaries', value: moneyShort(sum(r0, r => r.salary)), sub: 'Plus ' + moneyShort(sum(r0, r => r.allowance)) + ' allowances' }),
    tile({ cls: 'dark', ic: 'calendar', title: 'Unpaid leave days', value: sum(r0, r => r.unpaid), sub: sum(r0, r => r.late) + ' late arrivals counted' }),
  ]) + pplNote('briefcase', 'Tri-OP does not run payroll. Export the monthly inputs for your payroll provider; post the resulting journal in Accounting → Payroll journal.') + `<div class="pp-bar"><label class="chip"><select data-on="pay.month" aria-label="Month">${opts(Stat.months(6).map(m => [m, monthLabel(m)]), month)}</select></label><span class="sp"></span><button class="btn" data-act="pay.csv">${icon('download', 'sm')} Export</button></div>` + table({ id: 'payin', title: 'Payroll inputs ' + month, rows, export: false, ps: 12, empty: PAYIN[month] && PAYIN[month].rows ? 'No payroll inputs for this month.' : 'Loading payroll inputs...', cols: [{ k: 'name', l: 'Employee', r: e => pplWho(e.name, e.dept || ''), x: e => e.name }, { k: 'salary', l: 'Base', num: true, r: e => money(e.salary) }, { k: 'present', l: 'Present', num: true }, { k: 'late', l: 'Late', num: true }, { k: 'unpaid', l: 'Unpaid leave', num: true }, { k: 'allowance', l: 'Allowances', num: true, r: e => money(e.allowance) }, { k: 'deduction', l: 'Deductions', num: true, r: e => money(e.deduction) }, { k: 'a', l: '', r: e => hrW() && e.id ? `<button class="btn sm ghost" data-act="pay.adj" data-id="${e.id}">Adjust</button>` : '' }] });
}
ACT['pay.month'] = el => { UI.payMonth = el.value; render(); };
ACT['pay.csv'] = () => { const m = UI.payMonth || monthKey(today()); apiAct(() => hrDownload('/hr/payroll/inputs.csv', 'payroll-inputs-' + m + '.csv', { month: m }), { render: false }); };
/* The server keeps allowances and deductions as added items; this adds the difference. */
ACT['pay.adj'] = el => { const m = UI.payMonth || monthKey(today()); const row = ((PAYIN[m] && PAYIN[m].rows) || []).find(x => x.employee_no === DB.get('employees', el.dataset.id)?.no) || {}; const e = { ...DB.get('employees', el.dataset.id), allowance: naira(row.allowances_kobo), deduction: naira(row.deductions_kobo) }; openForm({ title: 'Allowances and deductions · ' + esc(e.name), vals: { allowance: e.allowance || 0, deduction: e.deduction || 0 }, fields: [{ n: 'allowance', l: 'Allowances (₦)', t: 'money', min: 0 }, { n: 'deduction', l: 'Deductions (₦)', t: 'money', min: 0 }], onSubmit: v => {
  const d = { allowance: kobo(v.allowance) - kobo(e.allowance), deduction: kobo(v.deduction) - kobo(e.deduction) };
  if (d.allowance < 0 || d.deduction < 0) { toast('Allowances and deductions can only be added to. Add a deduction to offset an allowance.', 'warn'); return false; }
  apiAct(async () => { for (const kind of ['allowance', 'deduction']) if (d[kind] > 0) await API.post('/hr/payroll/adjustments', { employee_id: e.id, month: m, kind, label: kind === 'allowance' ? 'Allowance' : 'Deduction', amount_kobo: d[kind] }); await loadPayroll(m, true); }, { ok: 'Saved' });
} }); };
