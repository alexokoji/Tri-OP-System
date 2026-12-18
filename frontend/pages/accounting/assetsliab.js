'use strict';
/* Assets overview, Inventory (plots and estate development), Liabilities and loans, tax codes (specification sections 12.1, 13, 14, 17). */

COLL.alAssetsOv = async () => !perm('accounting', 'view') ? [] : [{ id: 'alao', ...(await API.get('/accounting/assets-overview')) }];
COLL.alPlots = async () => !perm('accounting', 'view') ? [] : [{ id: 'alpl', ...(await API.get('/accounting/inventory/plots')) }];
COLL.alDev = async () => !perm('accounting', 'view') ? [] : [{ id: 'aldv', ...(await API.get('/accounting/inventory/development')) }];
COLL.alLiab = async () => !perm('accounting', 'view') ? [] : [{ id: 'allb', ...(await API.get('/accounting/liabilities')) }];
COLL.alLoans = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/loans')).data.map(l => ({ id: l.id, no: l.loan_no, lender: l.lender, principal: naira(l.principal_kobo), rate: l.annual_rate_pct, months: l.months, monthly: naira(l.monthly_payment_kobo), outstanding: naira(l.outstanding_kobo), nextDue: l.next_due || '', paid: l.paid_count, status: l.status, start: day(l.start_date) }));
COLL.alTaxCodes = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/tax-codes')).data;
COLL.alEstates = async () => !perm('accounting', 'view') ? [] : [{ id: 'ales', ...(await API.get('/accounting/inventory/estates')) }];
const alNeeds = tab => ({ assets: ['alAssetsOv'], tax: ['alTaxCodes'], inventory: ['alEstates', 'alPlots', 'alDev'], liabilities: ['alLiab', 'alLoans', accChartColl(accFy())] }[tab] || []);
const alM = k => xpMoney(k);

/* ---------- assets overview, shown above the fixed asset register ---------- */
function alAssetsOverview() {
  const O = DB.get('alAssetsOv', 'alao'); if (!O) return '';
  return `<section class="card" style="margin-bottom:14px"><div class="ch"><span class="ci">${icon('building')}</span><h3>Assets at a glance</h3><span class="sp"></span><span class="small muted">as at ${fmtDate(O.as_at)}</span></div>
    <table class="tbl fx-rep"><thead><tr><th>Group</th><th>Accounts shown</th><th class="num">Balance</th></tr></thead><tbody>${O.groups.map(g => `<tr><td><b>${esc(g.label)}</b></td><td class="small muted">${esc(g.note)}${g.accounts.length ? '<div>' + g.accounts.map(a => `<a href="#" data-act="acc.ledger" data-id="${a.code}">${esc(a.code)} ${esc(a.name)}</a> ${alM(a.balance_kobo)}`).join(' · ') + '</div>' : ''}</td><td class="num">${alM(g.total_kobo)}</td></tr>`).join('')}
    <tr class="sub"><th colspan="2">Total assets</th><th class="num">${alM(O.total_kobo)}</th></tr></tbody></table></section>`;
}

/* ---------- inventory ---------- */
const AL_INV = [{ k: 'position', l: 'Estate position' }, { k: 'plots', l: 'Plots held for sale' }, { k: 'development', l: 'Estate development in progress' }];
function alInventory(sub) {
  sub = AL_INV.some(s => s.k === sub) ? sub : 'position';
  return `<div class="fx-seg">${seg(AL_INV, sub, { base: 'accounting/inventory' })}</div>` + (sub === 'position' ? alPosition() : sub === 'plots' ? alPlots() : alDevelopment());
}
/* ---------- estate position: the accountant's inventory dashboard ---------- */
function alPosition() {
  const E = DB.get('alEstates', 'ales'); if (!E) return emptyState('The estate position could not be loaded.', 'building');
  const T = E.totals, mt = E.data.filter(e => e.terms_missing).length;
  const tiles = `<div class="grid g5 fx-tiles">${[['building', 'Estates', T.estates, T.selling + ' selling, ' + T.sold_out + ' sold out'], ['layers', 'Total plots', T.total_plots, T.plots_sold + ' sold, ' + T.plots_remaining + ' left'], ['chart', 'Sold', T.total_plots ? Math.round(T.plots_sold * 100 / T.total_plots) + '%' : '0%', 'of all plots'],
    ['wallet', 'Realised', moneyShort(naira(T.realised_kobo)), 'Value of plots sold'], ['scale', 'Unrealised', moneyShort(naira(T.unrealised_kobo)), 'Unsold plots at market price'], ['percent', 'Discounted', moneyShort(naira(T.discount_kobo)), 'Given away off list price'],
    ['clock', 'Receivable', moneyShort(naira(T.receivable_kobo)), 'Still owed by instalment clients'], ['users', 'Payable to landlords', moneyShort(naira(T.payable_to_landlords_kobo)), 'On plots not yet sold'], ['check', 'Remitted to landlords', moneyShort(naira(T.remitted_kobo)), 'Paid so far']].map(([ic, title, value, sub]) => tile({ ic, title, value, sub })).join('')}</div>`;
  const hint = mt ? `<div class="alert info" style="margin-bottom:12px"><b>${mt} estate${mt === 1 ? ' has' : 's have'} no base price yet.</b> Enter each estate's base price and agent fee (Edit terms) so the amount payable to landlords can be worked out.</div>` : '';
  const can = accCan('post');
  const m = (key, l) => ({ k: key, l, num: true, r: e => alM(e[key]), x: e => naira(e[key]) });
  return tiles + hint + fxTable({ id: 'alest', title: 'Estate inventory', rows: () => DB.get('alEstates', 'ales').data.map(e => ({ id: e.estate_id, ...e })), ph: 'Search estates', ps: 20, sort: { k: 'name', dir: 1 }, empty: 'No estates yet.',
    cols: [{ k: 'name', l: 'Estate', r: e => '<b>' + esc(e.name) + '</b>' + (e.location ? '<div class="small muted">' + esc(e.location) + '</div>' : '') }, { k: 'status', l: 'Status', r: e => spill(e.status === 'sold_out' ? 'Sold out' : e.status === 'closed' ? 'Closed' : 'Selling'), x: e => e.status },
      { k: 'total_plots', l: 'Total plots', num: true }, m('base_price_kobo', 'Base price'), m('agent_fee_kobo', 'Agent fee'), m('total_price_kobo', 'Total price'), m('market_price_kobo', 'Market price'),
      { k: 'plots_sold', l: 'Plots sold', num: true }, { k: 'plots_remaining', l: 'Plots left', num: true }, m('realised_kobo', 'Amount realised'), m('outright_kobo', 'Outright payment'), m('instalment_kobo', 'Instalment payment'), m('discount_kobo', 'Discounted amount'),
      m('unrealised_kobo', 'Balance remaining (unrealised)'), m('receivable_kobo', 'Receivable (instalment clients)'), m('remitted_kobo', 'Remitted to landlord'), m('payable_to_landlords_kobo', 'Payable to landlords'),
      { k: 'a', l: '', r: e => can ? `<button class="btn sm" data-act="al.terms" data-id="${e.estate_id}">Edit terms</button>` : '' }] }, { ic: 'building', pill: fxCount(E.data.length, 'estate', 'estates') }) +
    `<div class="alert info" style="margin-top:12px"><b>How these are worked out.</b> Amount realised is the value of the plots sold. Receivable is what instalment clients still owe on them. Unrealised is the unsold plots at market price. Payable to landlords is the base price of each unsold plot. Remitted to landlord is what has been paid out through account 2070 (Landlord Payable): use Record payment, charge 2070 and pick the estate.</div>`;
}
ACT['al.terms'] = el => { const e = DB.get('alEstates', 'ales').data.find(x => x.estate_id === el.dataset.id); if (!e) return;
  openForm({ title: 'Estate terms: ' + e.name, submit: 'Save', fields: [
    { n: 'base', l: 'Base price per plot (₦), what the landlord is paid', t: 'number', v: e.base_price_kobo == null ? '' : e.base_price_kobo / 100 },
    { n: 'fee', l: 'Agent fee per plot (₦)', t: 'number', v: e.agent_fee_kobo == null ? '' : e.agent_fee_kobo / 100 },
    { n: 'landlord', l: 'Landlord', t: 'text', v: e.landlord_name || '' }],
    onSubmit: v => { const kobo = x => x === '' || x == null ? null : Math.round(Number(x) * 100);
      apiAct(() => API.put('/accounting/inventory/estates/' + e.estate_id + '/terms', { base_price_kobo: kobo(v.base), agent_fee_kobo: kobo(v.fee), landlord_name: (v.landlord || '').trim() || null }), { reload: ['alEstates'], ok: 'Terms saved' }); } }); };
function alPlots() {
  const P = DB.get('alPlots', 'alpl'); if (!P) return emptyState('The plots could not be loaded.', 'building');
  const ctl = P.control.ok ? `<div class="alert ok" style="margin-bottom:12px">The plot register (${alM(P.control.register_total_kobo)}) agrees with account 1200 Inventory.</div>` : `<div class="alert bad" style="margin-bottom:12px"><b>The plot register differs from account 1200 by ${alM(Math.abs(P.control.difference_kobo))}.</b> The plots hold ${alM(P.control.register_total_kobo)}; the ledger holds ${alM(P.control.ledger_1200_kobo)}. Plots with no cost, or a cost entered without a journal, are the usual cause.</div>`;
  const est = fxTable({ id: 'alpe', title: 'By estate', rows: () => DB.get('alPlots', 'alpl').by_estate.map(e => ({ id: e.estate_id, ...e })), ph: 'Search estates', ps: 8, cols: [{ k: 'estate', l: 'Estate' }, { k: 'plots', l: 'Plots', num: true }, { k: 'costed', l: 'With a cost', num: true }, { k: 'held_cost_kobo', l: 'Cost held', num: true, r: e => alM(e.held_cost_kobo), x: e => naira(e.held_cost_kobo) }, { k: 'price_kobo', l: 'Selling prices', num: true, r: e => alM(e.price_kobo), x: e => naira(e.price_kobo) }] }, { ic: 'building' });
  const plots = fxTable({ id: 'alpl', title: 'Plots', rows: () => DB.get('alPlots', 'alpl').data, ph: 'Search plots', sort: { k: 'estate', dir: 1 }, ps: 15,
    filters: [{ k: 'st', l: 'Status', o: [['available', 'Available'], ['reserved', 'Reserved'], ['allocated', 'Allocated'], ['fully_paid', 'Fully paid'], ['documented', 'Documented']], get: p => p.status }],
    cols: [{ k: 'estate', l: 'Estate' }, { k: 'plot_number', l: 'Plot' }, { k: 'size_sqm', l: 'Size (sqm)', num: true }, { k: 'status', l: 'Status', r: p => spill(p.status.replace('_', ' ')), x: p => p.status }, { k: 'cost_kobo', l: 'Cost', num: true, r: p => p.cost_kobo == null ? '<span class="muted">not set</span>' : alM(p.cost_kobo), x: p => p.cost_kobo == null ? '' : naira(p.cost_kobo) }, { k: 'price_kobo', l: 'Selling price', num: true, r: p => alM(p.price_kobo), x: p => naira(p.price_kobo) }, { k: 'client', l: 'Client', r: p => esc(p.client || '') }] }, { ic: 'building', pill: fxCount(P.data.length, 'plot', 'plots') });
  return ctl + est + plots;
}
function alDevelopment() {
  const D = DB.get('alDev', 'aldv'); if (!D) return emptyState('Could not be loaded.', 'building');
  const note = D.untagged_kobo ? `<div class="alert bad" style="margin-bottom:12px"><b>${alM(D.untagged_kobo)} in 1210 has no estate on it.</b> Estate spending must be tagged to its estate so its cost can be spread over the plots.</div>` : '';
  return note + `<div class="alert info" style="margin-bottom:12px">All spending on an estate that is still being developed is tagged to it and collected in 1210. When the phase is ready, spread the cost over its plots: the total moves from 1210 to 1200 Inventory, and each plot gets its cost.</div>` +
    fxTable({ id: 'aldev', title: 'Estate development in progress', rows: () => DB.get('alDev', 'aldv').data.map(e => ({ id: e.estate_id, ...e })), ph: 'Search estates', sort: { k: 'balance_kobo', dir: -1 }, empty: 'Nothing is being developed. Spending paid from a development bank and charged to 1210 shows here.',
      cols: [{ k: 'estate', l: 'Estate' }, { k: 'spent_kobo', l: 'Spent', num: true, r: e => alM(e.spent_kobo), x: e => naira(e.spent_kobo) }, { k: 'allocated_kobo', l: 'Already spread', num: true, r: e => alM(e.allocated_kobo), x: e => naira(e.allocated_kobo) }, { k: 'balance_kobo', l: 'Waiting to be spread', num: true, r: e => `<b>${alM(e.balance_kobo)}</b>`, x: e => naira(e.balance_kobo) }, { k: 'plots', l: 'Plots', num: true, r: e => e.uncosted + ' of ' + e.plots + ' without a cost', x: e => e.plots },
        { k: 'a', l: '', r: e => accCan('post') && e.balance_kobo > 0 && e.uncosted ? `<button class="btn sm primary" data-act="al.allocate" data-id="${e.estate_id}">Allocate cost to plots</button>` : '' }] }, { ic: 'hammer', pill: fxCount(D.data.length, 'estate', 'estates') });
}
ACT['al.allocate'] = el => { const e = DB.get('alDev', 'aldv').data.find(x => x.estate_id === el.dataset.id);
  openForm({ title: 'Allocate cost to plots: ' + e.estate, submit: 'Allocate', fields: [{ n: 'h', t: 'html', html: () => `<p class="small muted">${alM(e.balance_kobo)} will be spread over the ${e.uncosted} plots that have no cost yet. Equal split is the total divided by the number of plots; by size gives bigger plots more. This moves the amount from 1210 to 1200 and cannot be edited afterwards, only reversed.</p>` }, { n: 'method', l: 'Spread', t: 'select', req: true, blank: false, o: [['equal', 'Equally over the plots'], ['size', 'By plot size']], v: 'equal' }],
    onSubmit: v => { apiAct(() => API.post('/accounting/inventory/estates/' + e.estate_id + '/allocate', { method: v.method }), { reload: ['alDev', 'alPlots', accChartColl(accFy()), accSumColl(accFy()), 'journals', 'rvContracts'], ok: r => r ? alM(r.total_kobo) + ' spread over ' + r.plots + ' plots: ' + alM(r.per_plot_kobo) + ' each' : 'Done' }); } }); };

/* ---------- liabilities and loans ---------- */
function alLiabilities() {
  const L = DB.get('alLiab', 'allb'); if (!L) return emptyState('The liabilities could not be loaded.', 'scale');
  const row = r => `<tr class="clk" data-act="acc.ledger" data-id="${r.code}"><td>${r.code} · ${esc(r.name)}</td><td class="small muted">${esc(r.source)}</td><td class="num">${alM(r.balance_kobo)}</td></tr>`;
  const card = `<section class="card" style="margin-bottom:14px"><div class="ch"><span class="ci">${icon('scale')}</span><h3>Everything the company owes</h3><span class="sp"></span><span class="small muted">as at ${fmtDate(L.as_at)}</span></div>
    <table class="tbl fx-rep"><thead><tr><th>Liability</th><th>Where the entries come from</th><th class="num">Balance</th></tr></thead><tbody>
    <tr><th colspan="3">Current liabilities (due within 12 months)</th></tr>${L.current.map(row).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}<tr class="sub"><td colspan="2">Total current liabilities</td><td class="num">${alM(L.total_current_kobo)}</td></tr>
    <tr><th colspan="3">Non-current liabilities</th></tr>${L.non_current.map(row).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}<tr class="sub"><th colspan="2">Total liabilities</th><th class="num">${alM(L.total_kobo)}</th></tr></tbody></table></section>`;
  const loans = fxTable({ id: 'alloans', title: 'Loans', rows: () => DB.q('alLoans'), ph: 'Search loans', sort: { k: 'start', dir: -1 }, onRow: l => openLoan(l.id), empty: 'No loan recorded yet.',
    tools: accCan('post') ? `<button class="btn sm primary" data-act="al.loan.new">${icon('plus', 'sm')} Add loan</button>` : '',
    cols: [{ k: 'no', l: 'Loan' }, { k: 'lender', l: 'Lender' }, { k: 'principal', l: 'Amount', num: true, r: l => money(l.principal), x: l => l.principal }, { k: 'rate', l: 'Rate', num: true, r: l => l.rate + '%' }, { k: 'monthly', l: 'Monthly payment', num: true, r: l => money(l.monthly), x: l => l.monthly }, { k: 'outstanding', l: 'Still owed', num: true, r: l => money(l.outstanding), x: l => l.outstanding }, { k: 'nextDue', l: 'Next due', r: l => l.nextDue ? fmtDate(l.nextDue) : '—' }] }, { ic: 'scale', pill: fxCount(DB.q('alLoans').length, 'loan', 'loans') });
  return card + loans;
}
ACT['al.loan.new'] = () => {
  const banks = (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank').map(b => [b.code, b.code + ' · ' + b.name]);
  openForm({ title: 'Add a loan', submit: 'Add loan', vals: { funding: 'bank' }, fields: [{ n: 'lender', l: 'Lender', req: true }, { n: 'amount', l: 'Amount borrowed (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'start', l: 'Start date', t: 'date', req: true, v: today(), half: true }, { n: 'rate', l: 'Interest rate (% a year)', t: 'number', req: true, min: 0, max: 100, step: '0.01', half: true }, { n: 'months', l: 'Number of months', t: 'number', req: true, min: 1, max: 600, half: true },
    { n: 'funding', l: 'How the money came in', t: 'select', req: true, blank: false, o: [['bank', 'Paid into a bank account'], ['opening', 'Already on the books (opening balance)'], ['none', 'Register only, no entry']], v: 'bank', reform: true }, { n: 'bank', l: 'Bank it was paid into', t: 'select', o: banks, show: v => v.funding === 'bank' },
    { n: 'h', t: 'html', html: () => '<p class="small muted">The monthly payment is worked out so the loan is repaid in the number of months. Each payment is split into interest (a finance cost) and principal (reduces the loan).</p>' }],
    onSubmit: v => { if (v.funding === 'bank' && !v.bank) { toast('Choose the bank the loan was paid into.', 'warn'); return false; } apiAct(() => API.post('/accounting/loans', { lender: v.lender, principal_kobo: kobo(v.amount), start_date: v.start, annual_rate_pct: Number(v.rate), months: Number(v.months), funding: v.funding, funded_to_code: v.funding === 'bank' ? v.bank : undefined }), { reload: ['alLoans', 'alLiab', accChartColl(accFy()), accSumColl(accFy()), 'journals'], ok: 'Loan added' }); } });
};
async function openLoan(id) {
  let d; try { d = await API.get('/accounting/loans/' + id); } catch (e) { return toast(e.message, 'bad'); }
  openDrawer(() => ({ title: esc(d.loan_no) + ' · ' + esc(d.lender), body: `${kv([['Amount', `<b>${xpMoney(d.principal_kobo)}</b>`], ['Interest', d.annual_rate_pct + '% a year'], ['Term', d.months + ' months from ' + fmtDate(day(d.start_date))], ['Monthly payment', xpMoney(d.monthly_payment_kobo)], ['Still owed', `<b>${xpMoney(d.outstanding_kobo)}</b>`]])}
    <div class="sec"><h4>Repayment schedule</h4><table class="tbl"><thead><tr><th>#</th><th>Due</th><th class="num">Interest</th><th class="num">Principal</th><th class="num">Payment</th><th></th></tr></thead><tbody>${d.schedule.map(s => `<tr><td>${s.seq}</td><td>${fmtDate(s.due_date)}</td><td class="num">${xpMoney(s.interest_kobo)}</td><td class="num">${xpMoney(s.principal_kobo)}</td><td class="num">${xpMoney(s.total_kobo)}</td><td>${s.paid_on ? spill('Paid ' + fmtDate(s.paid_on), 'ok') : s.repay_status === 'pending' ? spill('Waiting for approval', 'warn') : s.repay_status ? spill(s.repay_status === 'returned' ? 'Returned' : 'Rejected', 'bad') : ''}</td></tr>`).join('')}</tbody></table></div>`,
    foot: accCan('post') && d.status === 'active' ? `<button class="btn primary" data-act="al.repay" data-id="${id}">Request next instalment payment</button>` : '<button class="btn" data-act="ov.close">Close</button>' }), { wide: true });
}
ACT['al.repay'] = el => { const banks = (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank').map(b => [b.code, b.code + ' · ' + b.name]);
  openForm({ title: 'Pay the next instalment', submit: 'Send for approval', fields: [{ n: 'bank', l: 'Paid from', t: 'select', req: true, o: banks, ph: 'Choose the bank' }, { n: 'on', l: 'Date', t: 'date', req: true, v: today() }, { n: 'h', t: 'html', html: () => '<p class="small muted">A second person must approve this before anything is posted. Then the principal reduces the loan, the interest is a finance cost, and the whole payment leaves the bank.</p>' }],
    onSubmit: v => { apiAct(() => API.post('/accounting/loans/' + el.dataset.id + '/repay', { paid_from_code: v.bank, paid_on: v.on }), { reload: ['alLoans', 'alLiab', accChartColl(accFy()), accSumColl(accFy()), 'journals'], ok: 'Sent for approval. It posts once a second person approves it' }).then(r => { if (r) { closeAllOverlays(); openLoan(el.dataset.id); } }); } }); };

/* ---------- tax codes, shown under the VAT and WHT schedules ---------- */
function alTaxCodes() {
  const T = DB.q('alTaxCodes'); if (!T.length) return '';
  const rows = T.map(t => `<tr><td>${esc(t.name)}</td><td>${esc(t.kind.toUpperCase())}</td><td class="num">${t.rate_pct}%</td><td>${esc(t.account_code)}</td><td>${fmtDate(t.start_date)}</td><td>${t.end_date ? fmtDate(t.end_date) : '<span class="pill ok">Current</span>'}</td></tr>`).join('');
  return `<section class="card" style="margin-top:14px"><div class="ch"><span class="ci">${icon('receipt')}</span><h3>Tax codes</h3><span class="sp"></span>${perm('accounting', 'close') ? `<button class="btn sm" data-act="al.taxrate">Change a rate</button>` : ''}</div><p class="small muted" style="margin:0 0 8px">The rates are data, not code. When a rate changes, add the new one with its start date; the old one ends the day before.</p>
    <table class="tbl"><thead><tr><th>Code</th><th>Tax</th><th class="num">Rate</th><th>Account</th><th>From</th><th>To</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}
ACT['al.taxrate'] = () => { const T = DB.q('alTaxCodes').filter(t => !t.end_date);
  openForm({ title: 'Change a tax rate', submit: 'Save', fields: [{ n: 'name', l: 'Tax code', t: 'select', req: true, blank: false, o: T.map(t => [t.name, t.name + ' (now ' + t.rate_pct + '%)']) }, { n: 'rate', l: 'New rate (%)', t: 'number', req: true, min: 0, max: 100, step: '0.001', half: true }, { n: 'start', l: 'Starts on', t: 'date', req: true, v: today(), half: true }],
    onSubmit: v => { const t = T.find(x => x.name === v.name); apiAct(() => API.post('/accounting/tax-codes', { name: t.name, kind: t.kind, rate_pct: Number(v.rate), account_code: t.account_code, start_date: v.start }), { reload: ['alTaxCodes', 'taxSched'], ok: 'New rate saved' }); } }); };

/* ---------- payroll: mark salaries as paid ---------- */
ACT['pay.paid'] = el => { const p = DB.get('payrollJournals', el.dataset.id); const banks = (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank').map(b => [b.code, b.code + ' · ' + b.name]);
  openForm({ title: 'Salaries paid: ' + monthLabel(p.month), submit: 'Pay and post', fields: [{ n: 'h', t: 'html', html: () => `<p class="small muted">${money(p.net)} of net pay is owed to staff (2060). This clears it against the bank.</p>` }, { n: 'bank', l: 'Paid from', t: 'select', req: true, blank: false, o: banks }],
    onSubmit: v => { apiAct(() => API.post('/accounting/payroll-journals/' + p.id + '/pay', { paid_from_code: v.bank }), { reload: ['payrollJournals', accChartColl(accFy()), accSumColl(accFy()), 'journals'], ok: 'Salaries paid and posted' }).then(r => { if (r) closeAllOverlays(); }); } }); };
