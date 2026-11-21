'use strict';
/* The relationship side of one client's page: where they stand on payment, when we last spoke, what was said, what they told us (scores, reviews),
   what changed on their property and whether they were told, and the documentation clock. The sensitive items (NIN, ID, passport) are shown only to roles that need them. */

const CXI_TYPES = [['call', 'Call'], ['visit', 'Visit'], ['whatsapp', 'WhatsApp'], ['email', 'Email sent by hand'], ['sms', 'SMS'], ['wellness_visit', 'Wellness visit'], ['note', 'Note']];
const CXI_LABEL = Object.fromEntries(CXI_TYPES.concat([['inspection', 'Inspection'], ['appointment', 'Appointment']]));
const CXI_WELL = [['booked', 'Booked'], ['completed', 'Completed'], ['video_checkin', 'Video check-in'], ['declined', 'Declined']];
const CXI_FOLLOW = { payment: 'Payment promise', pickup: 'Pick-up: client told', other: 'Other follow-up' };
const CX_PAY = { active_installment: ['Active installment', 'warn'], completed: ['Completed', 'ok'], defaulting: ['Defaulting', 'bad'] };
const CX_CHANNELS = [['call', 'Phone call'], ['whatsapp', 'WhatsApp'], ['email', 'Email'], ['sms', 'SMS'], ['visit', 'In person'], ['letter', 'Letter']];
const DOC_ST = { pending: ['Waiting for Admin to begin', 'warn'], in_progress: ['In progress', 'info'], ready: ['Ready for pick-up', 'ok'], collected: ['Collected', 'mute'] };
const payPill = s => s && CX_PAY[s] ? spill(CX_PAY[s][0], CX_PAY[s][1]) : '<span class="pill mute nodot">Not set</span>';
const quietMonths = c => { if (!c.lastContact) return null; return Math.floor((Date.now() - c.lastContact) / (30.4 * 864e5)); };
const cxQuiet = c => { const m = c.lastContact ? (Date.now() - c.lastContact) / (30.4 * 864e5) : null; const limit = c.hni ? cxs().checkin_months_hni : cxs().checkin_months; return m == null ? false : m >= limit; };
const lastContactText = c => c.lastContact ? fmtDate(isoDate(c.lastContact)) + ' · ' + ago(c.lastContact) : 'Never logged';
const tagPills = c => [c.hni ? spill('HNI', 'dark') : '', c.residency ? spill(c.residency === 'diaspora' ? 'Diaspora' : 'Local', 'info') : ''].join('');
const cxMayLog = () => cxW() && !readOnlyUser();

function cxRelTiles(c, rp) {
  const open = rp.open_follow_ups, untold = rp.changes.filter(x => !x.informed_at).length; const live = rp.sales.filter(s => s.status === 'active');
  const nextDue = live.map(s => s.next_due).filter(Boolean).sort()[0];
  return sgTiles([
    { cls: 'lime', ic: 'coins', title: 'Payment', value: moneyShort(rp.balance_kobo / 100), unit: 'balance', sub: (CX_PAY[rp.payment_status] ? CX_PAY[rp.payment_status][0] : 'Status not set') + (nextDue ? ' · next due ' + fmtDate(day(nextDue)) : '') },
    { ic: 'phone', title: 'Last contact', value: rp.last_contact_at ? ago(ms(rp.last_contact_at)) : 'Never', sub: rp.last_contact_at ? fmtDate(day(rp.last_contact_at)) : 'Nothing logged yet' },
    { ic: 'clipboard', title: 'Open follow-ups', value: open, sub: open ? 'Waiting for the client' : 'Nothing waiting' },
    { cls: 'dark', ic: 'warn', title: 'Changes not yet told', value: untold, sub: untold ? 'Tell the client before they find out' : 'The client is up to date' }
  ]);
}

function cxRelCards(c, rp, w) {
  const may = cxMayLog(); const dash = '<span class="muted">—</span>';
  const live = rp.sales;
  const plan = card('Payment plan, status and balance', `<div class="row wrap" style="margin-bottom:10px">${payPill(rp.payment_status)}${tagPills({ hni: rp.hni, residency: rp.residency })}</div>`
    + (live.length ? live.map(s => lrow({ ic: 'receipt', title: esc(s.sale_no) + ' · ' + esc(s.plot_number) + ', ' + esc(s.estate), sub: esc(s.plan_name || 'Plan not recorded') + ' · ' + money(s.paid_kobo / 100) + ' of ' + money(s.price_kobo / 100) + (s.next_due && s.status === 'active' ? ' · next ' + money(s.next_amount_kobo / 100) + ' on ' + fmtDate(day(s.next_due)) : ''), right: spill(capWords(s.status)) })).join('') : emptyState('No purchases yet.', 'estate'))
    + (rp.list_plan && !rp.list_plan.from_tripay ? `<div class="sec"><h4>From the client list (not in Tri-Pay yet)</h4>${kv([['Plan', esc(rp.list_plan.plan || '—')], ['Next due', rp.list_plan.next_due ? esc(fmtDate(rp.list_plan.next_due)) : '—'], ['Balance', rp.list_plan.balance_kobo != null ? money(rp.list_plan.balance_kobo / 100) : '—']])}</div>` : '')
    + (may ? `<div class="row wrap" style="margin-top:12px"><button class="btn sm" data-act="cxf.edit" data-id="${c.id}">${icon('edit', 'sm')} Status And Tags</button></div>` : ''), { ic: 'coins' });
  const tags = card('About the client', kv([['Birthday', rp.birthday ? esc(fmtDate(rp.birthday)) : dash], ['HNI (high net worth)', rp.hni ? 'Yes' : 'No'], ['Diaspora or local', rp.residency ? (rp.residency === 'diaspora' ? 'Diaspora' : 'Local') : dash],
    ['Last contact', esc(lastContactText({ lastContact: ms(rp.last_contact_at) }))], ['Product interest', rp.product_interest.length ? rp.product_interest.map(x => spill(x, 'mute')).join(' ') : dash]]), { ic: 'user' });
  const log = rp.interactions;
  const convo = card('Conversations', (may ? `<div class="row wrap" style="margin-bottom:10px"><button class="btn sm primary" data-act="cxi.new" data-id="${c.id}">${icon('plus', 'sm')} Log Conversation</button></div>` : '')
    + (log.length ? log.slice(0, 40).map(i => {
      const fu = i.follow_up_kind ? (i.follow_up_status === 'resolved' ? spill('Followed through', 'ok') : spill('Notified · ' + Number(i.days_open || 0) + ' days open', 'warn') + (may ? ` <button class="btn sm" data-act="cxi.resolve" data-id="${i.id}">Client followed through</button>` : '')) : '';
      const bits = [CXI_LABEL[i.type] || capWords(i.type), i.wellness_status ? (CXI_WELL.find(x => x[0] === i.wellness_status) || [])[1] : '', i.product_interest ? 'Interest: ' + i.product_interest : '', i.promise_date ? 'Promised ' + fmtDate(day(i.promise_date)) : '', i.outcome ? 'Outcome: ' + i.outcome : '', ...(i.themes || []).map(cxThemeName)].filter(Boolean);
      return lrow({ ic: 'chat', title: esc(i.summary), sub: esc(bits.join(' · ')) + (i.actor_name ? ' · ' + esc(i.actor_name) : '') + ' · ' + fmtDate(day(i.at)), right: fu });
    }).join('') : emptyState('Nothing logged yet. Log each call, visit, WhatsApp chat, email and wellness visit here.', 'chat')), { ic: 'chat' });
  const tk = card('Tickets and complaints', rp.tickets.length ? rp.tickets.slice(0, 12).map(t => lrow({ ic: 'headset', title: esc(t.subject), sub: esc(t.ticket_no) + ' · ' + esc(TK_CH_IN[t.channel] || t.channel) + (t.kind === 'complaint' ? ' · Complaint' + (t.complaint_type ? ': ' + esc(cxTypeName(t.complaint_type)) : '') : ' · Enquiry') + (t.resolution ? ' · ' + esc(t.resolution) : ''), right: spill(TK_ST_IN[t.status] || t.status, ['resolved', 'closed'].includes(t.status) ? 'ok' : 'warn'), href: '#/cx/tickets?t=' + t.id })).join('') : emptyState('No tickets or complaints.', 'headset'), { ic: 'headset' });
  const scores = card('CSAT and NPS, with their reasons', (may ? `<div class="row wrap" style="margin-bottom:10px"><button class="btn sm" data-act="fb.new" data-client="${c.id}">${icon('plus', 'sm')} Record Score</button></div>` : '')
    + (rp.feedback.length ? rp.feedback.map(f => lrow({ ic: 'star', title: esc(f.why || 'No reason given'), sub: (f.kind === 'csat' ? 'CSAT' : 'NPS') + (f.theme ? ' · ' + esc(cxThemeName(f.theme)) : '') + ' · ' + esc(CX_VIA_LABEL[f.collected_via] || '') + ' · ' + fmtDate(day(f.responded_at)), right: spill(f.score + (f.kind === 'csat' ? ' / 5' : ' / 10'), f.kind === 'csat' ? (f.score >= 4 ? 'ok' : f.score === 3 ? 'warn' : 'bad') : (f.score >= 9 ? 'ok' : f.score >= 7 ? 'warn' : 'bad')) })).join('') : emptyState('No scores yet.', 'star')), { ic: 'star' });
  const rv = card('Reviews, wellness visits and product interest', (may ? `<div class="row wrap" style="margin-bottom:10px"><button class="btn sm" data-act="rv.new" data-client="${c.id}">${icon('plus', 'sm')} Record Review</button></div>` : '')
    + (rp.reviews.length ? rp.reviews.map(r => lrow({ ic: 'trophy', title: esc((RV_LEFT[r.left_review] || [r.left_review])[0]) + (r.review_type ? ' · ' + esc(RV_TYPE[r.review_type]) : ''), sub: esc(r.note || '') + (r.review_date ? ' · ' + fmtDate(day(r.review_date)) : '') })).join('') : '<p class="small muted">No review recorded.</p>')
    + '<div class="sec"><h4>Wellness visits</h4>' + (rp.wellness.length ? rp.wellness.map(x => lrow({ ic: 'smile', title: esc((CXI_WELL.find(y => y[0] === x.wellness_status) || [])[1] || ''), sub: esc(x.product_interest ? 'Interest: ' + x.product_interest : x.summary) + ' · ' + fmtDate(day(x.at)) })).join('') : '<p class="small muted">None yet.</p>') + '</div>', { ic: 'trophy' });
  const doc = rp.documentation[0];
  const docCard = card('Documentation', doc ? `<div class="row wrap" style="margin-bottom:10px">${spill(DOC_ST[doc.status][0], DOC_ST[doc.status][1])}${doc.days_left != null ? spill(doc.days_left < 0 ? Math.abs(doc.days_left) + ' days overdue' : doc.days_left + ' days left', doc.days_left < 0 ? 'bad' : doc.days_left <= 7 ? 'warn' : 'ok') : ''}</div>${kv([['Due by', esc(fmtDate(day(doc.deadline_at)))], ['Admin began', doc.started_at ? esc(fmtDate(day(doc.started_at))) + (doc.started_by_name ? ' · ' + esc(doc.started_by_name) : '') : dash], ['Update sent to client', doc.client_update_at ? esc(fmtDate(day(doc.client_update_at))) : dash], ['Picked up', doc.collected_at ? esc(fmtDate(day(doc.collected_at))) : (doc.status === 'ready' ? 'Not yet' : dash)]])}${may ? cxDocButtons(doc) : ''}`
    : emptyState(live.some(s => s.status === 'completed') ? 'Paid in full, but no documentation clock was started.' : 'Not due yet. It starts when the client pays in full.', 'file') + (may && live.some(s => s.status === 'completed') ? `<div style="margin-top:10px"><button class="btn sm" data-act="doc.open" data-id="${live.find(s => s.status === 'completed').id}">Start The Documentation Clock</button></div>` : ''), { ic: 'file' });
  const chg = card('Property changes', (may ? `<div class="row wrap" style="margin-bottom:10px"><button class="btn sm" data-act="chg.new" data-id="${c.id}">${icon('plus', 'sm')} Record A Change</button></div>` : '')
    + (rp.changes.length ? rp.changes.map(x => lrow({ ic: x.informed_at ? 'check' : 'warn', title: esc(x.what), sub: 'Changed ' + fmtDate(day(x.changed_at)) + (x.changed_by_name ? ' by ' + esc(x.changed_by_name) : '') + (x.informed_at ? ' · Client told ' + fmtDate(day(x.informed_at)) + ' by ' + esc((CX_CHANNELS.find(y => y[0] === x.informed_channel) || [])[1] || '') + (x.informed_by_name ? ' (' + esc(x.informed_by_name) + ')' : '') : ' · Client not told yet'), right: x.informed_at ? spill('Told', 'ok') : (may ? `<button class="btn sm primary" data-act="chg.inform" data-id="${x.id}">Client told</button>` : spill('Not told', 'warn')) })).join('') : '<p class="small muted">No changes since purchase.</p>'), { ic: 'warn' });
  return { plan, tags, convo, tk, scores, rv, docCard, chg };
}
const cxDocButtons = d => `<div class="row wrap" style="margin-top:12px">${d.status === 'pending' ? `<button class="btn sm" data-act="doc.start" data-id="${d.id}">Admin Has Begun</button>` : ''}${['pending', 'in_progress'].includes(d.status) ? `<button class="btn sm" data-act="doc.update" data-id="${d.id}">${icon('mail', 'sm')} Send Update To Client</button><button class="btn sm primary" data-act="doc.ready" data-id="${d.id}">Mark Ready</button>` : ''}${d.status === 'ready' ? `<button class="btn sm primary" data-act="doc.collected" data-id="${d.id}">Client Collected</button>` : ''}</div>`;

const cxReload = ['cxprofile', 'clients', 'cxfollow', 'cxchanges', 'cxdocs'];
/* Log a conversation: what was said, the outcome, and (if it applies) a wellness visit or a follow-up. */
ACT['cxi.new'] = el => {
  const id = el.dataset.id;
  openForm({ title: 'Log Conversation', wide: true, vals: { type: 'call' }, submit: 'Save', fields: [
    { n: 'type', l: 'What kind', t: 'select', blank: false, req: true, half: true, o: CXI_TYPES }, { n: 'when', l: 'When (leave blank for now)', t: 'datetime-local', half: true, max: new Date().toISOString().slice(0, 16) },
    { n: 'summary', l: 'What was said', t: 'textarea', req: true }, { n: 'outcome', l: 'Outcome' },
    { n: 'well', l: 'Wellness visit: what happened', t: 'select', blank: 'Not a wellness visit', o: CXI_WELL, half: true }, { n: 'interest', l: 'Product interest (optional)', half: true, ph: 'e.g. Skin clinic' },
    { n: 'fu', l: 'Follow-up to track', t: 'select', blank: 'Nothing to follow up', o: Object.entries(CXI_FOLLOW), half: true }, { n: 'promise', l: 'Date the client promised to pay (payments only)', t: 'date', half: true, min: today() },
    { n: 'themes', l: 'Themes (optional)', t: 'multi', o: cxs().themes.map(t => [t.key, t.name]) }],
  onSubmit: v => {
    const body = { type: v.type, summary: v.summary, outcome: v.outcome || undefined, wellness_status: v.type === 'wellness_visit' ? (v.well || undefined) : undefined, product_interest: v.interest || undefined, follow_up_kind: v.fu || undefined, promise_date: v.fu === 'payment' && v.promise ? v.promise : undefined, themes: v.themes && v.themes.length ? v.themes : undefined, at: v.when ? new Date(v.when).toISOString() : undefined };
    if (v.type === 'wellness_visit' && !body.wellness_status) { toast('Say whether the wellness visit was booked, completed, a video check-in or declined.', 'warn'); return false; }
    if (v.type !== 'wellness_visit') delete body.product_interest;
    if (v.type !== 'wellness_visit' && v.well) { toast('Choose "Wellness visit" as the kind to record a wellness outcome.', 'warn'); return false; }
    apiAct(() => API.post('/cx/clients/' + id + '/interactions', body), { reload: cxReload, ok: 'Logged. The last contact date is updated.' });
  } });
};
ACT['cxi.resolve'] = el => apiAct(() => API.post('/cx/interactions/' + el.dataset.id + '/resolve'), { reload: cxReload, ok: 'Marked as followed through' });
/* Payment status, HNI, diaspora or local, and product interests: set by hand by CX. */
ACT['cxf.edit'] = el => {
  const c = DB.get('clients', el.dataset.id);
  openForm({ title: 'Status And Tags', vals: { status: c.payStatus || '', hni: c.hni ? 'yes' : 'no', res: c.residency || '', interest: (c.interest || []).join(', ') }, submit: 'Save', fields: [
    { n: 'status', l: 'Payment status', t: 'select', blank: 'Not set', o: Object.entries(CX_PAY).map(([k, v]) => [k, v[0]]), half: true },
    { n: 'hni', l: 'HNI (high net worth)', t: 'select', blank: false, o: [['no', 'No'], ['yes', 'Yes']], half: true },
    { n: 'res', l: 'Diaspora or local', t: 'select', blank: 'Not set', o: [['diaspora', 'Diaspora'], ['local', 'Local']], half: true }, { n: 'interest', l: 'Product interest (separate with commas)', half: true }],
  onSubmit: v => { apiAct(() => API.patch('/cx/clients/' + c.id + '/fields', { payment_status: v.status || null, hni: v.hni === 'yes', residency: v.res || null, product_interest: v.interest ? v.interest.split(',').map(x => x.trim()).filter(Boolean) : [] }), { reload: cxReload, ok: 'Saved' }); } });
};
/* Property changes: logged by the system when a plot or record is edited, or by hand. CX records when and how the client was told. */
ACT['chg.new'] = el => openForm({ title: 'Record A Change', submit: 'Record', fields: [{ n: 'what', l: 'What changed on the client\'s property or record', t: 'textarea', req: true }], onSubmit: v => { apiAct(() => API.post('/cx/changes', { client_id: el.dataset.id, what: v.what }), { reload: cxReload, ok: 'Recorded. CX has been alerted.' }); } });
ACT['chg.inform'] = el => openForm({ title: 'The Client Was Told', vals: { channel: 'call', at: new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) }, submit: 'Save', fields: [
  { n: 'channel', l: 'How were they told', t: 'select', blank: false, req: true, half: true, o: CX_CHANNELS }, { n: 'at', l: 'When', t: 'datetime-local', half: true, req: true }, { n: 'note', l: 'Note (optional)' }],
onSubmit: v => { apiAct(() => API.post('/cx/changes/' + el.dataset.id + '/inform', { channel: v.channel, note: v.note || undefined, at: new Date(v.at).toISOString() }), { reload: cxReload, ok: 'Saved' }); } });
/* The documentation tracker */
ACT['doc.open'] = el => apiAct(() => API.post('/cx/documentation', { sale_id: el.dataset.id }), { reload: cxReload, ok: 'The documentation clock has started. Admin has been asked to begin.' });
ACT['doc.start'] = el => apiAct(() => API.post('/cx/documentation/' + el.dataset.id + '/start'), { reload: cxReload, ok: 'Documentation has begun' });
ACT['doc.ready'] = el => apiAct(() => API.post('/cx/documentation/' + el.dataset.id + '/ready'), { reload: cxReload, ok: 'Marked ready. CX has been told.' });
ACT['doc.collected'] = el => apiAct(() => API.post('/cx/documentation/' + el.dataset.id + '/collected'), { reload: cxReload, ok: 'Marked as collected' });
ACT['doc.update'] = el => openForm({ title: 'Update The Client', submit: 'Send update', fields: [{ n: 'done', l: 'What is done', req: true, ph: 'e.g. Survey plan and receipt' }, { n: 'remaining', l: 'What remains', req: true, ph: 'e.g. Deed of assignment' }], onSubmit: v => { apiAct(() => API.post('/cx/documentation/' + el.dataset.id + '/update-client', { done: v.done, remaining: v.remaining }), { reload: cxReload, ok: r => 'Update sent' + (r.sms ? ' by SMS' : '') + (r.email ? (r.sms ? ' and' : '') + ' by email' : '') + '. Due ' + fmtDate(r.due) + '.' }); } });
