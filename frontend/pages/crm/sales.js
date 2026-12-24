'use strict';
/* ----- sales ----- */
/* A sale whose instalments are past due and unpaid, so the defaulter shows in the list without opening every sale. Same rule as the Overdue list in Finance. */
function saleLate(s) {
  if (!['active', 'pending'].includes(s.status)) return { late: false, lateN: 0, lateAmt: 0, lateDays: 0 };
  const t = today(); const rows = (s.schedule || []).filter(r => r.due && r.due < t && r.paid < r.amount - 0.5 && !(s.status === 'pending' && r.no === 0));
  if (!rows.length) return { late: false, lateN: 0, lateAmt: 0, lateDays: 0 };
  const oldest = rows.map(r => r.due).sort()[0];
  return { late: true, lateN: rows.length, lateAmt: sum(rows, r => r.amount - r.paid), lateDays: Math.max(1, Math.round((new Date(t + 'T00:00:00') - new Date(oldest + 'T00:00:00')) / 864e5)) };
}
function crmSales() {
  const rows = () => DB.q('sales').map(s => ({ ...s, clientName: DB.get('clients', s.clientId)?.name || '', estName: estateOf(s.estateId)?.name || '', plotsTxt: s.plotIds.map(i => { const p = DB.get('plots', i); return p ? p.block + p.no : ''; }).join(', '), officerName: userName(s.officer), bal: saleBalance(s), ...saleLate(s) }));
  const live = DB.q('sales').filter(x => !['revoked', 'expired'].includes(x.status)); const m0 = monthKey(today()); const cur = Stat.sales(m0);
  const open = live.filter(x => ['active', 'pending'].includes(x.status)); const lateN = overdueItems().length;
  const tiles = sgTiles([
    { ic: 'receipt', title: 'Sales this month', value: cur.length, delta: deltaLine(cur.length, Stat.sales(monthKey(addMonths(today(), -1))).length), sub: moneyShort(sum(cur, x => x.total)) + ' booked' },
    { cls: 'lime', ic: 'estate', title: 'Plots sold', value: sum(live, x => x.plotIds.length), delta: deltaLine(sum(cur, x => x.plotIds.length), sum(Stat.sales(monthKey(addMonths(today(), -1))), x => x.plotIds.length)), sub: 'Across ' + live.length + ' sales' },
    { cls: 'dark', ic: 'coins', title: 'Collected this month', value: moneyShort(Stat.collected(m0)), delta: deltaLine(Stat.collected(m0), Stat.collected(monthKey(addMonths(today(), -1)))), sub: 'Confirmed payments' },
    { cls: 'tea', ic: 'scale', title: 'Outstanding balance', value: moneyShort(sum(open, x => saleBalance(x))), sub: lateN ? lateN + ' instalment' + (lateN === 1 ? '' : 's') + ' overdue' : 'No overdue instalments' }
  ]);
  const range = UI.salesRange || '6'; const mk = Stat.months(+range); const per = mk.map(k => Stat.sales(k));
  const chart = pillBars({ labels: mk.map(k => new Date(k + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short' })), a: per.map(r => sum(r, x => x.total)), b: per.map(r => sum(r, x => x.paid)), cur: mk.length - 1, hl: mk.length - 1, fmt: moneyShort });
  const byEst = uniq(live.map(x => x.estateId)).map(id => { const g = live.filter(x => x.estateId === id); return { l: estateOf(id)?.name || 'Estate', v: sum(g, x => x.plotIds.length), sub: moneyShort(sum(g, x => x.total)) }; }).sort(by(x => x.v, -1));
  const top = `<div class="grid g21" style="margin-bottom:16px">${card('Monthly sales', chart + `<div class="legend" style="margin-top:12px"><span><i style="background:var(--fill-2);box-shadow:inset 0 0 0 1px var(--line-strong)"></i>Sold</span><span><i style="background:var(--lawn)"></i>Collected on those sales</span></div>`, { ic: 'trend', acts: sgRange(range) })}${card('Plots sold by estate', sgRows(byEst, { empty: 'No sales yet.', ic: 'estate' }), { ic: 'estate' })}</div>`;
  const stSeg = sgFilter('sales', 'status', ['pending', 'active', 'completed', 'revoked', 'expired'].map(k => [k, capWords(k), DB.q('sales').filter(x => x.status === k).length]).filter(r => r[2]), 'All sales');
  return tiles + top + sgBar(stSeg) + tableV({ kanban: { items: rows(), cols: [['pending', 'Pending', 'clock'], ['active', 'Active', 'bolt'], ['completed', 'Completed', 'check'], ['revoked', 'Revoked', 'x'], ['expired', 'Expired', 'x']], of: s => s.status, open: s => vwOpen('openSale', s.id),
    card: s => ({ top: `<span class="tag">${esc(s.no)}</span>`, title: s.clientName || 'Client', sub: esc(s.estName + (s.plotsTxt ? ' · ' + s.plotsTxt : '')), body: `<div style="margin:6px 0">${progress(s.paid, s.total)}</div>`, meta: `${avatar(s.officerName, 'sm')}<span>${money(s.total)}</span><span class="small muted">${pct(s.paid, s.total)}% paid</span>` }) },
  gantt: { items: rows(), head: 'Sale', legend: 'Paying', start: s => s.date, end: s => (s.schedule || []).map(r => r.due).filter(Boolean).sort().pop() || s.date, title: s => s.no + ' · ' + (s.clientName || ''), sub: s => s.estName, label: s => pct(s.paid, s.total) + '%', tone: s => s.status === 'completed' ? 'done' : s.status === 'active' && saleBalance(s) > 0 && (s.schedule || []).some(r => r.due < today() && r.paid < r.amount - .5) ? 'late' : '', open: s => vwOpen('openSale', s.id) } }, { id: 'sales', title: 'Sales', rows, ph: 'Search sales, clients or plots', sort: { k: 'date', dir: -1 }, onRow: s => openSale(s.id), filters: [{ k: 'status', l: 'Status', o: ['pending', 'active', 'completed', 'revoked', 'expired'], get: s => s.status }, { k: 'estate', l: 'Estate', o: DB.q('estates').map(e => [e.id, e.name]), get: s => s.estateId }, { k: 'officer', l: 'Officer', o: salesOfficers().map(u => [u.id, u.name]), get: s => s.officer }, { k: 'late', l: 'Payment', o: [['late', 'Overdue']], get: s => s.late ? 'late' : '' }], tools: crmW() ? `<button class="btn sm primary" data-act="sale.new">${icon('plus', 'sm')} New sale</button>` : '', cols: [{ k: 'no', l: 'Sale', r: s => `<div class="cellmain"><b>${esc(s.no)}</b><span>${fmtDate(s.date)}</span></div>` }, { k: 'clientName', l: 'Client', r: s => esc(s.clientName) + (s.late ? ' ' + spill('Overdue', 'bad') : ''), x: s => s.clientName }, { k: 'estName', l: 'Plot', r: s => `<div class="cellmain"><b>${esc(s.estName)}</b><span>${esc(s.plotsTxt)}</span></div>`, x: s => s.estName + ' ' + s.plotsTxt }, { k: 'planName', l: 'Plan' }, { k: 'total', l: 'Total', num: true, r: s => money(s.total) }, { k: 'paid', l: 'Paid', num: true, r: s => `${money(s.paid)}<div style="width:90px;margin-left:auto">${progress(s.paid, s.total)}</div>` }, { k: 'bal', l: 'Balance', num: true, r: s => money(s.bal) }, { k: 'status', l: 'Status', r: s => spill(s.status) + (s.late ? `<div style="margin-top:4px">${spill('Overdue · ' + money(s.lateAmt) + ' · ' + s.lateDays + (s.lateDays === 1 ? ' day' : ' days'), 'bad')}</div>` : '') }, { k: 'officerName', l: 'Officer' }] });
}
const sgRange = cur => `<div class="seg sg-seg">${[['3', '3 months'], ['6', '6 months'], ['12', '12 months']].map(([k, l]) => `<button type="button" data-act="sg.range" data-k="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</div>`;
ACT['sg.range'] = el => { UI.salesRange = el.dataset.k; render(); };
/* The subscription form comes before any sale. Converting a lead (or selling to a client) first checks that the client's form is filled in; if it is not, the form opens, and the sale form opens once it is saved.
   The client's form is what Tri-Pay is given for the payment, so it must be complete first. */
async function leadClient(leadId) {
  const l = DB.get('leads', leadId); if (!l) return null; const dg = x => String(x || '').replace(/\D/g, '').slice(-10);
  const find = () => (l.clientId && DB.get('clients', l.clientId)) || DB.q('clients').find(c => dg(c.phone) && dg(c.phone) === dg(l.phone));
  let c = find(); if (c) return c;
  try { const r = await API.post('/clients', { name: l.name, phone: l.phone, email: l.email || undefined, assigned_officer_id: l.officer === SESS.uid ? l.officer : undefined }); await DB.ensure(['clients'], true); c = DB.get('clients', r.id) || find(); } catch (e) { toast(e.message, 'bad'); }
  return c || null;
}
async function saleForm(o = {}) {
  if (o.stage === 'Reserved') return saleFormOpen(o);
  await DB.ensure(['clients', 'leads']);
  const cl = o.leadId ? await leadClient(o.leadId) : o.clientId ? DB.get('clients', o.clientId) : null;
  if (cl && typeof subFormMissing === 'function' && subFormMissing(cl).length) {
    toast('Fill in ' + cl.name + '\'s subscription form first. The sale opens once it is saved.', 'warn');
    SUBF_NEXT = { id: cl.id, fn: () => saleFormOpen(o) }; return ACT['cxc.edit']({ dataset: { id: cl.id } });
  }
  return saleFormOpen(o);
}
function saleFormOpen({ leadId, clientId, plotId, stage } = {}) {
  const lead = leadId && DB.get('leads', leadId); const plot0 = plotId && DB.get('plots', plotId);
  const inducted = DB.q('realtors').filter(r => r.level);
  const fields = [
    ...(lead ? [{ n: 'cname', l: 'Client', ro: true, t: 'text' }] : [{ n: 'clientId', l: 'Client', t: 'select', req: true, o: DB.q('clients').map(c => [c.id, c.name + ' · ' + c.phone]).concat(clientId ? [] : DB.q('leads').filter(l => !['Won', 'Lost'].includes(l.stage)).map(l => ['lead:' + l.id, 'Lead · ' + l.name + ' · ' + l.phone])), hint: clientId ? '' : 'Choosing a lead reserves the plot for them; convert the lead to a sale once the deposit is in.' }]),
    { n: 'estateId', l: 'Estate', t: 'select', req: true, reform: true, o: DB.q('estates').map(e => [e.id, e.name]) },
    { n: 'plotIds', l: 'Plot(s)', t: 'multi', req: true, reform: true, o: v => DB.q('plots').filter(p => p.estate === v.estateId && (p.status === 'available' || p.id === plotId || (lead && p.status === 'reserved' && DB.q('reservations').some(r => r.plotId === p.id && r.leadId === lead.id)))).sort(by(p => +p.no)).map(p => [p.id, p.block + p.no + ' · ' + p.sqm + ' sqm · ' + moneyShort(p.price)]), hint: 'Only available plots are listed. A plot can belong to one active sale.' },
    { n: 'planId', l: 'Payment plan', t: 'select', reform: true, blank: 'Choose it in Tri-Pay', hint: 'Leave this empty to choose the installment plan in Tri-Pay, which opens when you continue.', o: v => (DB.get('estates', v.estateId)?.plans || []).map(p => [p.id, p.name + (p.months ? ' · ' + p.depositPct + '% deposit' : '')]) },
    { n: 'sum', t: 'html', html: v => { const e = DB.get('estates', v.estateId); const plan = e?.plans.find(p => p.id === v.planId); const ps = (v.plotIds || []).map(i => DB.get('plots', i)).filter(Boolean); if (ps.length && !(e?.plans || []).length) return `<div class="alert info"><span><b>${money(sum(ps, p => p.price))}</b> total. The payment plan and schedule are set in Tri-Pay and appear on the sale once published.</span></div>`; if (!plan || !ps.length) return '<div class="alert info">Choose plots and a plan to preview the schedule.</div>'; const total = Math.round(sum(ps, p => p.price) * (1 + plan.uplift / 100)); const sch = buildSchedule(total, plan, today()); return `<div class="alert ok"><span><b>${money(total)}</b> total · deposit <b>${money(sch[0].amount)}</b> · ${plan.months ? plan.months + ' instalments of about ' + money(sch[1].amount) : 'paid in full'}. The reservation holds for ${DB.setting('reservationDays')} days until the deposit is confirmed.</span></div>`; } },
    ...(stage === 'Reserved' ? [] : [{ n: 'depInfo', t: 'html', html: v => { const e = DB.get('estates', v.estateId); const ps = (v.plotIds || []).map(i => DB.get('plots', i)).filter(Boolean); if (!e || !e.depositPct) return e ? '<div class="alert info"><span>No initial deposit is set for ' + esc(e.name) + '. Set it on the estate page to have Tri-Pay ask for it first.</span></div>' : ''; if (!ps.length) return '<div class="alert info"><span>Initial deposit for ' + esc(e.name) + ': <b>' + e.depositPct + '%</b>, paid first. The installment plan spreads the rest.</span></div>'; const tot = sum(ps, p => p.price), dep = Math.round(tot * e.depositPct / 100); return '<div class="alert ok"><span>Initial deposit for ' + esc(e.name) + ' (<b>' + e.depositPct + '%</b>): <b>' + money(dep) + '</b> of <b>' + money(tot) + '</b>, paid first. Balance for the installment plan: <b>' + money(tot - dep) + '</b>.</span></div>'; } }]),
    ...(stage === 'Reserved' ? [] : [{ n: 'inspCode', l: 'Inspection code', t: 'text', ph: 'INS-XXXX-XXXX', onFill: (code, v) => fillFromInspection(code, v, { lead, leadId, clientId }), hint: 'Has the client been to inspect this estate? Enter the code they were given. A returning client who already inspected this estate needs no code: a new one is made for this purchase. If they have not inspected, leave it empty and the form will take you to book the inspection first.' }]),
    { n: 'realtorId', l: 'Realtor (if any)', t: 'select', o: inducted.map(r => [r.id, r.name + ' · ' + r.level]), blank: 'No realtor' },
    { n: 'officer', l: 'Sales officer', t: 'select', o: salesOfficers().map(u => [u.id, u.name]), blank: false }
  ];
  const vals = { cname: lead?.name || '', clientId: clientId || '', estateId: plot0?.estate || lead?.estateId || '', plotIds: plotId ? [plotId] : [], realtorId: crmRealtor(lead?.realtorId)?.id || '', officer: lead?.officer || (salesOfficers().find(u => u.id === SESS.uid) ? SESS.uid : salesOfficers()[0]?.id) };
  openForm({ title: 'Create sale', wide: true, fields, vals, submit: stage === 'Reserved' ? 'Reserve plot' : 'Continue to payment', onSubmit: v => {
    const pick = !lead && String(v.clientId).startsWith('lead:') ? DB.get('leads', v.clientId.slice(5)) : null;
    const reload = ['sales', 'leads', 'clients', 'plots', 'estates', 'reservations'];
    if (stage === 'Reserved' || pick) {
      const who = lead || pick;
      apiAct(async () => { for (const p of v.plotIds) await API.post('/plots/' + p + '/reserve', { lead_id: who.id }); }, { reload, ok: () => (v.plotIds.length > 1 ? v.plotIds.length + ' plots' : 'Plot') + ' reserved for ' + who.name + ' for ' + DB.setting('reservationDays') + ' days' });
      return;
    }
    /* The subscription form comes first: Tri-Pay is given the client's details with the sale, so the form must be filled in before the sale is made. */
    const cl = !lead && !pick && DB.get('clients', v.clientId);
    if (cl && typeof subFormMissing === 'function' && subFormMissing(cl).length) {
      toast('Fill in ' + cl.name + '\'s subscription form first. Still to fill: ' + subFormMissing(cl).slice(0, 5).join(', ') + (subFormMissing(cl).length > 5 ? ' and more' : '') + '.', 'warn');
      SUBF_NEXT = { id: cl.id, fn: () => saleFormOpen({ clientId: cl.id, plotId: v.plotIds[0] }) }; setTimeout(() => ACT['cxc.edit']({ dataset: { id: cl.id } }), 60); return false;
    }
    /* The installment plan is chosen in Tri-Pay: the plots are held, Tri-Pay's checkout opens, and Tri-Pay saves the sale here when it is done.
       Only when Tri-Pay is not connected (or a plan was chosen here) is the sale booked in Tri-OP itself. */
    if (!v.planId) {
      apiAct(async () => {
        const r = await API.post('/sales/checkout', { lead_id: leadId || (pick && pick.id) || undefined, client_id: leadId || pick ? undefined : v.clientId, estate_id: v.estateId, plot_ids: v.plotIds, officer_id: v.officer || undefined, realtor_id: (crmRealtor(v.realtorId) || {}).id || undefined, inspection_code: (v.inspCode || '').trim() || undefined });
        if (r.inspection_required) { needInspection(r, leadId, pick, v); return r; }
        if (r.connected) { openTriPay(r); return r; }
        if ((DB.get('estates', v.estateId)?.plans || []).length) throw new Error('Tri-Pay is not connected, so choose a payment plan here.');
        const out = await createSale({ clientId: v.clientId, plotIds: v.plotIds, planId: v.planId, officer: v.officer, realtorId: v.realtorId, leadId: leadId || '', estateId: v.estateId });
        toast((out.length > 1 ? out.length + ' sales created' : 'Sale ' + out[0].sale_no + ' created'), 'ok'); return r;
      }, { reload });
      return;
    }
    apiAct(() => createSale({ clientId: v.clientId, plotIds: v.plotIds, planId: v.planId, officer: v.officer, realtorId: v.realtorId, leadId: leadId || '', estateId: v.estateId }), { reload, ok: r => (r.length > 1 ? r.length + ' sales (one per plot): ' + r.map(x => x.sale_no).join(', ') : 'Sale ' + r[0].sale_no) + ' created. Plan published to Tri-Pay.' })
      .then(r => { if (r && r[0]) setTimeout(async () => { openSale(r[0].id); if (leadId) { await DB.ensure(['clients']); const sl = DB.get('sales', r[0].id), ncl = sl && DB.get('clients', sl.clientId); if (ncl && subFormMissing(ncl).length) toast('Fill in ' + ncl.name + '\'s subscription form on their client page. ' + subFormMissing(ncl).length + ' items are still to fill.', 'warn'); } }, 50); });
  } });
}
/* Typing an inspection code fills in what the inspection holds: the estate that was inspected, the plots the client liked, the officer, and who referred them. */
async function fillFromInspection(raw, v, ctx) {
  const code = String(raw || '').trim().toUpperCase(); if (!/^INS-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return null;
  try {
    const r = await API.get('/inspections/check-code/' + encodeURIComponent(code)); const d = r.data || r; const ins = d.inspection || {};
    if (!d.inspected) { toast('That inspection is ' + (ins.status === 'cancelled' ? 'cancelled' : 'not done yet') + '. The sale can go on after the visit is recorded as done.', 'warn'); return null; }
    const patch = { inspCode: code }; const said = [];
    if (d.estate && d.estate.id) { patch.estateId = d.estate.id; said.push(d.estate.name); }
    await DB.ensure(['plots', 'estates', 'reservations']);
    const mine = (d.chosen_plots || []).map(x => x.id).filter(id => { const p = DB.get('plots', id); return p && (p.status === 'available' || (ctx.leadId && p.status === 'reserved')); });
    if (mine.length) { patch.plotIds = mine; said.push(mine.length + ' plot' + (mine.length > 1 ? 's' : '') + ' they liked'); }
    const off = ins.officer_name && salesOfficers().find(u => u.name === ins.officer_name); if (off) patch.officer = off.id;
    const rl = d.referral && d.referral.realtor_id && DB.get('realtors', d.referral.realtor_id); if (rl && rl.level) { patch.realtorId = rl.id; said.push('realtor ' + rl.name); }
    toast('Inspection ' + code + ' found. Filled in: ' + (said.join(', ') || 'nothing more') + '.', 'ok');
    return patch;
  } catch (e) { toast(e.message || 'That inspection code was not found.', 'bad'); return null; }
}
/* The client has not inspected this estate yet (or the visit is still to be done): the sale waits, and the inspection is booked from here. */
function needInspection(r, leadId, pick, v) {
  const who = leadId ? { lead: leadId } : pick ? { lead: pick.id } : { client: v.clientId };
  openModal({ title: 'Inspection first', body: '<p>' + esc(r.message) + '</p><p class="muted small">Once the visit is recorded as done, press Continue to payment again. The client gets an inspection code and the sale goes on to Tri-Pay.</p>',
    foot: (r.booked_code ? '' : '<button class="btn primary" data-act="sale.book" data-lead="' + esc(who.lead || '') + '" data-client="' + esc(who.client || '') + '" data-estate="' + esc(v.estateId) + '">Book inspection</button>') + '<button class="btn" data-act="ov.close">Close</button>' });
}
ACT['sale.book'] = el => { closeOverlay(); ACT['insp.new']({ dataset: { lead: el.dataset.lead || '', client: el.dataset.client || '', estate: el.dataset.estate || '' } }); };
/* Opens Tri-Pay's checkout for a subscription that was just saved. A browser may block the new tab, so the link is also shown. */
function openTriPay(r) {
  const w = window.open(r.checkout_url, '_blank'); if (w) w.opener = null;
  openModal({ title: 'Continue in Tri-Pay', body: '<p>The client\'s form and the chosen plot' + (r.plots > 1 ? 's have' : ' has') + ' been sent to Tri-Pay.</p><p>Tri-Pay is where the installment plan is chosen. When it is saved there, the sale appears here automatically and the lead is marked won.</p>'
    + '<p><a class="btn pri" href="' + esc(r.checkout_url) + '" target="_blank" rel="noopener">Open Tri-Pay</a></p><p class="muted small">Subscription ' + esc(r.inspection_code) + '</p>' });
}
/* Also opened from the plot drawer in inventory, where clients and leads are not loaded yet. */
ACT['sale.new'] = async el => { const d = { clientId: el?.dataset?.client, plotId: el?.dataset?.plot }; await DB.ensure(['clients', 'leads', 'estates', 'plots', 'reservations', 'realtors']); saleForm(d); };
ACT['sale.open'] = el => openSale(el.dataset.id);
function openSale(id) {
  openDrawer(() => {
    const s = DB.get('sales', id); if (!s) return null; const cl = DB.get('clients', s.clientId); const pays = DB.q('payments').filter(p => p.saleId === id).sort(by(p => p.ts, -1)); const docs = DB.q('docsLog').filter(d => d.ref === id || pays.some(p => p.id === d.ref));
    const live = ['pending', 'active', 'completed'].includes(s.status); const w = crmW() || can('inv.write'); const comm = DB.q('commissions').filter(c => c.saleId === id);
    return { title: esc(s.no) + ' · ' + esc(cl?.name || ''), body: `<div class="row wrap" style="margin-bottom:14px">${spill(s.status)}<span class="tag">${esc(s.planName)}</span></div>${kv([['Client', cl ? `<a href="#/crm/client/${cl.id}" data-act="ov.close">${esc(cl.name)}</a>` : '—'], ['Plots', esc(s.plotIds.map(i => plotLabel(DB.get('plots', i))).join('; '))], ['Total', money(s.total)], ['Paid', money(s.paid) + ' · ' + pct(s.paid, s.total) + '%'], ['Balance', money(saleBalance(s))], ['Officer', esc(userName(s.officer))], ['Realtor', esc(crmRealtor(s.realtorId)?.name || '—')], ['Sold on', fmtDate(s.date)]])}
    <div class="sec"><h4>Payment schedule</h4>${s.schedule.map(r => { const od = r.due < today() && r.paid < r.amount - .5 && !['revoked', 'expired'].includes(s.status); const paid = r.paid >= r.amount - .5; return lrow({ ic: paid ? 'check' : od ? 'warn' : 'clock', tone: paid ? '' : od ? 'dark' : 'sage', cls: 'sg-d', title: esc(r.label), sub: 'Due ' + fmtDate(r.due) + ' · paid ' + money(r.paid), right: `<span>${money(r.amount)}</span>${paid ? spill('Paid', 'ok') : od ? spill('Overdue', 'warn') : spill('Due', 'mute')}` }); }).join('')}</div>
    <div class="sec"><h4>Payments</h4>${pays.length ? pays.map(p => lrow({ ic: 'coins', tone: 'sage', cls: 'sg-d', title: money(p.amount), sub: fmtDate(p.date) + ' · ' + esc(p.method) + (p.receiptNo ? ' · ' + esc(p.receiptNo) : ''), right: spill(p.status) })).join('') : sgDrawerEmpty('No payments yet.', 'coins')}</div>
    ${comm.length ? `<div class="sec"><h4>Commissions</h4>${comm.map(c => lrow({ ic: 'users', tone: 'sage', cls: 'sg-d', title: esc(commissionPayee(c)), sub: esc(c.type), right: `<span>${money(c.amount)}</span>${spill(c.status)}` })).join('')}</div>` : ''}
    <div class="sec"><h4>Documents</h4><div class="row wrap">${docs.map(d => `<button class="btn sm" data-act="doc.open" data-code="${d.code}">${icon('file', 'sm')} ${esc(d.title)}</button>`).join('') || '<span class="muted">None issued.</span>'}</div></div>
    ${saleRequestsHtml(s)}
    ${driveLinksSection('sale', id)}
    ${(s.history || []).length ? `<div class="sec"><h4>History</h4><div>${s.history.map(h => lrow({ ic: 'clock', tone: 'sage', cls: 'sg-d', title: esc(h.what), sub: fmtDT(h.ts) })).join('')}</div></div>` : ''}`, foot: live && w ? (perm('plot_requests', 'create') ? `<button class="btn" data-act="sale.transfer" data-id="${id}">Transfer</button><button class="btn" data-act="sale.restructure" data-id="${id}">Restructure</button><button class="btn danger" data-act="sale.revoke" data-id="${id}">Revoke</button>` : '') + `<button class="btn" data-act="doc.sale" data-id="${id}" data-type="allocation">Allocation letter</button><button class="btn" data-act="doc.ack" data-id="${id}">Payment acknowledgement</button>` + (can('fin.confirm') ? `<button class="btn primary" data-act="pay.new" data-sale="${id}">Record payment</button>` : '') : '<button class="btn" data-act="ov.close">Close</button>' };
  }, { wide: true });
}
const reqOpen = (id, type) => DB.q('saleRequests').some(r => r.saleId === id && r.status === 'pending' && (!type || r.type === type));
/* Transfer, restructure and revocation (workflow 3): requested here, approved in the Approvals inbox, applied by the server. */
function saleRequestsHtml(s) {
  const rs = DB.q('saleRequests').filter(r => r.saleId === s.id).sort(by(r => r.ts, -1)); if (!rs.length) return '';
  const w = perm('plot_requests', 'create');
  const detail = r => r.type === 'transfer' ? 'to ' + esc(r.toClient) : r.type === 'restructure' ? 'to ' + esc(r.planName) : r.refund ? 'refund ' + money(r.refund) : 'no refund';
  const letter = r => r.status !== 'applied' ? '' : r.letterStatus === 'issued' ? `<button class="btn sm" data-act="req.letter.open" data-code="${esc(r.letterCode)}">${icon('file', 'sm')} View letter</button>` : w ? `<button class="btn sm primary" data-act="req.letter" data-id="${r.id}">${icon('file', 'sm')} Issue letter</button>` : '<span class="small muted">Letter to be issued</span>';
  return `<div class="sec"><h4>Change requests</h4>${rs.map(r => lrow({ ic: 'file', tone: 'sage', cls: 'sg-d', title: esc(REQ_LABEL[r.type]) + ' ' + detail(r), sub: esc(r.no) + ' · ' + fmtDT(r.ts) + ' · ' + esc(userName(r.by)) + ' · ' + esc(r.reason) + (r.note ? ' · ' + esc(r.note) : ''), right: spill(REQ_STATUS[r.status], r.status === 'applied' ? 'ok' : r.status === 'pending' ? 'warn' : 'bad') + letter(r) })).join('')}</div>`;
}
ACT['sale.transfer'] = el => {
  const s = DB.get('sales', el.dataset.id); if (reqOpen(s.id)) return toast('A change to this sale is already waiting for approval.', 'warn');
  openForm({ title: 'Request plot transfer', fields: [{ n: 'to', l: 'Transfer to client', t: 'select', req: true, o: DB.q('clients').filter(c => c.id !== s.clientId).map(c => [c.id, c.name + ' · ' + c.phone]) }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }], submit: 'Submit for approval', onSubmit: v => {
    apiAct(() => API.post('/sales/' + s.id + '/requests', { type: 'transfer', to_client_id: v.to, reason: v.reason }), { reload: ['saleRequests', 'approvals'], ok: 'Transfer request sent to the Operations Director' }).then(() => refreshOverlays());
  } });
};
ACT['sale.restructure'] = el => {
  const s = DB.get('sales', el.dataset.id); if (reqOpen(s.id)) return toast('A change to this sale is already waiting for approval.', 'warn');
  const plans = (estateOf(s.estateId)?.plans || []).filter(p => p.months);
  if (!plans.length) return toast('This estate has no instalment plans from Tri-Pay to restructure to.', 'warn');
  openForm({ title: 'Request plan restructure', fields: [{ n: 'planId', l: 'New plan for the remaining balance', t: 'select', req: true, o: plans.map(p => [p.id, p.name]), hint: 'The balance of ' + money(saleBalance(s)) + ' is spread over the new plan. What was paid stays paid; the price does not change.' }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }], submit: 'Submit for approval', onSubmit: v => {
    apiAct(() => API.post('/sales/' + s.id + '/requests', { type: 'restructure', plan_ref: v.planId, reason: v.reason }), { reload: ['saleRequests', 'approvals'], ok: 'Restructure request sent to the Operations Director' }).then(() => refreshOverlays());
  } });
};
ACT['sale.revoke'] = el => {
  const s = DB.get('sales', el.dataset.id); if (reqOpen(s.id)) return toast('A change to this sale is already waiting for approval.', 'warn');
  openForm({ title: 'Request revocation', fields: [{ n: 'refund', l: 'Refund to client (₦)', t: 'money', min: 0, max: s.paid, v: 0, hint: 'Paid so far: ' + money(s.paid) + '. Leave at 0 when you enter charges: the client is then refunded what was paid less the charges.' }, { n: 'charges', l: 'Charges the company keeps (₦)', t: 'money', min: 0, max: s.paid, v: 0, half: true, hint: 'Per the contract. Booked as income; the client is refunded the rest.' }, ...(DB.q('bankAccts').length ? [{ n: 'from', l: 'Refund paid from', t: 'select', blank: 'Choose when paying', o: DB.q('bankAccts').filter(a => a.active).map(a => [a.code, a.name]), half: true }] : []), { n: 'release', l: 'Put the plot back on sale once revoked', t: 'check' }, { n: 'reason', l: 'Reason', t: 'textarea', req: true }], vals: { release: true }, submit: 'Submit for approval', onSubmit: v => {
    apiAct(() => API.post('/sales/' + s.id + '/requests', { type: 'revocation', refund_kobo: Number(v.refund) > 0 ? kobo(v.refund) : (Number(v.charges) > 0 ? undefined : 0), charges_kobo: v.charges ? kobo(v.charges) : undefined, refund_from_code: v.from || undefined, release_plot: !!v.release, reason: v.reason }), { reload: ['saleRequests', 'approvals'], ok: 'Revocation request submitted. The plot stays as it is until approved.' }).then(() => refreshOverlays());
  } });
};
/* The letter goes through the documents register; its code is then kept on the request. */
ACT['req.letter'] = async el => {
  const r = DB.get('saleRequests', el.dataset.id); const s = DB.get('sales', r.saleId); await DB.ensure(['clients', 'plots', 'templates']);
  try {
    const type = DB.q('templates').some(t => t.type === r.letterType) ? r.letterType : 'allocation';
    const d = await Promise.resolve(issueDoc(type, { sale: s, client: DB.get('clients', s.clientId), plots: s.plotIds.map(i => DB.get('plots', i)), refund: r.refund }));
    await API.post('/sale-requests/' + r.id + '/letter', { code: d.code });
    DB.invalidate(['saleRequests']); await refresh(); refreshOverlays(); toast('Letter issued'); openDoc(d.code);
  } catch (e) { toast(e.message || 'Could not issue the letter', 'bad'); }
};
ACT['req.letter.open'] = el => openDoc(el.dataset.code);
