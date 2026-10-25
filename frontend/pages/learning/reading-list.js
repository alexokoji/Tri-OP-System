'use strict';
/* ----- reading list (LND-07) ----- */
/* Two kinds of reading: each programme's required materials (the API records when a person has finished one), and books assigned to
   individual people with a target date, progress check-ins and a short summary when they finish. */
function lndReading() {
  const staff = lndW() || perm('learning', 'results');
  const rows = () => DB.q('readings').map(r => ({ ...r, name: r.kind === 'book' ? (r.person || userName(r.userId)) : r.programme }));
  const r0 = rows(); const fin = r0.filter(r => r.done).length;
  return pplKpis([
    tile({ cls: 'lime', ic: 'book', title: 'On the reading list', value: r0.length, sub: r0.filter(r => r.kind === 'book').length + ' assigned books' }),
    tile({ cls: '', ic: 'check', title: 'Finished', value: fin, unit: r0.length ? '/ ' + r0.length : '', caps: { v: fin, max: r0.length || 1 } }),
    tile({ cls: 'dark', ic: 'clock', title: 'Overdue', value: r0.filter(r => r.overdue && !r.done).length, sub: 'Past the target date' }),
  ]) + table({ id: 'readings', title: 'Reading list', rows, empty: 'No required reading or assigned books.', tools: lndW() ? `<button class="btn sm primary" data-act="rd.new">${icon('plus', 'sm')} Assign book</button>` : '',
    filters: staff ? [{ k: 'kind', l: 'Kind', o: [['book', 'Assigned books'], ['material', 'Programme reading']], get: r => r.kind }] : [],
    cols: [{ k: 'book', l: 'Book', r: r => `<div class="pp-who">${pplIcon('book', r.done ? '' : 'sage')}<div class="cellmain"><b>${r.url ? lndLink(r.url, r.book, '') : esc(r.book)}</b><span>${esc(r.name)}${r.author ? ' · ' + esc(r.author) : ''}</span></div></div>`, x: r => r.book },
      { k: 'target', l: 'Target date', r: r => r.target ? fmtDate(r.target) + (r.overdue ? ' ' + spill('Overdue', 'bad') : '') : '—', sv: r => r.target },
      { k: 'progress', l: 'Progress', r: r => `<div style="min-width:130px">${progress(r.progress, 100)}<div class="small muted" style="margin-top:4px">${r.progress}%${r.nCheckins ? ' · ' + r.nCheckins + ' check-in' + (r.nCheckins > 1 ? 's' : '') : ''}</div></div>`, sv: r => r.progress, x: r => r.progress + '%' },
      { k: 'a', l: '', r: r => {
        const own = r.userId === SESS.uid; const out = [];
        if (r.done) out.push(spill('Finished', 'ok'));
        if (r.kind === 'book') { if (r.done && r.summary) out.push(`<button class="btn sm" data-act="rd.view" data-id="${r.id}">Read summary</button>`); else if (own && !r.done) out.push(`<button class="btn sm" data-act="rd.update" data-id="${r.id}">Check in</button>`); if (lndW() && !r.done) out.push(`<button class="btn sm danger" data-act="rd.del" data-id="${r.id}">Remove</button>`); }
        else out.push(`<button class="btn sm" data-act="rd.update" data-id="${r.id}">Check in</button>`);
        return `<div class="pp-actions">${out.join('')}</div>`; }, x: () => '' }] });
}
ACT['rd.new'] = () => openForm({ title: 'Assign a book', fields: [{ n: 'book', l: 'Book', req: true }, { n: 'author', l: 'Author', half: true }, { n: 'url', l: 'Link (optional)', half: true, ph: 'https://' }, { n: 'to', l: 'Assign to', t: 'multi', req: true, o: coUsers().filter(u => u.role !== 'auditor').map(u => [u.id, u.name]) }, { n: 'target', l: 'Target date', t: 'date', req: true, v: addDays(today(), 45) }, { n: 'programmeId', l: 'Counts towards programme (optional)', t: 'select', o: DB.q('programmes').filter(p => p.status !== 'closed').map(p => [p.id, p.name]), hint: 'Finished books then count in that programme’s reading score.' }], onSubmit: v => {
  if (v.url && !/^https?:\/\/\S+$/.test(v.url)) { toast('Give a full web link, starting with https://', 'bad'); return false; }
  apiAct(() => API.post('/learning/reading-assignments', { book: v.book, author: v.author || undefined, url: v.url || undefined, user_ids: v.to, target_date: v.target, programme_id: v.programmeId || undefined }), { reload: ['readings', 'lndResults'], ok: r => 'Assigned to ' + r.assigned + (r.assigned === 1 ? ' person' : ' people') + (r.skipped ? ' (' + r.skipped + ' already reading it)' : '') + '. They have been told.' });
} });
ACT['rd.update'] = el => {
  const r = DB.get('readings', el.dataset.id);
  if (r.kind === 'material') return openForm({ title: 'Reading check-in · ' + esc(r.book), fields: [{ n: 'progress', l: 'How far have you got? (%)', t: 'number', req: true, min: 0, max: 100, hint: 'At 100% the book counts as finished towards your score.' }], vals: { progress: r.progress }, onSubmit: v => { apiAct(() => API.put('/learning/materials/' + r.id + '/progress', { done: +v.progress >= 100 }), { reload: ['readings', 'lndMe', 'programmes'], ok: +v.progress >= 100 ? 'Marked as finished' : 'Noted. Only finished books are recorded.' }); } });
  openForm({ title: 'Reading check-in · ' + esc(r.book), fields: [{ n: 'progress', l: 'How far have you got? (%)', t: 'number', req: true, min: r.progress, max: 100 }, { n: 'note', l: 'Note (optional)' }, { n: 'summary', l: 'Short summary of what you read (needed when you reach 100%)', t: 'textarea' }], vals: { progress: r.progress }, onSubmit: v => {
    if (+v.progress >= 100 && (v.summary || '').trim().length < 30) { toast('Write a short summary (a couple of sentences) to finish the book.', 'warn'); return false; }
    apiAct(() => API.post('/learning/reading-assignments/' + r.id + '/check-in', { progress: Math.round(+v.progress), note: v.note || undefined, summary: +v.progress >= 100 ? v.summary : undefined }), { reload: ['readings', 'lndMe', 'lndResults'], ok: +v.progress >= 100 ? 'Finished. Well done.' : 'Check-in saved' });
  } });
};
ACT['rd.view'] = el => { const r = DB.get('readings', el.dataset.id); openModal({ title: esc(r.book) + ' · ' + esc(r.person || userName(r.userId)), body: `<p style="white-space:pre-wrap">${esc(r.summary)}</p><p class="small muted">Finished ${r.completedAt ? fmtDate(isoDate(r.completedAt)) : ''}${r.assignedBy ? ' · assigned by ' + esc(r.assignedBy) : ''}</p>`, live: false }); };
ACT['rd.del'] = el => { const r = DB.get('readings', el.dataset.id); confirmDlg('Remove <b>' + esc(r.book) + '</b> from ' + esc(r.person || userName(r.userId)) + '?', () => apiAct(() => API.del('/learning/reading-assignments/' + r.id), { reload: ['readings'], ok: 'Removed' }), { danger: true, yes: 'Remove' }); };
