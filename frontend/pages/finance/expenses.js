'use strict';
/* ----- FIN-08 expenses ----- */
const expAppr = e => DB.q('approvals').find(x => (e.approvalId && x.id === e.approvalId) || (['expense', 'expense_requisition'].includes(x.type) && x.ref === e.id));
function expRow(e) { const a = expAppr(e); return { ...e, userName: userName(e.userId), appr: a }; }
/* "Under ₦1,000,000: Finance Officer · ₦1,000,000 and above: Finance Officer, then Company Executive", from the chains configured in Admin */
function expLimitsText() {
  const bands = DB.q('expLimits'); if (!bands.length) return 'Approval limits are set in Admin → Approval rules';
  return bands.map(b => (b.from <= 0 ? (b.to == null ? 'Any amount' : 'Under ' + money(b.to)) : b.to == null ? money(b.from) + ' and above' : money(b.from) + ' to under ' + money(b.to)) + ': ' + b.steps.map(s => s.line_manager ? 'line manager' : (s.role_name || s.name)).join(', then ')).join(' · ');
}
const expSpill = st => spill(XP_ST[st] || st, st === 'in_progress' ? 'warn' : st === 'paid' ? 'ok' : tone(st));
/* What the requisition is for is an expense account's name (the account it will be charged to), or a new category added here. */
const EXP_NEW = '__new';
const expAcctOpts = () => (DB.q('xpAccounts') || []).map(a => [a.code, a.name]).concat([[EXP_NEW, '＋ Add a new category']]);
async function expResolve(v) {
  if (v.acct !== EXP_NEW) { const a = (DB.q('xpAccounts') || []).find(x => x.code === v.acct); return { code: v.acct, name: a ? a.name : v.acct }; }
  const made = await API.post('/accounting/expenses/categories', { name: v.newcat }); DB.invalidate('xpAccounts'); return { code: made.code, name: made.name };
}
const expTitle = (name, detail) => detail && detail.trim() ? name + ': ' + detail.trim() : name;
const SUP_ST = { pending: ['Waiting for Finance', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'], returned: ['Sent back', 'warn'], suspended: ['Suspended', 'bad'] };
/* Any department can put a supplier forward. A finance officer reviews and approves it before it can be paid. */
function supplierCard() {
  if (!perm('requisitions', 'create') && !DB.q('mySuppliers').length) return '';
  const mine = DB.q('mySuppliers');
  return `<div class="card" style="margin-bottom:14px"><div class="row" style="justify-content:space-between;align-items:center"><div><b>Suppliers you have proposed</b><div class="small muted">Finance reviews and approves each one before it can be paid.</div></div>${perm('requisitions', 'create') ? `<button class="btn sm" data-act="sup.new">${icon('plus', 'sm')} Propose a supplier</button>` : ''}</div>`
    + (mine.length ? `<div style="margin-top:10px">${mine.slice(0, 8).map(v => { const st = SUP_ST[v.status] || [v.status, '']; return `<div class="row" style="justify-content:space-between;padding:6px 0;border-top:1px solid #E4E8E4"><span><b>${esc(v.name)}</b> <span class="small muted">${esc(v.no)}${v.category ? ' · ' + esc(v.category) : ''}</span></span>${spill(st[0], st[1])}</div>`; }).join('')}</div>` : '<p class="small muted" style="margin:10px 0 0">Nothing proposed yet.</p>') + '</div>';
}
ACT['sup.new'] = () => openForm({ title: 'Propose a supplier', submit: 'Send to Finance', fields: [
  { n: 'name', l: 'Supplier name', req: true, ph: 'Business or person supplying us' }, { n: 'category', l: 'What they supply', half: true, ph: 'e.g. Printing, Fuel, Cement' }, { n: 'contact_name', l: 'Contact person', half: true },
  { n: 'phone', l: 'Phone', half: true }, { n: 'email', l: 'Email', t: 'email', half: true }, { n: 'address', l: 'Address' },
  { n: 'bank_name', l: 'Bank', half: true }, { n: 'bank_account_no', l: 'Account number', half: true }, { n: 'bank_account_name', l: 'Account name' },
  { n: 'h', t: 'html', html: '<p class="small muted">A finance officer checks these details and approves the supplier. You will see it here as "Waiting for Finance" until then.</p>' }],
  onSubmit: v => { apiAct(() => API.post('/accounting/suppliers/propose', { name: v.name, category: v.category || undefined, contact_name: v.contact_name || undefined, phone: v.phone || undefined, email: v.email || undefined, address: v.address || undefined, bank_name: v.bank_name || undefined, bank_account_no: v.bank_account_no || undefined, bank_account_name: v.bank_account_name || undefined }), { reload: ['mySuppliers'], ok: 'Sent to Finance for approval' }); } });
function finExpenses() {
  const rows = () => DB.q('expenses').map(expRow); const all = DB.q('expenses'); const by_ = k => all.filter(e => e.status === k); const pend = by_('pending'), appr = by_('approved'), paid = by_('paid'), rej = by_('rejected');
  const cur = (TBL.expenses && TBL.expenses.f.status) || '';
  const prog = by_('in_progress');
  const stage = `<div class="fx-seg">${fxSeg([{ k: '', l: 'All', n: all.length }, { k: 'pending', l: 'Awaiting approval', n: pend.length }, { k: 'approved', l: 'Approved', n: appr.length }, { k: 'in_progress', l: 'In progress', n: prog.length }, { k: 'paid', l: 'Disbursed', n: paid.length }, { k: 'rejected', l: 'Rejected', n: rej.length }], cur, 'exp.stage')}</div>`;
  return supplierCard() + fxNote('shield', `<b>Approval limits by amount.</b> ${esc(expLimitsText())}. Configure in Admin → Approval rules.`) + stage + fxTable({ id: 'expenses', title: 'Expense requisitions', rows, ph: 'Search requisitions', sort: { k: 'date', dir: -1 }, onRow: e => openExpense(e.id), filters: [{ k: 'status', l: 'Status', o: Object.entries(XP_ST), get: e => e.status }, { k: 'dept', l: 'Department', o: DB.q('depts').map(d => d.name), get: e => e.dept }, { k: 'cat', l: 'Category', o: uniq(all.map(e => e.category).filter(Boolean)), get: e => e.category }], tools: perm('requisitions', 'create') ? `<button class="btn sm primary" data-act="exp.new">${icon('plus', 'sm')} Raise requisition</button>` : '', cols: [{ k: 'no', l: 'No.', r: e => `<div class="cellmain"><b>${esc(e.no)}</b><span>${esc(e.category)}</span></div>`, x: e => e.no }, { k: 'desc', l: 'Description', r: e => esc(e.desc) + (e.attachments.length ? ` <span class="tag" title="Quote attached">${icon('clip', 'sm')} ${e.attachments.length}</span>` : ''), x: e => e.desc }, { k: 'userName', l: 'Requested by', r: e => `<span class="row" style="gap:10px">${avatar(e.userName, 'sm')}<span>${esc(e.userName)}</span></span>`, x: e => e.userName }, { k: 'dept', l: 'Dept' }, { k: 'amount', l: 'Amount', num: true, r: e => money(e.amount) }, { k: 'chain', l: 'Chain', r: e => e.appr ? chainView(e.appr) : '—', x: e => e.appr ? e.appr.steps.map(s => s.key + ':' + s.status).join(' > ') : '' }, { k: 'wait', l: 'Waiting', r: e => e.status === 'pending' ? spill(fxDays(e.created) + ' day' + (fxDays(e.created) === 1 ? '' : 's'), fxDays(e.created) >= 5 ? 'bad' : '') : '<span class="muted">—</span>', sv: e => e.status === 'pending' ? fxDays(e.created) : -1, x: e => e.status === 'pending' ? fxDays(e.created) + ' days' : '' }, { k: 'status', l: 'Status', r: e => expSpill(e.status) }] }, { ic: 'clipboard', pill: fxCount(all.length, 'requisition', 'requisitions') });
}
const expStageSync = () => { const st = TBL.expenses; if (!st) return; document.querySelectorAll('[data-act="exp.stage"]').forEach(b => b.classList.toggle('on', (b.dataset.k || '') === (st.f.status || ''))); };
ACT['exp.stage'] = el => { const st = TBL.expenses; if (!st) return; st.f.status = el.dataset.k; st.page = 0; const sel = document.querySelector('select[data-tf="expenses|status"]'); if (sel) sel.value = el.dataset.k; retable('expenses'); expStageSync(); };
document.addEventListener('change', e => { if (e.target.dataset && e.target.dataset.tf === 'expenses|status') setTimeout(expStageSync, 0); });
/* The requisition form of specification 8.1: purpose, type, estate, the items (description, quantity, unit cost, amount, expense account) and the total. */
let RQ = null;
const rqBlank = () => ({ desc: '', qty: 1, cost: '', acct: '' });
function rqBody() {
  const accts = DB.q('xpAccounts') || []; const ests = DB.q('estates') || []; const inp = 'style="border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:100%"';
  const total = sum(RQ.items, i => (Number(i.qty) || 0) * (Number(i.cost) || 0));
  const b = DB.q('expLimits').find(x => total >= x.from && (x.to == null || total < x.to));
  return `<div class="fgrid"><div class="fld"><label>Purpose (what it is for) <span class="req">*</span></label><select data-rq="acct" ${inp}>${opts(accts.map(a => [a.code, a.name]), RQ.acct, 'Choose the expense')}</select><input data-rq="newcat" value="${esc(RQ.newcat)}" placeholder="Not in the list? Type a new category" ${inp} style="margin-top:6px;border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:100%"></div>
    <div class="fld"><label>More detail (optional)</label><input data-rq="detail" value="${esc(RQ.detail)}" placeholder="Anything the approvers should know" ${inp}></div>
    <div class="fld"><label>Type <span class="req">*</span></label><select data-rq="kind" ${inp}>${opts(Object.entries(XP_KIND), RQ.kind)}</select></div>
    <div class="fld"><label>Estate or project (required if it is for a site)</label><select data-rq="estate" ${inp}>${opts(ests.map(e => [e.id, e.name]), RQ.estate, 'Not for a site')}</select></div></div>
  <div style="overflow-x:auto"><table class="tbl" style="margin-top:12px;min-width:760px"><thead><tr><th>Description</th><th class="num">Quantity</th><th class="num">Unit cost (₦)</th><th class="num">Amount (₦)</th><th>Expense account</th><th></th></tr></thead><tbody>${RQ.items.map((i, n) => `<tr><td><input data-rq="idesc" data-i="${n}" value="${esc(i.desc)}" ${inp}></td><td><input type="number" min="0" step="any" data-rq="iqty" data-i="${n}" value="${i.qty}" style="text-align:right;border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:80px"></td><td><input type="number" min="0" step="0.01" data-rq="icost" data-i="${n}" value="${i.cost}" style="text-align:right;border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:130px"></td><td class="num" id="rq-amt-${n}">${money((Number(i.qty) || 0) * (Number(i.cost) || 0))}</td><td><select data-rq="iacct" data-i="${n}" ${inp}>${opts(accts.map(a => [a.code, a.name]), i.acct, 'Same as the purpose')}</select></td><td><button class="btn sm ghost" data-act="rq.del" data-i="${n}" aria-label="Remove item">${icon('x', 'sm')}</button></td></tr>`).join('')}</tbody></table></div>
  <div class="row" style="margin-top:10px"><button class="btn sm" data-act="rq.add">${icon('plus', 'sm')} Add item</button><span class="sp"></span><span id="rq-total" class="pill">Total: ${money(total)}</span></div>
  <p class="small muted" id="rq-chain" style="margin-top:8px">${total && b ? 'For ' + money(total) + ' the approval chain is: ' + b.steps.map(s => esc(s.line_manager ? 'line manager' : (s.role_name || s.name))).join(', then ') + '.' : 'The approvers depend on the total (see the limits above the list).'}</p>
  ${RQ.id ? '' : `<div class="fld" style="margin-top:8px"><label>Quotation, invoice or photo (optional)</label><input type="file" data-rq="file" accept="image/*,application/pdf"></div>`}`;
}
const rqFoot = () => `<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" data-act="rq.submit">${RQ.id ? 'Save and send again' : 'Submit for approval'}</button>`;
const rqRepaint = () => { const e = OV.stack[OV.stack.length - 1]; paintOverlay(e, { title: RQ.id ? 'Edit ' + RQ.no : 'Raise expense requisition', body: rqBody(), foot: rqFoot() }); };
function rqRead(e) {
  const t = e.target, k = t.dataset && t.dataset.rq; if (!k || !RQ) return;
  const M = { idesc: 'desc', iqty: 'qty', icost: 'cost', iacct: 'acct' };
  if (k in M) RQ.items[+t.dataset.i][M[k]] = t.value; else if (k === 'file') RQ.file = t.files[0] || null; else RQ[k] = t.value;
  RQ.items.forEach((i, n) => { const el = $('#rq-amt-' + n); if (el) el.textContent = money((Number(i.qty) || 0) * (Number(i.cost) || 0)); });
  const total = sum(RQ.items, i => (Number(i.qty) || 0) * (Number(i.cost) || 0)); const el = $('#rq-total'); if (el) el.textContent = 'Total: ' + money(total);
  const b = DB.q('expLimits').find(x => total >= x.from && (x.to == null || total < x.to)); const ch = $('#rq-chain'); if (ch) ch.innerHTML = total && b ? 'For ' + money(total) + ' the approval chain is: ' + b.steps.map(s => esc(s.line_manager ? 'line manager' : (s.role_name || s.name))).join(', then ') + '.' : 'The approvers depend on the total (see the limits above the list).';
}
function rqOpen(init) {
  RQ = { id: '', no: '', acct: '', newcat: '', detail: '', kind: 'supplier_payment', estate: '', items: [rqBlank()], file: null, ...init };
  const id = openModal({ title: RQ.id ? 'Edit ' + RQ.no : 'Raise expense requisition', xl: true, live: false, body: rqBody(), foot: rqFoot() });
  const root = OV.stack.find(x => x.id === id).root; root.addEventListener('input', rqRead); root.addEventListener('change', rqRead);
}
ACT['exp.new'] = () => rqOpen();
ACT['rq.add'] = () => { RQ.items.push(rqBlank()); rqRepaint(); };
ACT['rq.del'] = el => { if (RQ.items.length > 1) RQ.items.splice(+el.dataset.i, 1); rqRepaint(); };
ACT['rq.submit'] = () => {
  const items = RQ.items.filter(i => i.desc.trim() || Number(i.cost)); const newcat = RQ.newcat.trim();
  if (!RQ.acct && !newcat) return toast('Say what the requisition is for: choose the expense or type a new category.', 'warn');
  if (!items.length || items.some(i => !i.desc.trim() || !(Number(i.qty) > 0) || !(Number(i.cost) > 0))) return toast('Every item needs a description, a quantity and a unit cost.', 'warn');
  const total = sum(items, i => kobo(i.qty * i.cost) / 100); if (!(total > 0)) return toast('The total must be more than zero.', 'warn');
  apiAct(async () => {
    const cat = await expResolve({ acct: newcat ? EXP_NEW : RQ.acct, newcat }); const title = expTitle(cat.name, RQ.detail);
    const body = { title, category: cat.name, justification: 'Category: ' + cat.name, amount_kobo: sum(items, i => Math.round(i.qty * kobo(i.cost))), kind: RQ.kind, estate_id: RQ.estate || (RQ.id ? null : undefined), expense_account_code: cat.code,
      items: items.map(i => ({ description: i.desc.trim(), quantity: Number(i.qty), unit_cost_kobo: kobo(i.cost), account_code: i.acct || undefined })) };
    if (RQ.id) return API.put('/requisitions/' + RQ.id, body);
    if (RQ.file) body.quote_file = await finUpload(RQ.file, RQ.file.name);
    return API.post('/requisitions', body);
  }, { reload: ['expenses', 'approvals', 'xpAccounts'], ok: r => (RQ.id ? 'Saved and sent for approval again' : 'Submitted for approval') + (r && r.budget_check && r.budget_check.over_budget ? '. Note: this would take the department over its ' + r.budget_check.category + ' budget.' : '') }).then(r => { if (r) closeAllOverlays(); });
};
async function openExpense(id) {
  await loadExpenseDetail(id);
  openDrawer(() => { const e = DB.get('expenses', id); if (!e) return null; const a = expAppr(e); const bd = e.budget;
    const mine = e.userId === SESS.uid || perm('requisitions', 'pay');
    const files = (e.attachments || []).map(f => `<div class="row" style="justify-content:space-between;gap:8px;padding:6px 0"><span>${icon('clip', 'sm')} ${esc(f.name)} <span class="small muted">${Math.max(1, Math.round(f.size / 1024))} KB</span></span><button class="btn sm" data-act="exp.file" data-id="${id}" data-fid="${f.id}">${icon('download', 'sm')} Open</button></div>`).join('');
    return { title: esc(e.no) + ' · ' + esc(e.desc), body: `<div class="row" style="margin-bottom:12px">${expSpill(e.status)}<span class="tag">${esc(e.category)}</span>${mine && ['pending', 'returned'].includes(e.status) ? `<span class="sp"></span><button class="btn sm" data-act="exp.edit" data-id="${id}">${icon('edit', 'sm')} Edit</button>` : ''}</div>${kv([['Type', esc(XP_KIND[e.kind] || '')], e.estateId ? ['Estate', esc((DB.get('estates', e.estateId) || {}).name || '')] : null, ['Requested by', esc(userName(e.userId))], ['Department', esc(e.dept)], ['Amount', `<b>${money(e.amount)}</b>`], ['Date', fmtDate(e.date)], ['Ledger account', esc(acctLabel(e.acct))], e.rejectReason ? ['Rejected because', esc(e.rejectReason)] : null, e.status === 'retired' ? ['Retired', `${money(e.spent || 0)} spent · ${money(e.returned || 0)} returned`] : null, e.postError ? ['Posting error', esc(e.postError)] : null])}${bd && bd.has_budget ? `<div class="alert ${bd.used_kobo > bd.budget_kobo ? '' : 'info'}" style="margin:12px 0">${icon('target', 'sm')}<span>${esc(e.dept)} ${esc(bd.category)} budget: ${money(naira(bd.budget_kobo))}; ${money(naira(bd.used_kobo))} spent or committed${bd.used_kobo > bd.budget_kobo ? ', so it is <b>over budget</b>' : ''}.</span></div>` : ''}${a ? `<div class="sec"><h4>Approval chain</h4>${chainView(a)}</div>` : ''}<div class="sec"><h4>Quotes and attachments</h4>${files || '<p class="small muted">No quote attached.</p>'}</div>${['paid', 'retired'].includes(e.status) ? '<div class="sec"><h4>Proof of payment and receipts</h4><p class="small muted">Added after the money has gone out. Both the accountant and the person who raised it can open these.</p></div>' + xpAttachBlock('requisition', id, false) : ''}`,
      foot: expFoot(e, a, id) };
  });
}

/* Buttons on a requisition: the approvers decide; once approved the accountant can put it In progress, disburse it, or reject it. After disbursement, proof of payment is added. */
function expFoot(e, a, id) {
  const pay = perm('requisitions', 'pay'); const mine = e.userId === SESS.uid; let h = '';
  if (a && canDecide(a)) h += `<button class="btn primary" data-act="appr.approve" data-id="${a.id}">Approve</button><button class="btn danger" data-act="appr.reject" data-id="${a.id}">Reject</button>`;
  if (pay && ['approved', 'in_progress'].includes(e.status)) {
    h += `<button class="btn danger" data-act="xp.reject" data-type="requisitions" data-id="${id}">Reject</button>`;
    h += e.status === 'approved' ? `<button class="btn" data-act="xp.progress" data-type="requisitions" data-on="1" data-id="${id}">Put in progress</button>` : `<button class="btn" data-act="xp.progress" data-type="requisitions" data-on="0" data-id="${id}">Back to approved</button>`;
    h += `<button class="btn primary" data-act="exp.pay" data-id="${id}">Mark as disbursed</button>`;
  }
  if (e.kind === 'cash_advance' && e.status === 'paid' && pay) h += `<button class="btn primary" data-act="xp.retire" data-id="${id}">Retire advance</button>`;
  if ((mine || pay) && ['paid', 'retired'].includes(e.status)) h += `<button class="btn" data-act="xp.proof" data-type="requisition" data-id="${id}" data-label="payment_proof">${icon('upload', 'sm')} Add proof of payment</button>`;
  if (mine && ['paid', 'retired'].includes(e.status) && e.kind === 'cash_advance') h += `<button class="btn" data-act="xp.proof" data-type="requisition" data-id="${id}">${icon('upload', 'sm')} Add receipt</button>`;
  if (mine && ['pending', 'rejected'].includes(e.status) && (e.attachments || []).length < 5) h += `<button class="btn" data-act="exp.quote" data-id="${id}">${icon('upload', 'sm')} Attach quote</button>`;
  return h || '<button class="btn" data-act="ov.close">Close</button>';
}
ACT['exp.pay'] = async el => {
  const e = DB.get('expenses', el.dataset.id); await DB.ensure([accChartColl(accFy())]); const banks = (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank');
  openForm({ title: (e.kind === 'cash_advance' ? 'Pay advance ' : 'Disburse ') + e.no, submit: 'Pay and post', fields: [{ n: 'h', t: 'html', html: () => `<p class="small muted">${money(e.amount)} ${e.kind === 'cash_advance' ? 'is paid to the staff member as an advance. They owe the company the receipts, or the cash back.' : 'is paid out and charged to the expense account.'}</p>` }, { n: 'bank', l: 'Pay from', t: 'select', req: true, blank: false, o: banks.map(b => [b.code, b.code + ' · ' + b.name]), v: banks.find(b => b.code === '1010') ? '1010' : undefined }],
    onSubmit: v => { apiAct(() => API.post('/requisitions/' + el.dataset.id + '/pay', { paid_from_code: v.bank }), { reload: ['expenses', 'journals', 'budgets', 'xpAdvances', 'xpSummary', accChartColl(accFy()), accSumColl(accFy())], ok: e.kind === 'cash_advance' ? 'Advance paid and posted' : 'Disbursed and posted' }).then(r => { if (r) closeAllOverlays(); }); } });
};
ACT['exp.file'] = el => { const f = (DB.get('expenses', el.dataset.id).attachments || []).find(x => x.id === el.dataset.fid); if (f) finFile(f.url, f.name); };
ACT['exp.quote'] = el => openForm({ title: 'Attach a quote', fields: [{ n: 'proof', l: 'Quote or invoice', t: 'file', req: true, accept: 'image/*,application/pdf' }], submit: 'Attach',
  onSubmit: v => { apiAct(async () => API.post('/requisitions/' + el.dataset.id + '/attachments', { file: await finUpload(v.proof, v.proof_name) }), { reload: ['expenses'], ok: 'Quote attached' }); } });

/* A requisition can be edited until it is approved. Saving sends it for approval again on the new details. */
ACT['exp.edit'] = async el => {
  const e = DB.get('expenses', el.dataset.id); if (!e) return;
  let d; try { d = await API.get('/requisitions/' + e.id); } catch (x) { return toast(x.message, 'bad'); }
  const acct = (DB.q('xpAccounts') || []).find(x => x.code === e.acct); const name = acct ? acct.name : e.category;
  const detail = e.desc.startsWith(name + ': ') ? e.desc.slice(name.length + 2) : (e.desc === name ? '' : e.desc);
  const items = (d.items || []).map(i => ({ desc: i.description || '', qty: Number(i.quantity) || 1, cost: naira(Number(i.unit_cost_kobo) || 0), acct: i.account_code || '' }));
  rqOpen({ id: e.id, no: e.no, acct: e.acct, detail, kind: e.kind, estate: e.estateId || '', items: items.length ? items : [{ desc: e.desc, qty: 1, cost: e.amount, acct: '' }] });
};
