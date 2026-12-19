'use strict';
/* Surveys & notices: every CSAT and NPS score with the client's reason and a theme, reviews beside them, and the milestone notices sent to clients.
   A score cannot be saved without the reason (one line, in the client's own words) and a theme from the list, so comments can be counted. */
const CX_VIA_LABEL = { link: 'Survey link', in_person: 'In person', whatsapp: 'WhatsApp', call: 'Phone call' };
const RV_LEFT = { yes: ['Left a review', 'ok'], no: ['Has not left one', 'warn'], declined: ['Declined', 'mute'] };
const RV_TYPE = { google: 'Google', video: 'Video' };

function cxSurveys() {
  const fb = DB.q('cxfeedback'); const csat = fb.filter(f => f.kind === 'CSAT'), nps = fb.filter(f => f.kind === 'NPS' && f.score != null);
  const promoters = nps.filter(s => s.score >= 9).length, detr = nps.filter(s => s.score <= 6).length;
  const notes = DB.q('surveys').filter(i => i.kind === 'Notice').sort(by(i => i.ts, -1)).slice(0, 10);
  const rs = (DB.q('cxrevstats')[0]) || { left_yes: 0, conversion_pct: 0, target_pct: 30 };
  /* This month's score against last month's (the scores themselves, not how many people answered). */
  const inMo = (list, k) => list.filter(f => f.at && monthKey(isoDate(new Date(f.at))) === k);
  const k0 = monthKey(today()), k1 = monthKey(addMonths(today(), -1));
  const avg = l => l.length ? sum(l, f => f.score) / l.length : null; const npsOf = l => l.length ? Math.round((l.filter(f => f.score >= 9).length - l.filter(f => f.score <= 6).length) / l.length * 100) : null;
  const cmp = (a, b) => a == null ? '' : b == null ? deltaLine(1, 0) : deltaLine(Math.round(a * 10) / 10, Math.round(b * 10) / 10);
  const mAvg = l => cmp(avg(inMo(l, k0)), avg(inMo(l, k1))); const mNps = l => { const a = npsOf(inMo(l, k0)), b = npsOf(inMo(l, k1)); return a == null ? '' : b == null ? deltaLine(1, 0) : deltaLine(a + 100, b + 100); };
  const tiles = sgTiles([
    { ic: 'star', title: 'Average CSAT', value: csat.length ? (sum(csat, t => t.score) / csat.length).toFixed(1) : '—', unit: '/ 5', delta: mAvg(csat), sub: csat.length + ' responses' },
    { cls: 'lime', ic: 'smile', title: 'NPS', value: nps.length ? Math.round((promoters - detr) / nps.length * 100) : '—', delta: mNps(nps), sub: nps.length + ' responses' },
    { ic: 'trophy', title: 'Reviews left', value: rs.left_yes, sub: rs.conversion_pct + '% of clients · target ' + rs.target_pct + '%' },
    { cls: 'dark', ic: 'mail', title: 'Milestone notices sent', value: notes.length, sub: 'Allocation, full payment, document ready' }
  ]);
  const themes = DB.q('cxthemes');
  const acts = cxW() ? `<span class="row wrap"><button class="btn sm primary" data-act="fb.new">${icon('plus', 'sm')} Record score</button><button class="btn sm" data-act="rv.new">${icon('plus', 'sm')} Record review</button></span>` : '';
  const scores = table({ id: 'cxfb', title: 'Scores and why', rows: () => DB.q('cxfeedback'), ph: 'Search by client or reason', sort: { k: 'at', dir: -1 },
    onRow: f => go('cx/client/' + f.clientId), empty: 'No scores yet. Record one when a client gives you a rating.',
    filters: [{ k: 'kind', l: 'Score', o: ['CSAT', 'NPS'], get: f => f.kind }, { k: 'theme', l: 'Theme', o: cxs().themes.map(t => [t.key, t.name]), get: f => f.theme }, { k: 'via', l: 'Collected', o: Object.entries(CX_VIA_LABEL), get: f => f.via }],
    cols: [{ k: 'client', l: 'Client', r: f => `<div class="cellmain"><b>${esc(f.client)}</b><span>${esc(f.kind)}${f.milestone ? ' · ' + esc(NPS_MS_IN[f.milestone] || f.milestone) : f.ref ? ' · ' + esc(f.ref) : ''}</span></div>`, x: f => f.client },
      { k: 'score', l: 'Score', num: true, r: f => spill(f.score + (f.kind === 'CSAT' ? ' / 5' : ' / 10'), f.kind === 'CSAT' ? (f.score >= 4 ? 'ok' : f.score === 3 ? 'warn' : 'bad') : (f.score >= 9 ? 'ok' : f.score >= 7 ? 'warn' : 'bad')), x: f => f.score },
      { k: 'why', l: 'Why', r: f => f.why ? esc(f.why) : '<span class="muted">—</span>', x: f => f.why }, { k: 'theme', l: 'Theme', r: f => f.theme ? spill(cxThemeName(f.theme), 'mute') : '—', x: f => cxThemeName(f.theme) },
      { k: 'via', l: 'Collected', r: f => esc(CX_VIA_LABEL[f.via] || f.via), x: f => CX_VIA_LABEL[f.via] },
      { k: 'at', l: 'Date', sv: f => f.at, r: f => fmtDate(isoDate(f.at)), x: f => fmtDate(isoDate(f.at)) }] });
  const drivers = card('What clients say drives their score', sgRows(themes.map(t => ({ l: t.name, v: t.feedback + t.interactions, sub: t.feedback + ' in scores · ' + t.interactions + ' in conversations' })), { empty: 'Themes appear here once scores and conversations are tagged.', ic: 'tag' }), { ic: 'trend' });
  const reviews = table({ id: 'cxrv', title: 'Reviews', rows: () => DB.q('cxreviews'), ph: 'Search reviews', sort: { k: 'at', dir: -1 }, onRow: r => go('cx/client/' + r.clientId), empty: 'No reviews recorded yet.',
    filters: [{ k: 'left', l: 'Left a review', o: [['yes', 'Yes'], ['no', 'No'], ['declined', 'Declined']], get: r => r.left }, { k: 'type', l: 'Type', o: [['google', 'Google'], ['video', 'Video']], get: r => r.type }],
    cols: [{ k: 'client', l: 'Client', r: r => esc(r.client), x: r => r.client }, { k: 'left', l: 'Left a review', r: r => spill(RV_LEFT[r.left][0], RV_LEFT[r.left][1]), x: r => RV_LEFT[r.left][0] }, { k: 'type', l: 'Type', r: r => esc(RV_TYPE[r.type] || '—'), x: r => RV_TYPE[r.type] },
      { k: 'date', l: 'Date', sv: r => r.date, r: r => r.date ? fmtDate(r.date) : '—', x: r => r.date }, { k: 'note', l: 'What they said', r: r => esc(r.note || '—'), x: r => r.note }] });
  return tiles + sgBar('', acts) + `<div class="grid g2" style="align-items:start"><div class="stack">${scores}${reviews}</div><div class="stack">${drivers}${card('Client milestone notifications', notes.length ? notes.map(i => lrow({ ic: 'mail', title: esc(i.note), sub: esc(DB.get('clients', i.clientId)?.name || i.clientName || '') + ' · ' + fmtDT(i.ts) })).join('') : emptyState('Clients are notified automatically at allocation, full payment and document ready.', 'mail'), { ic: 'mail' })}</div></div>`;
}

/* A score a client gave in person, on WhatsApp or by phone. It cannot be saved without the reason and a theme. */
ACT['fb.new'] = el => {
  const cid = el?.dataset?.client || '';
  openForm({ title: 'Record score', vals: { clientId: cid, kind: 'csat', via: 'whatsapp', milestone: 'allocated' }, submit: 'Save score', fields: [
    { n: 'clientId', l: 'Client', t: 'select', req: true, o: DB.q('clients').map(c => [c.id, c.name + ' · ' + c.phone]) },
    { n: 'kind', l: 'Which score', t: 'select', blank: false, req: true, half: true, o: [['csat', 'CSAT (1 to 5): how happy with our service'], ['nps', 'NPS (0 to 10): how likely to recommend']] },
    { n: 'score', l: 'Score', t: 'number', req: true, half: true, min: 0, max: 10 },
    { n: 'milestone', l: 'When was an NPS asked (NPS only)', t: 'select', blank: false, half: true, o: [['allocated', 'Allocation'], ['fully_paid', 'Full payment'], ['documented', 'Documentation']] },
    { n: 'via', l: 'How was it collected', t: 'select', blank: false, req: true, half: true, o: CX_VIA },
    { n: 'why', l: 'Why, in the client\'s own words (one line)', req: true, ph: 'e.g. They called me back the same day' },
    { n: 'theme', l: 'Theme', t: 'select', req: true, blank: 'Select…', o: cxs().themes.map(t => [t.key, t.name]) }],
  onSubmit: v => {
    const body = { kind: v.kind, client_id: v.clientId, score: +v.score, collected_via: v.via, why: v.why, theme: v.theme };
    if (v.kind === 'nps') body.milestone = v.milestone;
    apiAct(() => API.post('/cx/feedback', body), { reload: ['cxfeedback', 'cxthemes', 'clients', 'surveys'], ok: 'Score recorded' });
  } });
};

/* A review is a public or video testimonial, not a satisfaction score. */
ACT['rv.new'] = el => {
  const cid = el?.dataset?.client || '';
  openForm({ title: 'Record review', vals: { clientId: cid, left: 'yes', type: 'google', date: today() }, submit: 'Save', fields: [
    { n: 'clientId', l: 'Client', t: 'select', req: true, o: DB.q('clients').map(c => [c.id, c.name + ' · ' + c.phone]) },
    { n: 'left', l: 'Did they leave a review', t: 'select', blank: false, req: true, o: [['yes', 'Yes'], ['no', 'Not yet'], ['declined', 'Declined']] },
    { n: 'type', l: 'Type (if they left one)', t: 'select', half: true, blank: false, o: [['google', 'Google'], ['video', 'Video']] }, { n: 'date', l: 'Date', t: 'date', half: true, max: today() },
    { n: 'note', l: 'What they said', t: 'textarea' }],
  onSubmit: v => { apiAct(() => API.post('/cx/reviews', { client_id: v.clientId, left_review: v.left, review_type: v.left === 'yes' ? v.type : undefined, review_date: v.left === 'yes' && v.date ? v.date : undefined, note: v.note || undefined }), { reload: ['cxreviews', 'cxrevstats'], ok: 'Review recorded' }); } });
};
