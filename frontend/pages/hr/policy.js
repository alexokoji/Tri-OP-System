'use strict';
/* HR policy: leave types HR and administrators manage, and what each employment status may use.
   The same cards appear on the HR Leave tab (leave types) and on the Admin console (HR Policies). */

const canManageLeave = () => perm('hr', 'manage_leave') || perm('admin', 'manage_settings');
const LT_STATUS_L = { probationary: 'Probationary', confirmed: 'Confirmed', intern: 'Intern' };
const LT_APPROVAL_L = { standard: 'Line manager', extended: 'Line manager, then HR', none: 'No approval needed' };
const LT_CARRY_L = { none: 'Not carried forward', limited: 'Carried forward up to a limit', all: 'All unused days carried forward' };

/* One line saying what a leave type gives and the rules around it. */
function ltSummary(t) {
  const days = t.days == null ? 'No fixed limit' : `${t.days} ${t.basis === 'calendar' ? 'calendar' : 'working'} day${t.days === 1 ? '' : 's'} a year`;
  const who = t.statuses.length === 3 ? 'Everyone' : t.statuses.map(s => LT_STATUS_L[s]).join(' and ') + ' staff';
  const bits = [days, t.paid ? 'Paid' : 'Unpaid', who];
  if (t.minService) bits.push('After ' + t.minService + ' month' + (t.minService === 1 ? '' : 's') + ' of service');
  if (t.notice) bits.push(t.notice + ' day' + (t.notice === 1 ? '' : 's') + ' notice');
  if (t.maxReq) bits.push('Up to ' + t.maxReq + ' days at a time');
  bits.push(LT_APPROVAL_L[t.approval]);
  if (t.carry !== 'none') bits.push(t.carry === 'all' ? 'Unused days roll over' : 'Up to ' + t.carryLimit + ' unused days roll over'); if (t.carry !== 'none' && t.carryMonths) bits.push('Carried days expire after ' + t.carryMonths + ' month' + (t.carryMonths === 1 ? '' : 's'));
  return bits.join(' · ');
}

function leaveTypesCard() {
  if (!canManageLeave()) return '';
  const list = DB.q('leaveTypes').slice().sort(by(t => t.sortOrder)).sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
  const rows = list.map(t => lrow({ ic: 'calendar', tone: t.active ? '' : 'sage', title: esc(t.name) + (t.active ? '' : ' ' + spill('Not in use', 'mute')), sub: esc(ltSummary(t)) + (t.nextDays !== t.days ? ` · <b>${t.nextDays == null ? 'No fixed limit' : t.nextDays + ' days'} from next year</b>` : ''),
    right: `<button class="btn sm" data-act="lt.edit" data-id="${t.id}">${icon('edit', 'sm')} Edit</button><button class="btn sm" data-act="lt.toggle" data-id="${t.id}">${t.active ? 'Switch Off' : 'Switch On'}</button>`, cls: 'wrapr' })).join('');
  return '<div style="margin-top:16px">' + card('Leave Types', `<p class="small muted" style="margin-bottom:10px">Create the kinds of leave the company gives, set how many days each allows, who qualifies, who approves it and whether unused days roll over. Changes apply to new requests straight away; leave already approved is never changed.</p>${rows || emptyState('No leave types yet.', 'calendar')}`,
    { ic: 'calendar', acts: `<button class="btn sm primary" data-act="lt.new">${icon('plus', 'sm')} New Leave Type</button>` }) + '</div>';
}

function leaveTypeFields(t) {
  const editing = !!t;
  return [
    { n: 'name', l: 'Name', req: true, ph: 'e.g. Exam leave' }, { n: 'description', l: 'What it is for', t: 'textarea', hint: 'Shown to staff when they apply.' },
    { n: 'days', l: 'Days each year', t: 'number', min: 0, max: 365, step: 'any', half: true, hint: 'Leave empty if there is no fixed limit (for example unpaid leave).' },
    ...(editing ? [{ n: 'from', l: 'A new number starts', t: 'select', blank: false, o: [['this_year', 'This year'], ['next_year', 'Next year']], half: true, hint: 'Past years are never changed.' }] : [{ n: 'paid', l: 'Paid leave', t: 'check', half: true }]),
    ...(editing ? [{ n: 'paid', l: 'Paid leave', t: 'check' }] : []),
    { n: 'basis', l: 'Days are counted as', t: 'select', blank: false, o: [['working', 'Working days (weekends and public holidays skipped)'], ['calendar', 'Calendar days (every day counts)']] },
    { t: 'sep', l: 'Who qualifies' },
    { n: 'statuses', l: 'Employment status', t: 'multi', req: true, o: [['probationary', 'Probationary'], ['confirmed', 'Confirmed'], ['intern', 'Intern']] },
    { n: 'minService', l: 'Months of service needed', t: 'number', min: 0, half: true }, { n: 'notice', l: 'Days of notice needed', t: 'number', min: 0, half: true },
    { n: 'maxReq', l: 'Most days in one request', t: 'number', min: 0, half: true, hint: 'Leave empty for no limit.' },
    { n: 'approval', l: 'Approval', t: 'select', blank: false, half: true, o: [['standard', 'Line manager'], ['extended', 'Line manager, then HR'], ['none', 'No approval needed']], hint: 'Who the line manager step goes to can be changed under Approval Rules.' },
    { t: 'sep', l: 'Unused days' },
    { n: 'carry', l: 'At the end of the year', t: 'select', blank: false, reform: true, o: [['none', 'Unused days are lost'], ['limited', 'Carry forward up to a limit'], ['all', 'Carry forward everything']] },
    { n: 'carryLimit', l: 'Most days that can be carried', t: 'number', min: 1, show: v => v.carry === 'limited', half: true },
    { n: 'carryMonths', l: 'Carried days expire after (months)', t: 'number', min: 1, max: 12, show: v => v.carry && v.carry !== 'none', half: true, hint: 'Leave empty if they never expire.' },
  ];
}
const ltVals = t => t ? { name: t.name, description: t.desc, days: t.days ?? '', from: 'this_year', paid: t.paid, basis: t.basis, statuses: t.statuses.slice(), minService: t.minService, notice: t.notice, maxReq: t.maxReq ?? '', approval: t.approval, carry: t.carry, carryLimit: t.carryLimit ?? '', carryMonths: t.carryMonths ?? '' }
  : { paid: true, basis: 'working', statuses: ['probationary', 'confirmed', 'intern'], minService: 0, notice: 0, approval: 'standard', carry: 'none', days: 20 };
const ltBody = v => ({
  name: String(v.name || '').trim(), description: (v.description || '').trim() || null, days_per_year: v.days === '' || v.days == null ? null : Number(v.days), paid: !!v.paid, day_basis: v.basis, eligible_statuses: v.statuses,
  min_service_months: Number(v.minService) || 0, min_notice_days: Number(v.notice) || 0, max_days_per_request: v.maxReq === '' || v.maxReq == null ? null : Number(v.maxReq), approval_mode: v.approval,
  carry_forward: v.carry, carry_limit: v.carry === 'limited' ? Number(v.carryLimit) || null : null, carry_expires_months: v.carry !== 'none' && v.carryMonths !== '' && v.carryMonths != null ? Number(v.carryMonths) : null,
});
ACT['lt.new'] = () => openForm({ title: 'New Leave Type', wide: true, fields: leaveTypeFields(null), vals: ltVals(null), submit: 'Create',
  onSubmit: v => { apiAct(() => API.post('/hr/leave/types', ltBody(v)), { reload: ['leaveTypes', 'leaves', 'myLeave'], ok: v.name + ' created. Staff can apply for it now.' }); } });
ACT['lt.edit'] = el => {
  const t = DB.get('leaveTypes', el.dataset.id); if (!t) return;
  openForm({ title: 'Edit ' + t.name, wide: true, fields: leaveTypeFields(t), vals: ltVals(t), submit: 'Save',
    onSubmit: v => { const b = ltBody(v); b.effective_from = v.from; apiAct(() => API.patch('/hr/leave/types/' + t.id, b), { reload: ['leaveTypes', 'leaves', 'myLeave'], ok: 'Saved' }); } });
};
ACT['lt.toggle'] = el => {
  const t = DB.get('leaveTypes', el.dataset.id); if (!t) return;
  const run = () => apiAct(() => API.patch('/hr/leave/types/' + t.id, { active: !t.active }), { reload: ['leaveTypes', 'leaves', 'myLeave'], ok: t.name + (t.active ? ' switched off' : ' switched on') });
  if (t.active) confirmDlg(`Switch off <b>${esc(t.name)}</b>? Staff will not be able to apply for it. Requests already made and balances stay on record, and you can switch it on again at any time.`, run, { title: 'Switch off leave type', yes: 'Switch off', danger: true });
  else run();
};

/* What each employment status may use. Administrators change it; HR can read it. */
function statusPolicyCard() {
  const p = (DB.q('hrpolicy') || [])[0]; if (!p) return '';
  const canEdit = perm('admin', 'manage_settings');
  const head = `<div class="pol-row pol-head"><span></span>${p.statuses.map(s => `<b>${esc(s.label)}</b>`).join('')}</div>`;
  const rows = p.benefits.map(b => `<div class="pol-row"><span><b>${esc(b.label)}</b><small class="muted">${esc(b.description)}</small></span>${p.statuses.map(s => {
    const on = p.matrix[b.key][s.key];
    return canEdit ? `<button type="button" class="pol-cell ${on ? 'on' : ''}" data-act="pol.benefit" data-s="${s.key}" data-b="${b.key}" aria-pressed="${on}" title="Click to change">${icon(on ? 'check' : 'lock', 'sm')} ${on ? 'Allowed' : 'Not allowed'}</button>` : `<span class="pol-cell ${on ? 'on' : ''}">${on ? 'Allowed' : 'Not allowed'}</span>`;
  }).join('')}</div>`).join('');
  return card('What Each Status May Use', `<p class="small muted" style="margin-bottom:10px">Probationary staff and interns are kept away from benefits reserved for confirmed staff. This is enforced inside leave and loans, not only shown as a warning. Once HR confirms someone, their access changes by itself. Individual leave types can narrow it further.</p><div class="pol-grid">${head}${rows}</div>${canEdit ? '' : '<p class="small muted" style="margin-top:8px">Only an administrator can change this table.</p>'}`, { ic: 'shield' });
}
ACT['pol.benefit'] = el => {
  const { s, b } = el.dataset; const p = DB.q('hrpolicy')[0]; const now = p.matrix[b][s];
  const go = () => apiAct(() => API.put('/hr/policy/benefits', { status: s, benefit: b, allowed: !now }), { reload: ['hrpolicy'], ok: 'Saved' });
  if (now) confirmDlg(`Stop <b>${esc(p.statuses.find(x => x.key === s).label.toLowerCase())}</b> staff from using <b>${esc(p.benefits.find(x => x.key === b).label.toLowerCase())}</b>? It takes effect at once.`, go, { title: 'Change access', yes: 'Stop access', danger: true }); else go();
};

function probationSettingsCard() {
  const p = (DB.q('hrpolicy') || [])[0]; if (!p) return '';
  const can = canManageLeave();
  return card('Probation', kv([['Probation period', p.probation_months + ' month' + (p.probation_months === 1 ? '' : 's') + ' from the resumption date'], ['HR is told before it ends', p.probation_alert_days + ' days ahead, and again when it has passed']])
    + '<p class="small muted" style="margin-top:10px">Everyone newly added starts as probationary. The confirmation due date is worked out from the resumption date; an individual\'s period can be changed on their record.</p>', { ic: 'clock', acts: can ? `<button class="btn sm" data-act="prob.settings">${icon('edit', 'sm')} Change</button>` : '' });
}
ACT['prob.settings'] = () => {
  const p = DB.q('hrpolicy')[0]; if (!p) return;
  openForm({ title: 'Probation', fields: [{ n: 'm', l: 'Probation period (months)', t: 'number', min: 1, max: 24, req: true, half: true }, { n: 'd', l: 'Tell HR this many days before it ends', t: 'number', min: 1, max: 120, req: true, half: true }], vals: { m: p.probation_months, d: p.probation_alert_days },
    onSubmit: v => { apiAct(() => API.put('/hr/policy/probation', { probation_months: Number(v.m), probation_alert_days: Number(v.d) }), { reload: ['hrpolicy', 'probation'], ok: 'Saved. It applies to people added from now on; existing due dates are unchanged.' }); } });
};

/* Admin console: HR Policies */
function admHrPolicy() {
  const types = DB.q('leaveTypes'); const live = types.filter(t => t.active).length; const p = (DB.q('hrpolicy') || [])[0] || {};
  const kpis = admKpis(
    tile({ cls: 'lime', ic: 'calendar', title: 'Leave types', value: live, unit: live === 1 ? 'in use' : 'in use', sub: types.length > live ? (types.length - live) + ' switched off' : 'Create more any time' }),
    tile({ ic: 'clock', title: 'Probation period', value: p.probation_months || 6, unit: 'months', sub: 'HR is told ' + (p.probation_alert_days || 30) + ' days before it ends' }),
    admDark({ ic: 'shield', title: 'Access follows employment status', sub: 'Probationary, Confirmed and Intern are kept apart from the system role.' }));
  return kpis + `<div class="stack adm-gap">${statusPolicyCard()}${probationSettingsCard()}${loanSettingsCard()}</div>${leaveTypesCard()}`;
}

/* Management's loan limits: how much, for how long and how much of salary can go on repayment. */
function loanSettingsCard() {
  const s = (DB.q('loanSettings') || [])[0]; if (!s) return '';
  const adm = perm('admin', 'manage_settings');
  return card('Staff loans', kv([['Most an employee can borrow', s.salary_multiple + ' times their monthly salary'], ['Longest repayment', s.max_months + ' months'], ['Most deducted from salary a month', s.max_deduction_pct + '%'], ['Service needed before applying', s.min_service_months ? s.min_service_months + ' months' : 'None beyond being confirmed'], ['Open loans at once', s.one_at_a_time ? 'One per employee' : 'No limit'], ['Processing time', s.processing_days + ' days'], ['Overdue reminder after', s.overdue_grace_days + ' days past the due date']])
    + '<p class="small muted" style="margin-top:10px">Which statuses may apply is set in the table above (Staff loans). The employee sees the most they can borrow before applying, and anything over the limits is refused.</p>', { ic: 'coins', acts: adm ? `<button class="btn sm" data-act="loan.settings">${icon('edit', 'sm')} Change</button>` : '' });
}
ACT['loan.settings'] = () => {
  const s = (DB.q('loanSettings') || [])[0]; if (!s) return;
  openForm({ title: 'Staff loan limits', vals: { m: s.salary_multiple, mo: s.max_months, p: s.max_deduction_pct, sv: s.min_service_months, one: s.one_at_a_time, d: s.processing_days, g: s.overdue_grace_days },
    fields: [{ n: 'm', l: 'Most borrowed (times monthly salary)', t: 'number', min: 0.5, max: 36, req: true, half: true }, { n: 'mo', l: 'Longest repayment (months)', t: 'number', min: 1, max: 60, req: true, half: true }, { n: 'p', l: 'Most deducted from salary a month (%)', t: 'number', min: 1, max: 100, req: true, half: true }, { n: 'sv', l: 'Months of service needed', t: 'number', min: 0, max: 120, req: true, half: true },
      { n: 'd', l: 'Processing time (days)', t: 'number', min: 0, max: 60, req: true, half: true }, { n: 'g', l: 'Remind about overdue after (days)', t: 'number', min: 0, max: 60, req: true, half: true }, { n: 'one', l: 'Only one open loan per employee', t: 'check' }],
    onSubmit: v => { apiAct(() => API.put('/hr/loans/settings', { salary_multiple: +v.m, max_months: Math.round(+v.mo), max_deduction_pct: +v.p, min_service_months: Math.round(+v.sv), processing_days: Math.round(+v.d), overdue_grace_days: Math.round(+v.g), one_at_a_time: !!v.one }), { reload: ['loanSettings'], ok: 'Saved. It applies to new applications.' }); } });
};
