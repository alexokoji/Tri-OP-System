'use strict';
/* HR: probation and confirmation. New staff start on probation; HR is told when it is ending, records the appraisal,
   the confirmation is approved, and HR then confirms the employee. */

const PROB_STAGE = { overdue: ['Passed, ready to confirm', 'bad'], due: ['Ends today', 'warn'], approaching: ['Ending soon', 'warn'], on_track: ['On track', 'ok'], intern: ['Intern', 'info'], unknown: ['No date set', 'mute'] };
const REVIEW_L = { pending_approval: ['Waiting for approval', 'warn'], approved: ['Approved: ready to confirm', 'ok'], rejected: ['Declined', 'bad'], returned: ['Sent back', 'warn'], extended: ['Probation extended', 'info'], recorded: ['Recorded', 'mute'], confirmed: ['Confirmed', 'ok'] };
const REC_L = { confirm: 'Confirm as full staff', extend: 'Extend probation', not_confirm: 'Do not confirm' };

function probationLeft(e) {
  if (!e.probEnd) return '';
  const d = Math.round((new Date(e.probEnd + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 864e5);
  return d > 0 ? d + ' day' + (d === 1 ? '' : 's') + ' left' : d === 0 ? 'Ends today' : 'Passed ' + (-d) + ' day' + (d === -1 ? '' : 's') + ' ago';
}
/* How far through probation, as a percentage of the period (resumption date to due date). */
function probationPct(e) {
  if (!e.start || !e.probEnd) return 0;
  const a = Date.parse(e.start + 'T12:00:00'), b = Date.parse(e.probEnd + 'T12:00:00'), n = Date.now();
  return b <= a ? 100 : Math.max(0, Math.min(100, Math.round((n - a) / (b - a) * 100)));
}
/* The button that moves a person to their next step. */
function probationAction(id, review, status) {
  if (review && review.status === 'approved') return `<button class="btn sm primary" data-act="prob.confirm" data-id="${id}">${icon('check', 'sm')} Confirm Employee</button>`;
  if (review && review.status === 'pending_approval') return review.approval_request_id ? `<a class="btn sm" href="#/approvals">Waiting for approval</a>` : '';
  return `<button class="btn sm ${status === 'overdue' ? 'primary' : ''}" data-act="prob.appraise" data-id="${id}">${icon('clipboard', 'sm')} Record Appraisal</button>`;
}

function hrProbation() {
  const list = DB.q('probation'); const p = (DB.q('hrpolicy') || [])[0];
  const prob = list.filter(x => x.status === 'probationary');
  const due = prob.filter(x => ['overdue', 'due'].includes(x.stage)).length, soon = prob.filter(x => x.stage === 'approaching').length, interns = list.length - prob.length;
  const kpis = pplKpis([
    tile({ cls: due ? 'lime' : '', ic: 'clock', title: 'Ready to confirm', value: due, sub: due ? 'Have passed probation' : 'Nobody is waiting' }),
    tile({ cls: '', ic: 'calendar', title: 'Ending soon', value: soon, sub: 'Within ' + (p ? p.probation_alert_days : 30) + ' days' }),
    tile({ cls: 'dark', ic: 'users', title: 'On probation', value: prob.length, sub: interns ? interns + ' intern' + (interns === 1 ? '' : 's') + ' also listed' : 'Not including interns' }),
  ]);
  const table1 = tableV({ kanban: { items: DB.q('probation').map(x => ({ ...x, left: probationLeft(x) })), cols: [['overdue', 'Ready to confirm', 'check'], ['approaching', 'Ending soon', 'clock'], ['on_track', 'On track', 'users'], ['intern', 'Interns', 'user']], of: x => x.stage, open: x => vwGo('hr/employee/' + x.id), card: x => ({ top: `<span class="tag">${esc(x.dept || '')}</span>`, title: x.name, sub: esc(x.title || ''), meta: `<span class="small muted">Ends ${esc(fmtDate(x.probEnd))}</span>` }) },
  gantt: { items: DB.q('probation'), head: 'Employee', legend: 'On probation', start: x => x.start, end: x => x.probEnd, title: x => x.name, sub: x => x.dept, label: x => x.daysLeft != null ? x.daysLeft + ' days left' : '', tone: x => x.stage === 'overdue' ? 'late' : '', open: x => vwGo('hr/employee/' + x.id) } }, { id: 'probation', title: 'Probation and confirmation', rows: () => DB.q('probation').map(x => ({ ...x, left: probationLeft(x) })), ph: 'Search staff', sort: { k: 'end', dir: 1 }, onRow: x => { location.hash = '#/hr/employee/' + x.id; }, empty: 'Nobody is on probation.',
    filters: [{ k: 'stage', l: 'Stage', o: [['overdue', 'Ready to confirm'], ['approaching', 'Ending soon'], ['on_track', 'On track'], ['intern', 'Interns']], get: x => x.stage }],
    cols: [
      { k: 'name', l: 'Employee', r: x => pplWho(x.name, x.title), x: x => x.name },
      { k: 'dept', l: 'Department', r: x => esc(x.dept || '—'), x: x => x.dept },
      { k: 'start', l: 'Resumed', r: x => fmtDate(x.start), sv: x => x.start },
      { k: 'end', l: 'Probation ends', r: x => x.status === 'intern' ? '<span class="muted">—</span>' : `<b>${fmtDate(x.probEnd)}</b><div class="small muted">${esc(x.left)}</div>`, sv: x => x.probEnd || '9999' },
      { k: 'stage', l: 'Stage', r: x => spill(...PROB_STAGE[x.stage]), x: x => PROB_STAGE[x.stage][0] },
      { k: 'review', l: 'Appraisal', r: x => x.review ? spill(...REVIEW_L[x.review.status]) : '<span class="muted">Not yet</span>', x: x => x.review ? REVIEW_L[x.review.status][0] : '' },
      { k: 'a', l: '', r: x => probationAction(x.id, x.review, x.stage), x: () => '' },
    ] });
  return kpis + pplNote('clock', `New staff start on probation for <b>${p ? p.probation_months : 6} months</b> from their resumption date. HR is alerted ${p ? p.probation_alert_days : 30} days before it ends and again when it has passed. Record the appraisal, the confirmation goes for approval, then confirm the employee here. ${canManageLeave() ? '<a href="#" data-act="prob.settings">Change the period</a>' : ''}`) + '<div style="height:14px"></div>' + table1;
}

/* The appraisal at the end of probation (or an intern's review), and what HR recommends. */
ACT['prob.appraise'] = el => {
  const id = el.dataset.id; const e = empRec(id); if (!e) return;
  const isIntern = e.empStatus === 'intern';
  openForm({ title: 'Appraisal for ' + e.name, wide: true, submit: 'Save Appraisal',
    fields: [
      { n: 'rec', l: 'Recommendation', t: 'select', req: true, reform: true, blank: false, o: [['confirm', 'Confirm as a full staff member'], ...(isIntern ? [] : [['extend', 'Extend probation']]), ['not_confirm', 'Do not confirm']] },
      { n: 'extend_to', l: 'Probation now ends on', t: 'date', req: true, show: v => v.rec === 'extend', min: addDays(e.probEnd || today(), 1), hint: 'Currently ends ' + fmtDate(e.probEnd) + '.' },
      { n: 'rating', l: 'Overall rating', t: 'select', half: true, blank: 'Not rated', o: [[5, '5 · Excellent'], [4, '4 · Good'], [3, '3 · Meets expectations'], [2, '2 · Below expectations'], [1, '1 · Poor']] },
      { n: 'date', l: 'Appraisal date', t: 'date', half: true },
      { n: 'summary', l: 'Appraisal notes', t: 'textarea', req: true, hint: 'How they have performed, strengths, areas to improve. At least a sentence.', vf: v => String(v || '').trim().length < 10 ? 'Write a little more.' : '' },
      { n: 'note', t: 'html', html: v => v.rec === 'confirm' ? '<p class="small muted">Confirming goes to the executive for approval. Nothing changes until it is approved and you confirm the employee.</p>' : '' },
    ],
    vals: { rec: 'confirm', date: today() },
    onSubmit: v => {
      const body = { recommendation: v.rec, summary: v.summary.trim(), review_date: v.date || undefined, rating: v.rating ? Number(v.rating) : undefined, extend_to: v.rec === 'extend' ? v.extend_to : undefined };
      apiAct(async () => { const r = await API.post('/hr/employees/' + id + '/probation/appraisal', body); await loadEmployeeDetail(id).catch(() => null); return r; },
        { reload: ['employees', 'probation', 'approvals'], ok: v.rec === 'confirm' ? 'Appraisal saved. Confirmation sent for approval.' : v.rec === 'extend' ? 'Probation extended' : 'Appraisal recorded' });
    } });
};

ACT['prob.confirm'] = el => {
  const id = el.dataset.id; const e = empRec(id); if (!e) return;
  confirmDlg(`Confirm <b>${esc(e.name)}</b> as a full staff member? Their leave and loan access for confirmed staff starts at once, and they and their line manager are told.`,
    () => apiAct(async () => { const r = await API.post('/hr/employees/' + id + '/probation/confirm', {}); await loadEmployeeDetail(id).catch(() => null); return r; }, { reload: ['employees', 'probation', 'myLeave'], ok: e.name + ' is now a confirmed employee' }),
    { title: 'Confirm employee', yes: 'Confirm Employee' });
};

/* Corrections: put someone back on probation, or mark them as an intern. Confirmation itself goes through the appraisal. */
ACT['emp.status'] = el => {
  const id = el.dataset.id; const e = empRec(id); if (!e) return;
  openForm({ title: 'Change status for ' + e.name, submit: 'Change Status',
    fields: [{ t: 'html', html: '<p class="small muted">Use this to correct a record, for example someone who rejoins and starts probation again. To make someone a confirmed employee, record their appraisal instead.</p>' },
      { n: 'status', l: 'New status', t: 'select', req: true, blank: false, o: [['probationary', 'Probationary'], ['intern', 'Intern']].filter(([k]) => k !== e.empStatus) }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }],
    onSubmit: v => { apiAct(async () => { const r = await API.post('/hr/employees/' + id + '/status', { status: v.status, reason: v.reason.trim() }); await loadEmployeeDetail(id).catch(() => null); return r; }, { reload: ['employees', 'probation'], ok: 'Status changed' }); } });
};

/* The employee page card: status, probation timeline, appraisals and the next step. */
function epEmployment(e, w) {
  const st = e.empStatus || 'confirmed'; const tone = EMP_STATUS_TONE[st] || '';
  const pr = e.prob; const reviews = (pr && pr.reviews) || [];
  const open = reviews.find(r => ['pending_approval', 'approved'].includes(r.status));
  let body = kv([['Status', spill(EMP_STATUS[st] || st, tone)], ['Resumed', e.start ? esc(fmtDate(e.start)) : '<span class="muted">—</span>']].concat(
    st === 'probationary' ? [['Probation ends', e.probEnd ? `<b>${esc(fmtDate(e.probEnd))}</b> <span class="muted">· ${esc(probationLeft(e))}</span>` : '<span class="muted">—</span>']] : [],
    st === 'confirmed' && e.confirmedOn ? [['Confirmed on', esc(fmtDate(e.confirmedOn))]] : []));
  if (st === 'probationary' && e.probEnd) body += `<div class="prog" style="margin:10px 0 4px" role="img" aria-label="${probationPct(e)}% of probation done"><i style="width:${probationPct(e)}%"></i></div><div class="small muted">${probationPct(e)}% of probation done</div>`;
  if (st !== 'confirmed') body += `<p class="small muted" style="margin-top:10px">${st === 'intern' ? 'Interns have restricted access to benefits reserved for confirmed staff.' : 'Until confirmed, benefits reserved for confirmed staff stay locked.'} Access changes by itself the moment they are confirmed.</p>`;
  if (reviews.length) body += `<div class="pp-sub-h" style="margin-top:14px">Appraisals</div>` + reviews.map(r => lrow({ ic: 'clipboard', tone: 'sage', title: esc(REC_L[r.recommendation] || r.recommendation) + (r.rating ? ` · ${r.rating}/5` : ''), sub: esc(fmtDate(r.review_date) + (r.reviewed_by_name ? ' · by ' + r.reviewed_by_name : '') + ' · ' + r.summary), right: spill(...(REVIEW_L[r.status] || [r.status, 'mute'])), cls: 'wrapr' })).join('');
  let acts = '';
  if (w && st !== 'confirmed') {
    acts = probationAction(e.id, open || null, '') + `<button class="btn sm" data-act="emp.status" data-id="${e.id}">Change Status</button>`;
  } else if (w && st === 'confirmed') acts = `<button class="btn sm" data-act="emp.status" data-id="${e.id}">Change Status</button>`;
  return epSection('Employment Status', 'shield', body, acts);
}
