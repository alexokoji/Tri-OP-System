'use strict';
function estateStats(e) {
  const ps = DB.q('plots').filter(p => p.estate === e.id); const c = {}; PLOT_STATUSES.forEach(s => c[s] = ps.filter(p => p.status === s).length);
  return { ps, c, total: ps.length, sold: c.allocated + c.paid + c.documented, avail: c.available, value: sum(ps.filter(p => p.status === 'available'), p => p.price) };
}
function invEstates() {
  const ests = DB.q('estates'); const pc = Stat.plots(); const soldN = pc.allocated + pc.paid + pc.documented;
  const unsold = sum(DB.q('plots').filter(p => p.status === 'available'), p => p.price);
  const tiles = sgTiles([
    { ic: 'estate', title: 'Estates', value: ests.length, delta: monthDelta(ests, e => e.created), sub: DB.q('plots').length + ' plots in total' },
    { cls: 'lime', ic: 'check', title: 'Available plots', value: pc.available, sub: moneyShort(unsold) + ' of unsold value' },
    { ic: 'clock', title: 'Reserved', value: pc.reserved, sub: 'Released after ' + DB.setting('reservationDays') + ' days without a deposit' },
    { cls: 'dark', ic: 'shield', title: 'Sold', value: soldN, delta: deltaLine(Stat.sales(monthKey(today())).length, Stat.sales(monthKey(addMonths(today(), -1))).length), sub: pc.documented + ' with documents issued' }
  ]);
  const cards = ests.map(e => {
    const s = estateStats(e); const other = s.total - s.avail - s.c.reserved - s.sold;
    const parts = [{ v: s.sold, cls: 'dark', l: 'Sold' }, { v: s.c.reserved, cls: 'lime', l: 'Reserved' }, { v: s.avail, cls: 'tea', l: 'Available' }, { v: other, cls: 'none', l: 'Withheld or revoked' }];
    return `<a class="card sg-estate" href="#/inventory/estate/${e.id}"><div class="ch"><span class="ci">${icon('estate')}</span><h3>${esc(e.name)}</h3><span class="sp"></span><span class="pill ${s.total && s.sold === s.total ? 'dark' : 'ok'}">${pct(s.sold, s.total)}% sold</span></div>
      <div class="sg-es-num"><b>${s.avail}</b><span>of ${s.total} plots available</span></div>${sgStack(parts, s.total)}${sgLegend(parts.filter(p => p.v > 0))}
      <div class="sg-es-foot"><span>${icon('pin', 'sm')} ${esc(e.location)}<small>${esc(e.titleType)} · ${moneyShort(s.value)} unsold</small></span><i class="go">${icon('arrowur', 'sm')}</i></div></a>`;
  }).join('');
  return tiles + (ests.length ? `<div class="grid g3 sg-estates">${cards}</div>` : card('No estates yet', emptyState('Add the first estate to start selling plots.', 'estate'), { ic: 'estate' }));
}
function invEstate(id) {
  const e = DB.get('estates', id); if (!e) return card('Estate not found', '<a class="btn" href="#/inventory/estates">Back</a>');
  const s = estateStats(e); const fs = UI.plotFilter || ''; const fb = UI.blockFilter || '';
  const fz = UI.sizeFilter || ''; const nz = c => s.ps.filter(p => p.sizeClass === c).length;
  const ps = s.ps.filter(p => (!fs || p.status === fs) && (!fb || p.block === fb) && (!fz || p.sizeClass === fz)).sort(by(p => +p.no));
  const w = can('inv.write'); const canDel = perm('inventory', 'delete'); const selecting = !!UI.plotSel && UI.plotSelEstate === e.id; const sel = selecting ? UI.plotSel : null;
  const selBar = selecting ? `<div class="selbar"><b>${sel.size} selected</b><span class="small muted">Tap plots to select them</span><span class="sp"></span><button class="btn sm" data-act="plot.selall" data-estate="${e.id}">Select All Shown</button><button class="btn sm" data-act="plot.selavail" data-estate="${e.id}">Select Available</button><button class="btn sm" data-act="plot.selnone">Clear</button>${w ? `<button class="btn sm" data-act="plot.bulkedit" data-estate="${e.id}" ${sel.size ? '' : 'disabled'}>${icon('edit', 'sm')} Edit Selected</button>` : ''}${canDel ? `<button class="btn sm danger" data-act="plot.bulkdel" data-estate="${e.id}" ${sel.size ? '' : 'disabled'}>${icon('trash', 'sm')} Delete Selected</button>` : ''}<button class="btn sm primary" data-act="plot.seldone">Done</button></div>` : '';
  return pageHead({ title: `${esc(e.name)}`, sub: `${esc(e.location)} · ${esc(e.titleType)}`, acts: `<a class="btn" href="#/inventory/estates">${icon('chevl', 'sm')} All estates</a>${w ? `<button class="btn primary" data-act="plot.new" data-estate="${e.id}">${icon('plus', 'sm')} Add Plot</button><button class="btn" data-act="plot.many" data-estate="${e.id}">${icon('layers', 'sm')} Add Many Plots</button><button class="btn" data-act="est.count" data-id="${e.id}">${icon('layers', 'sm')} Number of Plots</button><button class="btn" data-act="est.blocks" data-id="${e.id}">${icon('grid', 'sm')} Blocks</button><button class="btn" data-act="ttype.manage">${icon('file', 'sm')} Document Types</button><button class="btn" data-act="est.edit" data-id="${e.id}">${icon('edit', 'sm')} Edit Estate</button>` : ''}${perm('inventory', 'delete') ? `<button class="btn" data-act="est.delete" data-id="${e.id}">${icon('trash', 'sm')} Delete Estate</button>` : ''}` }) +
    `<div class="grid g4" style="margin-bottom:16px">${tile({ ic: 'estate', title: 'Plots', value: s.total, caps: { v: s.sold, max: s.total || 1 }, sub: s.sold + ' sold' })}${tile({ cls: 'tea', ic: 'check', title: 'Available', value: s.avail, sub: moneyShort(s.value) + ' unsold value' })}${tile({ ic: 'clock', title: 'Reserved', value: s.c.reserved, sub: 'Auto-release in ' + DB.setting('reservationDays') + ' days without deposit' })}${tile({ cls: 'dark', ic: 'shield', title: 'Fully paid or documented', value: s.c.paid + s.c.documented, sub: s.c.documented + ' documented' })}</div>
    <div class="grid g21" style="align-items:start">${card('Plot map', `<div class="row wrap" style="margin-bottom:12px"><div class="leg">${PLOT_STATUSES.map(st => `<a href="#" class="sg-chip ${fs === st ? 'on' : ''}" data-act="plot.filter" data-s="${fs === st ? '' : st}"><i class="plot ${st}" style="padding:0"></i>${PLOT_LABEL[st]} <b>${s.c[st]}</b></a>`).join('')}</div><div class="leg">${['mini', 'premium'].map(c => `<a href="#" class="sg-chip ${fz === c ? 'on' : ''}" data-act="plot.size" data-s="${fz === c ? '' : c}">${SIZE_LABEL[c]} Plots <b>${nz(c)}</b></a>`).join('')}</div><span class="sp"></span>${(w || canDel) && !selecting ? `<button class="btn sm" data-act="plot.selstart" data-estate="${e.id}">${icon('check', 'sm')} Select Plots</button>` : ''}${e.blocks.length > 1 ? `<label class="chip"><select data-on="plot.block" aria-label="Block">${opts(e.blocks, fb, 'All blocks')}</select></label>` : ''}</div>${selBar}<div class="plotgrid">${ps.map(p => `<button class="plot ${p.status}${selecting && sel.has(p.id) ? ' picked' : ''}" data-act="${selecting ? 'plot.pick' : 'plot.open'}" data-id="${p.id}"${selecting ? ` aria-pressed="${sel.has(p.id)}"` : ''} title="${esc(plotLabel(p))} · ${PLOT_LABEL[p.status]} · ${money(p.price)}"><b>${p.block}${p.no}</b><small>${p.sqm} sqm${p.sizeClass !== 'standard' ? ' · ' + SIZE_LABEL[p.sizeClass] : ''}</small></button>`).join('') || emptyState('No plots match.')}</div>`, { ic: 'grid' })}
    <div class="stack">${card('Prices', (e.sizes.length ? e.sizes.map(z => lrow({ ic: 'tag', title: z.sqm + ' sqm', sub: 'Price per plot', right: money(z.price) })).join('') : emptyState('No prices yet.', 'tag')) + `<p class="small muted" style="margin-top:10px">Old sales keep the price they were sold at.${e.pricesSynced ? ' Last synced ' + ago(e.pricesSynced) + '.' : ''}</p>`, { ic: 'tag', acts: w ? `<button class="btn sm" data-act="est.setprices" data-id="${e.id}">${icon('edit', 'sm')} Edit Prices</button><button class="btn sm" data-act="est.prices" data-id="${e.id}">${icon('refresh', 'sm')} Sync from Tri-Pay</button>` : '' })}
    ${card('Payment plans', (e.plans.length ? e.plans.map(p => lrow({ ic: 'receipt', title: esc(p.name), sub: p.months ? p.months + ' months · ' + p.depositPct + '% deposit · +' + p.uplift + '%' : 'Pay in full' })).join('') : emptyState('No plans have been synced from Tri-Pay yet.', 'receipt')) + `<p class="small muted" style="margin-top:10px">Set up in Tri-Pay and synced to Tri-OP. Each estate has its own plans.${e.plansSynced ? ' Last synced ' + ago(e.plansSynced) + '.' : ''}</p>`, { ic: 'receipt', acts: w ? `<button class="btn sm" data-act="est.plans" data-id="${e.id}">${icon('refresh', 'sm')} Sync from Tri-Pay</button>` : '' })}
    ${card('Website', siteHtml(e, w), { ic: 'image', acts: w ? `<button class="btn sm" data-act="est.edit" data-id="${e.id}">${icon('edit', 'sm')} Edit</button><button class="btn sm" data-act="est.gal.add" data-id="${e.id}">${icon('upload', 'sm')} Add Picture</button>` : '' })}
    ${card('Survey plan and layout', layoutHtml(e, s.ps, w), { ic: 'image', acts: w ? `<button class="btn sm" data-act="est.layout" data-id="${e.id}">${e.layoutFile ? 'Replace' : 'Upload'}</button>${e.layoutFile ? `<button class="btn sm" data-act="est.layout.del" data-id="${e.id}">Remove</button>` : ''}` : '' })}</div></div>`;
}
/* What Triconna.com shows about this estate, entered here once and fed to the site through the API. */
function siteHtml(e, w) {
  const dash = '<span class="muted">Not set</span>';
  const pics = (e.gallery || []).length ? `<div class="tagrow" style="gap:10px;margin-top:12px">${e.gallery.map(g => `<div class="gal"><img data-auth-src="/files/${esc(g.file_id)}/download" alt="${esc(g.caption || g.name || '')}">${w ? `<button class="iconbtn" data-act="est.gal.rm" data-id="${e.id}" data-f="${esc(g.file_id)}" aria-label="Remove picture" title="Remove">${icon('x', 'sm')}</button>` : ''}</div>`).join('')}</div>` : '<p class="small muted" style="margin-top:10px">No pictures yet. Add a flyer or site photos.</p>';
  return `<div style="margin-bottom:8px">${e.visible ? spill('Shown on the website', 'ok') : spill('Hidden from the website', 'mute')}</div>` + kv([['Description', e.desc ? esc(e.desc) : dash], ['Promotion', e.promo ? esc(e.promo) : dash], ['Inspection days', e.inspSchedule ? esc(e.inspSchedule) : dash], ['Title document', e.titleSet ? esc(e.titleSet) : dash], ['Initial deposit', e.depositPct ? e.depositPct + '% of the plots\' price, paid first' : dash]]) + pics;
}
ACT['est.gal.add'] = async el => { const f = await uploadPicked(await pickFile('image/png,image/jpeg,image/gif,image/webp')); if (!f) return; apiAct(() => API.put('/estates/' + el.dataset.id + '/gallery', { file: f.ref, caption: f.name.replace(/\.[a-z0-9]+$/i, '') }), { reload: reloadInv, ok: 'Picture added' }); };
ACT['est.gal.rm'] = el => confirmDlg('Remove this picture from the estate gallery?', () => apiAct(() => API.del('/estates/' + el.dataset.id + '/gallery/' + el.dataset.f), { reload: reloadInv, ok: 'Picture removed' }), { title: 'Remove picture', yes: 'Remove', danger: true });
function layoutHtml(e, ps, w) {
  if (!e.layoutFile) return '<p class="muted">No survey plan uploaded. Upload an image to place plots on it.</p>';
  if (!e.layout) return '<p class="muted">Loading the survey plan…</p>';
  const placing = UI.placing && ps.find(p => p.id === UI.placing);
  return `${w ? `<div class="row wrap" style="margin-bottom:10px"><label class="chip"><select data-on="map.pick" aria-label="Plot to place">${opts(ps.slice().sort(by(p => +p.no)).map(p => [p.id, p.block + p.no + (p.pos ? ' · placed' : '')]), UI.placing || '', 'Choose a plot to place')}</select></label>${placing ? `<span class="small">Click the plan to place <b>${esc(placing.block + placing.no)}</b></span>${placing.pos ? `<button class="btn sm" data-act="map.clear" data-id="${placing.id}">Remove marker</button>` : ''}` : ''}</div>` : ''}<div style="position:relative;line-height:0"><img src="${e.layout}" alt="Survey plan" ${placing ? 'data-act="map.place" style="cursor:crosshair;' : 'style="'}width:100%;border-radius:14px;border:1px solid var(--line)">${ps.filter(p => p.pos).map(p => `<button class="mk ${p.status}" style="left:${p.pos.x}%;top:${p.pos.y}%" data-act="plot.open" data-id="${p.id}" title="${esc(plotLabel(p))} · ${PLOT_LABEL[p.status]}">${esc(p.block + p.no)}</button>`).join('')}</div><div class="leg" style="margin-top:8px">${['available', 'reserved', 'allocated', 'paid', 'documented'].map(st => `<span><i class="plot ${st}" style="padding:0"></i>${PLOT_LABEL[st]}</span>`).join('')}</div>`;
}
ACT['map.pick'] = el => { UI.placing = el.value; render(); };
ACT['map.place'] = (el, ev) => {
  const id = UI.placing; if (!id) return; const r = el.getBoundingClientRect();
  const x = Math.min(100, Math.max(0, Math.round((ev.clientX - r.left) / r.width * 1000) / 10)), y = Math.min(100, Math.max(0, Math.round((ev.clientY - r.top) / r.height * 1000) / 10));
  apiAct(() => API.put('/plots/' + id + '/position', { x, y }), { reload: ['plots'], ok: 'Plot placed on the survey plan' });
};
ACT['map.clear'] = el => apiAct(() => API.put('/plots/' + el.dataset.id + '/position', { x: null, y: null }), { reload: ['plots'], ok: 'Marker removed' });
ACT['plot.selstart'] = el => { UI.plotSel = new Set(); UI.plotSelEstate = el.dataset.estate; render(); };
ACT['plot.seldone'] = () => { UI.plotSel = null; UI.plotSelEstate = null; render(); };
ACT['plot.selnone'] = () => { UI.plotSel = new Set(); render(); };
ACT['plot.pick'] = el => { const s = UI.plotSel; if (!s) return; const id = el.dataset.id; if (s.has(id)) s.delete(id); else s.add(id); render(); };
/* What the plot map is showing now (the filters count), so "select all" means what you can see. */
const shownPlots = eid => { const e = DB.get('estates', eid); const fs = UI.plotFilter || '', fb = UI.blockFilter || '', fz = UI.sizeFilter || ''; return DB.q('plots').filter(p => p.estate === eid && (!fs || p.status === fs) && (!fb || p.block === fb) && (!fz || p.sizeClass === fz)); };
ACT['plot.selall'] = el => { shownPlots(el.dataset.estate).forEach(p => UI.plotSel.add(p.id)); render(); };
ACT['plot.selavail'] = el => { shownPlots(el.dataset.estate).filter(p => p.status === 'available').forEach(p => UI.plotSel.add(p.id)); render(); };
ACT['plot.size'] = el => { UI.sizeFilter = el.dataset.s; render(); };
ACT['plot.filter'] = el => { UI.plotFilter = el.dataset.s; render(); };
ACT['plot.block'] = el => { UI.blockFilter = el.value; render(); };
ACT['est.new'] = async () => { const ttypes = await titleTypeList(); openForm({ title: 'Add estate', draft: 'est-new', fields: [{ n: 'name', l: 'Estate name', req: true }, { n: 'location', l: 'Location', req: true }, { n: 'titleType', l: 'Title type', t: 'select', req: true, o: ttypes }, { n: 'n', l: 'Number of plots', t: 'number', req: true, min: 1, max: 200, v: 20 }, { n: 's1', l: 'Plot size 1 (sqm)', t: 'number', half: true, req: true, v: 450 }, { n: 'p1', l: 'Price 1 (₦)', t: 'money', half: true, req: true }, { n: 's2', l: 'Plot size 2 (sqm)', t: 'number', half: true, v: 600 }, { n: 'p2', l: 'Price 2 (₦)', t: 'money', half: true }], onSubmit: v => {
  const sizes = [{ sqm: v.s1, price: v.p1 }].concat(v.s2 && v.p2 ? [{ sqm: v.s2, price: v.p2 }] : []);
  const taken = new Set(DB.q('estates').map(e => e.code)); const base = (v.name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).map(w => w[0]).join('') + 'XX').slice(0, 6).toUpperCase(); let code = base, k = 2; while (taken.has(code)) code = base + k++;
  apiAct(async () => {
    const e = await API.post('/estates', { code, name: v.name, location: v.location });
    const blocks = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y'].slice(0, Math.ceil(v.n / 8)); const ids = {};
    for (const b of blocks) ids[b] = (await API.post('/estates/' + e.id + '/blocks', { name: b })).id;
    const plots = []; for (let i = 1; i <= v.n; i++) { const z = sizes[(i - 1) % sizes.length]; const b = blocks[Math.floor((i - 1) / 8)]; plots.push({ plot_number: b + i, block_id: ids[b], size_sqm: z.sqm, price_kobo: kobo(z.price), title_type: v.titleType }); }
    await API.post('/estates/' + e.id + '/plots/bulk', { plots });
    return e;
  }, { reload: ['estates', 'plots'], ok: 'Estate created with ' + v.n + ' plots' }).then(e => { if (e) go('inventory/estate/' + e.id); });
} }); };
ACT['est.edit'] = el => { const e = DB.get('estates', el.dataset.id); openForm({ title: 'Edit estate', vals: e, fields: [{ n: 'name', l: 'Estate name', req: true }, { n: 'location', l: 'Location', req: true }, { n: 'titleType', l: 'Title type', t: 'select', o: ['C of O', "Governor's Consent", 'Deed of Assignment'] }, { n: 'status', l: 'Status', t: 'select', o: ['Selling', 'Closed'] }], onSubmit: v => { apiAct(() => API.patch('/estates/' + e.id, { name: v.name, location: v.location, status: v.status === 'Closed' ? 'closed' : 'active' }), { reload: ['estates'], ok: 'Estate updated' }); } }); };
/* Prices and plans belong to Tri-Pay. On a live system this asks Tri-Pay to send them; in the preview the values typed here are played back as if Tri-Pay had sent them. */
const syncDone = r => r && r.mode === 'requested' ? r.message : 'Synced from Tri-Pay';
ACT['est.prices'] = el => {
  const e = DB.get('estates', el.dataset.id);
  if (e.syncMode !== 'simulated') return confirmDlg('Ask Tri-Pay to send the latest prices and plans for ' + esc(e.name) + '? They appear here when Tri-Pay replies.', () => { apiAct(() => API.post('/estates/' + e.id + '/tripay-sync', {}), { reload: ['estates'], ok: syncDone }); }, { yes: 'Ask Tri-Pay' });
  openForm({ title: 'Sync prices from Tri-Pay', fields: e.sizes.map((z, i) => ({ n: 'p' + i, l: z.sqm + ' sqm price (₦)', t: 'money', req: true, v: z.price })).concat([{ n: 'note', t: 'html', html: '<p class="small muted">Preview: this plays back a price update arriving from Tri-Pay. Unsold plots update; existing sales keep their original price.</p>' }]), vals: Object.fromEntries(e.sizes.map((z, i) => ['p' + i, z.price])), onSubmit: v => {
    const prices = e.sizes.map((z, i) => ({ size_sqm: z.sqm, price_kobo: kobo(v['p' + i]) }));
    apiAct(() => API.post('/estates/' + e.id + '/tripay-sync', { prices }), { reload: ['plots', 'estates'], ok: 'Prices synced. Unsold plots now follow them.' });
  } });
};
ACT['est.plans'] = el => {
  const e = DB.get('estates', el.dataset.id);
  if (e.syncMode !== 'simulated') return confirmDlg('Ask Tri-Pay to send the latest payment plans and prices for ' + esc(e.name) + '? They appear here when Tri-Pay replies.', () => { apiAct(() => API.post('/estates/' + e.id + '/tripay-sync', {}), { reload: ['estates'], ok: syncDone }); }, { yes: 'Ask Tri-Pay' });
  openForm({ title: 'Sync a payment plan from Tri-Pay', fields: [{ n: 'name', l: 'Plan name', req: true, v: '9-month plan' }, { n: 'months', l: 'Months of instalments (0 = pay in full)', t: 'number', req: true, min: 0, max: 120, v: 9, half: true }, { n: 'dep', l: 'Deposit (%)', t: 'number', min: 0, max: 100, v: 30, half: true }, { n: 'uplift', l: 'Price uplift (%)', t: 'number', min: 0, max: 1000, v: 8, half: true }, { n: 'note', t: 'html', html: '<p class="small muted">Preview: this plays back a plan template arriving from Tri-Pay. A plan with the same name is updated.</p>' }], onSubmit: v => {
    const ref = 'TP-' + e.code + '-' + String(v.name).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
    apiAct(() => API.post('/estates/' + e.id + '/tripay-sync', { plans: [{ plan_ref: ref, name: v.name, months: Math.round(v.months), deposit_pct: Number(v.dep) || 0, uplift_pct: Number(v.uplift) || 0 }] }), { reload: ['estates'], ok: 'Plan synced from Tri-Pay' });
  } });
};
/* INV-06: the survey plan is an image kept by the files service; the file picker here has no small-size limit. */
ACT['est.layout'] = el => {
  const e = DB.get('estates', el.dataset.id);
  openForm({ title: e.layoutFile ? 'Replace survey plan' : 'Upload survey plan', submit: 'Upload', fields: [{ n: 'note', t: 'html', html: '<div class="fld"><label for="layoutfile">Image of the survey plan <span class="req"> *</span></label><input type="file" id="layoutfile" name="layoutfile" accept="image/png,image/jpeg,image/webp,image/gif"><div class="hint">PNG, JPG, WebP or GIF. Plots are placed on it afterwards.</div></div>' }], onSubmit: () => {
    const f = document.getElementById('layoutfile')?.files?.[0]; if (!f) { toast('Choose an image.', 'warn'); return false; }
    apiAct(async () => { const up = await API.upload(f, { purpose: 'estate_layout' }); return API.put('/estates/' + e.id + '/layout', { file: up.ref }); }, { reload: ['estates', 'plots'], ok: 'Survey plan uploaded. Choose a plot to place it on the plan.' });
  } });
};
ACT['est.layout.del'] = el => confirmDlg('Remove the survey plan? The plot markers are removed with it.', () => { apiAct(() => API.del('/estates/' + el.dataset.id + '/layout'), { reload: ['estates', 'plots'], ok: 'Survey plan removed' }); }, { yes: 'Remove', danger: true });
