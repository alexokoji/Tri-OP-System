'use strict';
/* ----- payroll (HR-07): edit as a draft, send for approval, export only once approved ----- */
const PAY_STATUS = { draft: ['Draft', 'warn'], pending_approval: ['Waiting for approval', 'info'], approved: ['Approved', 'ok'] };
function hrPayroll() {
  const month = UI.payMonth || monthKey(today()); const pin = PAYIN[month]; if (!pin && perm('hr', 'payroll')) loadPayroll(month).then(() => render());
  const pm = monthKey(addMonths(month + '-01', -1)); const pprev = PAYIN[pm]; if (!pprev && perm('hr', 'payroll')) loadPayroll(pm).then(() => render());
  const d = (pin && pin.d) || null; const status = d ? d.status : 'draft'; const run = (d && d.run) || {}; const w = hrW() && perm('hr', 'payroll');
  const byNo = Object.fromEntries(DB.q('employees').map(e => [e.no, e]));
  const rows = () => ((PAYIN[month] && PAYIN[month].rows) || []).map(r => { const e = byNo[r.employee_no] || {}; const lv = DB.q('leaves').filter(l => l.empId === e.id && l.status === 'approved' && monthKey(l.from) === month); return { ...e, id: e.id, no: r.employee_no, name: r.name, dept: r.department || '', grade: e.grade || '', salary: naira(r.base_salary_kobo), present: r.days_present, late: r.late_count, leaveDays: sum(lv, l => l.days), unpaid: r.unpaid_leave_days, allowance: naira(r.allowances_kobo), deduction: naira(r.deductions_kobo) }; });
  const r0 = rows(); const [stLabel, stTone] = PAY_STATUS[status] || PAY_STATUS.draft;
  const tiles = pplKpis([
    tile({ cls: 'lime', ic: 'users', title: 'Staff in this payroll', value: r0.length, sub: monthLabel(month) }),
    tile({ cls: '', ic: 'wallet', title: 'Total for the month', value: moneyShort(naira(d ? d.total_kobo : 0)), delta: d && pprev && pprev.d && pprev.d.total_kobo ? deltaLine(d.total_kobo, pprev.d.total_kobo, { lower: true, vs: 'vs ' + monthLabel(pm) }) : '', sub: moneyShort(sum(r0, r => r.salary)) + ' base + ' + moneyShort(sum(r0, r => r.allowance)) + ' allowances − ' + moneyShort(sum(r0, r => r.deduction)) }),
    tile({ cls: 'dark', ic: 'shield', title: 'Status', value: status === 'pending_approval' ? 'Pending' : stLabel, sub: status === 'approved' ? 'Approved ' + fmtDate(day(run.approved_at)) + (run.export_count ? ' · exported ' + run.export_count + '×' : '') : status === 'pending_approval' ? 'Finance review, then Executive' : 'Editable' }),
  ]);
  const banner = status === 'approved' ? pplNote('check', 'This payroll is <b>approved</b>. The export below is exactly what was approved. To change anything, reopen it: it must then be approved again before it can be exported.')
    : status === 'pending_approval' ? pplNote('clock', 'Sent for approval' + (run.submitted_at ? ' on ' + fmtDate(day(run.submitted_at)) : '') + '. Finance reviews it, then the Executive. The figures are frozen while it waits. <a href="#/approvals">Open approvals</a>')
    : pplNote('briefcase', 'This payroll is a <b>draft</b>. Add or change allowances and deductions with <b>Adjust</b>, then press <b>Send For Approval</b>. It can be exported only after it is approved.' + (run.note ? ` <b>Last time:</b> ${esc(run.note)}` : '') + (d && d.missing_details ? ` <b>${d.missing_details}</b> staff are missing a salary or bank account.` : ''));
  const bar = `<div class="pp-bar"><label class="chip"><select data-on="pay.month" aria-label="Month">${opts(Stat.months(6).map(m => [m, monthLabel(m)]), month)}</select></label>${spill(stLabel, stTone)}<span class="sp"></span>`
    + (w && status === 'draft' ? `<button class="btn primary" data-act="pay.submit">${icon('check', 'sm')} Send For Approval</button>` : '')
    + (w && status === 'pending_approval' ? `<button class="btn" data-act="pay.withdraw">${icon('x', 'sm')} Withdraw</button>` : '')
    + (w && status === 'approved' ? `<button class="btn" data-act="pay.reopen">${icon('edit', 'sm')} Reopen</button>` : '')
    + `<button class="btn ${status === 'approved' ? 'primary' : ''}" data-act="pay.csv" ${status === 'approved' ? '' : 'disabled title="Payroll can be exported only after it is approved"'}>${icon('download', 'sm')} Export</button></div>`;
  return tiles + banner + bar + table({ id: 'payin', title: 'Payroll for ' + monthLabel(month), rows, export: false, ps: 12, empty: PAYIN[month] && PAYIN[month].rows ? 'No payroll inputs for this month.' : 'Loading payroll...',
    cols: [{ k: 'name', l: 'Employee', r: e => pplWho(e.name, e.dept || ''), x: e => e.name }, { k: 'salary', l: 'Base', num: true, r: e => money(e.salary) }, { k: 'present', l: 'Present', num: true }, { k: 'late', l: 'Late', num: true }, { k: 'unpaid', l: 'Unpaid leave', num: true }, { k: 'allowance', l: 'Allowances', num: true, r: e => money(e.allowance) }, { k: 'deduction', l: 'Deductions', num: true, r: e => money(e.deduction) },
      { k: 'a', l: '', r: e => w && status === 'draft' && e.id ? `<button class="btn sm ghost" data-act="pay.adj" data-id="${e.id}">Adjust</button>` : '' }] });
}
ACT['pay.month'] = el => { UI.payMonth = el.value; render(); };
const payMonth = () => UI.payMonth || monthKey(today());
const payReload = async m => { await loadPayroll(m, true); };
ACT['pay.csv'] = () => { const m = payMonth(); apiAct(() => hrDownload('/hr/payroll/inputs.csv', 'payroll-' + m + '.csv', { month: m }).then(() => payReload(m)), { render: true }); };
ACT['pay.submit'] = () => { const m = payMonth(); confirmDlg(`Send the payroll for ${monthLabel(m)} for approval? Finance reviews it, then the Executive. The figures are frozen until a decision is made.`, () => apiAct(async () => { await API.post('/hr/payroll/' + m + '/submit'); await payReload(m); }, { ok: 'Payroll sent for approval' }), { title: 'Send for approval', yes: 'Send' }); };
ACT['pay.withdraw'] = () => { const m = payMonth(); confirmDlg('Withdraw this payroll from approval so it can be edited again?', () => apiAct(async () => { await API.post('/hr/payroll/' + m + '/withdraw'); await payReload(m); }, { ok: 'Payroll withdrawn: you can edit it again' }), { title: 'Withdraw', yes: 'Withdraw' }); };
ACT['pay.reopen'] = () => { const m = payMonth(); askText('Reopen the approved payroll', 'Why does it need to change?', reason => apiAct(async () => { await API.post('/hr/payroll/' + m + '/reopen', { reason }); await payReload(m); }, { ok: 'Payroll reopened. It must be approved again before it can be exported.' }), { submit: 'Reopen' }); };

/* Allowances and deductions for one person: add, change or remove each line while the payroll is a draft. */
ACT['pay.adj'] = el => {
  const id = el.dataset.id; const m = payMonth();
  API.list('/hr/payroll/adjustments', { month: m }).then(list => { PAYADJ[m] = list; openDrawer(() => {
    const e = empRec(id); if (!e) return null; const items = (PAYADJ[m] || []).filter(a => a.employee_id === id);
    const rows = items.map(a => lrow({ ic: a.kind === 'allowance' ? 'plus' : 'coins', tone: a.kind === 'allowance' ? '' : 'sage', title: esc(a.label), sub: a.kind === 'allowance' ? 'Allowance' : 'Deduction',
      right: `${money(naira(a.amount_kobo))}<button class="iconbtn" data-act="pay.item.edit" data-id="${a.id}" aria-label="Edit">${icon('edit', 'sm')}</button><button class="iconbtn" data-act="pay.item.rm" data-id="${a.id}" aria-label="Remove">${icon('trash', 'sm')}</button>` })).join('');
    return { title: 'Allowances & Deductions · ' + esc(e.name), body: `<p class="small muted" style="margin-bottom:10px">${monthLabel(m)}. These lines are added to the payroll for this month.</p>${rows || emptyState('No allowances or deductions yet.', 'coins')}<div style="margin-top:12px"><button class="btn primary" data-act="pay.item.add" data-emp="${id}">${icon('plus', 'sm')} Add Line</button></div>`, foot: '<button class="btn" data-act="ov.close">Done</button>' };
  }, { wide: false }); });
};
const PAYADJ = {};
const payItemFields = [{ n: 'kind', l: 'Type', t: 'select', blank: false, o: [['allowance', 'Allowance (added to pay)'], ['deduction', 'Deduction (taken from pay)']], half: true }, { n: 'amount', l: 'Amount (₦)', t: 'money', min: 1, req: true, half: true }, { n: 'label', l: 'What is it for?', req: true, ph: 'e.g. Transport, Salary advance' }];
const payRefresh = async (m, id) => { await payReload(m); PAYADJ[m] = await API.list('/hr/payroll/adjustments', { month: m }); };
ACT['pay.item.add'] = el => { const emp = el.dataset.emp, m = payMonth(); openForm({ title: 'Add line', fields: payItemFields, vals: { kind: 'allowance' }, onSubmit: v => { apiAct(async () => { await API.post('/hr/payroll/adjustments', { employee_id: emp, month: m, kind: v.kind, label: v.label, amount_kobo: kobo(v.amount) }); await payRefresh(m); }, { ok: 'Saved' }); } }); };
ACT['pay.item.edit'] = el => { const m = payMonth(); const a = (PAYADJ[m] || []).find(x => x.id === el.dataset.id); if (!a) return; openForm({ title: 'Edit line', fields: payItemFields, vals: { kind: a.kind, label: a.label, amount: naira(a.amount_kobo) }, onSubmit: v => { apiAct(async () => { await API.patch('/hr/payroll/adjustments/' + a.id, { kind: v.kind, label: v.label, amount_kobo: kobo(v.amount) }); await payRefresh(m); }, { ok: 'Saved' }); } }); };
ACT['pay.item.rm'] = el => { const m = payMonth(); confirmDlg('Remove this line from the payroll?', () => apiAct(async () => { await API.del('/hr/payroll/adjustments/' + el.dataset.id); await payRefresh(m); }, { ok: 'Removed' }), { title: 'Remove line', yes: 'Remove', danger: true }); };
