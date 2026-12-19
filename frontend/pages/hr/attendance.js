'use strict';
/* ----- attendance (HR-06) ----- */
/* My own clock: the same actions as the dashboard card, drawn as a tile. */
function pplClock() {
  const a = myAttendanceToday(); const lt = DB.setting('lateTime');
  const chip = a ? spill(a.out ? 'Done' : a.late ? 'Late' : 'On time', a.late ? 'warn' : 'ok') : '<span class="pill mute">Not clocked in</span>';
  const val = a ? `<span>${fmtTime(a.in)}${a.out ? ' – ' + fmtTime(a.out) : ''}</span>` : '<span>--:--</span>';
  const sub = !a ? `Resumption is ${lt}. Clock in on web or phone.` : a.out ? Math.round((a.out - a.in) / 36e5 * 10) / 10 + ' hours · ' + esc(a.mode) : 'Clocked in · ' + esc(a.mode) + (a.late ? ' · late' : '');
  const btn = !a ? `<button class="btn primary" data-act="clock.in">${icon('clock', 'sm')} Clock in</button>` : !a.out ? `<button class="btn dark" data-act="clock.out">${icon('clock', 'sm')} Clock out</button>` : '';
  return `<div class="tile pp-clock"><div class="th"><span class="ci">${icon('clock')}</span><span>My attendance</span></div><div class="big">${val}</div><div class="small muted pp-clock-sub"><span>${chip}</span><span>${sub}</span></div>${btn ? `<div class="pp-clock-act">${btn}</div>` : ''}</div>`;
}
function hrAttendance() {
  const ids = scopeUserIds(); const month = UI.attMonth || monthKey(today());
  /* On a weekend (or a day nobody has clocked in yet) the summary shows the last day that has clock records, so it is never an empty page. */
  const hasRec = d => DB.q('attendance').some(a => a.date === d && ids.includes(a.userId));
  let t = today(); if (!hasRec(t) && pplWeekend()) { const last = DB.q('attendance').filter(a => a.date < t && ids.includes(a.userId)).map(a => a.date).sort().pop(); if (last) t = last; }
  const wk = false; const isToday = t === today(); const dayL = isToday ? 'today' : new Date(t + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' });
  const rows = () => DB.q('attendance').filter(a => ids.includes(a.userId) && monthKey(a.date) === (UI.attMonth || monthKey(today()))).map(a => ({ ...a, name: userName(a.userId), dept: userById(a.userId)?.dept, hrs: a.out ? Math.round((a.out - a.in) / 36e5 * 10) / 10 : 0 }));
  const sumRows = ids.map(id => { const a = DB.q('attendance').filter(x => x.userId === id && monthKey(x.date) === month); return { id, name: userName(id), dept: userById(id)?.dept, days: a.length, late: a.filter(x => x.late).length, remote: a.filter(x => x.mode !== 'Office').length, missed: a.filter(x => x.missed).length, avg: a.length ? Math.round(sum(a, x => x.out ? (x.out - x.in) / 36e5 : 0) / a.length * 10) / 10 : 0 }; });
  const corr = DB.q('approvals').filter(a => ['attcorr', 'attendance_correction'].includes(a.type) && canDecide(a));
  /* who is in, late, away or missing today, for the people this person can see */
  const staff = DB.q('employees').filter(e => e.status === 'Active' && e.userId && ids.includes(e.userId));
  const todayA = Object.fromEntries(DB.q('attendance').filter(a => a.date === t).map(a => [a.userId, a]));
  const onLeave = new Set(DB.q('leaves').filter(l => l.status === 'approved' && l.from <= t && l.to >= t).map(l => l.userId));
  const st = e => { const a = todayA[e.userId]; return a ? (a.late ? 'late' : 'on') : onLeave.has(e.userId) ? 'leave' : wk ? 'rest' : 'off'; };
  const who = staff.map(e => ({ e, s: st(e), a: todayA[e.userId] }));
  const n = k => who.filter(x => x.s === k).length; const present = n('on') + n('late');
  const rate = staff.length ? pct(present, staff.length) : 0;
  const prevT = DB.q('attendance').filter(a => a.date < t && ids.includes(a.userId)).map(a => a.date).sort().pop();
  const prevIn = prevT ? staff.filter(e => DB.q('attendance').some(a => a.date === prevT && a.userId === e.userId)).length : 0;
  const dayD = prevT ? deltaLine(present, prevIn, { vs: 'vs prev. day' }) : '';
  const depts = uniq(who.map(x => x.e.dept || 'No department')).sort();
  const deptRows = depts.map(d => { const g = who.filter(x => (x.e.dept || 'No department') === d); const c = k => g.filter(x => x.s === k).length; return `<div class="pp-dept"><div class="hd"><b>${esc(d)}</b><span>${c('on') + c('late')} of ${g.length} in</span></div>${pplSplit([{ v: c('on'), c: 'on', l: 'On time' }, { v: c('late'), c: 'late', l: 'Late' }, { v: c('leave'), c: 'leave', l: 'On leave' }, { v: c('off'), c: 'off', l: 'Absent' }], g.length)}<div class="small muted">${c('on')} on time · ${c('late')} late · ${c('leave')} on leave · ${c('off')} ${isToday ? 'not in yet' : 'absent'}</div></div>`; }).join('');
  const order = { late: 0, off: 1, leave: 2, on: 3, rest: 4 };
  const list = who.slice().sort((x, y) => order[x.s] - order[y.s] || x.e.name.localeCompare(y.e.name));
  const chip = s => s === 'on' ? spill('On time', 'ok') : s === 'late' ? spill('Late', 'warn') : s === 'leave' ? spill('On leave', 'info') : s === 'off' ? spill(isToday ? 'Not in yet' : 'Absent', 'bad') : '<span class="pill mute">Weekend</span>';
  const line = x => lrow({ lead: initials(x.e.name), tone: pplTone(x.e.name), title: esc(x.e.name), sub: esc((x.e.dept || 'No department') + ' · ' + (x.a ? 'Arrived ' + fmtTime(x.a.in) : x.s === 'leave' ? 'On approved leave' : 'No clock-in yet')), right: chip(x.s) });
  const todayCards = staff.length ? `<div class="pp-cols">${card('Attendance by department', `<div style="margin-bottom:12px">${pplLegend([['on', 'On time', n('on')], ['late', 'Late', n('late')], ['leave', 'On leave', n('leave')], ['off', 'Not in', n('off')]])}</div><div class="pp-depts">${deptRows}</div>`, { ic: 'building' })}${card(isToday ? 'Who is in today' : 'Who was in on ' + dayL, list.slice(0, 9).map(line).join('') + (list.length > 9 ? `<p class="small muted" style="margin:10px 0 0 8px">and ${list.length - 9} more, see the report below</p>` : ''), { ic: 'users' })}</div>` : '';
  return pplKpis([
    pplClock(),
    tile({ cls: 'lime', ic: 'trend', title: 'Attendance rate', value: rate + '%', caps: { v: present, max: staff.length || 1 }, delta: dayD, sub: staff.length ? present + ' of ' + staff.length + ' in ' + (isToday ? 'today' : 'on ' + dayL) : 'No staff in view' }),
    tile({ cls: '', ic: 'check', title: 'Clocked in ' + dayL, value: present, unit: '/ ' + staff.length, sub: n('late') + ' late (resumption ' + DB.setting('lateTime') + ')' }),
    tile({ cls: '', ic: 'calendar', title: 'On leave', value: n('leave'), sub: n('off') + (isToday ? ' not clocked in yet' : ' absent on ' + dayL) }),
    tile({ cls: 'dark', ic: 'warn', title: 'Corrections', value: corr.length, sub: 'Waiting for line manager approval' }),
  ], 'five') + todayCards
    + `<div class="pp-bar"><label class="chip"><select data-on="att.month" aria-label="Month">${opts(Stat.months(6).map(m => [m, monthLabel(m)]), month)}</select></label><span class="sp"></span>${hrW() ? `<button class="btn" data-act="att.import">${icon('upload', 'sm')} Import biometric log</button>` : ''}</div>`
    + (ids.length > 1 ? `<div style="margin-bottom:16px">${table({ id: 'attsum', title: 'Attendance report ' + month, rows: () => sumRows, ps: 8, ph: 'Search person or department', filters: [{ k: 'dept', l: 'Department', o: DB.q('depts').map(d => d.name), get: r => r.dept }], cols: [{ k: 'name', l: 'Person', r: r => pplWho(r.name, r.dept || ''), x: r => r.name }, { k: 'days', l: 'Days present', num: true }, { k: 'late', l: 'Late', num: true, r: r => r.late ? `<span style="color:var(--harvest);font-weight:700">${r.late}</span>` : 0 }, { k: 'remote', l: 'Remote or field', num: true }, { k: 'missed', l: 'Missed clock-out', num: true }, { k: 'avg', l: 'Avg hours', num: true }] })}</div>` : '')
    + table({ id: 'att', title: 'Clock records ' + month, rows, sort: { k: 'date', dir: -1 }, ph: 'Search', filters: [{ k: 'mode', l: 'Mode', o: ['Office', 'Remote', 'Field'], get: a => a.mode }, { k: 'late', l: 'Punctuality', o: [['y', 'Late'], ['n', 'On time']], get: a => a.late ? 'y' : 'n' }], empty: 'No clock records for this month.', cols: [{ k: 'date', l: 'Date', r: a => fmtDate(a.date), sv: a => a.date }, { k: 'name', l: 'Person', r: a => pplWho(a.name, a.dept || ''), x: a => a.name }, { k: 'in', l: 'In', r: a => fmtTime(a.in) + (a.late ? ' ' + spill('Late', 'warn') : ''), sv: a => a.in, x: a => fmtTime(a.in) }, { k: 'out', l: 'Out', r: a => a.out ? fmtTime(a.out) : (a.missed ? spill('Missed', 'bad') : '—'), x: a => a.out ? fmtTime(a.out) : '' }, { k: 'hrs', l: 'Hours', num: true }, { k: 'mode', l: 'Mode', r: a => spill(a.mode, 'info') }, { k: 'a', l: '', r: a => a.userId === SESS.uid || hrW() ? `<button class="btn sm ghost" data-act="att.corr" data-id="${a.id}">Correct</button>` : '', x: () => '' }] }) + bioHistory();
}
ACT['att.month'] = el => { UI.attMonth = el.value; render(); };
ACT['att.corr'] = el => { const a = DB.get('attendance', el.dataset.id); const hm = t => t ? new Date(t).toTimeString().slice(0, 5) : ''; openForm({ title: 'Request attendance correction · ' + fmtDate(a.date), vals: { in: hm(a.in), out: hm(a.out) }, fields: [{ n: 'in', l: 'Clock in', t: 'time', req: true, half: true }, { n: 'out', l: 'Clock out', t: 'time', half: true }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }], submit: 'Send to line manager', onSubmit: v => { const at = hm => hm ? new Date(a.date + 'T' + hm + ':00').toISOString() : undefined; apiAct(() => API.post('/hr/attendance/' + a.id + '/corrections', { clock_in: at(v.in), clock_out: at(v.out), reason: v.reason }), { reload: ['attendance', 'approvals'], ok: 'Sent for approval' }); } }); };
APPROVAL_LABEL.attcorr = 'Attendance correction';
APPR.attcorr = { ok() { }, no() { } };     // the server applies an approved correction
/* ----- biometric device import (HR-06): choose the device log, check it (dry run), then import ----- */
const BIO = { ref: null, file: null, report: null, mapping: {}, mode: 'office' };
const BIO_FIELDS = [['employee', 'Employee number'], ['datetime', 'Date and time'], ['date', 'Date (if separate)'], ['time', 'Time (if separate)'], ['direction', 'In or out'], ['device', 'Device']];
ACT['att.import'] = () => {
  Object.assign(BIO, { ref: null, file: null, report: null, mapping: {}, mode: 'office' });
  openModal({ title: 'Import biometric log', live: false, body: `<p class="muted" style="margin-top:0">Choose the log your device exports (CSV or Excel). Staff are matched by employee number; the first punch of the day is the clock-in and the last is the clock-out, and lateness is measured against the resumption time. Punches already imported are skipped.</p>
    <div class="fld"><label for="bio-file">Device log</label><input type="file" id="bio-file" accept=".csv,.txt,.xlsx"></div>
    <div class="fld"><label for="bio-mode">Recorded as</label><select id="bio-mode" data-on="bio.mode"><option value="office">Office</option><option value="remote">Remote</option><option value="field">Field</option></select></div>
    <div id="bio-map"></div><div id="bio-out" style="margin-top:10px"></div>
    <a href="#" data-act="bio.template" class="small">Download a template</a>`,
    foot: `<button class="btn" data-act="ov.close">Close</button><button class="btn" id="bio-check" data-act="bio.check">Check file</button><button class="btn primary" id="bio-go" data-act="bio.go" disabled>Import</button>` });
};
ACT['bio.template'] = () => hrDownload('/hr/attendance/imports/template.csv', 'attendance-import-template.csv');
ACT['bio.mode'] = el => { BIO.mode = el.value; };
ACT['bio.pick'] = el => { BIO.file = el.files && el.files[0] || null; BIO.ref = null; BIO.report = null; BIO.mapping = {}; $('#bio-map').innerHTML = ''; $('#bio-out').innerHTML = ''; $('#bio-go').disabled = true; };
document.addEventListener('change', e => { const f = e.target.closest && e.target.closest('#bio-file'); if (f) ACT['bio.pick'](f); const m = e.target.closest && e.target.closest('[data-bio-map]'); if (m) { BIO.mapping[m.dataset.bioMap] = m.value || undefined; $('#bio-go').disabled = true; } });
function bioRender(r) {
  BIO.report = r; BIO.mapping = { ...r.mapping };
  $('#bio-map').innerHTML = `<div class="fsep">Columns found in the file</div><div class="grid g2" style="gap:8px">${BIO_FIELDS.map(([k, l]) => `<div class="fld"><label>${l}</label><select data-bio-map="${k}"><option value="">Not used</option>${r.headers.map(h => `<option value="${esc(h)}" ${r.mapping[k] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></div>`).join('')}</div>`;
  const pv = r.preview || [];
  $('#bio-out').innerHTML = `${kv([['Rows read', r.rows_total], ['Staff matched', r.employees_matched], ['New punches', r.punches_new], ['Already imported (skipped)', r.duplicates], ['Attendance records to create', r.days_created], ['To update', r.days_updated], ['Unchanged', r.days_unchanged], ['Late arrivals', r.late_days], ['Rows with problems', r.error_count]])}${r.errors && r.errors.length ? `<div class="sec"><h4>Problems</h4><div class="small" style="max-height:140px;overflow:auto">${r.errors.slice(0, 40).map(x => `<div>Row ${x.row}: ${esc(x.message)}</div>`).join('')}${r.error_count > 40 ? `<div class="muted">and ${r.error_count - 40} more</div>` : ''}</div></div>` : ''}${pv.length ? `<table class="tbl" style="margin-top:10px"><thead><tr><th>Person</th><th>Date</th><th>In</th><th>Out</th><th></th></tr></thead><tbody>${pv.slice(0, 10).map(p => `<tr><td>${esc(p.name)}</td><td>${fmtDate(p.date)}</td><td>${fmtTime(ms(p.clock_in))}${p.late_minutes ? ' ' + spill('Late ' + p.late_minutes + ' min', 'warn') : ''}</td><td>${p.clock_out ? fmtTime(ms(p.clock_out)) : '—'}</td><td>${spill(p.action === 'create' ? 'New' : 'Update', 'info')}</td></tr>`).join('')}</tbody></table>${pv.length > 10 ? `<div class="small muted">and ${pv.length - 10} more</div>` : ''}` : ''}`;
  $('#bio-go').disabled = !(r.punches_new || r.days_created || r.days_updated);
}
async function bioCall(dry) {
  if (!BIO.file) return toast('Choose the device log first.', 'warn');
  const btn = $(dry ? '#bio-check' : '#bio-go'); btn.disabled = true;
  try {
    if (!BIO.ref) BIO.ref = (await API.upload(BIO.file)).ref;
    const mapping = Object.fromEntries(Object.entries(BIO.mapping).filter(([, v]) => v));
    const r = await API.post('/hr/attendance/import', { file_ref: BIO.ref, dry_run: dry, mode: BIO.mode, mapping: Object.keys(mapping).length ? mapping : undefined });
    if (dry) bioRender(r);
    else { closeAllOverlays(); DB.invalidate(['attendance', 'bioimports']); toast(`Imported ${r.punches_new} punches: ${r.days_created} records created, ${r.days_updated} updated, ${r.duplicates} already imported.`); await refresh(); }
  } catch (e) { BIO.ref = e.status === 404 ? null : BIO.ref; toast(e.message, 'bad'); }
  finally { if (btn.isConnected) btn.disabled = dry ? false : !BIO.report; }
}
ACT['bio.check'] = () => bioCall(true);
ACT['bio.go'] = () => bioCall(false);
function bioHistory() {
  if (!hrW()) return '';
  return `<div style="margin-top:16px">${table({ id: 'bioimports', title: 'Biometric imports', rows: () => DB.q('bioimports'), empty: 'No device logs imported yet. Import a device log to see it here.', sort: { k: 'ts', dir: -1 }, ps: 5, cols: [{ k: 'ts', l: 'When', r: i => fmtDT(i.ts), sv: i => i.ts }, { k: 'file', l: 'File' }, { k: 'by', l: 'By' }, { k: 'punches', l: 'New punches', num: true }, { k: 'dup', l: 'Skipped', num: true }, { k: 'created', l: 'Created', num: true }, { k: 'updated', l: 'Updated', num: true }, { k: 'errors', l: 'Problems', num: true, r: i => i.errors ? `<span style="color:var(--harvest)">${i.errors}</span>` : 0 }] })}</div>`;
}
