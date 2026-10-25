'use strict';
/* DSH-04: filters by date range, estate, department and officer, with export */
function dashFilter() { return { from: '', to: '', estate: '', officer: '', dept: '', ...(UI.dsh || {}) }; }
function dashFiltered() {
  const f = dashFilter(); const from = f.from || monthKey(today()) + '-01', to = f.to || today();
  const sales = DB.q('sales').filter(s => !['revoked', 'expired'].includes(s.status) && s.date >= from && s.date <= to && (!f.estate || s.estateId === f.estate) && (!f.officer || s.officer === f.officer) && (!f.dept || userById(s.officer)?.dept === f.dept));
  const pays = DB.q('payments').filter(p => p.status === 'confirmed' && p.date >= from && p.date <= to).filter(p => { const s = DB.get('sales', p.saleId); return s && (!f.estate || s.estateId === f.estate) && (!f.officer || s.officer === f.officer) && (!f.dept || userById(s.officer)?.dept === f.dept); });
  return { from, to, sales, pays };
}
function dashFilterCard() {
  const f = dashFilter(); const d = dashFiltered();
  const rows = d.sales.map(s => ({ no: s.no, date: s.date, client: DB.get('clients', s.clientId)?.name || '', estate: estateOf(s.estateId)?.name || '', officer: userName(s.officer), total: s.total, paid: s.paid, balance: saleBalance(s) }));
  const cols = [{ l: 'Sale', x: r => r.no }, { l: 'Date', x: r => r.date }, { l: 'Client', x: r => r.client }, { l: 'Estate', x: r => r.estate }, { l: 'Officer', x: r => r.officer }, { l: 'Total', x: r => r.total }, { l: 'Paid', x: r => r.paid }, { l: 'Balance', x: r => r.balance }];
  const filtered = !!(f.from || f.to || f.estate || f.officer || f.dept);
  return card('Filter the figures', `<div class="row wrap dfilter"><label class="chip"><span class="small muted">From</span><input type="date" value="${d.from}" data-on="dsh.set" data-k="from" aria-label="From date"></label><label class="chip"><span class="small muted">To</span><input type="date" value="${d.to}" data-on="dsh.set" data-k="to" aria-label="To date"></label><label class="chip"><select data-on="dsh.set" data-k="estate" aria-label="Estate">${opts(DB.q('estates').map(e => [e.id, e.name]), f.estate, 'All estates')}</select></label><label class="chip"><select data-on="dsh.set" data-k="dept" aria-label="Department">${opts(DB.q('depts').map(x => x.name), f.dept, 'All departments')}</select></label><label class="chip"><select data-on="dsh.set" data-k="officer" aria-label="Officer">${opts(salesOfficers().map(u => [u.id, u.name]), f.officer, 'All officers')}</select></label>${filtered ? `<button type="button" class="btn sm ghost" data-act="dsh.reset">${icon('refresh', 'sm')} Reset</button>` : ''}</div><div class="fstats"><div><b>${d.sales.length}</b><span>Sales in range</span></div><div><b>${moneyShort(sum(d.sales, s => s.total))}</b><span>Contract value</span></div><div><b>${moneyShort(sum(d.pays, p => p.amount))}</b><span>Collected in range</span></div><div><b>${moneyShort(sum(d.sales, s => saleBalance(s)))}</b><span>Balance on these sales</span></div></div>`, { ic: 'filter', acts: exportBtn('Dashboard figures ' + d.from + ' to ' + d.to, cols, () => rows) });
}
ACT['dsh.reset'] = () => { UI.dsh = {}; render(); };
ACT['dsh.set'] = el => { UI.dsh = { ...dashFilter(), [el.dataset.k]: el.value }; render(); };
