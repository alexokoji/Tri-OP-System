'use strict';
/* Customer Experience > Appointments: a client (or any visitor) books time with someone in the company.
   The person being seen is told, it shows on the calendar below and can be added to Google, Outlook or Apple Calendar,
   the visitor is sent the details, both are reminded the day before, and the outcome is recorded afterwards. */

const APPT_ST = { scheduled: ['Booked', 'warn'], confirmed: ['Confirmed', 'ok'], completed: ['Held', 'mute'], cancelled: ['Cancelled', 'bad'], no_show: ['No-show', 'bad'] };
const APPT_MODE = { in_person: 'In person', virtual: 'Video call', phone: 'Phone call' };
const apptW = () => perm('appointments', 'create') && !readOnlyUser();
const apptLive = a => a.status === 'scheduled' || a.status === 'confirmed';
const apptHm = (t, mins) => { const m = (+t.slice(0, 2)) * 60 + (+t.slice(3, 5)) + mins; return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

COLL.appointments = async () => (!perm('appointments', 'view') ? [] : await API.list('/appointments')).map(a => ({
  id: a.id, ref: a.ref, clientId: a.client_id || '', leadId: a.lead_id || '', who: a.who_name || '', kind: a.who_kind, phone: a.who_phone || '', email: a.who_email || '',
  host: a.host_id, hostName: a.host_name || '', attendees: a.attendee_ids || [], title: a.title || '', purpose: a.purpose || '', date: day(a.scheduled_date), time: a.start_time, dur: a.duration_minutes,
  mode: a.mode, location: a.location || '', link: a.meeting_link || '', status: a.status, notes: a.notes || '', outcome: a.outcome || '', cancel: a.cancel_reason || '', by: a.created_by || '', byName: a.created_by_name || '',
  created: ms(a.created_at), stLabel: (APPT_ST[a.status] || [capWords(a.status)])[0],
}));

function cxAppointments() {
  const all = DB.q('appointments'); const t = today(); const live = all.filter(apptLive); const wk = isoDate(new Date(Date.now() + 7 * 864e5));
  const upNext = live.filter(a => a.date >= t).sort(by(a => a.date + ' ' + a.time));
  const mine = upNext.filter(a => a.host === SESS.uid).slice(0, 5);
  const monthStart = t.slice(0, 7);
  const tiles = sgTiles([
    { cls: 'lime', ic: 'calendar', title: 'Today', value: live.filter(a => a.date === t).length, sub: upNext.find(a => a.date === t) ? 'Next at ' + esc(upNext.find(a => a.date === t).time) : 'Nothing today' },
    { ic: 'clock', title: 'Next 7 days', value: live.filter(a => a.date >= t && a.date <= wk).length, sub: live.filter(a => a.date >= t && a.date <= wk && a.status === 'scheduled').length + ' not yet confirmed' },
    { ic: 'check', title: 'Held this month', value: all.filter(a => a.status === 'completed' && a.date.slice(0, 7) === monthStart).length, delta: deltaLine(all.filter(a => a.status === 'completed' && a.date.slice(0, 7) === monthStart).length, all.filter(a => a.status === 'completed' && a.date.slice(0, 7) === monthKey(addMonths(today(), -1))).length), sub: 'Outcome recorded' },
    { cls: 'dark', ic: 'x', title: 'Cancelled or missed', value: all.filter(a => ['cancelled', 'no_show'].includes(a.status)).length, delta: monthDelta(all.filter(a => ['cancelled', 'no_show'].includes(a.status)), a => a.date, { lower: true }), sub: all.filter(a => a.status === 'no_show').length + ' did not come' }
  ]);
  const seg = sgFilter('appts', 'st', ['Booked', 'Confirmed', 'Held', 'Cancelled', 'No-show'].map(k => [k, k, all.filter(a => a.stLabel === k).length]), 'All appointments');
  const ev = all.filter(a => a.status !== 'cancelled').map(a => ({ d: a.date, t: a.time + ' ' + a.who, cls: apptLive(a) ? (a.status === 'confirmed' ? '' : 'w') : 'i', act: 'appt.open', id: a.id, time: a.time, title: a.who, sub: [a.purpose || a.title, a.hostName ? 'With ' + a.hostName : ''].filter(Boolean).join(' · ') }));
  const hosts = [...new Set(all.map(a => a.hostName).filter(Boolean))].sort();
  const side = `<div class="stack">${card('Calendar', calendarHtml('apptcal', ev, { add: { act: 'appt.new', label: 'Book an appointment', can: apptW() } }), { ic: 'calendar', acts: '<span class="muted small">Dark: confirmed · Orange: awaiting · Light: past</span>' })}`
    + card('My next appointments', mine.length ? mine.map(a => lrow({ av: a.who, title: esc(a.who), sub: esc(a.purpose || a.title), time: fmtDate(a.date) + ' ' + a.time, act: 'appt.open', data: `data-id="${a.id}"` })).join('') : emptyState('Nothing coming up for you.', 'calendar'), { ic: 'clock' }) + '</div>';
  const main = tableV({ kinds: ['list', 'kanban'], kanban: { items: DB.q('appointments'), cols: ['Booked', 'Confirmed', 'Held', 'Cancelled', 'No-show'].map(k => [k, k, k === 'Held' ? 'check' : k === 'Cancelled' || k === 'No-show' ? 'x' : 'calendar']), of: a => a.stLabel, open: a => vwOpen('openAppt', a.id),
    card: a => ({ top: `<span class="tag">${esc(fmtDate(a.date))} · ${esc(a.time || '')}</span>`, title: a.who || 'Client', sub: esc(a.hostName ? 'With ' + a.hostName : ''), meta: `<span class="small muted">${esc(APPT_MODE[a.mode] || '')}</span>` }) } }, { id: 'appts', title: 'Appointments', rows: () => DB.q('appointments'), sort: { k: 'when', dir: -1 }, onRow: a => openAppt(a.id), empty: 'No appointments yet. Press Book Appointment to set one.',
    filters: [{ k: 'st', l: 'Status', o: ['Booked', 'Confirmed', 'Held', 'Cancelled', 'No-show'], get: a => a.stLabel }, { k: 'host', l: 'Meeting with', o: hosts, get: a => a.hostName }, { k: 'mode', l: 'How', o: Object.values(APPT_MODE), get: a => APPT_MODE[a.mode] }],
    cols: [{ k: 'when', l: 'When', sv: a => a.date + ' ' + a.time, r: a => `<div class="cellmain"><b>${esc(fmtDate(a.date))}</b><span>${esc(a.time)} – ${apptHm(a.time, a.dur)} (${a.dur} min)</span></div>`, x: a => fmtDate(a.date) + ' ' + a.time },
      { k: 'who', l: 'Visitor', r: a => `<div class="cellmain"><b>${esc(a.who)}</b><span>${a.kind === 'client' ? 'Client' : a.kind === 'lead' ? 'Lead' : 'Visitor'}${a.phone ? ' · ' + esc(a.phone) : ''}</span></div>`, x: a => a.who },
      { k: 'hostName', l: 'Meeting with', r: a => esc(a.hostName), x: a => a.hostName },
      { k: 'purpose', l: 'About', r: a => esc(a.purpose || '—'), x: a => a.purpose },
      { k: 'mode', l: 'How', r: a => esc(APPT_MODE[a.mode] || ''), x: a => APPT_MODE[a.mode] },
      { k: 'stLabel', l: 'Status', r: a => spill(a.stLabel, APPT_ST[a.status][1]), x: a => a.stLabel }] });
  openFromQuery('a', id => openAppt(id));
  return tiles + sgBar(seg, `<span class="sg-hint">${icon('bell', 'sm')} The person is told as soon as it is booked, and again the day before.</span>`) + `<div class="grid g21" style="align-items:start">${main}${side}</div>`;
}

/* ---------- book ---------- */
ACT['appt.new'] = async el => {
  await DB.ensure(['clients', 'leads', 'users']);
  const client = el?.dataset?.client, lead = el?.dataset?.lead; const preset = client ? 'c:' + client : lead ? 'l:' + lead : '';
  const people = [['v:', 'Someone who is not a client yet (fill in below)']].concat(DB.q('clients').map(c => ['c:' + c.id, 'Client · ' + c.name]), DB.q('leads').filter(l => !['Won', 'Lost'].includes(l.stage)).map(l => ['l:' + l.id, 'Lead · ' + l.name]));
  const staff = coUsers().filter(u => !u.off).map(u => [u.id, u.name + (u.dept ? ' · ' + u.dept : '')]);
  openForm({ title: 'Book Appointment', wide: true, vals: { who: preset || 'v:', mins: '30', mode: 'in_person', time: '10:00', host: '', date: el?.dataset?.date || '' }, submit: 'Book appointment', fields: [
    { n: 'who', l: 'Who is coming', t: 'select', req: true, blank: false, o: people },
    { n: 'vname', l: 'Visitor name (if not a client)', half: true }, { n: 'vphone', l: 'Visitor phone', half: true, t: 'tel' },
    { n: 'vemail', l: 'Visitor email', t: 'email' },
    { n: 'host', l: 'Who they want to see', t: 'select', req: true, o: staff },
    { n: 'date', l: 'Date', t: 'date', req: true, half: true, min: today() }, { n: 'time', l: 'Time', t: 'time', req: true, half: true },
    { n: 'mins', l: 'How long', t: 'select', blank: false, half: true, o: [['15', '15 minutes'], ['30', '30 minutes'], ['45', '45 minutes'], ['60', '1 hour'], ['90', '1 hour 30 minutes'], ['120', '2 hours']] },
    { n: 'mode', l: 'How will they meet', t: 'select', blank: false, half: true, o: Object.entries(APPT_MODE) },
    { n: 'location', l: 'Where (office, room or address)', ph: 'e.g. Head office, 3rd floor boardroom' }, { n: 'link', l: 'Video link (for a video call)', ph: 'https://' },
    { n: 'purpose', l: 'What is it about', ph: 'e.g. Discuss allocation of Plot B12' },
    { n: 'invite', l: 'Also invite a colleague (optional)', t: 'select', o: staff }, { n: 'notes', l: 'Notes for the person being seen', t: 'textarea' }],
  onSubmit: v => {
    const [k, id] = v.who.split(':'); const body = { host_id: v.host, date: v.date, time: v.time, duration_minutes: +v.mins, mode: v.mode, location: v.location || undefined, meeting_link: v.link || undefined, purpose: v.purpose || undefined, notes: v.notes || undefined, attendee_ids: v.invite ? [v.invite] : undefined };
    if (k === 'c') body.client_id = id; else if (k === 'l') body.lead_id = id; else { body.visitor_name = v.vname || undefined; body.visitor_phone = v.vphone || undefined; body.visitor_email = v.vemail || undefined; }
    apiAct(() => API.post('/appointments', body), { reload: ['appointments', 'interactions'], ok: r => 'Appointment booked. ' + r.host_name + ' has been told, and ' + (r.who_name.split(' ')[0]) + ' has been sent the details.' });
  } });
};

/* ---------- one appointment ---------- */
function openAppt(id) {
  openDrawer(() => {
    const a = DB.get('appointments', id); if (!a) return null;
    const manage = perm('appointments', 'manage'); const may = !readOnlyUser() && (a.host === SESS.uid || a.by === SESS.uid || manage); const open = apptLive(a);
    const how = APPT_MODE[a.mode] + (a.mode === 'virtual' && a.link ? ` · <a href="${esc(a.link)}" target="_blank" rel="noopener">Open video link</a>` : a.location ? ' · ' + esc(a.location) : '');
    const who = a.clientId ? `<a href="#/cx/client/${a.clientId}" data-act="ov.close">${esc(a.who)}</a>` : a.leadId ? `<a href="#/crm/leads?l=${a.leadId}" data-act="ov.close">${esc(a.who)}</a>` : esc(a.who);
    const foot = [
      `<button class="btn" data-act="appt.ics" data-id="${id}">${icon('calendar', 'sm')} Add To Calendar</button>`,
      may && open ? `<button class="btn" data-act="appt.resend" data-id="${id}">${icon('mail', 'sm')} Resend Details</button>` : '',
      may && open ? `<button class="btn danger" data-act="appt.cancel" data-id="${id}">Cancel</button><button class="btn" data-act="appt.move" data-id="${id}">Reschedule</button>` : '',
      may && a.status === 'scheduled' && (a.host === SESS.uid || manage) ? `<button class="btn" data-act="appt.confirm" data-id="${id}">${icon('check', 'sm')} Confirm</button>` : '',
      may && open ? `<button class="btn primary" data-act="appt.done" data-id="${id}">Record outcome</button>` : '<button class="btn" data-act="ov.close">Close</button>'].join('');
    return { title: esc(a.title || 'Appointment'), body: `${spill(a.stLabel, APPT_ST[a.status][1])} <span class="muted small">${esc(a.ref)}</span>${kv([
      ['When', esc(fmtDate(a.date)) + ' · ' + esc(a.time) + ' – ' + apptHm(a.time, a.dur) + ` <span class="muted">(${a.dur} min)</span>`], ['Visitor', who + (a.kind === 'visitor' ? ' <span class="muted small">· not a client yet</span>' : '')],
      a.phone ? ['Phone', esc(a.phone)] : null, a.email ? ['Email', esc(a.email)] : null, ['Meeting with', esc(a.hostName)], a.attendees.length ? ['Also invited', esc(a.attendees.map(userName).join(', '))] : null, ['How', how],
      a.purpose ? ['About', esc(a.purpose)] : null, a.notes ? ['Notes', esc(a.notes)] : null, ['Booked by', esc(a.byName || '—') + ' <span class="muted small">· ' + ago(a.created) + '</span>'],
      a.status === 'cancelled' ? ['Reason', esc(a.cancel || '—')] : null, a.outcome ? ['What happened', esc(a.outcome)] : null])}`, foot };
  });
}
ACT['appt.open'] = el => openAppt(el.dataset.id);
ACT['appt.confirm'] = el => apiAct(() => API.post('/appointments/' + el.dataset.id + '/confirm'), { reload: ['appointments'], ok: 'Appointment confirmed' }).then(() => refreshOverlays());
ACT['appt.cancel'] = el => askText('Cancel appointment', 'Why is it cancelled? The visitor is told.', n => { apiAct(() => API.post('/appointments/' + el.dataset.id + '/cancel', { reason: n }), { reload: ['appointments'], ok: 'Appointment cancelled. The visitor has been told.' }).then(() => refreshOverlays()); }, { submit: 'Cancel appointment' });
ACT['appt.resend'] = el => apiAct(async () => { const r = await API.post('/appointments/' + el.dataset.id + '/resend'); toast(r.sms || r.email ? 'Details sent' + (r.sms ? ' by SMS' : '') + (r.email ? (r.sms ? ' and' : '') + ' by email' : '') : 'There is no phone number or email to send them to.', r.sms || r.email ? 'ok' : 'warn'); }, { render: false });
ACT['appt.move'] = async el => {
  await DB.ensure(['users']); const a = DB.get('appointments', el.dataset.id); const staff = coUsers().filter(u => !u.off).map(u => [u.id, u.name + (u.dept ? ' · ' + u.dept : '')]);
  openForm({ title: 'Reschedule Appointment', vals: { date: a.date, time: a.time, mins: String(a.dur), host: a.host }, submit: 'Reschedule', fields: [
    { n: 'date', l: 'Date', t: 'date', req: true, half: true, min: today() }, { n: 'time', l: 'Time', t: 'time', req: true, half: true },
    { n: 'mins', l: 'How long', t: 'select', blank: false, half: true, o: [['15', '15 minutes'], ['30', '30 minutes'], ['45', '45 minutes'], ['60', '1 hour'], ['90', '1 hour 30 minutes'], ['120', '2 hours']] },
    { n: 'host', l: 'Meeting with', t: 'select', blank: false, req: true, half: true, o: staff }], onSubmit: v => {
    apiAct(() => API.patch('/appointments/' + a.id, { date: v.date, time: v.time, duration_minutes: +v.mins, host_id: v.host }), { reload: ['appointments'], ok: 'Appointment moved. ' + userName(v.host) + ' and the visitor have been told.' }).then(() => refreshOverlays());
  } });
};
ACT['appt.done'] = el => openForm({ title: 'Record Outcome', submit: 'Save', vals: { result: 'held' }, fields: [
  { n: 'result', l: 'What happened', t: 'select', blank: false, req: true, o: [['held', 'The meeting took place'], ['no_show', 'The visitor did not come']] },
  { n: 'outcome', l: 'Notes', t: 'textarea', req: true, ph: 'What was discussed or agreed, and any follow-up' }], onSubmit: v => {
  apiAct(() => API.post('/appointments/' + el.dataset.id + '/complete', { outcome: v.outcome, no_show: v.result === 'no_show' }), { reload: ['appointments', 'interactions'], ok: 'Saved' }).then(() => refreshOverlays());
} });

/* ---------- calendar files ---------- */
ACT['appt.ics'] = el => { const a = DB.get('appointments', el.dataset.id); apiAct(() => hrDownload('/appointments/' + a.id + '/ics', a.ref + '.ics'), { render: false }); };
ACT['appt.sub'] = () => apiAct(async () => {
  const r = await API.get('/appointments/feed-link'); const url = API_BASE + r.path;
  openModal({ title: 'See my appointments in my own calendar', live: false, body: `<p>Add this private address to Google Calendar, Outlook or Apple Calendar and every appointment you host or are invited to appears there and stays up to date.</p>
    <div class="sg-url" style="word-break:break-all;margin:12px 0" id="apptfeed">${esc(url)}</div>
    <p class="muted small"><b>Google Calendar:</b> Other calendars, From URL. <b>Outlook:</b> Add calendar, Subscribe from web. <b>Apple Calendar:</b> File, New Calendar Subscription. Anyone with this address can read your appointments, so do not share it.</p>`,
    foot: `<button class="btn primary" data-act="appt.copyfeed" data-url="${esc(url)}">${icon('share', 'sm')} Copy Address</button>` });
}, { render: false });
ACT['appt.copyfeed'] = el => { const u = el.dataset.url; (navigator.clipboard ? navigator.clipboard.writeText(u) : Promise.reject()).then(() => toast('Address copied'), () => { prompt('Copy this address', u); }); };
