'use strict';
/* ----- leave (HR-03) ----- */
const LEAVE_TONE = { pending: 'warn', approved: 'ok', rejected: 'bad' };
function hrLeave() { return hrLeaveMain() + holidaysCard() + leaveTypesCard(); }
function hrLeaveMain() {
  const ids = scopeUserIds(); const t = today(); const rows = () => DB.q('leaves').filter(l => ids.includes(l.userId)).map(l => ({ ...l, name: userName(l.userId), dept: userById(l.userId)?.dept || '', appr: DB.get('approvals', l.apprId) || DB.q('approvals').find(a => a.type === 'leave' && a.ref === l.id) }));
  const cal = DB.q('leaves').filter(l => l.status !== 'rejected' && ids.includes(l.userId)).flatMap(l => { const out = []; for (let d = l.from; d <= l.to; d = addDays(d, 1)) out.push({ d, t: userName(l.userId).split(' ')[0] + ' · ' + l.type, cls: l.status === 'approved' ? '' : 'w' }); return out; });
  const e = empOf(SESS.uid); const ann = DB.q('myLeave').find(b => b.key === 'annual'); const left = ann ? (ann.entitlement == null ? null : ann.remaining) : e ? e.leaveAllow - (e.leaveTaken || 0) : null;
  const mine = DB.q('leaves').filter(l => ids.includes(l.userId));
  const away = mine.filter(l => l.status === 'approved' && l.from <= t && l.to >= t), pend = mine.filter(l => l.status === 'pending');
  const soon = mine.filter(l => l.status === 'approved' && l.to >= t).sort(by(l => l.from)).slice(0, 6);
  const awayList = soon.length ? soon.map(l => { const n = userName(l.userId); const now = l.from <= t; const d = Math.round((new Date(l.from + 'T12:00:00') - new Date(t + 'T12:00:00')) / 864e5); return lrow({ lead: initials(n), tone: pplTone(n), title: esc(n), sub: esc(l.type) + ' · ' + fmtDate(l.from) + ' to ' + fmtDate(l.to), right: spill(now ? 'Away now' : d === 1 ? 'Tomorrow' : 'In ' + d + ' days', now ? 'ok' : 'mute') }); }).join('') : pplEmpty('Nobody is away or has leave booked.', 'calendar');
  return pplKpis([
    tile({ cls: 'lime', ic: 'calendar', title: 'My annual leave', value: left == null ? '—' : left, unit: 'days left', caps: { v: left || 0, max: (ann && ann.entitlement) || e?.leaveAllow || 20 } }),
    tile({ cls: '', ic: 'clock', title: 'Pending requests', value: pend.length, delta: monthDelta(DB.q('leaves'), l => l.created), sub: pend.length ? 'Waiting for a line manager' : 'Nothing waiting' }),
    tile({ cls: 'dark', ic: 'users', title: 'Away today', value: away.length, sub: away.length ? away.slice(0, 3).map(l => userName(l.userId).split(' ')[0]).join(', ') : 'Everyone is in' }),
  ]) + `<div class="pp-cols wide">${tableV({ kanban: { items: rows(), cols: [['pending', 'Waiting', 'clock'], ['approved', 'Approved', 'check'], ['rejected', 'Rejected', 'x']], of: l => l.status, open: l => l.appr ? vwOpen('openApproval', l.appr.id) : '',
    card: l => ({ top: `<span class="tag">${esc(l.type)}</span>`, title: l.name, sub: esc(l.dept || ''), meta: `<span class="small muted">${esc(fmtDate(l.from))} to ${esc(fmtDate(l.to))}</span>`, due: l.days ? `<span class="wk-due">${l.days} day${l.days === 1 ? '' : 's'}</span>` : '' }) },
  gantt: { items: rows(), head: 'Person', legend: 'Booked', start: l => l.from, end: l => l.to, title: l => l.name, sub: l => l.type, label: l => (l.days || '') + (l.days ? 'd' : ''), tone: l => l.status === 'approved' ? 'done' : l.status === 'rejected' ? 'late' : '', open: l => l.appr ? vwOpen('openApproval', l.appr.id) : '', empty: 'No leave to show yet.' } }, { id: 'leaves', title: 'Leave', rows, sort: { k: 'from', dir: -1 }, empty: 'No leave requests.', filters: [{ k: 'status', l: 'Status', o: ['pending', 'approved', 'rejected'], get: l => l.status }, { k: 'type', l: 'Type', o: LEAVE_TYPES, get: l => l.type }], tools: `<button class="btn sm primary" data-act="leave.new">${icon('plus', 'sm')} Request leave</button>`, onRow: l => l.appr ? openApproval(l.appr.id) : null, cols: [{ k: 'name', l: 'Employee', r: l => pplWho(l.name, l.dept), x: l => l.name }, { k: 'type', l: 'Type' }, { k: 'from', l: 'Dates', r: l => fmtDate(l.from) + ' – ' + fmtDate(l.to), sv: l => l.from }, { k: 'days', l: 'Days', num: true }, { k: 'status', l: 'Status', r: l => spill(l.status, LEAVE_TONE[l.status] ?? ''), x: l => l.status }] })}<div class="stack">${myLeaveCard()}${card('Away now and coming up', awayList, { ic: 'users' })}${card('Team calendar', calendarHtml('leavecal', cal), { ic: 'calendar' })}</div></div>${hrW() || isExec() ? table({ id: 'balances', title: 'Leave balances', rows: () => DB.q('employees').map(e => ({ ...e, left: e.leaveAllow - (e.leaveTaken || 0) })), ps: 8, cols: [{ k: 'name', l: 'Employee', r: e => pplWho(e.name, e.dept), x: e => e.name }, { k: 'leaveAllow', l: 'Allowance', num: true }, { k: 'leaveTaken', l: 'Taken', num: true, r: e => e.leaveTaken || 0 }, { k: 'left', l: 'Remaining', num: true, r: e => `<span class="row" style="justify-content:flex-end;gap:10px">${pplPips(e.left, e.leaveAllow || 0, { max: 10 })}<b>${e.left}</b></span>`, sv: e => e.left }] }) : ''}`;
}
ACT['leave.new'] = () => {
  const bal = DB.q('myLeave'); const ok = bal.filter(b => b.eligible); const no = bal.filter(b => !b.eligible);
  const fields = [ok.length ? { n: 'type', l: 'Type', t: 'select', req: true, blank: false, o: ok.map(b => [b.key, b.name + (b.entitlement == null ? '' : ' · ' + b.remaining + ' left')]) } : { n: 'x', t: 'html', html: '<p class="small muted">You cannot apply for any leave right now. See why under My Leave Balances.</p>' },
    { n: 'from', l: 'From', t: 'date', req: true, half: true }, { n: 'to', l: 'To', t: 'date', req: true, half: true, vf: (v, all) => all.from && v < all.from ? 'End date is before the start date.' : '' }, { n: 'reason', l: 'Reason', t: 'textarea' },
    { n: 'info', t: 'html', html: '<p class="small muted">Weekends and public holidays are not counted for leave measured in working days. Your line manager approves unless the leave type says otherwise.</p>' + (no.length ? `<p class="small muted" style="margin-top:6px"><b>Not open to you yet:</b> ${no.map(b => esc(b.name)).join(', ')}.</p>` : '') }];
  if (!ok.length && bal.length) return openForm({ title: 'Request leave', fields: [fields[0]], submit: 'Close', onSubmit: () => true });
  openForm({ title: 'Request leave', fields: bal.length ? fields : [{ n: 'type', l: 'Type', t: 'select', req: true, blank: false, o: LEAVE_TYPES }].concat(fields.slice(1)),
    onSubmit: v => { apiAct(() => API.post('/hr/leave/requests', { leave_type: bal.length ? v.type : (LEAVE_KEY[v.type] || String(v.type).toLowerCase()), start_date: v.from, end_date: v.to, reason: v.reason || undefined }), { reload: ['leaves', 'employees', 'approvals', 'myLeave'], ok: r => r && r.status === 'approved' ? 'Leave recorded' : 'Sent for approval' }); } });
};
/* Every leave type for the signed-in person: what is left, what is carried over, or why it is not open to them yet. */
function myLeaveCard() {
  const bal = DB.q('myLeave'); if (!bal.length) return '';
  const rows = bal.map(b => {
    const used = b.entitlement == null ? `${b.used} day${b.used === 1 ? '' : 's'} used · no fixed limit` : `${b.used} used${b.pending ? ' · ' + b.pending + ' waiting' : ''} of ${b.entitlement}`;
    const carry = b.carried > 0 ? ` · ${b.carried} carried over${b.carryExpires ? ' (use before ' + fmtDate(b.carryExpires) + ')' : ''}` : '';
    return lrow({ ic: 'calendar', tone: b.eligible ? '' : 'sage', title: esc(b.name), sub: b.eligible ? esc(used + carry) : esc(b.reason),
      right: !b.eligible ? spill('Not open yet', 'mute') : b.entitlement == null ? spill('No limit', 'mute') : `<span class="row" style="justify-content:flex-end;gap:10px">${pplPips(Math.max(b.remaining, 0), b.entitlement, { max: 10 })}<b>${b.remaining}</b></span>`, cls: 'wrapr' });
  }).join('');
  return card('My Leave Balances', rows, { ic: 'calendar' });
}

/* Public holidays: not counted as leave days or working days. HR adds and removes them. */
function holidaysCard() {
  const hs = DB.q('holidays').slice().sort(by(h => h.date)); const w = hrW() && perm('hr', 'manage_leave');
  const rows = hs.map(h => lrow({ ic: 'calendar', title: esc(h.name), sub: fmtDate(h.date), right: w ? `<button class="iconbtn" data-act="hol.del" data-id="${h.id}" aria-label="Delete ${esc(h.name)}" title="Delete">${icon('trash', 'sm')}</button>` : '' })).join('');
  return '<div style="margin-top:16px">' + card('Public Holidays', rows || emptyState('No public holidays set.', 'calendar'), { ic: 'calendar', acts: w ? `<button class="btn sm" data-act="hol.new">${icon('plus', 'sm')} Add Holiday</button>` : '' }) + '</div>';
}
ACT['hol.new'] = () => openForm({ title: 'Add Public Holiday', fields: [{ n: 'name', l: 'Name', req: true, ph: 'e.g. Independence Day' }, { n: 'date', l: 'Date', t: 'date', req: true }], submit: 'Add', onSubmit: v => { apiAct(() => API.post('/hr/holidays', { holiday_date: v.date, name: v.name.trim() }), { reload: ['holidays'], ok: 'Holiday added' }); } });
ACT['hol.del'] = el => { const h = DB.get('holidays', el.dataset.id); if (!h) return; confirmDlg(`Remove <b>${esc(h.name)}</b> (${fmtDate(h.date)}) from the public holidays?`, () => apiAct(() => API.del('/hr/holidays/' + h.id), { reload: ['holidays'], ok: 'Holiday removed' }), { title: 'Remove holiday', yes: 'Remove', danger: true }); };
