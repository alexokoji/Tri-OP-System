'use strict';
/* ----- network (RLT-08, embedded Tri-Pay) ----- */
function rltNetwork() {
  const rows = () => DB.q('realtors').filter(r => r.level).map(r => { const sales = DB.q('sales').filter(s => isRltRef(r, s.realtorId) && !['revoked', 'expired', 'cancelled'].includes(s.status)); const cm = DB.q('commissions').filter(c => isRltRef(r, c.realtorId) && c.status !== 'cancelled'); return { ...r, deals: dealCount(sales), value: sum(sales, s => s.total), comm: sum(cm, c => c.amount), down: DB.q('realtors').filter(x => x.upline === r.id).length, uplineName: DB.get('realtors', r.upline)?.name || '' }; });
  const rates = DB.setting('commissionRates');
  const all = rows(); const lv = k => all.filter(r => r.level === k).length;
  const tiles = sgTiles([
    { ic: 'users', title: 'Associates', value: lv('Associate'), sub: 'Inducted through TARP' },
    { cls: 'lime', ic: 'star', title: 'Mavericks', value: lv('Maverick'), sub: 'Promoted in Tri-Pay' },
    { ic: 'receipt', title: 'Deals', value: sum(all, r => r.deals), sub: moneyShort(sum(all, r => r.value)) + ' sales value' },
    { cls: 'dark', ic: 'coins', title: 'Commissions', value: moneyShort(sum(all, r => r.comm)), sub: 'Earned across the network' }
  ]);
  return tiles + sgBanner('link', `<b>Tri-Pay (embedded).</b> Associates and Mavericks, their level, deals, commissions and downline. Each Associate uses the Tri-Pay realtor app; they have no Tri-OP login. Commission: Level 1 ${rates.L1}%, Level 2 ${rates.L2}%, Level 3 ${rates.L3}%, referral ${rates.Referral}% paid to the upline on top of the realtor's own rate, until the realtor reaches Level 3 (${rates.L3}%): an upline earns nothing from a Level 3 realtor (set in the Admin Console).`) + table({ id: 'network', title: 'Realtor network', rows, ph: 'Search realtors or codes', sort: { k: 'value', dir: -1 }, onRow: r => openRealtor(r.id), filters: [{ k: 'lvl', l: 'Level', o: ['Associate', 'Maverick'], get: r => r.level }], cols: [{ k: 'name', l: 'Realtor', r: r => `<div class="row">${avatar(r.name, 'sm')}<div class="cellmain"><b>${esc(r.name)}</b><span>${esc(r.code)}</span></div></div>`, x: r => r.name }, { k: 'level', l: 'Level', r: r => spill(r.level, r.level === 'Maverick' ? 'dark' : 'ok') }, { k: 'uplineName', l: 'Upline' }, { k: 'down', l: 'Downline', num: true }, { k: 'deals', l: 'Deals', num: true }, { k: 'value', l: 'Sales value', num: true, r: r => money(r.value) }, { k: 'comm', l: 'Commissions', num: true, r: r => money(r.comm) }] });
}
