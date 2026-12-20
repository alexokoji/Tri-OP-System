'use strict';
/* HR: staff loans. The employee applies (seeing the most they can borrow first); HR, Finance and Management review it; Finance confirms and
   pays it out; the employee acknowledges; repayment runs monthly, normally through payroll. */

const LOAN_TONE = { in_review: 'warn', returned: 'warn', rejected: 'bad', approved: 'info', confirmed: 'info', disbursed: 'warn', repaying: 'ok', repaid: 'mute', cancelled: 'mute' };
const loanMonthName = m => { const [y, mo] = String(m).split('-'); return new Date(+y, +mo - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }); };
const loanPriv = () => perm('hr', 'edit') || perm('finance', 'confirm') || can('read.all');

COLL.loans = async () => (await API.list('/hr/loans')).map(l => ({
  id: l.id, no: l.loan_no, employeeId: l.employee_id, name: l.full_name || '', empNo: l.employee_no || '', userId: l.user_id, designation: l.designation || '', dept: l.department || '',
  amount: naira(l.amount_kobo), salary: naira(l.monthly_salary_kobo), months: l.repayment_months || l.proposed_months, monthly: naira(l.monthly_repayment_kobo), status: l.status, stage: l.stage_label,
  outstanding: naira(l.outstanding_kobo), repaid: naira(l.repaid_kobo), overdue: naira(l.overdue_kobo), overdueCount: l.overdue_count || 0, next: l.next_due ? { date: l.next_due.due_date, month: l.next_due.due_month, amount: naira(l.next_due.amount_kobo) } : null,
  submitted: ms(l.submitted_at), reason: l.reason,
}));
COLL.loanElig = async () => { const e = await API.maybe('/hr/loans/eligibility'); return e ? [{ id: 'me', ...e }] : []; };
COLL.loanSettings = async () => { const s = await API.maybe('/hr/loans/settings'); return s ? [{ id: 'loan', ...s }] : []; };

function loanProgress(l) { return `<div class="bar sm"><i style="width:${l.amount ? Math.min(100, Math.round(l.repaid / l.amount * 100)) : 0}%"></i></div>`; }

function hrLoans() {
  const mine = DB.q('loans').filter(l => l.userId === SESS.uid); const el = (DB.q('loanElig') || [])[0]; const all = loanPriv();
  const open = mine.filter(l => !['repaid', 'rejected', 'cancelled'].includes(l.status));
  const owing = mine.filter(l => ['repaying', 'disbursed'].includes(l.status)).reduce((n, l) => n + l.outstanding, 0);
  const wait = DB.q('loans').filter(l => ['approved', 'confirmed'].includes(l.status)).length, running = DB.q('loans').filter(l => l.status === 'repaying'), late = running.filter(l => l.overdueCount);
  const kpis = pplKpis(all ? [
    tile({ cls: 'lime', ic: 'coins', title: 'Loans being repaid', value: running.length, delta: monthDelta(DB.q('loans'), l => l.submitted), sub: money(running.reduce((n, l) => n + l.outstanding, 0)) + ' outstanding' }),
    tile({ ic: 'clock', title: 'In review or waiting for payout', value: DB.q('loans').filter(l => ['in_review', 'returned'].includes(l.status)).length + wait, sub: wait ? wait + ' approved, waiting for Finance' : 'Nothing waiting for payout' }),
    tile({ cls: 'dark', ic: 'warn', title: 'Overdue repayments', value: late.length, sub: late.length ? money(late.reduce((n, l) => n + l.overdue, 0)) + ' overdue' : 'Nobody is behind' })
  ] : [
    tile({ cls: 'lime', ic: 'coins', title: 'I can borrow up to', value: el && el.eligible ? moneyShort(naira(el.max_kobo)) : '—', sub: el ? (el.eligible ? 'Over up to ' + el.max_months + ' months' : el.reason) : 'No employee record' }),
    tile({ ic: 'receipt', title: 'Still to repay', value: money(owing), sub: open.length ? open.length + ' open loan' + (open.length === 1 ? '' : 's') : 'No open loans' }),
    tile({ cls: 'dark', ic: 'clock', title: 'Processing time', value: el ? el.processing_days : 7, unit: 'days', sub: 'Allow at least this long before the money is paid' })
  ]);
  const applyCard = el ? card('Apply for a loan', el.eligible
    ? kv([['Most you can borrow', `<b>${money(naira(el.max_kobo))}</b>`], ['Monthly salary on record', money(naira(el.salary_kobo))], ['Longest repayment', el.max_months + ' months'], ['Most deducted a month', money(naira(el.max_monthly_kobo)) + ' (' + el.max_deduction_pct + '% of salary)'], ['Earliest payout', fmtDate(el.earliest_payout_date) + ' (' + el.processing_days + ' days)']]) + `<p class="small muted" style="margin-top:10px">Allow at least ${el.processing_days} days from the day you apply: HR, Finance and Management each review it before the money is paid out.</p>`
    : `<div class="alert warn">${icon('warn', 'sm')}<span>${esc(el.reason)}</span></div>`, { ic: 'coins', acts: el.eligible ? `<button class="btn primary sm" data-act="loan.new">${icon('plus', 'sm')} Apply for a Loan</button>` : '' }) : '';
  const myCards = mine.length ? mine.map(l => card(esc(l.no) + ' · ' + money(l.amount), `<div style="margin-bottom:8px">${spill(l.stage, LOAN_TONE[l.status])}</div>` + (['repaying', 'repaid'].includes(l.status) ? loanProgress(l) + `<p class="small muted" style="margin:6px 0 10px">${money(l.repaid)} repaid · ${money(l.outstanding)} to go${l.next ? ' · next ' + money(l.next.amount) + ' in ' + loanMonthName(l.next.month) : ''}</p>` : `<p class="small muted" style="margin-bottom:10px">${esc(l.reason)}</p>`)
    + `<div class="row wrap"><button class="btn sm" data-act="loan.view" data-id="${l.id}">${icon('eye', 'sm')} Open</button>${l.status === 'disbursed' ? `<button class="btn sm primary" data-act="loan.ack" data-id="${l.id}">${icon('check', 'sm')} I Received the Loan</button>` : ''}${l.status === 'returned' ? `<button class="btn sm primary" data-act="loan.resubmit" data-id="${l.id}">${icon('edit', 'sm')} Edit and Resend</button>` : ''}</div>`, { ic: 'coins' })).join('') : '';
  const allTable = all ? tableV({ kinds: ['list', 'kanban'], kanban: { items: DB.q('loans'), cols: [['in_review', 'In review', 'clock'], ['returned', 'Returned', 'refresh'], ['approved', 'Approved', 'check'], ['confirmed', 'Confirmed', 'check'], ['disbursed', 'Awaiting acknowledgement', 'coins'], ['repaying', 'Repaying', 'coins'], ['repaid', 'Repaid', 'check'], ['rejected', 'Rejected', 'x']], of: x => x.status, open: x => `data-act="loan.view" data-id="${x.id}"`,
    card: x => ({ top: `<span class="tag">${esc(x.no || 'Loan')}</span>`, title: x.name, sub: esc(x.dept || ''), meta: `<span>${money(x.amount)}</span><span class="small muted">${x.months || ''} months</span>` }) } }, { id: 'loans', title: 'All staff loans', rows: () => DB.q('loans'), ph: 'Search by name or loan number', sort: { k: 'submitted', dir: -1 }, onRow: x => ACT['loan.view']({ dataset: { id: x.id } }), empty: 'No loans yet.',
    filters: [{ k: 'status', l: 'Stage', o: [['in_review', 'In review'], ['returned', 'Returned'], ['approved', 'Approved'], ['confirmed', 'Confirmed'], ['disbursed', 'Awaiting acknowledgement'], ['repaying', 'Repaying'], ['repaid', 'Repaid'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']], get: x => x.status }],
    cols: [
      { k: 'name', l: 'Employee', r: x => pplWho(x.name, x.no + (x.dept ? ' · ' + x.dept : '')), x: x => x.name + ' ' + x.no },
      { k: 'amount', l: 'Amount', r: x => money(x.amount), sv: x => x.amount }, { k: 'monthly', l: 'Monthly', r: x => x.monthly ? money(x.monthly) + '<div class="small muted">' + x.months + ' months</div>' : '—', sv: x => x.monthly },
      { k: 'stage', l: 'Stage', r: x => spill(x.stage, LOAN_TONE[x.status]) + (x.overdueCount ? ' ' + spill('Overdue', 'bad') : ''), x: x => x.stage },
      { k: 'outstanding', l: 'Outstanding', r: x => ['repaying', 'disbursed', 'repaid'].includes(x.status) ? money(x.outstanding) : '<span class="muted">—</span>', sv: x => x.outstanding },
      { k: 'submitted', l: 'Applied', r: x => fmtDate(new Date(x.submitted).toISOString().slice(0, 10)), sv: x => x.submitted },
    ] }) : '';
  const note = pplNote('coins', all ? 'A loan goes to HR, then Finance, then Management. Once approved, Finance confirms it and pays it out, and the employee acknowledges it. Repayment comes out of payroll each month; set the terms on a loan to choose a percentage of salary or a fixed amount.' : 'Loans open once you are confirmed as full staff. Your repayment is taken from your salary each month and you can follow every step here.');
  return kpis + note + `<div class="grid g2" style="align-items:start">${applyCard}${myCards ? '' : ''}</div>` + (myCards ? `<h3 style="margin:22px 0 12px">My loans</h3><div class="grid g2" style="align-items:start">${myCards}</div>` : '') + (all ? `<div style="margin-top:22px">${allTable}</div>` : '');
}

ACT['loan.new'] = () => {
  const el = (DB.q('loanElig') || [])[0]; if (!el || !el.eligible) return toast((el && el.reason) || 'You cannot apply for a loan right now.', 'warn');
  openForm({ title: 'Apply for a loan', submit: 'Send application', vals: { months: Math.min(6, el.max_months) },
    fields: [{ n: 'note', t: 'html', html: `<div class="alert info" style="margin-bottom:10px">${icon('info', 'sm')}<span>You can borrow up to <b>${money(naira(el.max_kobo))}</b> over at most ${el.max_months} months. Allow ${el.processing_days} days for it to be processed.</span></div>` },
      { n: 'amount', l: 'Amount needed (₦)', t: 'money', req: true, min: 1, half: true, vf: v => kobo(v) > el.max_kobo ? 'The most you can borrow is ' + money(naira(el.max_kobo)) : '' },
      { n: 'months', l: 'Repay over (months)', t: 'number', req: true, min: 1, max: el.max_months, half: true, hint: 'HR can adjust the repayment within the company limits.' },
      { n: 'reason', l: 'Reason for the loan', t: 'textarea', req: true }, { n: 'info', l: 'Supporting information (optional)', t: 'textarea' }],
    onSubmit: v => { apiAct(() => API.post('/hr/loans', { amount_kobo: kobo(v.amount), months: Math.round(+v.months), reason: v.reason.trim(), supporting_info: (v.info || '').trim() || undefined }), { reload: ['loans', 'loanElig', 'approvals'], ok: 'Application sent to HR' }); } });
};
ACT['loan.resubmit'] = async el => {
  const l = await API.get('/hr/loans/' + el.dataset.id); const e = (DB.q('loanElig') || [])[0] || {};
  openForm({ title: 'Edit and resend ' + esc(l.loan_no), submit: 'Send again', vals: { amount: naira(l.amount_kobo), months: l.proposed_months, reason: l.reason, info: l.supporting_info || '' },
    fields: [{ n: 'note', t: 'html', html: `<div class="alert warn" style="margin-bottom:10px">${icon('warn', 'sm')}<span><b>Returned:</b> ${esc(l.decision_note || 'No comment')}</span></div>` },
      { n: 'amount', l: 'Amount needed (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'months', l: 'Repay over (months)', t: 'number', req: true, min: 1, max: e.max_months || 12, half: true }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }, { n: 'info', l: 'Supporting information', t: 'textarea' }],
    onSubmit: v => { apiAct(() => API.post('/hr/loans/' + l.id + '/resubmit', { amount_kobo: kobo(v.amount), months: Math.round(+v.months), reason: v.reason.trim(), supporting_info: (v.info || '').trim() || undefined }), { reload: ['loans', 'loanElig', 'approvals'], ok: 'Sent again for review' }); } });
};
ACT['loan.ack'] = el => confirmDlg('Confirm that you have received this loan? Your repayment schedule starts after you do.', () => { apiAct(() => API.post('/hr/loans/' + el.dataset.id + '/acknowledge', {}), { reload: ['loans', 'loanElig'], ok: 'Thank you. Your repayment schedule is ready.' }).then(() => refreshLoanView(el.dataset.id)); }, { title: 'Acknowledge loan', yes: 'I received it' });
ACT['loan.cancel'] = el => confirmDlg('Cancel this loan application? This cannot be undone.', () => { apiAct(() => API.post('/hr/loans/' + el.dataset.id + '/cancel', {}), { reload: ['loans', 'loanElig', 'approvals'], ok: 'Loan cancelled' }).then(() => closeAllOverlays()); }, { title: 'Cancel loan', yes: 'Cancel loan', danger: true });

/* The full record of one loan: who, what, the steps so far, the agreed repayment, the schedule and every payment. */
async function loanBody(id) {
  const l = await API.get('/hr/loans/' + id); const c = l.can || {};
  const steps = l.approval ? (l.approval.steps || []).map((s, i) => { const done = l.approval.status === 'approved' || i < l.approval.current_step; const cur = l.approval.status === 'pending' && i === l.approval.current_step; const t = (l.trail || []).find(a => a.step === i); return lrow({ ic: done ? 'check' : cur ? 'clock' : 'dot', title: esc(s.name), sub: t ? esc((t.actor || '') + (t.comment ? ': ' + t.comment : '')) : cur ? 'Waiting now' : 'Not yet', right: done ? spill('Done', 'ok') : cur ? spill('Now', 'warn') : '' }); }).join('') : '';
  const today_ = today();
  const sched = (l.installments || []).length ? `<table class="tbl"><thead><tr><th>#</th><th>Due</th><th>Amount</th><th>Paid</th><th>Status</th></tr></thead><tbody>${l.installments.map(i => { const paid = Number(i.paid_kobo), amt = Number(i.amount_kobo); const late = paid < amt && i.due_date < today_; return `<tr><td>${i.seq}</td><td>${loanMonthName(i.due_month)}</td><td>${money(naira(amt))}</td><td>${money(naira(paid))}</td><td>${paid >= amt ? spill('Paid', 'ok') : late ? spill('Overdue', 'bad') : paid > 0 ? spill('Part paid', 'warn') : spill('Scheduled', 'mute')}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted small">The schedule is created when the employee acknowledges the loan.</p>';
  const pays = (l.payments || []).length ? l.payments.map(p => lrow({ ic: 'receipt', title: money(naira(p.amount_kobo)) + ' · ' + esc(p.method === 'payroll' ? 'Payroll deduction' : capWords(p.method)), sub: fmtDate(p.paid_on) + (p.reference ? ' · ' + esc(p.reference) : '') + (p.recorded_by_name ? ' · ' + esc(p.recorded_by_name) : '') })).join('') : '<p class="muted small">No repayments yet.</p>';
  const terms = l.deduction_mode ? kv([['Repayment', money(naira(l.monthly_repayment_kobo)) + ' a month' + (l.deduction_mode === 'percent' ? ' (' + Number(l.deduction_value) + '% of salary)' : '')], ['Duration', l.repayment_months + ' months'], ['First deduction', l.first_deduction_month ? loanMonthName(l.first_deduction_month) : 'The month after the employee acknowledges'], ['Set by HR', l.terms_set_at ? 'Yes, ' + fmtDate(String(l.terms_set_at).slice(0, 10)) : 'Default from the application']]) : '';
  const body = `<div style="margin-bottom:10px">${spill(l.stage_label, LOAN_TONE[l.status])}${l.overdue_count ? ' ' + spill('Overdue ' + money(naira(l.overdue_kobo)), 'bad') : ''}</div>`
    + kv([['Employee', esc(l.full_name) + ' · ' + esc(l.employee_no || '')], ['Designation', esc(l.designation || '—')], ['Department', esc(l.department || '—')], ['Monthly salary', money(naira(l.monthly_salary_kobo))], ['Amount', `<b>${money(naira(l.amount_kobo))}</b>`], ['Asked to repay over', l.proposed_months + ' months'], ['Most they could borrow', money(naira(l.max_eligible_kobo))], ['Reason', esc(l.reason)], ['Supporting information', l.supporting_info ? esc(l.supporting_info) : '—'], ['Applied', fmtDate(String(l.submitted_at).slice(0, 10))]])
    + (l.decision_note ? `<div class="alert warn" style="margin-top:10px">${icon('warn', 'sm')}<span>${esc(l.decision_note)}</span></div>` : '')
    + (terms ? `<h4 style="margin:16px 0 6px">Repayment terms</h4>${terms}` : '') + (steps ? `<h4 style="margin:16px 0 6px">Review steps</h4>${steps}` : '')
    + (['disbursed', 'repaying', 'repaid'].includes(l.status) || l.disbursed_at ? `<h4 style="margin:16px 0 6px">Payout</h4>${kv([['Paid out', l.disbursed_on ? fmtDate(l.disbursed_on) : '—'], ['Method', esc(capWords(l.disbursement_method || '—'))], ['Reference', esc(l.disbursement_reference || '—')], ['Acknowledged by employee', l.acknowledged_at ? fmtDate(String(l.acknowledged_at).slice(0, 10)) : 'Not yet']])}` : '')
    + (l.payout_account && !c.acknowledge ? `<h4 style="margin:16px 0 6px">Pay out to</h4>${l.payout_account.account_number ? kv([['Bank', esc(l.payout_account.bank_name)], ['Account number', '<b>' + esc(l.payout_account.account_number) + '</b>'], ['Account name', esc(l.payout_account.account_name || '—')]]) : `<div class="alert warn">${icon('warn', 'sm')}<span>${l.user_id === SESS.uid ? 'Add your account details under My Profile so the loan can be paid.' : 'This person has not added account details yet. Ask them to add them under My Profile.'}</span></div>`}` : '')
    + `<h4 style="margin:16px 0 6px">Repayment schedule</h4>${sched}` + (['repaying', 'repaid'].includes(l.status) ? `<p class="small muted" style="margin:8px 0">${money(naira(l.repaid_kobo))} repaid · <b>${money(naira(l.outstanding_kobo))}</b> outstanding</p><h4 style="margin:12px 0 6px">Payments</h4>${pays}` : '');
  const foot = (c.set_terms ? `<button class="btn" data-act="loan.terms" data-id="${l.id}">${icon('edit', 'sm')} Set Repayment Terms</button>` : '') + (c.confirm ? `<button class="btn primary" data-act="loan.confirm" data-id="${l.id}">${icon('check', 'sm')} Confirm for Disbursement</button>` : '') + (c.disburse ? `<button class="btn primary" data-act="loan.pay" data-id="${l.id}">${icon('coins', 'sm')} Record Disbursement</button>` : '')
    + (c.acknowledge ? `<button class="btn primary" data-act="loan.ack" data-id="${l.id}">${icon('check', 'sm')} I Received the Loan</button>` : '') + (c.record_payment ? `<button class="btn primary" data-act="loan.repay" data-id="${l.id}">${icon('plus', 'sm')} Record Repayment</button>` : '')
    + (c.resubmit ? `<button class="btn primary" data-act="loan.resubmit" data-id="${l.id}">${icon('edit', 'sm')} Edit and Resend</button>` : '') + (c.cancel ? `<button class="btn" data-act="loan.cancel" data-id="${l.id}">Cancel Loan</button>` : '') + `<button class="btn" data-act="ov.close">Close</button>`;
  return { l, body, foot };
}
ACT['loan.view'] = async el => {
  let d; try { d = await loanBody(el.dataset.id); } catch (e) { return toast(e.message, 'bad'); }
  openModal({ title: 'Staff loan ' + esc(d.l.loan_no), wide: true, live: false, body: d.body, foot: d.foot });
};
async function refreshLoanView(id) { closeAllOverlays(); setTimeout(() => ACT['loan.view']({ dataset: { id } }), 80); }
const loanDone = id => r => { if (r) refreshLoanView(id); };

ACT['loan.terms'] = async el => {
  const id = el.dataset.id; const l = await API.get('/hr/loans/' + id); const s = (DB.q('loanSettings') || [])[0] || {};
  const months = []; for (let i = 1; i <= 12; i++) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + i); months.push([d.toISOString().slice(0, 7), loanMonthName(d.toISOString().slice(0, 7))]); }
  openForm({ title: 'Repayment terms · ' + esc(l.loan_no), submit: 'Save terms', vals: { mode: l.deduction_mode === 'percent' ? 'percent' : 'fixed', pct: l.deduction_mode === 'percent' ? Number(l.deduction_value) : '', fixed: naira(l.monthly_repayment_kobo), first: l.first_deduction_month || '' },
    fields: [{ n: 'note', t: 'html', html: `<p class="small muted">Salary on record ${money(naira(l.monthly_salary_kobo))}. At most ${s.max_deduction_pct || 50}% of salary (${money(naira(l.monthly_salary_kobo) * (s.max_deduction_pct || 50) / 100)}) can be deducted a month, and repayment can run for at most ${s.max_months || 12} months.</p>` },
      { n: 'mode', l: 'Deduct', t: 'select', blank: false, o: [['percent', 'A percentage of salary'], ['fixed', 'A fixed amount each month']], reform: true }, { n: 'pct', l: 'Percentage of salary (%)', t: 'number', min: 1, max: 100, show: v => v.mode === 'percent', req: true, half: true }, { n: 'fixed', l: 'Amount each month (₦)', t: 'money', min: 1, show: v => v.mode !== 'percent', req: true, half: true },
      { n: 'first', l: 'First deduction', t: 'select', blank: 'The month after the employee acknowledges', o: months }],
    onSubmit: v => { apiAct(() => API.put('/hr/loans/' + id + '/terms', { mode: v.mode, value: v.mode === 'percent' ? +v.pct : kobo(v.fixed), first_deduction_month: v.first || undefined }), { reload: ['loans'], ok: 'Terms saved' }).then(loanDone(id)); } });
};
ACT['loan.confirm'] = el => confirmDlg('Confirm this loan for disbursement? HR is told, and you can then record the payout.', () => { const id = el.dataset.id; apiAct(() => API.post('/hr/loans/' + id + '/confirm', {}), { reload: ['loans'], ok: 'Confirmed for disbursement. HR has been told.' }).then(loanDone(id)); }, { title: 'Confirm for disbursement', yes: 'Confirm' });
ACT['loan.pay'] = el => {
  const id = el.dataset.id;
  openForm({ title: 'Record disbursement', submit: 'Record payout', vals: { method: 'transfer', on: today() },
    fields: [{ n: 'method', l: 'Paid by', t: 'select', blank: false, o: [['transfer', 'Bank transfer'], ['cash', 'Cash'], ['other', 'Other']], half: true }, { n: 'on', l: 'Date paid', t: 'date', req: true, half: true }, { n: 'ref', l: 'Reference (optional)' },
      { n: 'note', t: 'html', html: '<p class="small muted">The employee is asked to acknowledge that they received the money. Their repayment schedule starts after that.</p>' }],
    onSubmit: v => { apiAct(() => API.post('/hr/loans/' + id + '/disburse', { method: v.method, disbursed_on: v.on, reference: (v.ref || '').trim() || undefined }), { reload: ['loans'], ok: 'Payout recorded. The employee has been asked to acknowledge it.' }).then(loanDone(id)); } });
};
ACT['loan.repay'] = el => {
  const id = el.dataset.id; const l = DB.get('loans', id);
  openForm({ title: 'Record repayment', submit: 'Record', vals: { method: 'transfer', on: today() },
    fields: [{ n: 'note', t: 'html', html: `<p class="small muted">Payroll deductions are recorded by themselves when the payroll is approved. Use this for money paid some other way.${l ? ' Outstanding: <b>' + money(l.outstanding) + '</b>.' : ''}</p>` },
      { n: 'amount', l: 'Amount (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'on', l: 'Date paid', t: 'date', req: true, half: true }, { n: 'method', l: 'Paid by', t: 'select', blank: false, o: [['transfer', 'Bank transfer'], ['cash', 'Cash'], ['other', 'Other']], half: true }, { n: 'ref', l: 'Reference', half: true }],
    onSubmit: v => { apiAct(() => API.post('/hr/loans/' + id + '/payments', { amount_kobo: kobo(v.amount), method: v.method, paid_on: v.on, reference: (v.ref || '').trim() || undefined }), { reload: ['loans'], ok: 'Repayment recorded' }).then(loanDone(id)); } });
};
