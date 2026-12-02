'use strict';
/* Receivables (specification section 10): when a sale becomes income, receipts and the aging (20.8). Sales contracts live in Sales & CRM and Tri-Pay; a client's statement of account is on the client's profile in Customer Experience. */

const RV_SUBS = [{ k: 'clients', l: 'Clients' }, { k: 'invoices', l: 'Invoices' }, { k: 'receipts', l: 'Receipts' }, { k: 'refunds', l: 'Refunds' }, { k: 'aging', l: 'Aging' }];
const rvUI = () => (UI.rv = UI.rv || { clientId: '', saleId: '', from: '', to: today(), asAt: today() });

COLL.rvSettings = async () => !perm('accounting', 'view') ? [] : [{ id: 'rvs', ...(await API.get('/accounting/receivables/settings')) }];
COLL.rvContracts = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/receivables/contracts')).data.map(c => ({
  id: c.id, no: c.sale_no, clientId: c.client_id, client: c.client_name, plot: 'Plot ' + c.plot_number + ', ' + c.estate_name, status: c.status, price: naira(c.price_kobo), paid: naira(c.paid_kobo), held: naira(c.deposits_held_kobo),
  receivable: naira(c.receivable_kobo), recognised: !!c.recognised_at, recognisedAt: c.recognised_at ? day(c.recognised_at) : '', pct: c.commission_pct == null ? null : Number(c.commission_pct), accrued: naira(c.commission_accrued_kobo), cost: c.cost_kobo == null ? null : naira(c.cost_kobo), date: day(c.created_at), created: ms(c.created_at) }));
COLL.rvReceipts = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/receivables/receipts')).data.map(r => ({
  id: r.id, no: r.receipt_ref || r.external_ref, saleNo: r.sale_no, saleId: r.sale_id, client: r.client_name, amount: naira(r.amount_kobo), channel: r.channel, status: r.status, date: r.paid_on ? day(r.paid_on) : day(r.confirmed_at || new Date().toISOString()), bank: r.bank_name ? r.bank_code + ' · ' + r.bank_name : (r.bank_code || ''), ref: r.bank_reference || '', deposit: !!r.held_as_deposit }));
const rvSub = parts => RV_SUBS.some(s => s.k === parts) ? parts : 'receipts';
const rvAgingColl = () => accSpecColl('rvag:' + rvUI().asAt, '/accounting/receivables/aging', { as_at: rvUI().asAt });
function rvNeeds(sub) {
  const u = rvUI(); sub = rvSub(sub);
  const base = ['rvSettings', 'rvContracts', accChartColl(accFy())];
  if (sub === 'receipts') return base.concat('rvReceipts');
  if (sub === 'clients') return base;
  if (sub === 'invoices') return base.concat(['invoices', 'approvals', 'alTaxCodes']);
  if (sub === 'refunds') return base.concat(['saleRequests', 'sales', 'clients']);
  if (sub === 'aging') return base.concat(rvAgingColl());
  return base;
}
const rvStatus = c => !['active', 'completed'].includes(c.status) ? spill(c.status === 'revoked' ? 'Revoked' : c.status, 'bad') : c.recognised ? spill('Recognised', 'ok') : spill(c.held ? 'Deposits only' : 'Not yet recognised', 'warn');

function rvPage(sub) {
  sub = rvSub(sub); const S = DB.get('rvSettings', 'rvs');
  const note = S ? `<div class="alert info" style="margin-bottom:12px">${icon('scale', 'sm')}<span>A sale becomes income <b>${esc(S.label.toLowerCase())}</b>. Until then, money the client pays is held as a customer deposit (2030): <b>${money(naira(S.deposits_held_kobo))}</b> across ${S.unrecognised_sales} sale${S.unrecognised_sales === 1 ? '' : 's'}. ${perm('accounting', 'close') ? `<button class="btn sm" data-act="rv.mode" style="margin-left:8px">Change</button>` : ''}</span></div>` : '';
  const body = { clients: rvClients, invoices: rvInvoices, receipts: rvReceipts, refunds: rvRefunds, aging: rvAging }[sub]();
  return note + rvWaiting() + `<div class="fx-seg">${seg(RV_SUBS, sub, { base: 'accounting/receivables' })}</div>` + body;
}

ACT['rv.mode'] = () => { const S = DB.get('rvSettings', 'rvs'); openForm({ title: 'When is a sale income?', submit: 'Save', fields: [{ n: 'mode', l: 'A sale becomes income', t: 'select', req: true, blank: false, o: S.options.map(o => [o.value, o.label]), v: S.sale_recognition }, { n: 'h', t: 'html', html: () => '<p class="small muted">Until then, money a client pays is a customer deposit (2030), a liability: the company still owes them a plot. This applies to sales made from now on; sales already recognised stay as they are.</p>' }],
  onSubmit: v => { apiAct(() => API.put('/accounting/receivables/settings', { sale_recognition: v.mode }), { reload: ['rvSettings'], ok: 'Saved' }); } }); };


/* ---------- deposits waiting for allocation (only when the company records a sale as income at allocation) ---------- */
function rvWaiting() {
  const S = DB.get('rvSettings', 'rvs'); if (!S || S.sale_recognition !== 'allocation' || !accCan('post')) return '';
  const w = DB.q('rvContracts').filter(c => !c.recognised && ['active', 'completed'].includes(c.status));
  return `<div style="margin-bottom:12px">${card('Waiting for allocation', w.length ? `<table class="tbl"><thead><tr><th>Sale</th><th>Client</th><th>Plot</th><th class="num">Price</th><th class="num">Held as deposit</th><th></th></tr></thead><tbody>${w.map(c => `<tr><td>${esc(c.no)}</td><td>${esc(c.client)}</td><td>${esc(c.plot)}</td><td class="num">${money(c.price)}</td><td class="num">${money(c.held)}</td><td><button class="btn sm primary" data-act="rv.allocate" data-id="${c.id}">Allocate and record the sale</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Every sale is already recorded as income.</div>', { ic: 'clipboard' })}</div>`;
}
ACT['rv.allocate'] = el => { const c = DB.get('rvContracts', el.dataset.id); confirmDlg(`Record ${esc(c.no)} as a sale of ${money(c.price)}? ${c.held ? money(c.held) + ' held as a deposit becomes income. ' : ''}This cannot be edited afterwards, only reversed.`, () => {
  apiAct(() => API.post('/accounting/receivables/contracts/' + c.id + '/allocate', {}), { reload: ['rvContracts', 'rvSettings', accChartColl(accFy()), accSumColl(accFy()), 'journals', 'sales'], ok: 'Sale recorded' });
}, { title: 'Allocate and record the sale', yes: 'Record the sale' }); };


/* ---------- clients: what each one has bought, paid and still owes (a client's full statement is on their profile in Customer Experience) ---------- */
function rvClients() {
  const rows = () => { const m = new Map(); DB.q('rvContracts').filter(c => ['active', 'completed'].includes(c.status)).forEach(c => { const x = m.get(c.clientId) || { id: c.clientId, client: c.client, n: 0, price: 0, paid: 0, held: 0, owes: 0 }; x.n++; x.price += c.price; x.paid += c.paid; x.held += c.held; x.owes += Math.max(0, c.price - c.paid); m.set(c.clientId, x); }); return [...m.values()]; };
  return fxTable({ id: 'rvclients', title: 'Clients', rows, ph: 'Search clients', sort: { k: 'owes', dir: -1 }, onRow: c => openRvClient(c.id),
    filters: [{ k: 'owing', l: 'Balance', o: [['owing', 'Owes money'], ['clear', 'Fully paid']], get: c => c.owes > 0 ? 'owing' : 'clear' }],
    cols: [{ k: 'client', l: 'Client' }, { k: 'n', l: 'Contracts', num: true }, { k: 'price', l: 'Contract value', num: true, r: c => money(c.price), x: c => c.price }, { k: 'paid', l: 'Paid', num: true, r: c => money(c.paid), x: c => c.paid }, { k: 'held', l: 'Held as deposit', num: true, r: c => c.held ? money(c.held) : '–', x: c => c.held }, { k: 'owes', l: 'Owes', num: true, r: c => c.owes ? `<b>${money(c.owes)}</b>` : '–', x: c => c.owes }],
  }, { ic: 'users', pill: fxCount(rows().length, 'client', 'clients') });
}
function openRvClient(id) {
  const cs = DB.q('rvContracts').filter(c => c.clientId === id && ['active', 'completed'].includes(c.status)); if (!cs.length) return;
  openDrawer(() => ({ title: esc(cs[0].client),
    body: `${kv([['Contract value', money(sum(cs, c => c.price))], ['Paid', money(sum(cs, c => c.paid))], ['Still owed', `<b>${money(sum(cs, c => Math.max(0, c.price - c.paid)))}</b>`], ['Held as deposit', money(sum(cs, c => c.held))]])}
      <div class="sec"><h4>Contracts</h4><table class="tbl"><thead><tr><th>Sale</th><th>Plot</th><th class="num">Price</th><th class="num">Paid</th><th class="num">Balance</th><th></th></tr></thead><tbody>${cs.map(c => `<tr><td>${esc(c.no)}</td><td>${esc(c.plot)}</td><td class="num">${money(c.price)}</td><td class="num">${money(c.paid)}</td><td class="num">${money(Math.max(0, c.price - c.paid))}</td><td>${rvStatus(c)}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">The instalment schedule and the statement of account are on this client's profile in Customer Experience.</p>`,
    foot: `<button class="btn" data-act="ov.close">Close</button><a class="btn primary" href="#/cx/client/${esc(id)}" data-act="ov.close">Open the client's profile</a>` }), { wide: true });
}

/* ---------- invoices for one-off charges (documentation fee, survey fee, rent): the same invoices as in Finance ---------- */
function rvInvoices() { return perm('invoices', 'view') ? finInvoices() : emptyState('You do not have access to invoices.', 'receipt'); }

/* ---------- refunds and cancellations: asked for on the sale in Sales & CRM, approved, then paid; listed here so Finance sees what is owed back ---------- */
function rvRefunds() {
  const sales = DB.q('sales'); const rows = () => DB.q('saleRequests').filter(r => r.type === 'revocation').map(r => { const s = sales.find(x => x.id === r.saleId) || {}; return { ...r, saleNo: s.no || '', client: s.clientId ? ((DB.get('clients', s.clientId) || {}).name || '') : '' }; });
  return fxTable({ id: 'rvrefunds', title: 'Refunds and cancellations', rows, ph: 'Search refunds', sort: { k: 'ts', dir: -1 },
    filters: [{ k: 'status', l: 'Status', o: [...new Set(DB.q('saleRequests').filter(r => r.type === 'revocation').map(r => r.status))], get: r => r.status }],
    cols: [{ k: 'no', l: 'Request' }, { k: 'sale', l: 'Sale', r: r => `<div class="cellmain"><b>${esc(r.saleNo)}</b><span>${esc(r.client)}</span></div>`, x: r => r.saleNo }, { k: 'reason', l: 'Reason', r: r => esc(r.reason || '') }, { k: 'refund', l: 'Refund to client', num: true, r: r => money(r.refund), x: r => r.refund }, { k: 'charges', l: 'Charges kept', num: true, r: r => r.charges ? money(r.charges) : '–', x: r => r.charges || 0 }, { k: 'ts', l: 'Asked', r: r => fmtDate(day(r.ts)), sv: r => r.ts }, { k: 'status', l: 'Status', r: r => spill(capWords(String(r.status).replace(/_/g, ' '))), x: r => r.status }],
    empty: 'No sale has been cancelled or revoked yet.' }, { ic: 'receipt', pill: fxCount(rows().length, 'request', 'requests') }) + '<p class="small muted" style="margin-top:8px">A refund is asked for on the sale in Sales & CRM: the amount paid less the charges the contract allows. The Operations Director approves it, then Finance pays it from the bank chosen there.</p>';
}

/* ---------- receipts ---------- */
function rvReceipts() {
  const all = DB.q('rvReceipts');
  return fxTable({
    id: 'rvrcpt', title: 'Receipts', rows: () => DB.q('rvReceipts'), ph: 'Search receipts', sort: { k: 'date', dir: -1 }, onRow: r => openReceipt(r.id),
    filters: [{ k: 'status', l: 'Status', o: [['confirmed', 'Confirmed'], ['pending', 'Awaiting approval'], ['rejected', 'Rejected']], get: r => r.status }],
    tools: accCan('post') ? `<button class="btn sm primary" data-act="rv.receipt">${icon('plus', 'sm')} Record receipt</button>` : '',
    cols: [{ k: 'no', l: 'Receipt' }, { k: 'date', l: 'Date', r: r => fmtDate(r.date), x: r => r.date }, { k: 'client', l: 'Client', r: r => `<div class="cellmain"><b>${esc(r.client)}</b><span>${esc(r.saleNo)}</span></div>`, x: r => r.client }, { k: 'amount', l: 'Amount', num: true, r: r => money(r.amount), x: r => r.amount },
      { k: 'bank', l: 'Bank', r: r => esc(r.bank) + (r.ref ? `<div class="small muted">${esc(r.ref)}</div>` : ''), x: r => r.bank }, { k: 'deposit', l: 'Held as', r: r => r.status === 'confirmed' ? (r.deposit ? spill('Deposit', 'warn') : spill('Receivable', 'ok')) : '', x: r => r.deposit ? 'Deposit' : 'Receivable' },
      { k: 'status', l: 'Status', r: r => spill(r.status === 'confirmed' ? 'Confirmed' : r.status === 'pending' ? 'Awaiting approval' : 'Rejected', r.status === 'confirmed' ? 'ok' : r.status === 'pending' ? 'warn' : 'bad'), x: r => r.status },
      { k: 'a', l: '', r: r => r.status !== 'confirmed' ? '' : `<button class="btn sm ghost" data-act="rv.rpdf" data-id="${r.id}" data-no="${esc(r.no || 'receipt')}">${icon('download', 'sm')} PDF</button>` + (accCan('post') ? ` <button class="btn sm ghost" data-act="rv.rmail" data-id="${r.id}">Email to client</button>` : ''), x: () => '' }],
  }, { ic: 'receipt', pill: fxCount(all.length, 'receipt', 'receipts') });
}
ACT['rv.receipt'] = () => {
  const sales = DB.q('rvContracts').filter(c => ['active'].includes(c.status) && c.price - c.paid > 0); if (!sales.length) return toast('There is no contract waiting for money.', 'warn');
  const banks = (DB.q(accChartColl(accFy())) || []).filter(a => ['bank', 'cash'].includes(a.sub_type));
  openForm({ title: 'Record receipt', submit: 'Record receipt', fields: [{ n: 'sale', l: 'Client and contract', t: 'select', req: true, blank: false, o: sales.map(c => [c.id, c.client + ' · ' + c.no + ' · owes ' + money(c.price - c.paid)]) }, { n: 'amount', l: 'Amount (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'date', l: 'Date received', t: 'date', req: true, v: today(), half: true },
    { n: 'bank', l: 'Bank it entered', t: 'select', req: true, o: banks.map(b => [b.code, b.code + ' · ' + b.name]), half: true, ph: 'Choose the bank' }, { n: 'ref', l: 'Bank reference', half: true }, { n: 'proof', l: 'Proof (teller, transfer confirmation)', t: 'file', accept: 'image/*,application/pdf' },
    { n: 'h', t: 'html', html: () => '<p class="small muted">It is applied to the oldest unpaid instalment first. A second officer approves it, then an official receipt number is issued.</p>' }],
    onSubmit: v => { const b = banks.find(x => x.code === v.bank); apiAct(async () => API.post('/finance/offline-payments', { sale_id: v.sale, amount_kobo: kobo(v.amount), channel: b && b.sub_type === 'cash' ? 'cash' : 'bank_lodgement', paid_on: v.date, bank_code: v.bank, bank_reference: v.ref || undefined, proof_file: v.proof ? await finUpload(v.proof, v.proof_name) : undefined }), { reload: ['rvReceipts', 'payments', 'approvals'], ok: 'Receipt recorded. A second officer must approve it.' }); } });
};

/* One receipt: its figures, the official receipt as PDF, and the proof that came with it (a teller, a credit alert, the client's transfer receipt). */
function openReceipt(id) {
  openDrawer(() => {
    const r = DB.get('rvReceipts', id); if (!r) return null;
    return { title: esc(r.no || 'Receipt') + ' · ' + esc(r.client),
      body: `<div class="row" style="margin-bottom:12px">${spill(r.status === 'confirmed' ? 'Confirmed' : r.status === 'pending' ? 'Awaiting approval' : capWords(r.status))}${r.deposit ? '<span class="tag">Held as a deposit</span>' : ''}</div>${kv([['Client', esc(r.client)], ['Contract', esc(r.saleNo || '—')], ['Date', fmtDate(r.date)], ['Amount', money(r.amount)], ['Paid into', esc(r.bank || '—')], ['Bank reference', esc(r.ref || '—')], ['Method', esc(capWords(String(r.channel || '—').replace(/_/g, ' ')))]])}` + xpAttachBlock('client_receipt', id),
      foot: (r.status === 'confirmed' ? `<button class="btn" data-act="rv.rpdf" data-id="${r.id}" data-no="${esc(r.no || 'receipt')}">${icon('download', 'sm')} PDF</button>` + (accCan('post') ? `<button class="btn" data-act="rv.rmail" data-id="${r.id}">Email to client</button>` : '') : '') + '<button class="btn" data-act="ov.close">Close</button>' };
  }, { wide: true });
}
ACT['rv.rpdf'] = el => rdSave('/accounting/receivables/receipts/' + el.dataset.id + '/pdf', {}, el.dataset.no + '.pdf');
ACT['rv.rmail'] = el => confirmDlg('Email the official receipt to the client as a PDF?', () => { apiAct(() => API.post('/accounting/receivables/receipts/' + el.dataset.id + '/email'), { ok: 'Receipt queued for the client' }); }, { title: 'Email receipt', yes: 'Send' });
const rvSet = (k, v) => { rvUI()[k] = v; render(); };

/* ---------- aging ---------- */
function rvAging() {
  const u = rvUI(); const k = rvAgingColl(); const R = DB.get(k, k);
  const bar = `<div class="row wrap fx-bar"><label class="chip">As at <input type="date" value="${u.asAt}" data-on="rv.asat"></label><span class="sp"></span><button class="btn sm" data-act="rep.print">${icon('download', 'sm')} Print / save as PDF</button></div>`;
  if (!R) return bar + emptyState('The aging could not be loaded.', 'clock'); const d = R.d; const T = d.totals; const m = x => x ? xpMoney(x) : '–';
  const check = d.matches_ledger ? `<div class="alert ok" style="margin-bottom:12px">The total agrees with account ${d.ledger_account} on the balance sheet (${xpMoney(d.ledger_balance_kobo)}).</div>` : `<div class="alert bad" style="margin-bottom:12px"><b>The aging differs from account ${d.ledger_account} by ${xpMoney(Math.abs(d.difference_kobo))}.</b> The ledger holds ${xpMoney(d.ledger_balance_kobo)}; the clients' unpaid items add up to ${xpMoney(T.total_kobo)}. A manual journal on the account, or a balance with no contract behind it, is the usual cause.</div>`;
  return bar + `<div class="card fx-stmt fx-rep"><div class="fx-cap"><b>${esc(company().name)}</b><div><h3>Receivables Aging</h3>As at ${fmtDate(d.as_at)}</div><div class="small muted">All amounts in Nigerian Naira (₦)</div></div>${check}
    <table class="tbl"><thead><tr><th>Client</th><th class="num">Not yet due</th><th class="num">1–30 days</th><th class="num">31–60</th><th class="num">61–90</th><th class="num">Over 90</th><th class="num">Total</th></tr></thead><tbody>
    ${d.rows.map(r => `<tr><td>${esc(r.client)}<div class="small muted">${esc(r.refs.slice(0, 3).join(', '))}</div></td><td class="num">${m(r.current)}</td><td class="num">${m(r.d30)}</td><td class="num">${m(r.d60)}</td><td class="num">${m(r.d90)}</td><td class="num">${m(r.over90)}</td><td class="num">${xpMoney(r.total_kobo)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Nobody owes the company anything on this date.</td></tr>'}
    <tr class="sub"><th>Total</th><th class="num">${m(T.current)}</th><th class="num">${m(T.d30)}</th><th class="num">${m(T.d60)}</th><th class="num">${m(T.d90)}</th><th class="num">${m(T.over90)}</th><th class="num">${xpMoney(T.total_kobo)}</th></tr></tbody></table></div>`;
}
ACT['rv.asat'] = el => rvSet('asAt', el.value);
