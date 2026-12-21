'use strict';
/* Mini (below the company's standard range), Standard (inside it), Premium (above it): set in Settings > Plot sizes. */
const SIZE_LABEL = { mini: 'Mini', standard: 'Standard', premium: 'Premium' };
const sizeTag = c => c && c !== 'standard' ? `<span class="pill ${c === 'premium' ? 'dark' : 'info'}">${SIZE_LABEL[c]}</span>` : c ? '<span class="pill mute">Standard</span>' : '';
function invPlots() {
  const rows = () => DB.q('plots').map(p => ({ ...p, estName: estateOf(p.estate)?.name || p.estateName || '' }));
  const all = DB.q('plots'); const pc = Stat.plots();
  const tiles = sgTiles([
    { ic: 'grid', title: 'All plots', value: all.length, delta: monthDelta(all, p => p.created), sub: DB.q('estates').length + ' estates' },
    { cls: 'lime', ic: 'check', title: 'Available', value: pc.available, sub: moneyShort(sum(all.filter(p => p.status === 'available'), p => p.price)) + ' to sell' },
    { ic: 'clock', title: 'Reserved', value: pc.reserved, sub: 'Held for a lead or client' },
    { cls: 'dark', ic: 'shield', title: 'Sold', value: pc.allocated + pc.paid + pc.documented, delta: deltaLine(Stat.sales(monthKey(today())).length, Stat.sales(monthKey(addMonths(today(), -1))).length), sub: pc.paid + pc.documented + ' fully paid' }
  ]);
  const seg = sgFilter('plots', 'status', PLOT_STATUSES.map(st => [st, PLOT_LABEL[st], pc[st] || 0]).filter(r => r[2]), 'All plots');
  const nMini = all.filter(p => p.sizeClass === 'mini').length, nPrem = all.filter(p => p.sizeClass === 'premium').length;
  const sizeSeg = sgFilter('plots', 'sizeClass', [['mini', 'Mini Plots', nMini], ['premium', 'Premium Plots', nPrem]], 'All Sizes');
  return tiles + sgBar(seg + sizeSeg) + tableV({ kinds: ['list', 'kanban'], kanban: { items: rows(), cols: PLOT_STATUSES.map(s => [s, PLOT_LABEL[s], 'estate']), of: p => p.status, open: p => vwOpen('openPlot', p.id),
    card: p => ({ top: `<span class="tag">${esc(p.estName)}</span>`, title: (p.block ? p.block + ' ' : '') + 'Plot ' + p.no, sub: esc(p.clientName || (p.sizeClass ? SIZE_LABEL[p.sizeClass] : '')), meta: `<span>${p.price ? moneyShort(p.price) : '—'}</span>` }) } }, { id: 'plots', title: 'Plots', rows, ph: 'Search plots, estates or owners', onRow: p => openPlot(p.id), sort: { k: 'estName', dir: 1 }, filters: [{ k: 'estate', l: 'Estate', o: DB.q('estates').map(e => [e.id, e.name]), get: p => p.estate }, { k: 'status', l: 'Status', o: PLOT_STATUSES.map(s => [s, PLOT_LABEL[s]]), get: p => p.status }, { k: 'sizeClass', l: 'Plot Class', o: [['mini', 'Mini'], ['standard', 'Standard'], ['premium', 'Premium']], get: p => p.sizeClass }, { k: 'sqm', l: 'Size', o: uniq(all.map(p => String(p.sqm))).sort((a, b) => a - b), get: p => String(p.sqm) }], cols: [{ k: 'estName', l: 'Estate' }, { k: 'no', l: 'Plot', sv: p => p.block + p.no.padStart(3, '0'), r: p => esc(p.block + p.no) }, { k: 'sqm', l: 'Size', num: true, r: p => p.sqm + ' sqm' }, { k: 'sizeClass', l: 'Class', r: p => sizeTag(p.sizeClass), x: p => SIZE_LABEL[p.sizeClass] }, { k: 'price', l: 'Price', num: true, r: p => money(p.price) }, { k: 'status', l: 'Status', r: p => spill(PLOT_LABEL[p.status], tone(p.status)), x: p => PLOT_LABEL[p.status] }, { k: 'clientName', l: 'Owner', r: p => esc(p.clientName || '—') }] });
}
async function openPlot(id) {
  try { await loadPlotDetail(id); } catch (e) { return toast(e.message, 'bad'); }
  openDrawer(() => {
    const p = DB.get('plots', id); if (!p) return null; const e = estateOf(p.estate); const sale = p.sale; const cl = p.clientId ? (DB.get('clients', p.clientId) || { id: p.clientId, name: p.clientName }) : null;
    const w = can('inv.write'); const rsv = can('inv.reserve') || can('crm.write');
    const act = [];
    if (p.status === 'available' && rsv) act.push(`<button class="btn primary" data-act="sale.new" data-plot="${p.id}">Create sale or reserve</button>`);
    if (p.status === 'available' && w) act.push(`<button class="btn" data-act="plot.withhold" data-id="${p.id}">Withhold</button>`);
    if (p.status === 'withheld' && w) act.push(`<button class="btn" data-act="plot.release" data-id="${p.id}">Release to available</button>`);
    if (p.status === 'revoked' && w) act.push(`<button class="btn" data-act="plot.release" data-id="${p.id}">Return to available</button>`);
    if (w) act.push(`<button class="btn" data-act="plot.edit" data-id="${p.id}">${icon('edit', 'sm')} Edit Plot</button>`);
    if (!w) act.push(`<span class="small muted">You can view this plot. Editing and deleting plots needs the Inventory edit permission: ask an administrator if you need it.</span>`);
    if (perm('inventory', 'delete')) act.push(`<button class="btn" data-act="plot.delete" data-id="${p.id}">${icon('trash', 'sm')} Delete</button>`);
    if (p.docs && can('inv.docs')) act.push(`<button class="btn" data-act="title.edit" data-id="${p.id}">Title documents</button>`);
    if (sale && ['reserved', 'allocated', 'paid', 'documented'].includes(p.status)) { act.push(`<button class="btn" data-act="doc.sale" data-id="${sale.id}" data-type="offer">Offer letter</button>`); if (p.status !== 'reserved') act.push(`<button class="btn" data-act="doc.sale" data-id="${sale.id}" data-type="allocation">Allocation letter</button>`); }
    return { title: esc(plotLabel(p)), body: `<div class="row" style="margin-bottom:14px">${spill(PLOT_LABEL[p.status], tone(p.status))}<span class="tag">${p.sqm} sqm</span>${sizeTag(p.sizeClass)}<span class="tag">${money(p.price)}</span></div>${kv([['Estate', esc(e?.name)], ['Location', esc(e?.location)], ['Title type', esc(e?.titleType)], ['Survey number', esc(p.survey || '—')], ['Owner', cl ? `<a href="#/crm/client/${cl.id}" data-act="ov.close">${esc(cl.name)}</a>` : '—'], ['Sale', sale ? `<a href="#/crm/sales?s=${sale.id}" data-act="ov.close">${esc(sale.no)}</a> · ${money(sale.paid)} of ${money(sale.total)}` : '—'], p.status === 'reserved' && p.reservedUntil ? ['Hold expires', `<b>${fmtDate(p.reservedUntil)}</b> unless a deposit is confirmed`] : null, p.status === 'withheld' ? ['Note', esc((p.log || []).slice(-1)[0]?.note || '')] : null])}
      ${p.docs ? `<div class="sec"><h4>Title documentation</h4>${titleRows(p, e)}</div>` : ''}${driveLinksSection('plot', id)}<div class="sec"><h4>Status history</h4><div>${(p.log || []).slice().reverse().map(l => lrow({ ic: 'clock', tone: 'sage', cls: 'sg-d', title: PLOT_LABEL[l.from] + ' → ' + PLOT_LABEL[l.to], sub: fmtDT(l.ts) + ' · ' + esc(l.byName || userName(l.by)) + (l.note ? ' · ' + esc(l.note) : '') })).join('') || sgDrawerEmpty('No changes recorded.', 'clock')}</div></div>`, foot: act.join('') || '<button class="btn" data-act="ov.close">Close</button>' };
  }, { wide: false });
}
ACT['plot.open'] = el => openPlot(el.dataset.id);
ACT['plot.withhold'] = el => askText('Withhold plot', 'Reason', n => { apiAct(() => setPlotStatus(DB.get('plots', el.dataset.id), 'withheld', n), { reload: ['plots', 'estates'], ok: 'Plot withheld' }).then(() => loadPlotDetail(el.dataset.id)).then(() => refreshOverlays()); });
ACT['plot.release'] = el => confirmDlg('Return this plot to Available so it can be sold again?', () => { apiAct(() => setPlotStatus(DB.get('plots', el.dataset.id), 'available', 'Released'), { reload: ['plots', 'estates'], ok: 'Plot is available again' }).then(() => loadPlotDetail(el.dataset.id)).then(() => refreshOverlays()); });
ACT['doc.sale'] = el => { const s = DB.get('sales', el.dataset.id); const d = issueDoc(el.dataset.type, { sale: s }); openDoc(d.code); };
function titleRows(p, e) { return ['survey', 'deed', 'cofo'].map(k => { const d = p.docs[k] || { s: 'Pending' }; return lrow({ ic: d.s === 'Issued' ? 'check' : 'file', tone: d.s === 'Issued' ? '' : 'sage', cls: 'sg-d', title: esc((p.docLabels || {})[k] || docLabel(e, k)), sub: d.s === 'Issued' ? 'Issued ' + fmtDate(d.date) : d.exp ? 'Expected ' + fmtDate(d.exp) : 'Not started', right: spill(d.s) }); }).join(''); }
