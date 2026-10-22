'use strict';
/* Scheduled reports by email (DSH-05) */
const SCHED_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const schedWhen = s => ({ daily: 'Every day', weekdays: 'Monday to Friday', weekly: 'Every ' + (SCHED_DAYS[s.weekday] || 'Monday'), monthly: 'On day ' + (s.dom || 1) + ' of each month' }[s.frequency] || s.frequency) + ' at ' + s.time;
function schedulesCard() {
  const manage = perm('scheduled_reports', 'manage');
  return card('Scheduled reports by email', `<p class="small muted" style="margin-bottom:8px">Reports are compiled from the live figures and emailed at the time set (company time, WAT). Each run is kept in the history.</p>` + table({ id: 'sched', title: 'Scheduled reports', rows: () => DB.q('schedules'), export: false, empty: 'No schedules yet.', ps: 8,
    tools: manage ? `<button class="btn sm primary" data-act="sched.new">${icon('plus', 'sm')} New schedule</button>` : '',
    cols: [{ k: 'name', l: 'Report', r: s => `<a href="#" data-act="sched.runs" data-id="${s.id}">${esc(s.name)}</a><div class="small muted">${esc((DB.get('reportKinds', s.key) || {}).label || s.key)}</div>`, x: s => s.name }, { k: 'when', l: 'Sent', r: s => esc(schedWhen(s)), x: s => schedWhen(s) },
      { k: 'who', l: 'To', r: s => esc((s.who || []).join(', ')), x: s => (s.who || []).join(', ') }, { k: 'active', l: 'Status', r: s => spill(s.active ? 'Active' : 'Paused', s.active ? 'ok' : 'mute') + (s.lastStatus === 'failed' ? ' ' + spill('Last run failed', 'bad') : ''), x: s => s.active ? 'Active' : 'Paused' },
      { k: 'next', l: 'Next', r: s => s.active && s.next ? fmtDT(s.next) : '—', sv: s => s.next || 0 },
      { k: 'a', l: '', r: s => manage ? `<button class="btn sm" data-act="sched.now" data-id="${s.id}">Send now</button><button class="btn sm ghost" data-act="sched.edit" data-id="${s.id}">Edit</button><button class="btn sm ghost" data-act="sched.toggle" data-id="${s.id}">${s.active ? 'Pause' : 'Resume'}</button><button class="btn sm ghost" data-act="sched.del" data-id="${s.id}">Delete</button>` : '', x: () => '' }] }), { ic: 'mail' });
}
function schedForm(s) {
  const kinds = DB.q('reportKinds').map(k => [k.key, k.label]);
  const people = DB.d.users.filter(u => u.co.includes(CO) && !u.off).map(u => [u.id, u.name + ' (' + u.email + ')']);
  const v = s ? { name: s.name, key: s.key, frequency: s.frequency, weekday: String(s.weekday ?? 1), dom: s.dom || 1, time: s.time, recipients: s.recipients, emails: (s.emails || []).join('\n') } : { frequency: 'daily', weekday: '1', dom: 1, time: '18:00', recipients: [], emails: '' };
  openForm({ title: s ? 'Edit schedule' : 'New scheduled report', wide: true, vals: v, submit: s ? 'Save' : 'Create schedule',
    fields: [{ n: 'name', l: 'Name', req: true, ph: 'Daily collections summary' }, { n: 'key', l: 'Report', t: 'select', req: true, blank: false, o: kinds, hint: 'Choose what the email contains.' },
      { n: 'frequency', l: 'How often', t: 'select', blank: false, reform: true, half: true, o: [['daily', 'Every day'], ['weekdays', 'Monday to Friday'], ['weekly', 'Once a week'], ['monthly', 'Once a month']] }, { n: 'time', l: 'Time (company time)', t: 'time', req: true, half: true },
      { n: 'weekday', l: 'Day of the week', t: 'select', blank: false, o: SCHED_DAYS.map((d, i) => [String(i), d]), show: x => x.frequency === 'weekly' }, { n: 'dom', l: 'Day of the month (1 to 28)', t: 'number', min: 1, max: 28, show: x => x.frequency === 'monthly' },
      { n: 'recipients', l: 'Send to (staff)', t: 'multi', o: people }, { n: 'emails', l: 'Other email addresses (one per line)', t: 'textarea' }],
    onSubmit: x => {
      const body = { name: x.name.trim(), report_key: x.key, frequency: x.frequency, send_time: x.time, weekday: x.frequency === 'weekly' ? +x.weekday : null, day_of_month: x.frequency === 'monthly' ? +x.dom : null, recipient_user_ids: x.recipients || [], recipient_emails: String(x.emails || '').split(/[\s,;]+/).filter(Boolean) };
      apiAct(() => s ? API.patch('/scheduled-reports/' + s.id, body) : API.post('/scheduled-reports', body), { reload: ['schedules'], ok: s ? 'Schedule saved' : 'Schedule created' });
    } });
}
ACT['sched.new'] = () => schedForm(null);
ACT['sched.edit'] = el => schedForm(DB.get('schedules', el.dataset.id));
ACT['sched.toggle'] = el => { const s = DB.get('schedules', el.dataset.id); apiAct(() => API.patch('/scheduled-reports/' + s.id, { active: !s.active }), { reload: ['schedules'], ok: s.active ? 'Paused' : 'Resumed' }); };
ACT['sched.now'] = el => { const s = DB.get('schedules', el.dataset.id); apiAct(() => API.post('/scheduled-reports/' + s.id + '/run', {}), { reload: ['schedules'], ok: r => r.recipients ? `Queued for ${r.recipients} recipient${r.recipients === 1 ? '' : 's'}. The emails go out within a minute.` : 'There is nobody to send it to.' }); };
ACT['sched.del'] = el => confirmDlg('Delete this schedule and its history?', () => apiAct(() => API.del('/scheduled-reports/' + el.dataset.id), { reload: ['schedules'], ok: 'Schedule deleted' }), { yes: 'Delete', danger: true });
ACT['sched.runs'] = async el => {
  const s = DB.get('schedules', el.dataset.id); let runs = [];
  try { runs = await API.list('/scheduled-reports/' + s.id + '/runs'); } catch (e) { return toast(e.message, 'bad'); }
  openModal({ title: 'History · ' + esc(s.name), wide: true, live: false, body: runs.length ? `<table class="tbl"><thead><tr><th>When</th><th>How</th><th>Result</th><th class="num">Recipients</th><th>Summary</th></tr></thead><tbody>${runs.map(r => `<tr><td>${fmtDT(ms(r.ran_at))}</td><td>${r.trigger === 'manual' ? 'Send now' : 'Schedule'}</td><td>${spill(r.status === 'sent' ? 'Sent' : r.status === 'failed' ? 'Failed' : 'No recipients', r.status === 'sent' ? 'ok' : 'bad')}${r.error ? `<div class="small">${esc(r.error)}</div>` : ''}</td><td class="num">${r.recipients}</td><td class="small">${esc(r.summary || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">It has not run yet.</p>', foot: '<button class="btn primary" data-act="ov.close">Close</button>' });
};
