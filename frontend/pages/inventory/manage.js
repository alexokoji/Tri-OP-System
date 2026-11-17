'use strict';
/* ----- Property inventory: managing estates, blocks and plots -----
   Estates can be added, edited, closed and removed; blocks added, renamed and removed; plots added one at a time or many at once, edited and removed.
   Removing is only possible for things that were never used (no sales, reservations, titles, inspections or status history): the server refuses the rest
   and says why, and the answer is shown on screen. Anything that has been used is kept for the record: close the estate, or withhold or revoke the plot. */
const INV_TITLE_TYPES = ['C of O', "Governor's Consent", 'Deed of Assignment', 'Survey only', 'Other'];
const INV_PROPERTY_TYPES = [['land', 'Land'], ['house', 'House'], ['flat', 'Flat'], ['commercial', 'Commercial']];
const invDel = () => perm('inventory', 'delete');
const invEdit = () => can('inv.write');
/* The blocks of an estate, with their ids (the plot list carries only their names). */
const blocksOf = id => { const m = new Map(); DB.q('plots').filter(p => p.estate === id && p.blockId).forEach(p => { const x = m.get(p.blockId) || { id: p.blockId, name: p.block, n: 0 }; x.n++; m.set(p.blockId, x); }); return [...m.values()].sort(by(b => b.name)); };
async function blockList(estateId) { const d = await API.get('/estates/' + estateId); return (d.blocks || []).map(b => ({ id: b.id, name: b.name, n: DB.q('plots').filter(p => p.blockId === b.id).length })).sort(by(b => b.name)); }
const reloadInv = ['estates', 'plots'];

/* ---------- estate ---------- */
ACT['est.edit'] = el => {
  const e = DB.get('estates', el.dataset.id); if (!e) return;
  openForm({ title: 'Edit estate', wide: true, vals: { name: e.name, code: e.code, location: e.location, status: e.status === 'Closed' ? 'Closed' : 'Selling', tripay: e.tripayRef || '', desc: e.desc, promo: e.promo, insp: e.inspSchedule, titleSet: e.titleSet, deposit: e.deposit, visible: e.visible }, submit: 'Save changes',
    fields: [{ n: 'name', l: 'Estate name', req: true }, { n: 'code', l: 'Estate code', req: true, half: true, hint: 'Capital letters and digits. Used on plot labels and in Tri-Pay.', vf: v => /^[A-Za-z0-9-]{2,20}$/.test(v) ? '' : 'Use 2 to 20 letters, digits or dashes' },
      { n: 'status', l: 'Status', t: 'select', blank: false, o: ['Selling', 'Closed'], half: true }, { n: 'location', l: 'Location', req: true },
      { n: 'tripay', l: 'Tri-Pay estate reference (optional)', hint: 'The reference Tri-Pay uses for this estate. Leave empty to match on the code.' },
      { n: 'sep', t: 'sep', l: 'Shown on the website (Triconna.com)' }, { n: 'desc', l: 'Description', t: 'textarea' }, { n: 'promo', l: 'Promotion', ph: 'e.g. First 10 plots at a special price', half: true }, { n: 'insp', l: 'Inspection days', ph: 'e.g. Saturdays, 10am', half: true },
      { n: 'titleSet', l: 'Title document', t: 'select', blank: 'Not set', o: ['C of O', "Governor's Consent", 'Deed of Assignment', 'Survey plan only'], half: true }, { n: 'deposit', l: 'Initial deposit (₦)', t: 'money', min: 0, half: true }, { n: 'visible', l: 'Show this estate on the website', t: 'check' }],
    onSubmit: v => { apiAct(() => API.patch('/estates/' + e.id, { name: v.name.trim(), code: v.code.trim(), location: v.location.trim(), status: v.status === 'Closed' ? 'closed' : 'active', tripay_estate_ref: v.tripay.trim() || null, description: v.desc || null, promo: v.promo || null, inspection_schedule: v.insp || null, title_type: v.titleSet || null, initial_deposit_kobo: v.deposit === '' || v.deposit == null ? null : kobo(v.deposit), website_visible: !!v.visible }), { reload: reloadInv, ok: 'Estate updated' }); } });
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
const plotCommon = (estateId, editing) => [
  { n: 'block_id', l: 'Block', t: 'select', blank: 'No block', o: () => plotBlockOpts(estateId), half: true },
  { n: 'size_sqm', l: 'Size (sqm)', t: 'number', req: true, min: 1, half: true, ro: editing && editing.locked },
  { n: 'price', l: 'Price (₦)', t: 'money', req: true, min: 0, half: true, ro: editing && editing.locked, hint: editing && editing.locked ? 'This plot is sold, so its price and size are fixed.' : '' },
  { n: 'title_type', l: 'Title type', t: 'select', blank: 'Not set', o: INV_TITLE_TYPES, half: true },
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
ACT['plot.new'] = el => pickEstate(el, eid => {
  const e = DB.get('estates', eid); const prev = DB.q('plots').filter(p => p.estate === eid).sort(by(p => p.created || 0, -1))[0];
  openForm({ title: 'Add plot to ' + esc(e.name), vals: prev ? { size_sqm: prev.sqm, price: prev.price, title_type: prev.titleType || '', property_type: prev.type || 'land', block_id: prev.blockId || '' } : { property_type: 'land' }, submit: 'Add plot',
    fields: [{ n: 'plot_number', l: 'Plot number', req: true, half: true, hint: 'For example A12. Must be new in this estate.' }, ...plotCommon(eid)],
    onSubmit: v => {
      if (DB.q('plots').some(p => p.estate === eid && String(p.number).toLowerCase() === v.plot_number.trim().toLowerCase())) { toast('Plot ' + v.plot_number + ' already exists in this estate.', 'bad'); return false; }
      apiAct(() => API.post('/estates/' + eid + '/plots', { plot_number: v.plot_number.trim(), block_id: v.block_id || undefined, size_sqm: +v.size_sqm, price_kobo: kobo(v.price), title_type: v.title_type || undefined, property_type: v.property_type || 'land', survey_number: v.survey_number || undefined }), { reload: reloadInv, ok: 'Plot added' });
    } });
});
ACT['plot.many'] = el => pickEstate(el, eid => {
  const e = DB.get('estates', eid);
  openForm({ title: 'Add many plots to ' + esc(e.name), submit: 'Add plots', vals: { prefix: '', from: 1, to: 10, property_type: 'land' },
    fields: [{ n: 'sep', t: 'sep', l: 'Numbering' }, { n: 'prefix', l: 'Prefix (optional)', half: true, hint: 'For example "B" gives B1, B2, B3...' }, { n: 'from', l: 'From number', t: 'number', req: true, min: 0, half: true }, { n: 'to', l: 'To number', t: 'number', req: true, min: 0, half: true, hint: 'Up to 500 plots at once.' }, { n: 'sep2', t: 'sep', l: 'Every plot gets' }, ...plotCommon(eid).filter(f => f.n !== 'survey_number')],
    onSubmit: v => {
      const a = Math.floor(+v.from), b = Math.floor(+v.to); if (!(b >= a)) { toast('"To" must be the same as or higher than "From".', 'bad'); return false; } if (b - a + 1 > 500) { toast('Add at most 500 plots at once.', 'bad'); return false; }
      const have = new Set(DB.q('plots').filter(p => p.estate === eid).map(p => String(p.number).toLowerCase())); const plots = []; const dup = [];
      for (let i = a; i <= b; i++) { const no = (v.prefix || '').trim() + i; if (have.has(no.toLowerCase())) dup.push(no); else plots.push({ plot_number: no, block_id: v.block_id || undefined, size_sqm: +v.size_sqm, price_kobo: kobo(v.price), title_type: v.title_type || undefined, property_type: v.property_type || 'land' }); }
      if (dup.length) { toast('These plot numbers already exist: ' + dup.slice(0, 6).join(', ') + (dup.length > 6 ? ' and ' + (dup.length - 6) + ' more' : '') + '.', 'bad'); return false; }
      apiAct(() => API.post('/estates/' + eid + '/plots/bulk', { plots }), { reload: reloadInv, ok: plots.length + ' plots added' });
    } });
});
ACT['plot.edit'] = el => {
  const p = DB.get('plots', el.dataset.id); if (!p) return; const locked = ['allocated', 'paid', 'documented'].includes(p.status);
  openForm({ title: 'Edit plot ' + esc(plotLabel(p)), submit: 'Save changes', vals: { plot_number: p.number, block_id: p.blockId || '', size_sqm: p.sqm, price: p.price, title_type: p.titleType || '', property_type: p.type || 'land', survey_number: p.survey || '' },
    fields: [{ n: 'plot_number', l: 'Plot number', req: true, half: true }, ...plotCommon(p.estate, { locked })],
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
