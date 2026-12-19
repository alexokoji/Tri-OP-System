'use strict';
/* appraisals (PRF-03): cycles with participants, self-review, manager review, calibration, and the history kept on the profile */
const aprStars = r => r ? pplStars(r) + ' <b>' + r + ' / 5</b>' : '—';
function prfAppraisals() {
  const rows = () => DB.q('appraisals').map(a => ({ ...a, name: a.name || userName(a.userId), mgrName: a.mgrName || userName(a.mgrId) }));
  const mgr = perm('appraisals', 'manage');
  const cycles = DB.q('apprCycles').sort(by(c => c.start, -1)); const all = DB.q('appraisals');
  const done = all.filter(a => a.status === 'Calibrated').length, over = all.filter(a => a.overdue).length;
  const cycleCards = mgr && cycles.length ? `<div class="pp-cols">${cycles.slice(0, 2).map(c => card(esc(c.name), `<div class="pp-chead">${spill(c.open ? 'Open' : 'Closed', c.open ? 'warn' : 'ok')}<span class="muted">${fmtDate(c.start)} to ${fmtDate(c.end)}</span></div>${pplSplit([{ v: c.calibrated, c: 'on', l: 'Calibrated' }, { v: c.managerDone, c: 'late', l: 'Waiting for calibration' }, { v: c.selfSubmitted, c: 'leave', l: 'Waiting for manager' }, { v: c.pending, c: 'off', l: 'Waiting for self-review' }], c.n)}<div style="margin:10px 0 12px">${pplLegend([['on', 'Calibrated', c.calibrated], ['late', 'Calibration', c.managerDone], ['leave', 'Manager', c.selfSubmitted], ['off', 'Self-review', c.pending]])}</div>${pplKv([['People', c.n], ['Deadlines', [c.selfDue, c.managerDue, c.calibrationDue].filter(Boolean).map(fmtDate).join(' · ') || '—']])}${c.open ? `<div class="pp-actions" style="margin-top:12px"><button class="btn sm" data-act="apr.add" data-id="${c.id}">${icon('plus', 'sm')} Add people</button><button class="btn sm" data-act="apr.close" data-id="${c.id}">Close cycle</button></div>` : ''}`, { ic: 'trophy' })).join('')}</div>` : '';
  return pplKpis([
    tile({ cls: 'lime', ic: 'trophy', delta: monthDelta(all, a => a.created), title: 'Appraisals', value: all.length, sub: cycles.filter(c => c.open).length + ' open cycle' + (cycles.filter(c => c.open).length === 1 ? '' : 's') }),
    tile({ cls: '', ic: 'check', title: 'Calibrated', value: done, unit: all.length ? '/ ' + all.length : '', caps: { v: done, max: all.length || 1 } }),
    tile({ cls: 'dark', ic: 'warn', title: 'Overdue', value: over, sub: over ? 'Past a review deadline' : 'Everyone is on schedule' }),
  ]) + pplNote('shield', 'Each person writes a self-review, their line manager reviews and rates, and HR or an executive calibrates the final rating. You see your manager’s review once your appraisal is calibrated. Finished appraisals stay on the staff profile.')
    + cycleCards + table({ id: 'appr2', title: 'Appraisals', rows, ph: 'Search appraisals', onRow: a => openAppraisal(a.id), empty: 'No appraisals yet. Start a cycle to begin.',
      filters: [{ k: 'cycle', l: 'Cycle', o: uniq(DB.q('appraisals').map(a => a.cycle)), get: a => a.cycle }, { k: 'status', l: 'Status', o: ['Pending', 'Self-review submitted', 'Manager review done', 'Calibrated'], get: a => a.status }],
      tools: mgr ? `<button class="btn sm primary" data-act="apr.cycle">${icon('plus', 'sm')} Start appraisal cycle</button>` : '',
      cols: [{ k: 'name', l: 'Employee', r: a => pplWho(a.name, a.cycle), x: a => a.name }, { k: 'mgrName', l: 'Manager' }, { k: 'rating', l: 'Rating', r: a => a.final || a.rating ? aprStars(a.final || a.rating) : '<span class="pill mute">Not rated</span>', x: a => a.final || a.rating || '', sv: a => a.final || a.rating || 0 },
        { k: 'status', l: 'Status', r: a => spill(a.status, a.status === 'Calibrated' ? 'ok' : a.overdue ? 'bad' : 'warn') + (a.overdue ? ' ' + spill('Overdue', 'bad') : ''), x: a => a.status }] });
}
ACT['apr.cycle'] = () => {
  const y = new Date().getFullYear(), h2 = new Date().getMonth() >= 6;
  openForm({ title: 'Start appraisal cycle', wide: true, fields: [
    { n: 'cycle', l: 'Cycle name', req: true, v: (h2 ? 'H2 ' : 'H1 ') + y },
    { n: 'from', l: 'Period starts', t: 'date', req: true, half: true, v: h2 ? y + '-07-01' : y + '-01-01' }, { n: 'to', l: 'Period ends', t: 'date', req: true, half: true, v: h2 ? y + '-12-31' : y + '-06-30' },
    { n: 'selfDue', l: 'Self-review due', t: 'date', req: true, half: true, v: addDays(today(), 14) }, { n: 'mgrDue', l: 'Manager review due', t: 'date', req: true, half: true, v: addDays(today(), 28) },
    { n: 'calDue', l: 'Calibration due', t: 'date', req: true, v: addDays(today(), 42) },
    { n: 'all', l: 'Everyone', t: 'check', reform: true, v: true, hint: 'Everyone except read-only auditors. Untick to choose departments.' },
    { n: 'depts', l: 'Departments', t: 'multi', o: () => DB.q('depts').map(d => [d.id, d.name]), show: v => !v.all },
  ].map(f => ({ ...f, o: typeof f.o === 'function' ? f.o() : f.o })), vals: { all: true }, submit: 'Start cycle', onSubmit: v => {
    if (!v.all && !(v.depts || []).length) { toast('Choose at least one department, or tick Everyone.', 'bad'); return false; }
    apiAct(() => API.post('/performance/appraisal-cycles', { name: v.cycle, period_start: v.from, period_end: v.to, self_due: v.selfDue, manager_due: v.mgrDue, calibration_due: v.calDue, audience: v.all ? { type: 'all' } : { type: 'departments', ids: v.depts } }),
      { reload: ['appraisals', 'apprCycles'], ok: r => r.participants + ' appraisals created. Everyone has been told to complete their self-review.' });
  } });
};
ACT['apr.close'] = el => { const c = DB.get('apprCycles', el.dataset.id); confirmDlg(`Close <b>${esc(c.name)}</b>? Nothing more can be written in it. ${c.n - c.calibrated} of ${c.n} appraisals are not calibrated yet.`, () => apiAct(() => API.post('/performance/appraisal-cycles/' + c.id + '/close'), { reload: ['appraisals', 'apprCycles'], ok: 'Cycle closed' }), { yes: 'Close cycle' }); };
ACT['apr.add'] = el => { const c = DB.get('apprCycles', el.dataset.id); const have = new Set(DB.q('appraisals').filter(a => a.cycleId === c.id).map(a => a.userId)); openForm({ title: 'Add people to ' + esc(c.name), fields: [{ n: 'to', l: 'People', t: 'multi', req: true, o: coUsers().filter(u => u.role !== 'auditor' && !have.has(u.id)).map(u => [u.id, u.name]) }], submit: 'Add', onSubmit: v => { apiAct(() => API.post('/performance/appraisal-cycles/' + c.id + '/participants', { user_ids: v.to }), { reload: ['appraisals', 'apprCycles'], ok: r => r.added + ' added' }); } }); };

async function openAppraisal(id) {
  try { APRX[id] = await API.get('/performance/appraisals/' + id); } catch (e) { return toast(e.message, 'bad'); }
  openDrawer(() => {
    const a = APRX[id]; if (!a) return null; const hidden = a.user_id === SESS.uid && a.status !== 'calibrated';
    const self = a.can_self_review ? `<form data-submit="apr.self" data-id="${id}"><div class="fld"><textarea name="t" placeholder="Achievements, challenges and what you want to improve"></textarea></div><div class="fld" style="margin-top:8px"><label>Your own rating (optional)</label><select name="r">${opts([1, 2, 3, 4, 5], '', 'No rating')}</select></div><button class="btn primary sm" style="margin-top:8px">Submit self-review</button></form>`
      : `<p style="white-space:pre-wrap">${esc(a.self_review || 'Not submitted yet.')}</p>${a.self_rating ? `<p class="small muted">Own rating ${aprStars(a.self_rating)}</p>` : ''}`;
    const man = a.can_manager_review ? `<form data-submit="apr.mgr" data-id="${id}"><div class="fld"><label>Rating (1 to 5)</label><select name="r">${opts([1, 2, 3, 4, 5], 3)}</select></div><div class="fld"><textarea name="t" placeholder="Assessment and development points"></textarea></div><button class="btn primary sm" style="margin-top:8px">Submit manager review</button></form>`
      : hidden && a.status !== 'pending' ? `<p class="muted">Your manager’s review is shared with you once your appraisal is calibrated.</p>` : `<p>${a.manager_rating ? aprStars(a.manager_rating) : '—'}</p><p style="white-space:pre-wrap">${esc(a.manager_review || '')}</p>${a.manager ? `<p class="small muted">Manager: ${esc(a.manager)}</p>` : ''}`;
    const cal = a.can_calibrate ? `<form data-submit="apr.cal" data-id="${id}"><div class="fld"><label>Final rating</label><select name="r">${opts([1, 2, 3, 4, 5], a.manager_rating || 3)}</select></div><div class="fld"><label>Reason (needed when it differs from the manager’s rating)</label><textarea name="n"></textarea></div><button class="btn primary sm" style="margin-top:8px">Calibrate and close</button></form>`
      : `<p>${a.final_rating ? 'Final: ' + aprStars(a.final_rating) : '—'}</p>${a.calibration_note ? `<p style="white-space:pre-wrap">${esc(a.calibration_note)}</p>` : ''}${a.calibrated_by ? `<p class="small muted">Calibrated by ${esc(a.calibrated_by)}</p>` : ''}`;
    return { title: esc(a.person) + ' · ' + esc(a.cycle), body: `<div class="pp-hero">${pplLead(a.person, 'lg')}<div><b>${esc(a.person)}</b><div class="chips">${spill(a.status_label, a.status === 'calibrated' ? 'ok' : 'warn')}${a.overdue ? spill('Overdue', 'bad') : ''}</div><div class="small muted" style="margin-top:6px">${fmtDate(day(a.period_start))} to ${fmtDate(day(a.period_end))}${a.self_due ? ' · self-review due ' + fmtDate(day(a.self_due)) : ''}</div></div></div>${pplSec('Self-review', self, 'user')}${pplSec('Manager review', man, 'users')}${pplSec('Calibration', cal, 'scale')}`, foot: '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
const aprDo = (f, path, body, ok) => { const id = f.dataset.id; apiAct(async () => { const r = await API.post('/performance/appraisals/' + id + '/' + path, body); APRX[id] = r; return r; }, { reload: ['appraisals', 'apprCycles'], ok }).then(() => refreshOverlays()); };
ACT['apr.self'] = f => aprDo(f, 'self-review', { text: f.t.value, rating: f.r.value ? +f.r.value : undefined }, 'Self-review submitted. Your manager has been told.');
ACT['apr.mgr'] = f => aprDo(f, 'manager-review', { text: f.t.value, rating: +f.r.value }, 'Manager review submitted. HR has been told it is ready for calibration.');
ACT['apr.cal'] = f => aprDo(f, 'calibrate', { final_rating: +f.r.value, note: f.n.value.trim() || undefined }, 'Calibrated. The employee has been told.');
