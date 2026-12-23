'use strict';
/* ----- Property inventory: managing estates, blocks and plots -----
   Estates can be added, edited, closed and removed; blocks added, renamed and removed; plots added one at a time or many at once, edited and removed.
   Removing is only possible for things that were never used (no sales, reservations, titles, inspections or status history): the server refuses the rest
   and says why, and the answer is shown on screen. Anything that has been used is kept for the record: close the estate, or withhold or revoke the plot. */
const INV_TITLE_TYPES_DEFAULT = ['C of O', "Governor's Consent", 'Deed of Assignment', 'Survey plan only'];
/* The documentation types come from the company's own list (managed under Document Types); a value already on a record stays selectable even if it has since been removed from the list. */
async function titleTypeList(current) {
  let list; try { list = (await API.get('/title-types')).data; } catch (e) { list = INV_TITLE_TYPES_DEFAULT; }
  if (current && !list.includes(current)) list = list.concat(current);
  return list;
}
const INV_PROPERTY_TYPES = [['land', 'Land'], ['house', 'House'], ['flat', 'Flat'], ['commercial', 'Commercial']];
const invDel = () => perm('inventory', 'delete');
const invEdit = () => can('inv.write');
/* The blocks of an estate, with their ids (the plot list carries only their names). */
const blocksOf = id => { const m = new Map(); DB.q('plots').filter(p => p.estate === id && p.blockId).forEach(p => { const x = m.get(p.blockId) || { id: p.blockId, name: p.block, n: 0 }; x.n++; m.set(p.blockId, x); }); return [...m.values()].sort(by(b => b.name)); };
async function blockList(estateId) { const d = await API.get('/estates/' + estateId); return (d.blocks || []).map(b => ({ id: b.id, name: b.name, n: DB.q('plots').filter(p => p.blockId === b.id).length })).sort(by(b => b.name)); }
const reloadInv = ['estates', 'plots'];

/* ---------- estate ---------- */
ACT['est.edit'] = async el => {
  const e = DB.get('estates', el.dataset.id); if (!e) return; const ttypes = await titleTypeList(e.titleSet);
  openForm({ title: 'Edit estate', wide: true, vals: { name: e.name, code: e.code, location: e.location, status: e.status === 'Closed' ? 'Closed' : 'Selling', tripay: e.tripayRef || '', desc: e.desc, promo: e.promo, insp: e.inspSchedule, titleSet: e.titleSet, depositPct: e.depositPct != null ? String(e.depositPct) : '', visible: e.visible }, submit: 'Save changes',
    fields: [{ n: 'name', l: 'Estate name', req: true }, { n: 'code', l: 'Estate code', req: true, half: true, hint: 'Capital letters and digits. Used on plot labels and in Tri-Pay.', vf: v => /^[A-Za-z0-9-]{2,20}$/.test(v) ? '' : 'Use 2 to 20 letters, digits or dashes' },
      { n: 'status', l: 'Status', t: 'select', blank: false, o: ['Selling', 'Closed'], half: true }, { n: 'location', l: 'Location', req: true },
      { n: 'tripay', l: 'Tri-Pay estate reference (optional)', hint: 'The reference Tri-Pay uses for this estate. Leave empty to match on the code.' },
      { n: 'sep', t: 'sep', l: 'Shown on the website (Triconna.com)' }, { n: 'desc', l: 'Description', t: 'textarea' }, { n: 'promo', l: 'Promotion', ph: 'e.g. First 10 plots at a special price', half: true }, { n: 'insp', l: 'Inspection days', ph: 'e.g. Saturdays, 10am', half: true },
      { n: 'titleSet', l: 'Title document', t: 'select', blank: 'Not set', o: ttypes, half: true, hint: 'Need another option? Use Document Types on the estate page.' }, { n: 'depositPct', l: 'Initial deposit (%)', t: 'select', blank: 'None', o: [10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90].map(n => [String(n), n + '%']), half: true, hint: 'Every buyer of this estate pays this share of the plots\' price first. The installment plan then spreads the rest. Tri-Pay\'s checkout shows it automatically.' }, { n: 'visible', l: 'Show this estate on the website', t: 'check' }],
    onSubmit: v => { apiAct(() => API.patch('/estates/' + e.id, { name: v.name.trim(), code: v.code.trim(), location: v.location.trim(), status: v.status === 'Closed' ? 'closed' : 'active', tripay_estate_ref: v.tripay.trim() || null, description: v.desc || null, promo: v.promo || null, inspection_schedule: v.insp || null, title_type: v.titleSet || null, initial_deposit_pct: v.depositPct === '' || v.depositPct == null ? null : Number(v.depositPct), website_visible: !!v.visible }), { reload: reloadInv, ok: 'Estate updated' }); } });
};
ACT['est.delete'] = el => {
  const e = DB.get('estates', el.dataset.id); if (!e) return;
  confirmDlg(`Delete <b>${esc(e.name)}</b> with its ${DB.q('plots').filter(p => p.estate === e.id).length} plots and blocks? This only works for an estate that was never used. If any plot has a sale, reservation, title, inspection or status history, the estate is kept and you can close it instead.`,
    () => { apiAct(() => API.del('/estates/' + e.id), { reload: reloadInv, ok: 'Estate deleted' }).then(r => { if (r) go('inventory/estates'); }); }, { title: 'Delete estate', yes: 'Delete estate', danger: true });
};

/* ---------- blocks ---------- */
ACT['est.blocks'] = async el => {
  const id = el.dataset.id; const e = DB.get('estates', id); if (!e) return;
  let list; try { list = await blockList(id); } catch (err) { return toast(err.message, 'bad'); }
  const edit = invEdit(), del = invDel();
  openModal({ title: 'Blocks in ' + esc(e.name), live: false,
    body: `<p class="small muted" style="margin-bottom:10px">Blocks group the plots of an estate. Removing a block keeps its plots in the estate, with no block.</p>` +
      (list.length ? list.map(b => lrow({ ic: 'grid', title: esc(b.name), sub: b.n + (b.n === 1 ? ' plot' : ' plots'), right: (edit ? `<button class="btn sm" data-act="blk.rename" data-estate="${id}" data-id="${b.id}" data-name="${esc(b.name)}">${icon('edit', 'sm')} Rename</button>` : '') + (del ? `<button class="btn sm" data-act="blk.del" data-estate="${id}" data-id="${b.id}" data-name="${esc(b.name)}">${icon('trash', 'sm')}</button>` : '') })).join('') : emptyState('No blocks yet.', 'grid')),
    foot: `${edit ? `<button class="btn primary" data-act="blk.new" data-estate="${id}">${icon('plus', 'sm')} Add Block</button>` : ''}<button class="btn" data-act="ov.close">Done</button>` });
};
const reopenBlocks = id => { closeOverlay(); setTimeout(() => ACT['est.blocks']({ dataset: { id } }), 60); };
ACT['blk.new'] = el => { const id = el.dataset.estate; askText('Add block', 'Block name', n => { apiAct(() => API.post('/estates/' + id + '/blocks', { name: n.trim() }), { reload: reloadInv, ok: 'Block added' }).then(r => { if (r) reopenBlocks(id); }); }, { t: 'text', submit: 'Add block' }); };
ACT['blk.rename'] = el => { const id = el.dataset.estate; askText('Rename block', 'Block name', n => { apiAct(() => API.patch('/estates/' + id + '/blocks/' + el.dataset.id, { name: n.trim() }), { reload: reloadInv, ok: 'Block renamed' }).then(r => { if (r) reopenBlocks(id); }); }, { t: 'text', submit: 'Save', vals: { v: el.dataset.name } }); };
ACT['blk.del'] = el => { const id = el.dataset.estate; confirmDlg(`Remove block <b>${esc(el.dataset.name)}</b>? Its plots stay in the estate, with no block.`, () => { apiAct(() => API.del('/estates/' + id + '/blocks/' + el.dataset.id), { reload: reloadInv, ok: 'Block removed' }).then(r => { if (r) reopenBlocks(id); }); }, { title: 'Remove block', yes: 'Remove block', danger: true }); };

/* ---------- plots ---------- */
const plotBlockOpts = estateId => blocksOf(estateId).map(b => [b.id, b.name]);
const plotCommon = (estateId, editing, ttypes) => [
  { n: 'block_id', l: 'Block', t: 'select', blank: 'No block', o: () => plotBlockOpts(estateId), half: true },
  { n: 'size_sqm', l: 'Size (sqm)', t: 'number', req: true, min: 1, half: true, ro: editing && editing.locked },
  { n: 'price', l: 'Price (₦)', t: 'money', req: true, min: 0, half: true, ro: editing && editing.locked, hint: editing && editing.locked ? 'This plot is sold, so its price and size are fixed.' : '' },
  { n: 'title_type', l: 'Title type', t: 'select', blank: 'Not set', o: ttypes || INV_TITLE_TYPES_DEFAULT, half: true },
  { n: 'property_type', l: 'Property type', t: 'select', blank: false, o: INV_PROPERTY_TYPES, half: true },
  { n: 'survey_number', l: 'Survey number', half: true }
].map(f => ({ ...f, o: typeof f.o === 'function' ? f.o() : f.o }));
function pickEstate(el, then) {
  const eid = el && el.dataset && el.dataset.estate;
  if (eid) return then(eid);
  const ests = DB.q('estates'); if (!ests.length) return toast('Add an estate first.', 'warn');
  if (ests.length === 1) return then(ests[0].id);
  openForm({ title: 'Which estate?', fields: [{ n: 'estate', l: 'Estate', t: 'select', req: true, o: ests.map(e => [e.id, e.name]) }], submit: 'Continue', onSubmit: v => { setTimeout(() => then(v.estate), 60); } });
}
ACT['plot.new'] = el => pickEstate(el, async eid => {
  const ttypes = await titleTypeList(); const e = DB.get('estates', eid); const prev = DB.q('plots').filter(p => p.estate === eid).sort(by(p => p.created || 0, -1))[0];
  openForm({ title: 'Add plot to ' + esc(e.name), vals: prev ? { size_sqm: prev.sqm, price: prev.price, title_type: prev.titleType || '', property_type: prev.type || 'land', block_id: prev.blockId || '' } : { property_type: 'land' }, submit: 'Add plot',
    fields: [{ n: 'plot_number', l: 'Plot number', req: true, half: true, hint: 'For example A12. Must be new in this estate.' }, ...plotCommon(eid, null, ttypes)],
    onSubmit: v => {
      if (DB.q('plots').some(p => p.estate === eid && String(p.number).toLowerCase() === v.plot_number.trim().toLowerCase())) { toast('Plot ' + v.plot_number + ' already exists in this estate.', 'bad'); return false; }
      apiAct(() => API.post('/estates/' + eid + '/plots', { plot_number: v.plot_number.trim(), block_id: v.block_id || undefined, size_sqm: +v.size_sqm, price_kobo: kobo(v.price), title_type: v.title_type || undefined, property_type: v.property_type || 'land', survey_number: v.survey_number || undefined }), { reload: reloadInv, ok: 'Plot added' });
    } });
});
ACT['plot.many'] = el => pickEstate(el, async eid => {
  const ttypes = await titleTypeList(); const e = DB.get('estates', eid);
  openForm({ title: 'Add many plots to ' + esc(e.name), submit: 'Add plots', vals: { prefix: '', from: 1, to: 10, property_type: 'land' },
    fields: [{ n: 'sep', t: 'sep', l: 'Numbering' }, { n: 'prefix', l: 'Prefix (optional)', half: true, hint: 'For example "B" gives B1, B2, B3...' }, { n: 'from', l: 'From number', t: 'number', req: true, min: 0, half: true }, { n: 'to', l: 'To number', t: 'number', req: true, min: 0, half: true, hint: 'Up to 500 plots at once.' }, { n: 'sep2', t: 'sep', l: 'Every plot gets' }, ...plotCommon(eid, null, ttypes).filter(f => f.n !== 'survey_number')],
    onSubmit: v => {
      const a = Math.floor(+v.from), b = Math.floor(+v.to); if (!(b >= a)) { toast('"To" must be the same as or higher than "From".', 'bad'); return false; } if (b - a + 1 > 500) { toast('Add at most 500 plots at once.', 'bad'); return false; }
      const have = new Set(DB.q('plots').filter(p => p.estate === eid).map(p => String(p.number).toLowerCase())); const plots = []; const dup = [];
      for (let i = a; i <= b; i++) { const no = (v.prefix || '').trim() + i; if (have.has(no.toLowerCase())) dup.push(no); else plots.push({ plot_number: no, block_id: v.block_id || undefined, size_sqm: +v.size_sqm, price_kobo: kobo(v.price), title_type: v.title_type || undefined, property_type: v.property_type || 'land' }); }
      if (dup.length) { toast('These plot numbers already exist: ' + dup.slice(0, 6).join(', ') + (dup.length > 6 ? ' and ' + (dup.length - 6) + ' more' : '') + '.', 'bad'); return false; }
      apiAct(() => API.post('/estates/' + eid + '/plots/bulk', { plots }), { reload: reloadInv, ok: plots.length + ' plots added' });
    } });
});
ACT['plot.edit'] = async el => {
  const p = DB.get('plots', el.dataset.id); if (!p) return; const ttypes = await titleTypeList(p.titleType); const locked = ['allocated', 'paid', 'documented'].includes(p.status);
  openForm({ title: 'Edit plot ' + esc(plotLabel(p)), submit: 'Save changes', vals: { plot_number: p.number, block_id: p.blockId || '', size_sqm: p.sqm, price: p.price, title_type: p.titleType || '', property_type: p.type || 'land', survey_number: p.survey || '' },
    fields: [{ n: 'plot_number', l: 'Plot number', req: true, half: true }, ...plotCommon(p.estate, { locked }, ttypes)],
    onSubmit: v => {
      if (DB.q('plots').some(x => x.id !== p.id && x.estate === p.estate && String(x.number).toLowerCase() === v.plot_number.trim().toLowerCase())) { toast('Plot ' + v.plot_number + ' already exists in this estate.', 'bad'); return false; }
      const body = { plot_number: v.plot_number.trim(), block_id: v.block_id || null, title_type: v.title_type || null, property_type: v.property_type || 'land', survey_number: v.survey_number || null };
      if (!locked) { body.size_sqm = +v.size_sqm; body.price_kobo = kobo(v.price); }
      apiAct(() => API.patch('/plots/' + p.id, body), { reload: reloadInv, ok: 'Plot updated' }).then(r => { if (r) loadPlotDetail(p.id).then(() => refreshOverlays()).catch(() => { }); });
    } });
};
ACT['plot.delete'] = el => {
  const p = DB.get('plots', el.dataset.id); if (!p) return;
  confirmDlg(`Delete plot <b>${esc(plotLabel(p))}</b>? This only works for a plot that was never reserved, sold, titled or inspected and has no status history. Otherwise it is kept for the record: withhold or revoke it instead.`,
    () => { apiAct(() => API.del('/plots/' + p.id), { reload: reloadInv, ok: 'Plot deleted' }).then(r => { if (r) { closeAllOverlays(); render(); } }); }, { title: 'Delete plot', yes: 'Delete plot', danger: true });
};

/* ---------- prices, number of plots and document types ---------- */
/* Prices are set per plot size. Plots still for sale follow the new price; plots in a sale keep theirs. */
ACT['est.setprices'] = el => {
  const e = DB.get('estates', el.dataset.id); if (!e) return;
  const sizes = e.sizes.slice();
  const fields = sizes.map((z, i) => ({ n: 'p' + i, l: z.sqm + ' sqm: price per plot (₦)', t: 'money', req: true, min: 0, half: true }))
    .concat([{ n: 'sep', t: 'sep', l: 'Add another plot size (optional)' }, { n: 'ns', l: 'Size (sqm)', t: 'number', min: 1, half: true }, { n: 'np', l: 'Price (₦)', t: 'money', min: 0, half: true },
      { n: 'note', t: 'html', html: '<p class="small muted">Plots that are still for sale follow the new price. Plots already sold, and every sale, keep the price they were sold at.</p>' }]);
  openForm({ title: 'Edit prices · ' + esc(e.name), submit: 'Save prices', fields, vals: Object.fromEntries(sizes.map((z, i) => ['p' + i, z.price])), onSubmit: v => {
    const prices = sizes.map((z, i) => ({ size_sqm: z.sqm, price_kobo: kobo(v['p' + i]) }));
    if (v.ns || v.np) {
      if (!(+v.ns > 0) || v.np === '' || v.np == null) { toast('Give both the size and the price for the new plot size.', 'bad'); return false; }
      if (prices.some(p => p.size_sqm === +v.ns)) { toast('That size is already on the list. Change its price above.', 'bad'); return false; }
      prices.push({ size_sqm: +v.ns, price_kobo: kobo(v.np) });
    }
    apiAct(() => API.put('/estates/' + e.id + '/prices', { prices }), { reload: ['plots', 'estates'], ok: r => r.plots_updated ? 'Prices saved. ' + r.plots_updated + ' unsold plot' + (r.plots_updated === 1 ? '' : 's') + ' now follow them.' : 'Prices saved' });
  } });
};
/* Brings an estate to the number of plots wanted: more are added (continuing the numbering), fewer are removed from the end, but only plots nobody has used. */
const plotSeq = no => { const m = String(no).match(/^(.*?)(\d+)$/); return m ? { prefix: m[1], n: +m[2] } : { prefix: String(no), n: 0 }; };
ACT['est.count'] = async el => {
  const e = DB.get('estates', el.dataset.id); if (!e) return; const ttypes = await titleTypeList();
  const ps = DB.q('plots').filter(p => p.estate === e.id); const last = ps.slice().sort(by(p => p.created || 0, -1))[0];
  openForm({ title: 'Number of plots · ' + esc(e.name), submit: 'Apply', vals: { total: ps.length, size_sqm: last ? last.sqm : '', price: last ? last.price : '', title_type: (last && last.titleType) || '', property_type: (last && last.type) || 'land', block_id: last ? last.blockId || '' : '' },
    fields: [{ n: 'note', t: 'html', html: `<p class="small muted">This estate has <b>${ps.length}</b> plots (${ps.filter(p => p.status === 'available').length} available). Raise the number to add plots, or lower it to remove the highest-numbered plots that nobody has used. Plots with a sale, reservation, title or inspection are never removed.</p>` },
      { n: 'total', l: 'Total plots wanted', t: 'number', req: true, min: 0, max: 2000, half: true },
      { n: 'sep', t: 'sep', l: 'If plots are being added, each new plot gets' }, { n: 'block_id', l: 'Block', t: 'select', blank: 'No block', o: plotBlockOpts(e.id), half: true },
      { n: 'size_sqm', l: 'Size (sqm)', t: 'number', min: 1, half: true }, { n: 'price', l: 'Price (₦)', t: 'money', min: 0, half: true }, { n: 'title_type', l: 'Title type', t: 'select', blank: 'Not set', o: ttypes, half: true }],
    onSubmit: v => {
      const want = Math.floor(+v.total); if (!(want >= 0)) { toast('Enter the number of plots wanted.', 'bad'); return false; }
      if (want === ps.length) { toast('The estate already has ' + want + ' plots.', 'warn'); return false; }
      if (want > ps.length) {
        const add = want - ps.length; if (add > 500) { toast('Add at most 500 plots at once.', 'bad'); return false; }
        if (!(+v.size_sqm > 0) || v.price === '' || v.price == null) { toast('Give the size and price for the new plots.', 'bad'); return false; }
        const seq = last ? plotSeq(last.number) : { prefix: '', n: 0 }; const have = new Set(ps.map(p => String(p.number).toLowerCase())); const plots = []; let n = Math.max(0, ...ps.map(p => plotSeq(p.number)).filter(x => x.prefix === seq.prefix).map(x => x.n));
        while (plots.length < add) { n++; const no = seq.prefix + n; if (!have.has(no.toLowerCase())) plots.push({ plot_number: no, block_id: v.block_id || undefined, size_sqm: +v.size_sqm, price_kobo: kobo(v.price), title_type: v.title_type || undefined, property_type: v.property_type || 'land' }); }
        apiAct(() => API.post('/estates/' + e.id + '/plots/bulk', { plots }), { reload: reloadInv, ok: add + ' plot' + (add === 1 ? '' : 's') + ' added (' + plots[0].plot_number + ' to ' + plots[plots.length - 1].plot_number + ')' }); return;
      }
      const drop = ps.length - want; const cand = ps.filter(p => p.status === 'available').sort(by(p => p.created || 0, -1)).slice(0, drop);
      if (!cand.length) { toast('None of the plots can be removed: they are sold or reserved.', 'bad'); return false; }
      apiAct(() => API.post('/estates/' + e.id + '/plots/remove', { plot_ids: cand.map(p => p.id) }), { reload: reloadInv, ok: r => r.deleted + ' plot' + (r.deleted === 1 ? '' : 's') + ' removed' + (r.deleted < drop ? '. ' + (drop - r.deleted) + ' could not be removed because they were used or are sold.' : '') });
    } });
};
/* The Title document list is the company's own: add the types it works with, remove the ones it does not. */
ACT['ttype.manage'] = async () => {
  let list; try { list = (await API.get('/title-types')).data; } catch (err) { return toast(err.message, 'bad'); }
  openModal({ title: 'Document types', live: false,
    body: `<p class="small muted" style="margin-bottom:10px">These are the options in the Title document list when you add or edit an estate or plot. Removing one here does not change estates or plots already set to it.</p>` +
      list.map((t, i) => lrow({ ic: 'file', title: esc(t), right: list.length > 1 ? `<button class="btn sm" data-act="ttype.del" data-i="${i}">${icon('trash', 'sm')}</button>` : '' })).join(''),
    foot: `<button class="btn primary" data-act="ttype.add">${icon('plus', 'sm')} Add Document Type</button><button class="btn" data-act="ov.close">Done</button>` });
};
const saveTypes = (types, ok) => apiAct(() => API.put('/title-types', { types }), { ok }).then(r => { if (r) { closeOverlay(); setTimeout(ACT['ttype.manage'], 60); } });
ACT['ttype.add'] = async () => { const cur = (await API.get('/title-types')).data; askText('Add document type', 'Name', n => { if (cur.some(t => t.toLowerCase() === n.trim().toLowerCase())) { toast('That type is already on the list.', 'warn'); return; } saveTypes(cur.concat(n.trim()), 'Document type added'); }, { t: 'text', submit: 'Add' }); };
ACT['ttype.del'] = async el => { const cur = (await API.get('/title-types')).data; const t = cur[+el.dataset.i]; if (t === undefined) return; confirmDlg('Remove <b>' + esc(t) + '</b> from the list? Estates and plots already set to it keep it.', () => saveTypes(cur.filter((_, i) => i !== +el.dataset.i), 'Document type removed'), { title: 'Remove document type', yes: 'Remove', danger: true }); };

/* ---- Several plots at once: pick them on the estate's plot map, then delete or edit them together ---- */
const pickedPlots = () => [...(UI.plotSel || [])].map(id => DB.get('plots', id)).filter(Boolean);
ACT['plot.bulkdel'] = el => {
  const eid = el.dataset.estate; const ps = pickedPlots(); if (!ps.length) return toast('Select the plots first.', 'warn');
  const used = ps.filter(p => p.status !== 'available'); const free = ps.length - used.length;
  confirmDlg(`Delete <b>${ps.length}</b> plot${ps.length === 1 ? '' : 's'}? ${used.length ? `<b>${used.length}</b> of them ${used.length === 1 ? 'is' : 'are'} reserved, sold or withheld and will be kept: only a plot that was never reserved, sold, titled or inspected can be deleted. ` : ''}This cannot be undone.`,
    () => {
      apiAct(() => API.post('/estates/' + eid + '/plots/remove', { plot_ids: ps.map(p => p.id) }), {
        reload: reloadInv, ok: r => r.deleted + ' plot' + (r.deleted === 1 ? '' : 's') + ' deleted' + (r.kept && r.kept.length ? '. ' + r.kept.length + ' kept (' + r.kept.slice(0, 5).map(k => k.plot_number).join(', ') + (r.kept.length > 5 ? '…' : '') + ') because they have sales, reservations, titles, inspections or history.' : '') })
        .then(r => { if (r) { UI.plotSel = new Set(); render(); } });
    }, { title: 'Delete plots', yes: 'Delete ' + ps.length + ' plot' + (ps.length === 1 ? '' : 's'), danger: true });
};
ACT['plot.bulkedit'] = async el => {
  const eid = el.dataset.estate; const ps = pickedPlots(); if (!ps.length) return toast('Select the plots first.', 'warn'); const ttypes = await titleTypeList();
  const sold = ps.filter(p => ['allocated', 'paid', 'documented'].includes(p.status)).length;
  openForm({ title: 'Edit ' + ps.length + ' plot' + (ps.length === 1 ? '' : 's'), submit: 'Apply to selected',
    fields: [{ n: 'note', t: 'html', html: `<p class="small muted">Fill in only what should change. Blank fields are left as they are.${sold ? ` ${sold} of the selected plots ${sold === 1 ? 'is' : 'are'} sold, so ${sold === 1 ? 'its' : 'their'} price and size stay fixed.` : ''}</p>` },
      { n: 'block_id', l: 'Block', t: 'select', blank: 'Leave as is', o: plotBlockOpts(eid), half: true }, { n: 'title_type', l: 'Title type', t: 'select', blank: 'Leave as is', o: ttypes, half: true },
      { n: 'size_sqm', l: 'Size (sqm)', t: 'number', min: 1, half: true }, { n: 'price', l: 'Price (₦)', t: 'money', min: 0, half: true }],
    onSubmit: v => {
      const body = {}; if (v.block_id) body.block_id = v.block_id; if (v.title_type) body.title_type = v.title_type;
      const price = v.price !== '' && v.price != null, size = +v.size_sqm > 0;
      if (!Object.keys(body).length && !price && !size) { toast('Fill in at least one thing to change.', 'warn'); return false; }
      apiAct(async () => {
        let done = 0; const failed = [];
        for (const p of ps) {
          const b = { ...body }; if (!['allocated', 'paid', 'documented'].includes(p.status)) { if (price) b.price_kobo = kobo(v.price); if (size) b.size_sqm = +v.size_sqm; }
          if (!Object.keys(b).length) { failed.push(plotLabel(p)); continue; }
          try { await API.patch('/plots/' + p.id, b); done++; } catch (e) { failed.push(plotLabel(p)); }
        }
        return { done, failed };
      }, { reload: reloadInv, ok: r => r.done + ' plot' + (r.done === 1 ? '' : 's') + ' updated' + (r.failed.length ? '. ' + r.failed.length + ' could not be changed (' + r.failed.slice(0, 3).join(', ') + (r.failed.length > 3 ? '…' : '') + ').' : '') })
        .then(r => { if (r) { UI.plotSel = new Set(); render(); } });
    } });
};
