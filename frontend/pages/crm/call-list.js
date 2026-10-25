'use strict';
/* ----- call list (CRM-09) & targets (CRM-08) ----- */
function crmCalls() {
  const who = UI.callOfficer || (salesOfficers().find(u => u.id === SESS.uid) ? SESS.uid : salesOfficers()[0]?.id); const t = today();
  const leads = DB.q('leads').filter(l => l.officer === who && !['Won', 'Lost'].includes(l.stage) && (!l.nextFollow || l.nextFollow <= t)).map(l => ({ id: 'l:' + l.id, kind: 'Lead', name: l.name, phone: l.phone, why: 'Follow-up due ' + (l.nextFollow ? fmtDate(l.nextFollow) : 'now') + ' · ' + l.stage, due: l.nextFollow || t }));
  const coll = overdueItems().filter(o => o.sale.officer === who).map(o => ({ id: 's:' + o.id, kind: 'Collection', name: DB.get('clients', o.sale.clientId)?.name, phone: DB.get('clients', o.sale.clientId)?.phone, why: money(o.out) + ' overdue ' + o.days + ' days · ' + o.sale.no, due: o.row.due }));
  const rows = leads.concat(coll).sort(by(r => r.due));
  const lc = rows.filter(r => r.kind === 'Lead').length, cc = rows.length - lc;
  const tiles = sgTiles([
    { ic: 'phone', title: 'Calls to make', value: rows.length, sub: 'For ' + esc(userName(who)) },
    { cls: 'lime', ic: 'users', title: 'Lead follow-ups', value: lc, sub: 'Open leads due a call' },
    { cls: 'dark', ic: 'coins', title: 'Collection calls', value: cc, sub: cc ? money(sum(overdueItems().filter(o => o.sale.officer === who), o => o.out)) + ' overdue' : 'No overdue instalments' }
  ]);
  const who_ = `<label class="chip">${icon('user', 'sm')}<select data-on="crm.callwho" aria-label="Officer">${opts(salesOfficers().map(u => [u.id, u.name]), who)}</select></label>`;
  return tiles + sgBar(who_ + sgFilter('calls', 'kind', [['Lead', 'Leads', lc], ['Collection', 'Collections', cc]], 'All calls'), `<span class="sg-hint">${icon('phone', 'sm')} ${rows.length} calls to make today</span>`) + table({ id: 'calls', title: 'Call list', rows: () => rows, export: true, empty: 'No calls due. Nice work.', filters: [{ k: 'kind', l: 'Type', o: ['Lead', 'Collection'], get: r => r.kind }], cols: [{ k: 'name', l: 'Who', r: r => `<div class="row">${avatar(r.name || '?', 'sm')}<div class="cellmain"><b>${esc(r.name)}</b><span>${esc(r.phone)}</span></div></div>`, x: r => r.name }, { k: 'kind', l: 'Type', r: r => spill(r.kind, r.kind === 'Collection' ? 'warn' : 'info') }, { k: 'why', l: 'Why' }, { k: 'act', l: '', r: r => `<a class="btn sm" href="tel:${esc(r.phone)}">${icon('phone', 'sm')} Call</a> ${crmW() ? `<button class="btn sm primary" data-act="call.log" data-id="${esc(r.id)}">Log result</button>` : ''}`, x: () => '' }] });
}
ACT['crm.callwho'] = el => { UI.callOfficer = el.value; render(); };
ACT['call.log'] = el => { const [k, ...rest] = el.dataset.id.split(':'); const ref = rest.join(':'); openForm({ title: 'Log call result', fields: [{ n: 'outcome', l: 'Outcome', t: 'select', req: true, o: k === 'l' ? ['Spoke to client', 'No answer', 'Booked inspection', 'Not interested', 'Call back later'] : ['Promise to pay', 'No answer', 'Paid', 'Dispute', 'Requested restructure'], blank: false }, { n: 'note', l: 'Notes', t: 'textarea' }, { n: 'next', l: 'Next follow-up', t: 'date', min: today(), v: addDays(today(), 2) }], onSubmit: v => {
  const summary = v.outcome + (v.note ? ' · ' + v.note : '');
  if (k === 'l') logInteraction('lead', ref, { type: 'call', direction: 'outbound', outcome: v.outcome, summary, next_followup_at: isoAt(v.next) }).then(() => { if (v.outcome === 'Not interested') moveLead(ref, 'Lost'); });
  else { const s = DB.get('sales', ref.split(':')[0]); logInteraction('client', s.clientId, { type: 'call', direction: 'outbound', outcome: v.outcome, summary: 'Collection call · ' + s.no + ' · ' + summary }); }   // kept on the client's record
} }); };
