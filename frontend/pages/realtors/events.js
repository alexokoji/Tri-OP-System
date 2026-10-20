'use strict';
/* ----- events (RLT-04) ----- */
function rltEvents() {
  const evs = DB.q('events'); const cal = evs.map(e => ({ d: e.date, t: (e.time || '') + ' ' + e.title, act: 'evt.open', id: e.id, cls: e.type === 'CBT' ? 'i' : e.type === 'Site tour' ? 'w' : '' }));
  return `<div class="alert info" style="margin-bottom:14px">${icon('calendar', 'sm')}<span>Onboarding sessions, CBTs and site tours run on the shared calendar (also shown in Learning). Invitees get an SMS invitation and an automatic reminder the day before. Marking attendance ticks the matching onboarding item.</span></div><div class="grid g21" style="align-items:start">${table({ id: 'events', title: 'Realtor events', rows: () => evs.map(e => ({ ...e, n: e.invited, att: e.attended })), sort: { k: 'date', dir: -1 }, onRow: e => openEvent(e.id), tools: rltW() ? `<button class="btn sm primary" data-act="evt.new">${icon('plus', 'sm')} New event</button>` : '', cols: [{ k: 'title', l: 'Event', r: e => `<div class="cellmain"><b>${esc(e.title)}</b><span>${esc(e.type)} · ${esc(e.venue || '')}</span></div>`, x: e => e.title }, { k: 'date', l: 'When', r: e => fmtDate(e.date) + ' ' + esc(e.time || ''), sv: e => e.date }, { k: 'n', l: 'Invited', num: true }, { k: 'att', l: 'Attended', num: true }] })}${card('Calendar', calendarHtml('rltcal', cal), { ic: 'calendar' })}</div>`;
}
ACT['evt.open'] = el => openEvent(el.dataset.id);
ACT['evt.new'] = () => openForm({ title: 'New realtor event', fields: [{ n: 'title', l: 'Title', req: true }, { n: 'type', l: 'Type', t: 'select', req: true, blank: false, o: ['Onboarding', 'CBT', 'Site tour'], half: true }, { n: 'venue', l: 'Venue or link', half: true }, { n: 'date', l: 'Date', t: 'date', req: true, half: true, min: today() }, { n: 'time', l: 'Time', t: 'time', req: true, half: true, v: '10:00' }, { n: 'aud', l: 'Invite', t: 'select', blank: false, o: [['onb', 'Realtors in onboarding'], ['batch', 'A batch'], ['all', 'All active realtors']] }, { n: 'batch', l: 'Batch', t: 'select', o: uniq(DB.q('realtors').map(r => r.batch).filter(Boolean)), show: v => v.aud === 'batch' }], vals: { aud: 'onb', type: 'Onboarding' }, onSubmit: v => {
  const list = DB.q('realtors').filter(r => !['Inactive', 'Exited'].includes(r.stage) && (v.aud === 'all' ? true : v.aud === 'batch' ? r.batch === v.batch : ['Entry registered', 'Onboarding in progress', 'Ready for induction'].includes(r.stage)));
  apiAct(async () => {
    const e = await API.post('/realtors/events', { kind: EVT_KIND_OUT[v.type], title: v.title, starts_at: new Date(v.date + 'T' + v.time).toISOString(), location: v.venue || undefined });
    return list.length ? (await API.post('/realtors/events/' + e.id + '/invite', { realtor_ids: list.map(r => r.id) })).invited : 0;
  }, { reload: ['events'], ok: n => 'Event created. ' + n + ' invitations sent.' });
} });
async function openEvent(id) {
  try { await loadEventDetail(id); } catch (e) { return toast(e.message, 'bad'); }
  openDrawer(() => { const e = DB.get('events', id); if (!e) return null; const w = rltW(); const inv = (e.invitees || []).map(i => DB.get('realtors', i)).filter(Boolean);
    return { title: esc(e.title), body: `<div class="row wrap" style="margin-bottom:12px"><span class="tag">${esc(e.type)}</span>${e.date < today() ? spill('Past', 'mute') : spill('Upcoming', 'info')}</div>${kv([['When', fmtDate(e.date) + ' ' + esc(e.time || '')], ['Where', esc(e.venue || '—')], ['Invited', inv.length], ['Attended', Object.values(e.attendance || {}).filter(Boolean).length]])}<div class="sec"><h4>Attendance</h4>${inv.map(r => `<label class="row" style="padding:5px 0;gap:10px"><input type="checkbox" data-act="evt.att" data-id="${id}" data-r="${r.id}" ${e.attendance?.[r.id] ? 'checked' : ''} ${w ? '' : 'disabled'}><span class="grow">${esc(r.name)}</span>${stagePill(r.stage)}</label>`).join('') || '<span class="muted">No invitees.</span>'}</div>`, foot: w ? `<button class="btn" data-act="evt.remind" data-id="${id}">Send reminders</button><button class="btn danger" data-act="evt.del" data-id="${id}">Delete</button>` : '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
/* Attendance ticks the matching onboarding item on the server; a CBT also covers the online CBT item. */
ACT['evt.att'] = el => { const e = DB.get('events', el.dataset.id); const rid = el.dataset.r, on = el.checked; apiAct(async () => {
  await API.post('/realtors/events/' + e.id + '/attendance', { attendance: [{ realtor_id: rid, attended: on }] });
  const r = DB.get('realtors', rid); if (on && e.type === 'CBT' && r && !r.apiItems.online_cbt && ['entry_registered', 'onboarding', 'ready_for_induction'].includes(r.apiStage) && !r.inductionRequested) await API.post('/realtors/' + rid + '/checklist/online_cbt', { done: true, done_on: e.date, note: 'Attended: ' + e.title });
  await loadEventDetail(e.id);
}, { reload: ['events', 'realtors'] }); };
ACT['evt.remind'] = el => { apiAct(() => API.post('/realtors/events/' + el.dataset.id + '/remind'), { ok: r => r.reminded ? 'Reminders sent to ' + r.reminded + ' invitees' : 'Everyone invited has already attended' }); };
ACT['evt.del'] = el => confirmDlg('Delete this event?', () => { apiAct(() => API.del('/realtors/events/' + el.dataset.id), { reload: ['events'], ok: 'Event deleted' }).then(r => { if (r) closeAllOverlays(); }); }, { danger: true });
