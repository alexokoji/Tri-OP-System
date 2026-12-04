'use strict';
/* INV-09 inspections: booked from a lead or a client, with a calendar, an assigned officer, reminders (sent by the server) and a recorded outcome */
const inspW = () => perm('inspections', 'create');
function invInspections() {
  const rows = () => DB.q('inspections').map(i => ({ ...i, estName: estateOf(i.estateId)?.name || '' }));
  const ev = DB.q('inspections').filter(i => i.status !== 'Cancelled').map(i => ({ d: i.date, t: (i.time || '') + ' ' + (i.clientName || ''), cls: i.status === 'Completed' ? '' : 'w', act: 'insp.open', id: i.id }));
  const t = today(); const all = DB.q('inspections'); const sch = all.filter(i => i.status === 'Scheduled'); const next = sch.filter(i => i.date >= t).sort(by(i => i.date + ' ' + (i.time || ''))).slice(0, 5);
  const tiles = sgTiles([
    { ic: 'inspect', title: 'Upcoming', value: sch.filter(i => i.date >= t).length, sub: next[0] ? 'Next: ' + fmtDate(next[0].date) + ' ' + esc(next[0].time || '') : 'Nothing booked' },
    { cls: 'lime', ic: 'calendar', title: 'Today', value: sch.filter(i => i.date === t).length, sub: 'Site visits to run today' },
    { ic: 'check', title: 'Completed', value: all.filter(i => i.status === 'Completed').length, sub: 'Outcome recorded' },
    { cls: 'dark', ic: 'x', title: 'Cancelled', value: all.filter(i => i.status === 'Cancelled').length, sub: 'With a reason on file' }
  ]);
  const seg = sgFilter('insp', 'status', ['Scheduled', 'Completed', 'Cancelled'].map(k => [k, k, all.filter(i => i.status === k).length]), 'All inspections');
  const upNext = card('Up next', next.length ? next.map(i => lrow({ av: i.clientName || 'Visitor', title: esc(i.clientName || 'Client or lead'), sub: esc(estateOf(i.estateId)?.name || '') + ' · ' + esc(userName(i.officer)), time: fmtDate(i.date) + ' ' + (i.time || ''), act: 'insp.open', data: `data-id="${i.id}"` })).join('') : emptyState('No inspections booked. Book one from a lead or a client.', 'inspect'), { ic: 'clock', acts: inspW() ? `<button class="btn sm primary" data-act="insp.new">${icon('plus', 'sm')} Book</button>` : '' });
  return tiles + sgBar(seg) + `<div class="grid g21" style="align-items:start">${table({ id: 'insp', title: 'Site inspections', rows, sort: { k: 'date', dir: -1 }, onRow: i => openInsp(i.id), filters: [{ k: 'status', l: 'Status', o: ['Scheduled', 'Completed', 'Cancelled'], get: i => i.status }, { k: 'officer', l: 'Officer', o: coUsers().filter(u => ['Sales', 'Operations'].includes(u.dept)).map(u => [u.id, u.name]), get: i => i.officer }], export: true, tools: inspW() ? `<button class="btn sm primary" data-act="insp.new">${icon('plus', 'sm')} Book inspection</button>` : '', cols: [{ k: 'code', l: 'Code', r: i => i.code ? `<code>${esc(i.code)}</code>` : '—', x: i => i.code }, { k: 'date', l: 'When', sv: i => i.date + ' ' + i.time, r: i => `<div class="cellmain"><b>${fmtDate(i.date)}</b><span>${esc(i.time || '')}</span></div>`, x: i => i.date + ' ' + i.time }, { k: 'clientName', l: 'Client or lead' }, { k: 'estName', l: 'Estate' }, { k: 'officer', l: 'Officer', r: i => esc(userName(i.officer)), x: i => userName(i.officer) }, { k: 'status', l: 'Status', r: i => spill(i.status) }] })}<div class="stack">${upNext}${card('Calendar', calendarHtml('insp', ev), { ic: 'calendar' })}</div></div>`;
}
ACT['insp.open'] = el => openInsp(el.dataset.id);
/* Booked from the inspections tab, a lead (data-lead) or a client (data-client). Leads and clients may not be loaded yet when this is opened from the CRM. */
ACT['insp.new'] = async el => {
  await DB.ensure(['estates', 'leads', 'clients', 'inspections']);
  const lead = el?.dataset?.lead, client = el?.dataset?.client; const who = lead ? 'l:' + lead : client ? 'c:' + client : '';
  const officers = coUsers().filter(u => ['Sales', 'Operations'].includes(u.dept));
  const fixed = lead ? DB.get('leads', lead) : client ? DB.get('clients', client) : null;
  openForm({ title: 'Book site inspection', fields: [
    fixed ? { n: 'who', l: lead ? 'Lead' : 'Client', t: 'select', req: true, o: [[who, fixed.name]], blank: false } : { n: 'who', l: 'Lead or client', t: 'select', req: true, o: DB.q('leads').filter(l => !['Won', 'Lost'].includes(l.stage)).map(l => ['l:' + l.id, 'Lead · ' + l.name]).concat(DB.q('clients').map(c => ['c:' + c.id, 'Client · ' + c.name])) },
    { n: 'estateId', l: 'Estate', t: 'select', req: true, o: DB.q('estates').map(e => [e.id, e.name]) },
    { n: 'date', l: 'Date', t: 'date', req: true, half: true, min: today() }, { n: 'time', l: 'Time', t: 'time', req: true, half: true, v: '10:00' },
    { n: 'officer', l: 'Assigned officer', t: 'select', req: true, o: officers.map(u => [u.id, u.name]), v: officers.some(u => u.id === SESS.uid) ? SESS.uid : (fixed && fixed.officer) || '' },
    { n: 'notes', l: 'Notes', t: 'textarea' }], vals: { who, estateId: (fixed && fixed.estateId) || '' }, submit: 'Book inspection', onSubmit: v => {
    const [k, id] = v.who.split(':');
    apiAct(() => API.post('/inspections', { [k === 'l' ? 'lead_id' : 'client_id']: id, estate_id: v.estateId, date: v.date, time: v.time, officer_id: v.officer || undefined, notes: v.notes || undefined }), { reload: ['inspections', 'leads'], ok: r => 'Inspection booked. Code ' + (r && r.inspection_code ? r.inspection_code + ' has been sent to them. ' : '') + userName(v.officer) + ' has been told.' });
  } });
};
function openInsp(id) {
  openDrawer(() => {
    const i = DB.get('inspections', id); if (!i) return null; const w = inspW();
    return { title: 'Inspection · ' + esc(i.clientName || ''), body: `${spill(i.status)}${kv([['Inspection code', i.code ? `<code>${esc(i.code)}</code> ${i.codeSent ? '<span class="muted small">· sent ' + ago(i.codeSent) + '</span>' : '<span class="muted small">· not sent (no phone or email)</span>'}` : '—'], ['Type', i.mode === 'virtual' ? 'Virtual' : 'Physical'], ['Booked from', i.source === 'website' ? 'The website' : 'Staff'], ['Estate', esc(estateOf(i.estateId)?.name)], i.plotNumber ? ['Plot', esc(i.plotNumber)] : null, ['When', fmtDate(i.date) + ' ' + esc(i.time || '')], ['Officer', esc(userName(i.officer))], ['Phone', esc(i.phone || '—')], i.notes ? ['Notes', esc(i.notes)] : null, i.status === 'Cancelled' ? ['Reason', esc(i.outcome || '—')] : ['Outcome', esc(i.outcome || '—')], i.result ? ['Result', esc(i.result)] : null, i.leadId ? ['Lead', `<a href="#/crm/leads?l=${i.leadId}" data-act="ov.close">Open lead</a>`] : i.clientId ? ['Client', `<a href="#/crm/client/${i.clientId}" data-act="ov.close">Open client</a>`] : null])}`, foot: (w && i.code ? `<button class="btn" data-act="insp.resend" data-id="${id}">${icon('mail', 'sm')} Resend Code</button>` : '') + (i.status === 'Scheduled' && w ? `<button class="btn danger" data-act="insp.cancel" data-id="${id}">Cancel</button><button class="btn" data-act="insp.move" data-id="${id}">Reschedule</button><button class="btn primary" data-act="insp.done" data-id="${id}">Record outcome</button>` : '<button class="btn" data-act="ov.close">Close</button>') };
  });
}
ACT['insp.cancel'] = el => askText('Cancel inspection', 'Why is it cancelled?', n => { apiAct(() => API.post('/inspections/' + el.dataset.id + '/cancel', { reason: n }), { reload: ['inspections'], ok: 'Inspection cancelled' }).then(() => refreshOverlays()); }, { submit: 'Cancel inspection' });
ACT['insp.move'] = el => {
  const i = DB.get('inspections', el.dataset.id); const officers = coUsers().filter(u => ['Sales', 'Operations'].includes(u.dept));
  openForm({ title: 'Reschedule inspection', vals: { date: i.date, time: i.time, officer: i.officer }, fields: [{ n: 'date', l: 'Date', t: 'date', req: true, half: true, min: today() }, { n: 'time', l: 'Time', t: 'time', req: true, half: true }, { n: 'officer', l: 'Assigned officer', t: 'select', req: true, o: officers.map(u => [u.id, u.name]), blank: false }], submit: 'Save', onSubmit: v => {
    apiAct(() => API.patch('/inspections/' + i.id, { date: v.date, time: v.time, officer_id: v.officer }), { reload: ['inspections'], ok: 'Inspection moved' }).then(() => refreshOverlays());
  } });
};
ACT['insp.done'] = el => openForm({ title: 'Record outcome', submit: 'Save outcome', vals: { result: 'interested' }, fields: [
  { n: 'result', l: 'How did it go?', t: 'select', blank: false, req: true, o: [['interested', 'Interested: move the lead to Negotiation'], ['undecided', 'Undecided: follow up in two days'], ['not_interested', 'Not interested: close the lead as lost']] },
  { n: 'outcome', l: 'What happened?', t: 'textarea', req: true }], onSubmit: v => {
  apiAct(() => API.post('/inspections/' + el.dataset.id + '/outcome', { result: v.result, outcome: v.outcome }), { reload: ['inspections', 'leads', 'interactions'], ok: r => 'Outcome saved' + (r.lead_moved_to ? '. The lead moved to ' + stageName(r.lead_moved_to) + '.' : '') }).then(() => refreshOverlays());
} });
ACT['insp.resend'] = el => apiAct(async () => { const r = await API.post('/inspections/' + el.dataset.id + '/resend-code'); toast(r.sms || r.email ? 'Code sent' + (r.sms ? ' by SMS' : '') + (r.email ? (r.sms ? ' and' : '') + ' by email' : '') : 'There is no phone number or email to send it to.', r.sms || r.email ? 'ok' : 'warn'); }, { reload: ['inspections'] });
