'use strict';
/* INV-08 title tracking */
function invTitles() {
  const rows = () => DB.q('titles').map(p => ({ ...p, estName: p.estateName || estateOf(p.estate)?.name || '', no: p.number }));
  const cell = (p, k) => { const d = p.docs[k] || { s: 'Pending' }; return `${spill(d.s)}<div class="small muted">${d.s === 'Issued' ? fmtDate(d.date) : d.exp ? 'Exp. ' + fmtDate(d.exp) : ''}</div>`; };
  const st = p => TITLE_KEYS.every(k => p.docs[k].s === 'Issued') ? 'Issued' : TITLE_KEYS.some(k => p.docs[k].s !== 'Pending') ? 'In progress' : 'Pending';
  const all = rows(); const n = k => all.filter(p => st(p) === k).length;
  const tiles = sgTiles([
    { ic: 'estate', title: 'Fully paid plots', value: all.length, sub: 'Waiting on or holding their documents' },
    { cls: 'lime', ic: 'shield', title: 'Documented', value: n('Issued'), sub: 'All three documents issued' },
    { ic: 'clock', title: 'In progress', value: n('In progress'), sub: 'At least one document started' },
    { cls: 'dark', ic: 'file', title: 'Not started', value: n('Pending'), sub: 'No document started yet' }
  ]);
  return tiles + sgBanner('file', 'Plots appear here once fully paid. Documentation completes the lifecycle: when all documents are issued the plot becomes <b>Documented</b> and the client is told.') + table({ id: 'titles', title: 'Title documentation', rows, empty: 'No fully paid plots yet.', ph: 'Search plot or owner', filters: [{ k: 'estate', l: 'Estate', o: DB.q('estates').map(e => [e.id, e.name]), get: p => p.estate }, { k: 'status', l: 'Status', o: [['paid', 'Fully paid'], ['documented', 'Documented']], get: p => p.status }, { k: 'doc', l: 'Documents', o: ['Pending', 'In progress', 'Issued'], get: p => TITLE_KEYS.every(k => p.docs[k].s === 'Issued') ? 'Issued' : TITLE_KEYS.some(k => p.docs[k].s !== 'Pending') ? 'In progress' : 'Pending' }], onRow: p => can('inv.docs') ? editTitle(p.id) : openPlot(p.id), cols: [{ k: 'estName', l: 'Plot', r: p => `<div class="cellmain"><b>${esc(p.estName)} · ${esc(p.block + p.no)}</b><span>${esc(p.clientName)}${p.saleNo ? ' · ' + esc(p.saleNo) : ''}</span></div>`, x: p => p.estName + ' ' + p.block + p.no }, { k: 'survey', l: 'Survey plan', r: p => cell(p, 'survey'), x: p => p.docs.survey?.s }, { k: 'deed', l: 'Deed of assignment', r: p => cell(p, 'deed'), x: p => p.docs.deed?.s }, { k: 'cofo', l: 'C of O / Consent', r: p => cell(p, 'cofo'), x: p => p.docs.cofo?.s }, { k: 'status', l: 'Plot', r: p => spill(PLOT_LABEL[p.status], tone(p.status)), x: p => PLOT_LABEL[p.status] }] });
}
/* Works from the Title documents tab (a row of DB 'titles') and from the plot drawer (a plot with its documents loaded). */
async function editTitle(id) {
  let p = DB.get('titles', id);
  if (!p) { try { await loadPlotDetail(id); } catch (e) { return toast(e.message, 'bad'); } p = DB.get('plots', id); }
  const plot = DB.get('plots', id) || p; const labels = p.docLabels || { survey: 'Survey plan', deed: 'Deed of assignment', cofo: p.cofoLabel || 'C of O' }; const d = p.docs || {}; const f = []; const vals = {};
  TITLE_KEYS.forEach(k => { f.push({ n: k + '_s', l: labels[k], t: 'select', blank: false, o: ['Pending', 'In progress', 'Issued'], half: true }, { n: k + '_d', l: 'Expected or issue date', t: 'date', half: true }); vals[k + '_s'] = d[k]?.s || 'Pending'; vals[k + '_d'] = d[k]?.date || d[k]?.exp || ''; });
  const name = (p.estateName || plot.estateName || '') + ' · ' + (p.block || plot.block || '') + (p.number || plot.no || '');
  openForm({ title: 'Title documents · ' + esc(name), fields: f, vals, onSubmit: v => {
    const body = {}; TITLE_KEYS.forEach(k => { const issued = v[k + '_s'] === 'Issued'; const dt = v[k + '_d'] || null; body[k] = { status: TITLE_OUT[v[k + '_s']], ...(issued && dt && dt <= today() ? { issued_date: dt } : { expected_date: dt }) }; /* a future date on an issued document is only the date it was expected */ });
    apiAct(() => API.put('/plots/' + id + '/titles', body), { reload: ['titles', 'plots', 'estates'], ok: r => r.plot_status === 'documented' && plot.status !== 'documented' ? 'Plot is now Documented. The client has been told.' : 'Title documents saved' })
      .then(() => loadPlotDetail(id).then(() => refreshOverlays()).catch(() => { }));
  } });
}
ACT['title.edit'] = el => editTitle(el.dataset.id);
