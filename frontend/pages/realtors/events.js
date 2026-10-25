'use strict';
/* ----- events (RLT-04) ----- */
function rltEvents() {
  const evs = DB.q('events'); const cal = evs.map(e => ({ d: e.date, t: (e.time || '') + ' ' + e.title, act: 'evt.open', id: e.id, cls: e.type === 'CBT' ? 'i' : e.type === 'Site tour' ? 'w' : '' }));
  const t = today(); const up = evs.filter(e => e.date >= t).sort(by(e => e.date + ' ' + (e.time || ''))); const past = evs.filter(e => e.date < t);
  const tiles = sgTiles([
    { ic: 'calendar', title: 'Upcoming events', value: up.length, sub: up[0] ? 'Next: ' + esc(up[0].title) : 'Nothing scheduled' },
    { cls: 'lime', ic: 'users', title: 'Invited', value: sum(evs, e => e.invited), sub: 'Across ' + evs.length + ' events' },
    { ic: 'check', title: 'Attended', value: sum(past, e => e.attended), sub: past.length + ' past events' },
    { cls: 'dark', ic: 'trend', title: 'Attendance rate', value: (past.length ? pct(sum(past, e => e.attended), sum(past, e => e.invited)) : 0) + '%', sub: 'Of those invited to past events' }
  ]);
  const next = card('Up next', up.length ? up.slice(0, 5).map(e => lrow({ ic: e.type === 'CBT' ? 'cap' : e.type === 'Site tour' ? 'pin' : 'users', title: esc(e.title), sub: esc(e.time || '') + ' · ' + esc(e.type) + (e.venue ? ' · ' + esc(e.venue) : ''), time: fmtDate(e.date), right: e.invited + ' invited', act: 'evt.open', data: `data-id="${e.id}"` })).join('') : emptyState('No events scheduled. Create a session, a CBT or a site tour.', 'calendar'), { ic: 'clock', acts: rltW() ? `<button class="btn sm primary" data-act="evt.new">${icon('plus', 'sm')} New</button>` : '' });
  return tiles + sgBanner('calendar', 'Onboarding sessions, CBTs and site tours run on the shared calendar (also shown in Learning). Invitees get an SMS invitation and an automatic reminder the day before. Marking attendance ticks the matching onboarding item.') + `<div class="grid g21" style="align-items:start">${table({ id: 'events', title: 'Realtor events', rows: () => evs.map(e => ({ ...e, n: e.invited, att: e.attended })), sort: { k: 'date', dir: -1 }, onRow: e => openEvent(e.id), tools: rltW() ? `<button class="btn sm primary" data-act="evt.new">${icon('plus', 'sm')} New event</button>` : '', cols: [{ k: 'title', l: 'Event', r: e => `<div class="cellmain"><b>${esc(e.title)}</b><span>${esc(e.type)} · ${esc(e.venue || '')}</span></div>`, x: e => e.title }, { k: 'date', l: 'When', r: e => fmtDate(e.date) + ' ' + esc(e.time || ''), sv: e => e.date }, { k: 'n', l: 'Invited', num: true }, { k: 'att', l: 'Attended', num: true }] })}<div class="stack">${next}${card('Calendar', calendarHtml('rltcal', cal), { ic: 'calendar' })}</div></div>`;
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
    return { title: esc(e.title), body: `<div class="row wrap" style="margin-bottom:12px"><span class="tag">${esc(e.type)}</span>${e.date < today() ? spill('Past', 'mute') : spill('Upcoming', 'info')}</div>${kv([['When', fmtDate(e.date) + ' ' + esc(e.time || '')], ['Where', esc(e.venue || '—')], ['Invited', inv.length], ['Attended', Object.values(e.attendance || {}).filter(Boolean).length]])}<div class="sec"><h4>Attendance</h4>${inv.map(r => `<label class="lrow sg-d"><span class="lead">${esc(initials(r.name))}</span><div class="lm"><b>${esc(r.name)}</b><span>${e.attendance?.[r.id] ? 'Attended' : 'Not marked'}</span></div>${stagePill(r.stage)}<input type="checkbox" class="sw" data-act="evt.att" data-id="${id}" data-r="${r.id}" ${e.attendance?.[r.id] ? 'checked' : ''} ${w ? '' : 'disabled'} aria-label="Attended"></label>`).join('') || '<span class="muted">No invitees.</span>'}</div>`, foot: w ? `<button class="btn" data-act="evt.remind" data-id="${id}">Send reminders</button><button class="btn danger" data-act="evt.del" data-id="${id}">Delete</button>` : '<button class="btn" data-act="ov.close">Close</button>' };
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
