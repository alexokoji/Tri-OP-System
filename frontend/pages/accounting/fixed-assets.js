'use strict';
/* ---------- fixed assets (ACC-08, OPS-14) ---------- */
const ASSET_CATS = ['Vehicle', 'Equipment', 'IT equipment', 'Furniture', 'Property', 'Other'];
const ASSET_RELOAD = ['assets', 'assetSummary', 'journals', 'bankAccts'];
const ASSET_FUNDING = [['bank', 'Paid from a bank account'], ['payable', 'Owed to the supplier (accounts payable)'], ['opening', 'Brought in with opening balances'], ['none', 'Already on the books (register only)']];
const yearsLabel = m => m % 12 === 0 ? (m / 12) + ' yr' : m + ' mo';
/* Assets (specification 12): the overview of every asset group, then the Fixed Assets register with Run depreciation and Dispose. */
const ASSET_SUBS = [{ k: 'overview', l: 'Assets' }, { k: 'fixed', l: 'Fixed Assets' }];
function accAssetsPage(sub) { sub = sub === 'fixed' ? 'fixed' : 'overview'; return `<div class="fx-seg">${seg(ASSET_SUBS, sub, { base: 'accounting/assets' })}</div>` + (sub === 'fixed' ? accAssets() : alAssetsOverview()); }
function accAssets() {
  const s = DB.q('assetSummary')[0] || { active: 0, assigned: 0, cost: 0, nbv: 0, month: monthKey(today()), pending: 0, pendingAssets: 0, posted: [] };
  const manage = perm('assets', 'manage'), assign = perm('assets', 'assign'), post = accCan('post');
  const tools = (post ? `<button class="btn sm" data-act="depr.post">Run depreciation</button>` : '') + (manage ? `<button class="btn sm primary" data-act="asset.new">${icon('plus', 'sm')} Add asset</button>` : '');
  const posted = s.posted.length ? 'Posted for ' + monthLabel(s.month) + ' (' + moneyShort(sum(s.posted, p => p.amount)) + ')' : 'Not yet posted for ' + monthLabel(s.month);
  return `<div class="grid g3 fx-tiles">${tile({ cls: 'lime', ic: 'layers', title: 'Cost', value: moneyShort(s.cost), sub: s.active + ' assets · ' + s.assigned + ' assigned to staff' })}${tile({ ic: 'trend', title: 'Net book value', value: moneyShort(s.nbv), sub: 'Accumulated depreciation ' + moneyShort(s.acc) })}${tile({ cls: 'dark', ic: 'calendar', title: 'Depreciation due this month', value: moneyShort(s.pending), sub: posted + (s.pendingAssets ? ' · ' + s.pendingAssets + ' assets to depreciate' : '') })}</div>` +
    (() => { const act = DB.q('assets').filter(a => a.status === 'active'); const cats = ASSET_CATS.map(c => ({ l: c, v: sum(act.filter(a => a.category === c), a => a.nbv) })).filter(x => x.v > 0).sort(by(x => x.v, -1)); const held = act.filter(a => a.assignedTo).length;
      return `<div class="grid g2 fx-pair">${card('Book value by category', cats.length ? hbars(cats, moneyShort) : emptyState('No assets in the register yet.', 'layers'), { ic: 'layers' })}${card('Who holds the assets', act.length ? `<div class="stat fx-stat"><b>${held} of ${act.length}</b><span>assets are assigned to staff</span></div>${progress(held, act.length)}` + DB.q('assets').filter(a => a.holder && a.status === 'active').slice(0, 4).map(a => lrow({ av: a.holder, title: esc(a.name), sub: esc(a.tag) + ' · ' + esc(a.category), right: moneyShort(a.nbv), act: 'asset.open', data: `data-id="${a.id}"` })).join('') : emptyState('Nothing to show yet.', 'users'), { ic: 'users' })}</div>`; })() +
    fxTable({ id: 'assets', title: 'Fixed asset register', rows: () => DB.q('assets'), ph: 'Search assets, tags, serial numbers or holders', sort: { k: 'tag', dir: 1 }, empty: 'No assets in the register yet.',
      filters: [{ k: 'status', l: 'Status', o: [['active', 'In use'], ['disposed', 'Disposed']], get: a => a.status }, { k: 'category', l: 'Category', o: ASSET_CATS, get: a => a.category }, { k: 'held', l: 'Holder', o: [['held', 'Assigned to staff'], ['free', 'Not assigned']], get: a => a.assignedTo ? 'held' : 'free' }], tools, onRow: a => openAsset(a.id),
      search: a => [a.tag, a.name, a.category, a.serial, a.location, a.holder].join(' '),
      cols: [{ k: 'tag', l: 'Tag' }, { k: 'name', l: 'Asset', r: a => `<div class="cellmain"><b style="font-weight:500">${esc(a.name)}</b><span>${esc(a.location || '')}${a.serial ? ' · ' + esc(a.serial) : ''}</span></div>`, x: a => a.name }, { k: 'category', l: 'Category' }, { k: 'acquired', l: 'Acquired', r: a => fmtDate(a.acquired), sv: a => a.acquired }, { k: 'cost', l: 'Cost', num: true, r: a => money(a.cost) }, { k: 'acc', l: 'Accum. depn', num: true, r: a => money(a.acc) }, { k: 'nbv', l: 'Book value', num: true, r: a => money(a.nbv) },
        { k: 'holder', l: 'Assigned to', r: a => a.status === 'disposed' ? spill('Disposed', 'bad') : esc(a.holder || '—'), x: a => a.status === 'disposed' ? 'Disposed' : a.holder }] }, { ic: 'building', pill: fxCount(DB.q('assets').length, 'asset', 'assets') });
}
ACT['asset.open'] = el => openAsset(el.dataset.id);
async function openAsset(id) {
  let d; try { d = await API.get('/accounting/assets/' + id); } catch (e) { return toast(e.message, 'bad'); }
  const a0 = DB.get('assets', id); if (a0) { a0.history = d.assignments; a0.schedule = d.depreciation; }
  openDrawer(() => { const a = DB.get('assets', id); if (!a) return null; const manage = perm('assets', 'manage'), assign = perm('assets', 'assign'); const active = a.status === 'active';
    return { title: esc(a.tag) + ' · ' + esc(a.name), body: `<div class="row" style="margin-bottom:12px">${spill(active ? 'In use' : 'Disposed', active ? 'ok' : 'bad')}<span class="tag">${esc(a.category)}</span></div>${kv([['Location', esc(a.location || '—')], ['Serial number', esc(a.serial || '—')], ['Supplier', esc(a.supplier || '—')], ['Acquired', fmtDate(a.acquired)], ['Cost', money(a.cost)], ['Residual value', money(a.residual)], ['Useful life', yearsLabel(a.lifeMonths) + ' straight line · ' + money(a.dep) + ' a month'], ['Accumulated depreciation', money(a.acc)], ['Book value', `<b>${money(a.nbv)}</b>`], active ? ['Held by', a.holder ? esc(a.holder) + (a.holderNo ? ' (' + esc(a.holderNo) + ')' : '') + (a.holderDept ? ' · ' + esc(a.holderDept) : '') : 'Nobody'] : null, !active ? ['Disposed', fmtDate(a.disposedOn) + (a.proceeds != null ? ' for ' + money(a.proceeds) : '')] : null, !active ? ['Reason', esc(a.disposalReason)] : null, a.desc ? ['Description', esc(a.desc)] : null])}
      <div class="sec"><h4>Who has held it</h4>${(a.history || []).length ? `<table class="tbl"><thead><tr><th>Person</th><th>From</th><th>To</th><th>Condition</th></tr></thead><tbody>${a.history.map(h => `<tr><td>${esc(h.employee_name)}<div class="small muted">${esc(h.employee_no)}</div></td><td>${fmtDate(day(h.assigned_on))}</td><td>${h.returned_on ? fmtDate(day(h.returned_on)) : '<span class="pill ok">Now</span>'}</td><td class="small">${esc([h.condition_out && 'Out: ' + h.condition_out, h.condition_in && 'Back: ' + h.condition_in, h.note].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Never assigned.</p>'}</div>
      <div class="sec"><h4>Depreciation posted</h4>${(a.schedule || []).length ? `<table class="tbl"><tbody>${a.schedule.slice(-12).reverse().map(x => `<tr><td>${monthLabel(x.period_month)}</td><td>${esc(x.journal_no || '')}</td><td class="num">${money(naira(x.amount_kobo))}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Nothing posted yet.</p>'}</div>` + xpAttachBlock('fixed_asset', id),
      foot: (active && assign ? `<button class="btn" data-act="asset.assign" data-id="${id}">${a.assignedTo ? 'Reassign' : 'Assign to staff'}</button>${a.assignedTo ? `<button class="btn" data-act="asset.return" data-id="${id}">Take back</button>` : ''}` : '') + (active && manage ? `<button class="btn" data-act="asset.edit" data-id="${id}">Edit</button>` : '') + (active && manage && accCan('post') ? `<button class="btn danger" data-act="asset.dispose" data-id="${id}">Dispose</button>` : '') || '<button class="btn" data-act="ov.close">Close</button>' };
  }, { wide: true });
}
const afterAsset = id => r => { if (r) openAssetRefresh(id); };
async function openAssetRefresh(id) { try { const d = await API.get('/accounting/assets/' + id); const a = DB.get('assets', id); if (a) { a.history = d.assignments; a.schedule = d.depreciation; } refreshOverlays(); } catch (e) { } }
/* The bank accounts in the chart of accounts (the same list the other payment forms use), so a purchase can be paid from any of them whether or not a bank record has been added on the Bank tab. */
async function assetBanks() {
  const chart = DB.q(accChartColl(accFy())) || [];
  return chart.filter(a => a.sub_type === 'bank' && a.active !== false).map(b => [b.code, b.code + ' · ' + b.name]);
}
async function assigneeOptions() { return (await API.list('/accounting/asset-assignees')).map(e => [e.id, e.full_name + ' (' + e.employee_no + ')' + (e.department ? ' · ' + e.department : '')]); }

ACT['asset.new'] = async () => {
  const people = await assigneeOptions(); const post = accCan('post'); const banks = await assetBanks();
  openForm({ title: 'Add asset', submit: 'Add asset', vals: { funding: post ? 'bank' : 'none', category: 'Equipment' }, fields: [
    { n: 'name', l: 'Asset', req: true, ph: 'e.g. Toyota Hilux, Dell laptop' }, { n: 'category', l: 'Category', t: 'select', req: true, blank: false, o: ASSET_CATS, v: 'Equipment', half: true }, { n: 'acquired_on', l: 'Date acquired', t: 'date', req: true, v: today(), half: true },
    { n: 'cost', l: 'Cost (₦)', t: 'money', req: true, min: 1, step: '0.01', half: true }, { n: 'residual', l: 'Residual value (₦)', t: 'money', min: 0, step: '0.01', v: 0, half: true },
    { n: 'years', l: 'Useful life (years)', t: 'number', req: true, min: 0.1, step: 'any', v: 5, half: true, hint: 'Straight line: (cost less residual) spread evenly over the life, a month at a time.' }, { n: 'location', l: 'Location', half: true },
    { n: 'serial_no', l: 'Serial number', half: true }, { n: 'supplier', l: 'Supplier', half: true },
    { n: 'funding', l: 'How it was paid for', t: 'select', blank: false, o: post ? ASSET_FUNDING : [ASSET_FUNDING[3]], v: post ? 'bank' : 'none', hint: 'Anything but "already on the books" posts the purchase to the ledger.' },
    { n: 'bank', l: 'Paid from', t: 'select', req: true, blank: false, o: banks, show: v => v.funding === 'bank' }, { n: 'opening_acc', l: 'Depreciation already taken (₦)', t: 'money', min: 0, step: '0.01', v: 0, show: v => v.funding === 'opening' },
    { n: 'assigned_to', l: 'Assign to', t: 'select', o: people, blank: 'Nobody yet' }],
    onSubmit: v => { const months = Math.round(Number(v.years) * 12); if (!(months >= 1)) { toast('The useful life must be at least a month.', 'bad'); return false; }
      apiAct(() => API.post('/accounting/assets', { name: v.name, category: v.category, acquired_on: v.acquired_on, cost_kobo: kobo(v.cost), residual_kobo: kobo(v.residual), life_months: months, location: v.location || null, serial_no: v.serial_no || null, supplier: v.supplier || null, funding: v.funding, paid_from_code: v.funding === 'bank' ? v.bank : undefined, opening_accumulated_kobo: v.funding === 'opening' && v.opening_acc ? kobo(v.opening_acc) : undefined, assigned_to: v.assigned_to || undefined }), { reload: ASSET_RELOAD, ok: r => r.asset_tag + ' added to the register' }); } });
};
ACT['asset.edit'] = el => {
  const a = DB.get('assets', el.dataset.id);
  openForm({ title: 'Edit ' + a.tag, fields: [{ n: 'name', l: 'Asset', req: true, v: a.name }, { n: 'category', l: 'Category', t: 'select', blank: false, o: ASSET_CATS, v: a.category, half: true }, { n: 'location', l: 'Location', v: a.location, half: true }, { n: 'serial_no', l: 'Serial number', v: a.serial, half: true }, { n: 'supplier', l: 'Supplier', v: a.supplier, half: true },
    ...(a.acc === 0 ? [{ n: 'residual', l: 'Residual value (₦)', t: 'money', min: 0, step: '0.01', v: a.residual, half: true }, { n: 'years', l: 'Useful life (years)', t: 'number', min: 0.1, step: 'any', v: a.lifeMonths / 12, half: true }] : [{ n: 'h', t: 'html', html: '<p class="small muted">Depreciation has been posted, so the cost, residual value and life are fixed.</p>' }]), { n: 'desc', l: 'Description', t: 'textarea', v: a.desc }],
    onSubmit: v => { const body = { name: v.name, category: v.category, location: v.location || null, serial_no: v.serial_no || null, supplier: v.supplier || null, description: v.desc || null }; if (a.acc === 0) { body.residual_kobo = kobo(v.residual); body.life_months = Math.round(Number(v.years) * 12); }
      apiAct(() => API.patch('/accounting/assets/' + a.id, body), { reload: ASSET_RELOAD, ok: 'Asset updated' }).then(afterAsset(a.id)); } });
};
ACT['asset.assign'] = async el => {
  const a = DB.get('assets', el.dataset.id); const people = await assigneeOptions();
  openForm({ title: 'Assign ' + a.tag, submit: 'Assign', fields: [{ n: 'emp', l: 'Staff member', t: 'select', req: true, o: people.filter(p => p[0] !== a.assignedTo) }, { n: 'on', l: 'From', t: 'date', req: true, v: today(), half: true }, { n: 'condition', l: 'Condition handed over', half: true, ph: 'e.g. New, minor scratches' }, { n: 'note', l: 'Note' }, ...(a.assignedTo ? [{ n: 'h', t: 'html', html: `<p class="small muted">${esc(a.holder)} currently holds it; their time with it ends on the date above and stays in the history.</p>` }] : [])],
    onSubmit: v => { apiAct(() => API.post('/accounting/assets/' + a.id + '/assign', { employee_id: v.emp, assigned_on: v.on, condition: v.condition || undefined, note: v.note || undefined }), { reload: ['assets', 'assetSummary'], ok: a.tag + ' assigned' }).then(afterAsset(a.id)); } });
};
ACT['asset.return'] = el => {
  const a = DB.get('assets', el.dataset.id);
  openForm({ title: 'Take back ' + a.tag + ' from ' + a.holder, submit: 'Record return', fields: [{ n: 'on', l: 'Returned on', t: 'date', req: true, v: today(), half: true }, { n: 'condition', l: 'Condition on return', half: true }, { n: 'note', l: 'Note' }],
    onSubmit: v => { apiAct(() => API.post('/accounting/assets/' + a.id + '/return', { returned_on: v.on, condition: v.condition || undefined, note: v.note || undefined }), { reload: ['assets', 'assetSummary'], ok: 'Asset returned' }).then(afterAsset(a.id)); } });
};
ACT['asset.dispose'] = async el => {
  const a = DB.get('assets', el.dataset.id); const banks = await assetBanks();
  openForm({ title: 'Dispose of ' + a.tag, submit: 'Dispose and post', fields: [{ n: 'h', t: 'html', html: `<p>Book value is <b>${money(a.nbv)}</b>. Anything received above or below it is posted as a gain or loss.</p>` }, { n: 'on', l: 'Date of disposal', t: 'date', req: true, v: today(), half: true }, { n: 'proceeds', l: 'Proceeds received (₦)', t: 'money', min: 0, step: '0.01', v: 0, half: true },
    { n: 'bank', l: 'Proceeds paid into (when there are proceeds)', t: 'select', blank: 'No proceeds', o: banks }, { n: 'reason', l: 'Reason', t: 'textarea', req: true, ph: 'Sold, scrapped, stolen…' }],
    onSubmit: v => { apiAct(() => API.post('/accounting/assets/' + a.id + '/dispose', { disposed_on: v.on, proceeds_kobo: kobo(v.proceeds), paid_from_code: Number(v.proceeds) > 0 && v.bank ? v.bank : undefined, reason: v.reason }), { reload: ASSET_RELOAD, ok: r => a.tag + ' disposed of: ' + (r.gain_kobo >= 0 ? 'gain ' : 'loss ') + money(naira(Math.abs(r.gain_kobo))) }).then(afterAsset(a.id)); } });
};
ACT['depr.post'] = () => {
  const months = [0, 1, 2].map(i => monthKey(addMonths(monthKey(today()) + '-01', -i)));
  openForm({ title: 'Run depreciation', submit: 'Preview', fields: [{ n: 'm', l: 'Month', t: 'select', req: true, blank: false, o: months.map(m => [m, monthLabel(m)]), v: months[0] }, { n: 'h', t: 'html', html: '<p class="small muted">Straight-line depreciation of every asset in use, posted as one journal dated at the end of the month. Months an asset missed are caught up.</p>' }],
    onSubmit: async v => {
      let pv; try { pv = await API.get('/accounting/asset-depreciation/preview', { month: v.m }); } catch (e) { return toast(e.message, 'bad'); }
      if (!pv.count) return toast(pv.posted.length ? 'Depreciation for ' + monthLabel(v.m) + ' has already been posted.' : 'No asset has depreciation to post for ' + monthLabel(v.m) + '.', 'warn');
      confirmDlg(`<b>${money(naira(pv.total_kobo))}</b> for ${pv.count} asset${pv.count === 1 ? '' : 's'} in ${monthLabel(v.m)}.<table class="tbl" style="margin-top:10px"><tbody>${pv.items.slice(0, 12).map(i => `<tr><td>${esc(i.asset_tag)} · ${esc(i.name)}</td><td class="num">${money(naira(i.amount_kobo))}</td></tr>`).join('')}</tbody></table>${pv.items.length > 12 ? `<p class="small muted">and ${pv.items.length - 12} more</p>` : ''}`, () => { apiAct(() => API.post('/accounting/asset-depreciation/run', { month: v.m }), { reload: ASSET_RELOAD.concat(['periods']), ok: r => 'Posted as ' + r.journal_no }); }, { title: 'Post depreciation for ' + monthLabel(v.m), yes: 'Post to the ledger' });
    } });
};
