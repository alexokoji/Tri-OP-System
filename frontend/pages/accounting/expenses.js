'use strict';
/* Expenses (specification section 8): requisitions with cash advances, expense claims, petty cash, the receipt inbox and the missing receipts report.
   One set of pages serves two places: the Expenses tab in Accounting (everything) and the Claims tab in Finance (what any staff member can do). */

const XP_LABELS = [['receipt', 'Receipt'], ['invoice', 'Invoice'], ['quotation', 'Quotation'], ['teller', 'Teller'], ['transfer_confirmation', 'Transfer confirmation'], ['payment_proof', 'Proof of payment'], ['photo', 'Photo'], ['other', 'Other']];
const XP_KIND = { supplier_payment: 'Payment to supplier', cash_advance: 'Cash advance to staff', purchase: 'Purchase of items' };
const XP_ST = { pending: 'Awaiting approval', approved: 'Approved', in_progress: 'In progress', rejected: 'Rejected', returned: 'Returned', paid: 'Disbursed', retired: 'Closed' };
const xpFull = () => perm('accounting', 'view');
const xpSubs = () => xpFull() ? [{ k: 'all', l: 'All expenses' }, { k: 'requisitions', l: 'Requisitions' }, { k: 'claims', l: 'Expense claims' }, { k: 'petty', l: 'Petty cash' }, { k: 'missing', l: 'Missing receipts' }] : [{ k: 'claims', l: 'My claims' }];

/* ---------- collections ---------- */
const xpMoney = k => money(naira(k));
COLL.xpSummary = async () => !perm('requisitions', 'view') ? [] : [{ id: 'xps', ...(await API.get('/accounting/expenses/summary')) }];
COLL.xpAccounts = async () => !perm('requisitions', 'view') ? [] : (await API.get('/accounting/expenses/accounts')).data.map(a => ({ id: a.code, code: a.code, name: a.name }));
COLL.xpClaims = async () => !perm('requisitions', 'view') ? [] : (await API.get('/accounting/expenses/claims')).data.map(c => ({
  id: c.id, no: c.claim_no, staffId: c.staff_id, staff: c.staff_name, dept: c.department_name || '', total: naira(c.total_kobo), status: c.status, lines: c.line_count, approvalId: c.approval_id || '', date: day(c.created_at), paidAt: ms(c.paid_at), note: c.note || '', created: ms(c.created_at) }));
COLL.xpAll = async () => { if (!perm('accounting', 'view')) return []; const u = xpAllUI(); const d = await API.get('/accounting/expenses/all', { from: u.from, to: u.to });
  return [{ id: 'xpall', ...d, data: d.data.map((r, i) => ({ id: r.journal_id + ':' + i, ...r })) }]; };
const xpAllUI = () => (UI.xpAll = UI.xpAll || { from: accFy() - 1 + '-07-01', to: today() });
COLL.xpAdvances = async () => !perm('requisitions', 'view') ? [] : (await API.get('/accounting/expenses/unretired-advances')).data.map(a => ({
  id: a.id, no: a.req_no, title: a.title, staff: a.staff, staffId: a.requested_by, dept: a.department || '', estate: a.estate || '', amount: naira(a.amount_kobo), days: a.days_open, overdue: !!a.overdue, paidAt: ms(a.paid_at) }));
COLL.xpBoxes = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/expenses/petty-cash')).data;
COLL.xpVouchers = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/expenses/petty-cash/vouchers')).data.map(v => ({
  id: v.id, no: v.voucher_no, box: v.box_name, date: day(v.spent_on), payee: v.payee, acct: v.account_code + ' · ' + v.account_name, amount: naira(v.amount_kobo), receipt: !!v.has_receipt, estate: v.estate || '', topup: v.topup_no || '', topupStatus: v.topup_status || '', desc: v.description || '' }));
COLL.xpTopups = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/expenses/petty-cash/topups')).data.map(t => ({
  id: t.id, no: t.topup_no, box: t.box_name, amount: naira(t.amount_kobo), status: t.status, vouchers: t.vouchers, by: t.requested_by_name, approvalId: t.approval_id || '', date: day(t.created_at) }));
COLL.xpMissing = async () => !perm('accounting', 'view') ? [] : [{ id: 'xpm', ...(await API.get('/accounting/expenses/missing-receipts')) }];
if (typeof APPROVAL_LABEL !== 'undefined') Object.assign(APPROVAL_LABEL, { expense_claim: 'Expense claim', petty_cash_topup: 'Petty cash top-up' });
if (typeof APPR_COLL !== 'undefined') Object.assign(APPR_COLL, { expense_claim: 'xpClaims', petty_cash_topup: 'xpTopups' });

const xpSubNeeds = sub => ({ requisitions: ['expenses', 'approvals', 'expLimits', 'xpAdvances', 'xpAccounts'], claims: ['xpClaims', 'approvals', 'xpAccounts'], petty: ['xpBoxes', 'xpVouchers', 'xpTopups', 'xpAccounts', 'approvals'], all: ['xpAll'], missing: ['xpMissing', 'expenses', 'xpClaims'] }[sub] || []);
const xpNeeds = sub => ['xpSummary', 'estates', 'depts'].concat(xpSubNeeds(sub || xpSubs()[0].k));
const xpBanks = () => (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank');
const xpFile = async f => (await API.upload(f)).ref;

/* ---------- the page ---------- */
function xpPage(base, sub) {
  const subs = xpSubs(); if (!subs.some(s => s.k === sub)) sub = subs[0].k;
  const S = DB.get('xpSummary', 'xps');
  const P = S && S.period; const mlabel = P ? new Date(P.month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : '';
  const tiles = P ? `<div class="grid g3 fx-tiles">${[
    tile({ cls: 'lime', ic: 'wallet', title: 'Expenses this period', value: moneyShort(naira(P.expenses.kobo)), sub: P.expenses.n + ' raised in ' + mlabel }),
    tile({ ic: 'check', title: 'Approved', value: moneyShort(naira(P.approved.kobo)), sub: P.approved.n + ' approved, including those already paid' }),
    tile({ cls: 'dark', ic: 'x', title: 'Rejected', value: moneyShort(naira(P.rejected.kobo)), sub: P.rejected.n + ' rejected or returned' })].join('')}</div>` : '';
  const body = { all: xpAllExpenses, requisitions: xpRequisitions, claims: xpClaims, petty: xpPetty, missing: xpMissing }[sub]();
  return tiles + `<div class="fx-seg">${seg(subs, sub, { base })}</div>` + body;
}

/* ---------- requisitions and cash advances ---------- */
function xpRequisitions() {
  const adv = DB.q('xpAdvances');
  const panel = adv.length ? fxTable({
    id: 'xpadv', title: 'Cash advances not yet retired', rows: () => DB.q('xpAdvances'), ph: 'Search advances', sort: { k: 'days', dir: -1 }, ps: 8, onRow: a => openExpense(a.id),
    cols: [{ k: 'no', l: 'No.' }, { k: 'staff', l: 'Staff', r: a => `<div class="cellmain"><b>${esc(a.staff)}</b><span>${esc(a.dept)}</span></div>`, x: a => a.staff }, { k: 'title', l: 'For', r: a => esc(a.title) + (a.estate ? ` <span class="tag">${esc(a.estate)}</span>` : ''), x: a => a.title },
      { k: 'amount', l: 'Advance', num: true, r: a => money(a.amount) }, { k: 'days', l: 'Open', num: true, r: a => a.overdue ? `<span class="red">${a.days} days · overdue</span>` : a.days + ' days', x: a => a.days }],
  }, { ic: 'warn', pill: fxCount(adv.length, 'advance', 'advances') }) : '';
  return panel + finExpenses();
}

/* ---------- expense claims ---------- */
function xpClaims() {
  return fxTable({
    id: 'xpclaims', title: xpFull() ? 'Expense claims' : 'My expense claims', rows: () => DB.q('xpClaims').map(c => ({ ...c, appr: c.approvalId ? DB.get('approvals', c.approvalId) : null })), ph: 'Search claims', sort: { k: 'date', dir: -1 }, onRow: c => openClaim(c.id),
    filters: [{ k: 'status', l: 'Status', o: Object.entries(XP_ST), get: c => c.status }],
    tools: perm('requisitions', 'create') ? `<button class="btn sm primary" data-act="xp.claim.new">${icon('plus', 'sm')} New claim</button>` : '',
    cols: [{ k: 'no', l: 'Claim' }, ...(xpFull() ? [{ k: 'staff', l: 'Staff', r: c => `<div class="cellmain"><b>${esc(c.staff)}</b><span>${esc(c.dept)}</span></div>`, x: c => c.staff }] : []), { k: 'lines', l: 'Lines', num: true }, { k: 'total', l: 'Total', num: true, r: c => money(c.total), x: c => c.total }, { k: 'date', l: 'Date', r: c => fmtDate(c.date) }, { k: 'status', l: 'Status', r: c => spill(XP_ST[c.status] || c.status, c.status === 'paid' ? 'ok' : ['rejected', 'returned'].includes(c.status) ? 'bad' : 'warn'), x: c => XP_ST[c.status] }],
  }, { ic: 'receipt', pill: fxCount(DB.q('xpClaims').length, 'claim', 'claims') });
}
async function openClaim(id) {
  let d; try { d = await API.get('/accounting/expenses/claims/' + id); } catch (e) { return toast(e.message, 'bad'); }
  if (d.approval_id) DB.invalidate('approvals');
  const a = d.approval_id ? (await DB.ensure(['approvals']), DB.get('approvals', d.approval_id)) : null;
  openDrawer(() => ({
    title: esc(d.claim_no) + ' · ' + esc(d.staff_name),
    body: `<div class="row" style="margin-bottom:12px">${spill(XP_ST[d.status] || d.status, d.status === 'paid' ? 'ok' : ['rejected', 'returned'].includes(d.status) ? 'bad' : 'warn')}</div>${kv([['Staff', esc(d.staff_name)], ['Department', esc(d.department_name || '')], ['Total', `<b>${xpMoney(d.total_kobo)}</b>`], d.note ? ['Note', esc(d.note)] : null, d.paid_at ? ['Paid', fmtDate(day(d.paid_at)) + ' from ' + esc(d.paid_from_code)] : null])}
      <div class="sec"><h4>Lines</h4><table class="tbl"><thead><tr><th>Date</th><th>Merchant</th><th>Account</th><th>Estate</th><th class="num">Amount</th></tr></thead><tbody>${d.lines.map(l => `<tr><td>${fmtDate(day(l.spent_on))}</td><td>${esc(l.merchant)}${l.description ? '<div class="small muted">' + esc(l.description) + '</div>' : ''}${l.vat_included ? '<div class="small muted">VAT included</div>' : ''}</td><td>${esc(l.account_code)} · ${esc(l.account_name)}</td><td>${esc(l.estate || '')}</td><td class="num">${xpMoney(l.amount_kobo)}${l.has_receipt ? ' ' + icon('clip', 'sm') : ''}</td></tr>`).join('')}</tbody></table></div>
      ${xpProofHtml(d.attachments)}${a ? `<div class="sec"><h4>Approval</h4>${chainView(a)}</div>` : ''}`,
    foot: xpClaimFoot(d, a, id),
  }), { wide: true });
}

/* What can be done with a claim: the approvers decide; after that the accountant works it through In progress to Disbursed, or rejects it. */
function xpClaimFoot(d, a, id) {
  const pay = perm('requisitions', 'pay'); const mine = d.staff_id === SESS.uid; let h = '';
  if (a && canDecide(a)) h += `<button class="btn danger" data-act="appr.reject" data-id="${a.id}">Reject</button><button class="btn" data-act="appr.return" data-id="${a.id}">Return</button><button class="btn primary" data-act="appr.approve" data-id="${a.id}">Approve</button>`;
  if (pay && ['approved', 'in_progress'].includes(d.status)) {
    h += `<button class="btn danger" data-act="xp.reject" data-type="claims" data-id="${id}">Reject</button>`;
    h += d.status === 'approved' ? `<button class="btn" data-act="xp.progress" data-type="claims" data-on="1" data-id="${id}">Put in progress</button>` : `<button class="btn" data-act="xp.progress" data-type="claims" data-on="0" data-id="${id}">Back to approved</button>`;
    h += `<button class="btn primary" data-act="xp.claim.pay" data-id="${id}">Mark as disbursed</button>`;
  }
  if (['paid'].includes(d.status) && (mine || xpFull())) h += `<button class="btn" data-act="xp.proof" data-type="claim" data-id="${id}" data-label="payment_proof">${icon('upload', 'sm')} Add proof of payment</button>`;
  else if ((mine || xpFull()) && !['rejected'].includes(d.status)) h += `<button class="btn" data-act="xp.proof" data-type="claim" data-id="${id}">${icon('upload', 'sm')} Add proof</button>`;
  return h || '<button class="btn" data-act="ov.close">Close</button>';
}
/* In progress, back to approved, and reject-with-a-reason, for approved claims and requisitions that are not yet disbursed. */
ACT['xp.progress'] = el => apiAct(() => API.post('/accounting/expenses/' + el.dataset.type + '/' + el.dataset.id + '/progress', { on: el.dataset.on === '1' }),
  { reload: el.dataset.type === 'claims' ? ['xpClaims', 'xpSummary'] : ['expenses', 'xpSummary'], ok: el.dataset.on === '1' ? 'Marked in progress' : 'Put back to approved' }).then(r => { if (r) { closeAllOverlays(); el.dataset.type === 'claims' ? openClaim(el.dataset.id) : openExpense(el.dataset.id); } });
ACT['xp.reject'] = el => askText('Reject', 'Reason (the staff member is told)', n => apiAct(() => API.post('/accounting/expenses/' + el.dataset.type + '/' + el.dataset.id + '/reject', { reason: n }),
  { reload: el.dataset.type === 'claims' ? ['xpClaims', 'xpSummary', 'journals', accChartColl(accFy()), accSumColl(accFy())] : ['expenses', 'xpSummary'], ok: 'Rejected' }).then(r => { if (r) closeAllOverlays(); }));
const xpProofHtml = list => `<div class="sec"><h4>Proof</h4>${(list || []).length ? list.map(f => `<div class="row" style="justify-content:space-between;gap:8px;padding:6px 0"><span>${icon('clip', 'sm')} ${esc(f.name)} <span class="tag">${esc((XP_LABELS.find(x => x[0] === f.label) || [0, f.label])[1])}</span> <span class="small muted">${esc(f.added_by || '')}</span></span><button class="btn sm" data-act="xp.dl" data-url="${esc(f.download_url)}" data-name="${esc(f.name)}">${icon('download', 'sm')} Open</button></div>`).join('') : '<p class="small muted">No file yet.</p>'}</div>`;
ACT['xp.dl'] = el => finFile(el.dataset.url, el.dataset.name);
ACT['xp.claim.pay'] = async el => {
  await DB.ensure([accChartColl(accFy())]); const banks = xpBanks();
  openForm({ title: 'Pay claim', submit: 'Pay and post', fields: [{ n: 'bank', l: 'Pay from', t: 'select', req: true, blank: false, o: banks.map(b => [b.code, b.code + ' · ' + b.name]) }],
    onSubmit: v => { apiAct(() => API.post('/accounting/expenses/claims/' + el.dataset.id + '/pay', { paid_from_code: v.bank }), { reload: ['xpClaims', 'xpSummary', accChartColl(accFy()), accSumColl(accFy()), 'journals'], ok: 'Claim paid and posted' }).then(r => { if (r) closeAllOverlays(); }); } });
};

/* ---------- attachments on any accounting document (specification rule 8) ----------
   The files with their label, opened in the viewer; "Attach" adds more, and nothing can be removed. Drawn after the page, so a drawer only needs the block. */
const XP_ATT_OPEN = new Set(['manual_journal', 'bill', 'invoice', 'client_receipt', 'fixed_asset']);
const xpAttachBlock = (type, id, canAdd) => `<div class="sec" data-attach="${type}|${esc(id)}" data-add="${(canAdd === undefined ? accCan('create') || accCan('post') : canAdd) ? 1 : 0}"><h4>Attachments</h4><p class="small muted">Loading…</p></div>`;
async function xpAttachFill(el) {
  if (el.dataset.busy) return; el.dataset.busy = '1'; const [type, id] = el.dataset.attach.split('|');
  try {
    const r = await API.get('/accounting/expenses/attachments', { doc_type: type, doc_id: id });
    el.innerHTML = `<h4>Attachments</h4>${r.data.length ? r.data.map(f => `<div class="row" style="justify-content:space-between;gap:8px;padding:6px 0"><span>${icon('clip', 'sm')} ${esc(f.name)} <span class="tag">${esc((XP_LABELS.find(x => x[0] === f.label) || [0, f.label])[1])}</span> <span class="small muted">${esc(f.added_by || '')}</span></span><button class="btn sm" data-act="xp.att.view" data-url="${esc(f.download_url)}" data-name="${esc(f.name)}">${icon('eye', 'sm')} Open</button></div>`).join('') : '<p class="small muted">No file attached.</p>'}${el.dataset.add === '1' ? `<div style="margin-top:6px"><button class="btn sm" data-act="xp.proof" data-type="${type}" data-id="${esc(id)}">${icon('upload', 'sm')} Attach a file</button></div>` : ''}<p class="small muted" style="margin-top:6px">Files can be added but never removed.</p>`;
  } catch (e) { el.innerHTML = '<h4>Attachments</h4><p class="small muted">The attachments could not be loaded.</p>'; }
  el.dataset.filled = '1'; delete el.dataset.busy;
}
const xpAttachScan = () => document.querySelectorAll('[data-attach]:not([data-filled])').forEach(xpAttachFill);
setTimeout(() => { if (document.body) new MutationObserver(xpAttachScan).observe(document.body, { childList: true, subtree: true }); }, 0);
ACT['xp.att.view'] = el => viewFile(el.dataset.url, el.dataset.name);
ACT['xp.proof'] = el => openForm({ title: el.dataset.label === 'payment_proof' ? 'Add proof of payment' : 'Add proof', vals: { label: el.dataset.label || 'receipt' }, submit: 'Add', fields: [{ n: 'label', l: 'What is it?', t: 'select', req: true, blank: false, o: XP_LABELS, v: el.dataset.label || 'receipt', reform: true }, { n: 'note', l: 'What was the expense or purchase? (written on the receipt record)', show: v => ['receipt', 'invoice'].includes(v.label || el.dataset.label || 'receipt') && ['requisition', 'claim', 'voucher'].includes(el.dataset.type), ph: 'For example: 50 bags of cement for Block C' }, { n: 'file', l: 'File (PDF, picture, Excel or Word, up to 10 MB)', t: 'file', req: true, max: 10000000, accept: 'image/*,.pdf,.heic,.xlsx,.docx' }],
  onSubmit: v => { if (['receipt', 'invoice'].includes(v.label) && ['requisition', 'claim', 'voucher'].includes(el.dataset.type) && (v.note || '').trim().length < 3) { toast('Say what the expense or purchase was.', 'warn'); return false; } apiAct(async () => API.post('/accounting/expenses/attachments', { doc_type: el.dataset.type, doc_id: el.dataset.id, file: await finUpload(v.file, v.file_name), label: v.label, note: (v.note || '').trim() || undefined }), { reload: ['tbPayments', 'tbTransfers', 'tbMissing', 'xpClaims', 'expenses'], ok: 'Proof added. It can never be removed.' }).then(r => { if (r && el.dataset.type === 'claim') { closeAllOverlays(); openClaim(el.dataset.id); } else if (r && el.dataset.type === 'requisition') { closeAllOverlays(); openExpense(el.dataset.id); } else if (r && el.dataset.type === 'bank_payment') { closeAllOverlays(); openBankPayment(el.dataset.id); } else if (r && el.dataset.type === 'bank_transfer') closeAllOverlays(); else if (r && XP_ATT_OPEN.has(el.dataset.type)) document.querySelectorAll('[data-attach]').forEach(x => { delete x.dataset.filled; xpAttachFill(x); }); }); } });

/* new claim: several lines, each with its own receipt */
let CL = null;
const xpToday = () => new Date().toISOString().slice(0, 10);
function xpBlankLine() { return { date: xpToday(), merchant: '', acct: '6300', newcat: '', amount: '', vat: false, charge: '', desc: '', file: null }; }
/* Each line is charged to an estate or to a department, one of the two. */
const clCharge = (ests, depts, cur) => `<option value="">None (my department)</option><optgroup label="Estates">${ests.map(e => `<option value="e:${esc(e.id)}" ${cur === 'e:' + e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</optgroup><optgroup label="Departments">${depts.map(d => `<option value="d:${esc(d.id)}" ${cur === 'd:' + d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</optgroup>`;
function clBody() {
  const accts = DB.q('xpAccounts'); const ests = DB.q('estates'); const depts = DB.q('depts') || [];
  const inp = 'style="border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:100%"';
  return `<div class="fld"><label>Note</label><input data-cl="note" value="${esc(CL.note)}" placeholder="What was this claim for?"></div>
  <div style="overflow-x:auto"><table class="tbl" style="margin-top:12px;min-width:980px"><thead><tr><th>Date</th><th>Merchant</th><th>What was it for? *</th><th>Category</th><th class="num">Amount (₦)</th><th>Estate or department</th><th>Receipt *</th><th></th></tr></thead><tbody>${CL.lines.map((l, i) => `<tr><td><input type="date" data-cl="date" data-i="${i}" value="${l.date}" ${inp}></td>
    <td><input data-cl="merchant" data-i="${i}" value="${esc(l.merchant)}" placeholder="Who was paid" ${inp}></td>
    <td><input data-cl="desc" data-i="${i}" value="${esc(l.desc)}" placeholder="The expense or purchase" ${inp}></td>
    <td><select data-cl="acct" data-i="${i}" ${inp}>${opts(accts.map(a => [a.code, a.name]), l.acct)}</select><input data-cl="newcat" data-i="${i}" value="${esc(l.newcat)}" placeholder="Not in the list? Type a new category" ${inp} style="margin-top:6px;border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:100%"><label class="small"><input type="checkbox" data-cl="vat" data-i="${i}" ${l.vat ? 'checked' : ''}> VAT included</label></td>
    <td><input type="number" min="0" step="0.01" data-cl="amount" data-i="${i}" value="${l.amount}" style="text-align:right;border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:120px"></td>
    <td><select data-cl="charge" data-i="${i}" ${inp}>${clCharge(ests, depts, l.charge)}</select></td>
    <td><input type="file" accept="image/*,application/pdf" data-cl="file" data-i="${i}" style="max-width:170px"></td>
    <td><button class="btn sm ghost" data-act="xp.cl.del" data-i="${i}" aria-label="Remove line">${icon('x', 'sm')}</button></td></tr>`).join('')}</tbody></table></div>
  <div class="row" style="margin-top:10px"><button class="btn sm" data-act="xp.cl.add">${icon('plus', 'sm')} Add line</button><span class="sp"></span><span id="cl-total" class="pill">Total: ${money(sum(CL.lines, l => Number(l.amount) || 0))}</span></div>
  <p class="small muted" style="margin-top:8px">Every line needs its receipt, whatever the amount, and a few words on what the expense or purchase was. Your line manager approves first, then the accountant. It is paid in the next payment run.</p>`;
}
const clFoot = () => '<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" data-act="xp.cl.submit">Submit claim</button>';
const clRepaint = () => { const e = OV.stack[OV.stack.length - 1]; paintOverlay(e, { title: 'New expense claim', body: clBody(), foot: clFoot() }); };
function clRead(e) {
  const t = e.target, k = t.dataset && t.dataset.cl; if (!k || !CL) return;
  if (k === 'note') CL.note = t.value;
  else { const l = CL.lines[+t.dataset.i]; if (!l) return; if (k === 'file') l.file = t.files[0] || null; else if (k === 'vat') l.vat = t.checked; else l[k] = t.value; }
  const el = $('#cl-total'); if (el) el.textContent = 'Total: ' + money(sum(CL.lines, l => Number(l.amount) || 0));
}
function openClaimForm(init) {
  CL = { note: '', lines: [xpBlankLine()], ...init };
  const id = openModal({ title: 'New expense claim', xl: true, live: false, body: clBody(), foot: clFoot() });
  const root = OV.stack.find(e => e.id === id).root; root.addEventListener('input', clRead); root.addEventListener('change', clRead);
}
ACT['xp.claim.new'] = () => openClaimForm();
ACT['xp.cl.add'] = () => { CL.lines.push(xpBlankLine()); clRepaint(); };
ACT['xp.cl.del'] = el => { if (CL.lines.length > 1) CL.lines.splice(+el.dataset.i, 1); clRepaint(); };
ACT['xp.cl.submit'] = () => {
  const lines = CL.lines.filter(l => l.merchant.trim() || Number(l.amount) || l.desc.trim()); if (!lines.length) return toast('Add at least one line.', 'warn');
  if (lines.some(l => !l.merchant.trim() || !(Number(l.amount) > 0) || !l.date)) return toast('Every line needs a date, a merchant and an amount.', 'warn');
  if (lines.some(l => l.desc.trim().length < 3)) return toast('Say what each expense or purchase was.', 'warn');
  if (lines.some(l => !l.file)) return toast('Every line needs its receipt, whatever the amount.', 'warn');
  apiAct(async () => {
    const out = []; const made = {};
    for (const l of lines) {
      let code = l.acct; const nc = l.newcat.trim();
      if (nc) { if (!made[nc.toLowerCase()]) made[nc.toLowerCase()] = (await API.post('/accounting/expenses/categories', { name: nc })).code; code = made[nc.toLowerCase()]; }
      out.push({ spent_on: l.date, merchant: l.merchant.trim(), account_code: code, amount_kobo: kobo(l.amount), vat_included: !!l.vat, estate_id: l.charge.startsWith('e:') ? l.charge.slice(2) : undefined, department_id: l.charge.startsWith('d:') ? l.charge.slice(2) : undefined, description: l.desc.trim(), receipt: await xpFile(l.file) });
    }
    if (Object.keys(made).length) DB.invalidate('xpAccounts');
    return API.post('/accounting/expenses/claims', { note: CL.note || undefined, lines: out });
  }, { reload: ['xpClaims', 'xpSummary', 'approvals', 'xpAccounts'], ok: 'Claim submitted for approval' }).then(r => { if (r) closeAllOverlays(); });
};

/* ---------- petty cash ---------- */
function xpPetty() {
  const boxes = DB.q('xpBoxes');
  const cards = boxes.length ? boxes.map(b => `<section class="card" style="margin-bottom:14px"><div class="ch"><span class="ci">${icon('wallet')}</span><h3>${esc(b.name)}</h3><span class="sp"></span><span class="tag">${esc(b.account_code)}</span></div>
    <div class="grid g4 fx-tiles">${tile({ ic: 'wallet', title: 'Float', value: moneyShort(naira(b.float_kobo)), sub: b.custodian ? esc(b.custodian) : 'Fixed amount' })}${tile({ ic: 'trend', title: 'Spent since last top-up', value: moneyShort(naira(b.spent_since_topup_kobo)), sub: b.open_vouchers + ' vouchers not yet requested' })}${tile({ cls: 'lime', ic: 'coins', title: 'Cash that should be in the box', value: moneyShort(naira(b.expected_cash_kobo)), sub: 'Ledger shows ' + xpMoney(b.ledger_balance_kobo) })}${tile({ cls: 'dark', ic: b.last_count && b.last_count.difference_kobo ? 'warn' : 'check', title: 'Last cash count', value: b.last_count ? xpMoney(b.last_count.counted_kobo) : 'None', sub: b.last_count ? (b.last_count.difference_kobo ? (b.last_count.difference_kobo < 0 ? 'Short by ' : 'Over by ') + xpMoney(Math.abs(b.last_count.difference_kobo)) : 'Agreed') + ' · ' + fmtDate(day(b.last_count.counted_at)) : 'Not counted yet' })}</div>
    ${accCan('post') ? `<div class="row" style="margin-top:10px;gap:8px"><button class="btn sm primary" data-act="xp.v.new" data-id="${b.id}">${icon('plus', 'sm')} Voucher</button><button class="btn sm" data-act="xp.count" data-id="${b.id}">Record cash count</button><button class="btn sm" data-act="xp.topup" data-id="${b.id}" ${b.pending_topup_id || !b.open_vouchers ? 'disabled' : ''}>${b.pending_topup_id ? 'Top-up waiting for approval' : 'Request top-up'}</button></div>` : ''}</section>`).join('')
    : emptyState('No petty cash box yet. Add one for the cash kept in the office.', 'wallet');
  return `<div class="row" style="margin-bottom:12px"><span class="sp"></span>${accCan('create') ? `<button class="btn sm primary" data-act="xp.box.new">${icon('plus', 'sm')} Petty cash box</button>` : ''}</div>${cards}` +
    fxTable({ id: 'xpvouch', title: 'Petty cash vouchers', rows: () => DB.q('xpVouchers'), ph: 'Search vouchers', sort: { k: 'date', dir: -1 }, ps: 10,
      cols: [{ k: 'no', l: 'Voucher' }, { k: 'date', l: 'Date', r: v => fmtDate(v.date) }, { k: 'payee', l: 'Payee', r: v => esc(v.payee) + (v.desc ? `<div class="small muted">${esc(v.desc)}</div>` : ''), x: v => v.payee }, { k: 'acct', l: 'Account' }, { k: 'amount', l: 'Amount', num: true, r: v => money(v.amount), x: v => v.amount },
        { k: 'receipt', l: 'Receipt', r: v => v.receipt ? icon('clip', 'sm') : '<span class="small muted">none</span>', x: v => v.receipt ? 'Yes' : 'No' }, { k: 'topup', l: 'Top-up', r: v => v.topup ? esc(v.topup) + ' ' + spill(v.topupStatus === 'approved' ? 'Paid back' : 'Waiting', v.topupStatus === 'approved' ? 'ok' : 'warn') : '<span class="small muted">not yet</span>', x: v => v.topup }] }, { ic: 'receipt', pill: fxCount(DB.q('xpVouchers').length, 'voucher', 'vouchers') }) +
    fxTable({ id: 'xptop', title: 'Top-ups', rows: () => DB.q('xpTopups'), ph: 'Search top-ups', sort: { k: 'date', dir: -1 }, ps: 6,
      cols: [{ k: 'no', l: 'Top-up' }, { k: 'box', l: 'Box' }, { k: 'vouchers', l: 'Vouchers', num: true }, { k: 'amount', l: 'Amount', num: true, r: t => money(t.amount), x: t => t.amount }, { k: 'status', l: 'Status', r: t => spill(t.status === 'approved' ? 'Paid into box' : t.status === 'pending' ? 'Awaiting approval' : t.status, t.status === 'approved' ? 'ok' : t.status === 'pending' ? 'warn' : 'bad'), x: t => t.status }] }, { ic: 'coins', pill: fxCount(DB.q('xpTopups').length, 'top-up', 'top-ups') });
}
ACT['xp.box.new'] = () => openForm({ title: 'Petty cash box', submit: 'Create', fields: [{ n: 'name', l: 'Name', req: true, v: 'Head Office' }, { n: 'code', l: 'Cash account', t: 'select', req: true, blank: false, o: (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'cash').map(a => [a.code, a.code + ' · ' + a.name]) }, { n: 'float', l: 'Float (₦)', t: 'money', req: true, min: 1 }],
  onSubmit: v => { apiAct(() => API.post('/accounting/expenses/petty-cash/boxes', { name: v.name, account_code: v.code, float_kobo: kobo(v.float) }), { reload: ['xpBoxes', 'xpSummary'], ok: 'Petty cash box created' }); } });
ACT['xp.v.new'] = el => {
  const accts = DB.q('xpAccounts'); const ests = DB.q('estates'); const b = DB.q('xpBoxes').find(x => x.id === el.dataset.id);
  openForm({ title: 'Petty cash voucher: ' + b.name, submit: 'Record voucher', fields: [{ n: 'date', l: 'Date', t: 'date', req: true, v: xpToday(), half: true }, { n: 'amount', l: 'Amount (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'payee', l: 'Payee', req: true }, { n: 'acct', l: 'Account', t: 'select', req: true, blank: false, o: accts.map(a => [a.code, a.code + ' · ' + a.name]), half: true }, { n: 'estate', l: 'Estate', t: 'select', o: ests.map(e => [e.id, e.name]), half: true, ph: 'None' }, { n: 'desc', l: 'What was bought or paid for?', req: true }, { n: 'proof', l: 'Receipt (needed for any amount)', t: 'file', req: true, accept: 'image/*,application/pdf' }],
    onSubmit: v => { apiAct(async () => API.post('/accounting/expenses/petty-cash/vouchers', { box_id: b.id, spent_on: v.date, payee: v.payee, account_code: v.acct, amount_kobo: kobo(v.amount), description: v.desc || undefined, estate_id: v.estate || undefined, receipt: v.proof ? await finUpload(v.proof, v.proof_name) : undefined }), { reload: ['xpBoxes', 'xpVouchers', 'xpSummary', accChartColl(accFy()), accSumColl(accFy()), 'journals'], ok: 'Voucher recorded and posted' }); } });
};
ACT['xp.count'] = el => { const b = DB.q('xpBoxes').find(x => x.id === el.dataset.id); openForm({ title: 'Cash count: ' + b.name, submit: 'Record count', fields: [{ n: 'h', t: 'html', html: () => `<p class="small muted">The box should hold <b>${xpMoney(b.expected_cash_kobo)}</b>. Count it and enter what is there.</p>` }, { n: 'counted', l: 'Cash counted (₦)', t: 'money', req: true, min: 0 }, { n: 'note', l: 'Note' }],
  onSubmit: v => { apiAct(() => API.post('/accounting/expenses/petty-cash/counts', { box_id: b.id, counted_kobo: kobo(v.counted), note: v.note || undefined }), { reload: ['xpBoxes'], ok: r => r && r.difference_kobo ? 'Recorded. The count is ' + (r.difference_kobo < 0 ? 'short' : 'over') + ' by ' + xpMoney(Math.abs(r.difference_kobo)) : 'Recorded. The count agrees.' }); } }); };
ACT['xp.topup'] = el => { const b = DB.q('xpBoxes').find(x => x.id === el.dataset.id); const banks = xpBanks();
  openForm({ title: 'Top up ' + b.name, submit: 'Request top-up', fields: [{ n: 'h', t: 'html', html: () => `<p class="small muted">This asks for ${b.open_vouchers} vouchers totalling ${xpMoney(b.not_requested_kobo)} to be paid back into the box. Once approved, the bank pays it.</p>` }, { n: 'bank', l: 'Pay from', t: 'select', req: true, blank: false, o: banks.map(x => [x.code, x.code + ' · ' + x.name]) }],
    onSubmit: v => { apiAct(() => API.post('/accounting/expenses/petty-cash/topups', { box_id: b.id, paid_from_code: v.bank }), { reload: ['xpBoxes', 'xpVouchers', 'xpTopups', 'approvals'], ok: 'Top-up sent for approval' }); } }); };

/* ---------- missing receipts ---------- */
function xpMissing() {
  const M = DB.get('xpMissing', 'xpm'); if (!M) return emptyState('The report could not be loaded.', 'clip');
  const doc = { claim: 'Claim', voucher: 'Petty cash voucher', requisition: 'Requisition' };
  return `<div class="alert info" style="margin-bottom:12px">Every expense above ${xpMoney(M.receipt_required_above_kobo)} with no file behind it.</div>` +
    fxTable({ id: 'xpmissbs', title: 'By staff and month', rows: () => DB.get('xpMissing', 'xpm').by_staff_month.map((r, i) => ({ id: 'm' + i, ...r })), ph: 'Search staff', sort: { k: 'month', dir: -1 }, ps: 8, cols: [{ k: 'month', l: 'Month' }, { k: 'staff', l: 'Staff' }, { k: 'items', l: 'Items', num: true }, { k: 'amount_kobo', l: 'Amount', num: true, r: r => xpMoney(r.amount_kobo), x: r => naira(r.amount_kobo) }] }, { ic: 'clip', pill: fxCount(M.data.length, 'item', 'items') }) +
    fxTable({ id: 'xpmiss', title: 'Items without a receipt', rows: () => DB.get('xpMissing', 'xpm').data.map((r, i) => ({ id: 'i' + i, ...r })), ph: 'Search items', sort: { k: 'on_date', dir: -1 }, ps: 10, cols: [{ k: 'ref', l: 'Document', r: r => esc(r.ref) + `<div class="small muted">${doc[r.doc_type]}</div>`, x: r => r.ref }, { k: 'on_date', l: 'Date', r: r => fmtDate(r.on_date) }, { k: 'staff', l: 'Staff' }, { k: 'what', l: 'What' }, { k: 'amount_kobo', l: 'Amount', num: true, r: r => xpMoney(r.amount_kobo), x: r => naira(r.amount_kobo) },
      { k: 'act', l: '', r: r => (r.doc_type !== 'voucher' ? `<button class="btn sm ghost" data-act="xp.miss.open" data-t="${r.doc_type}" data-id="${r.doc_id}">Open</button> ` : '') + (perm('requisitions', 'view') ? `<button class="btn sm primary" data-act="xp.miss.up" data-t="${r.doc_type}" data-id="${r.doc_id}" data-line="${r.line_id || ''}" data-ref="${esc(r.ref)}" data-what="${esc(r.what || '')}">${icon('upload', 'sm')} Upload receipt</button>` : ''), x: () => '' }] }, { ic: 'warn' });
}

/* ---------- retire an advance (used from the requisition drawer) ---------- */
ACT['xp.retire'] = async el => {
  const e = DB.get('expenses', el.dataset.id); await DB.ensure([accChartColl(accFy())]); const banks = xpBanks(); const accts = DB.q('xpAccounts').length ? DB.q('xpAccounts') : (await API.get('/accounting/expenses/accounts')).data;
  openForm({ title: 'Retire advance ' + e.no, submit: 'Retire and post', fields: [{ n: 'h', t: 'html', html: () => `<p class="small muted">${esc(e.desc)}: <b>${money(e.amount)}</b> was advanced. Upload the receipt first (use Add proof on the requisition), then account for all of it: what was spent, and what came back.</p>` },
    { n: 'spent', l: 'Spent (₦)', t: 'money', req: true, min: 0, half: true }, { n: 'returned', l: 'Cash returned (₦)', t: 'money', min: 0, half: true, v: 0 }, { n: 'bank', l: 'Returned to', t: 'select', blank: false, o: banks.map(b => [b.code, b.code + ' · ' + b.name]), half: true }, { n: 'acct', l: 'Cost goes to', t: 'select', o: accts.map(a => [a.code, a.code + ' · ' + a.name]), half: true, ph: 'Estate development, or the requisition account' }, { n: 'note', l: 'Note' }],
    onSubmit: v => { apiAct(() => API.post('/accounting/expenses/requisitions/' + e.id + '/retire', { spent_kobo: kobo(v.spent), returned_kobo: kobo(v.returned || 0), returned_to_code: v.bank || undefined, cost_account_code: v.acct || undefined, note: v.note || undefined }), { reload: ['expenses', 'xpAdvances', 'xpSummary', 'journals', accChartColl(accFy()), accSumColl(accFy())], ok: 'Advance retired and posted' }).then(r => { if (r) closeAllOverlays(); }); } });
};

/* ---------- every expense, filled in from the ledger ---------- */
function xpAllExpenses() {
  const A = DB.get('xpAll', 'xpall'); const u = xpAllUI(); if (!A) return emptyState('The expenses could not be loaded.', 'list');
  const bar = `<div class="row wrap fx-bar"><label class="chip">From <input type="date" value="${u.from}" data-on="xp.allset" data-k="from"></label><label class="chip">To <input type="date" value="${u.to}" data-on="xp.allset" data-k="to"></label><span class="sp"></span><span class="small muted">Filled in by itself from every requisition, claim, petty cash voucher, bill, payroll run and bank payment.</span></div>`;
  return bar + fxTable({ id: 'xpall', title: 'All expenses', rows: () => DB.get('xpAll', 'xpall').data, ph: 'Search description, account or estate', sort: { k: 'on_date', dir: -1 }, ps: 15, onRow: r => openJournal(r.journal_id), empty: 'No expense was posted in this period.',
    filters: [{ k: 'src', l: 'From', o: [...new Set(A.data.map(r => r.source_label))], get: r => r.source_label }, { k: 'acct', l: 'Account', o: A.by_account.map(x => [x.code, x.code + ' · ' + x.name]), get: r => r.code }, { k: 'est', l: 'Estate', o: [...new Set(A.data.map(r => r.estate).filter(Boolean))], get: r => r.estate || '' }, { k: 'dep', l: 'Department', o: [...new Set(A.data.map(r => r.department).filter(Boolean))], get: r => r.department || '' }],
    cols: [{ k: 'on_date', l: 'Date', r: r => fmtDate(r.on_date), sv: r => r.on_date }, { k: 'what', l: 'What', r: r => `<div class="cellmain"><b style="font-weight:500">${esc(r.what || r.memo || '')}</b><span>${esc(r.journal_no)}${r.posted_by ? ' · ' + esc(r.posted_by) : ''}</span></div>`, x: r => r.what || r.memo || '' },
      { k: 'code', l: 'Account', r: r => `<div class="cellmain"><b style="font-weight:500">${esc(r.code)}</b><span>${esc(r.account_name)}</span></div>`, x: r => r.code + ' ' + r.account_name }, { k: 'source_label', l: 'From', r: r => `<span class="tag">${esc(r.source_label)}</span>`, x: r => r.source_label },
      { k: 'estate', l: 'Estate', r: r => esc(r.estate || ''), x: r => r.estate || '' }, { k: 'department', l: 'Department', r: r => esc(r.department || ''), x: r => r.department || '' },
      { k: 'files', l: 'Files', num: true, r: r => r.files ? icon('clip', 'sm') + ' ' + r.files : '', x: r => r.files }, { k: 'amount_kobo', l: 'Amount', num: true, r: r => xpMoney(r.amount_kobo), x: r => naira(r.amount_kobo) }] }, { ic: 'list', pill: fxCount(A.data.length, 'entry', 'entries') });
}
ACT['xp.allset'] = el => { xpAllUI()[el.dataset.k] = el.value; DB.invalidate(['xpAll']); render(); };

/* ---------- a receipt arrives later: open the item, or upload it from the list ---------- */
ACT['xp.miss.open'] = el => { const t = el.dataset.t, id = el.dataset.id; if (t === 'claim') openClaim(id); else if (t === 'requisition') openExpense(id); };
ACT['xp.miss.up'] = el => { const t = el.dataset.t, id = el.dataset.id, line = el.dataset.line || undefined;
  openForm({ title: 'Upload the receipt for ' + el.dataset.ref, submit: 'Upload receipt', fields: [{ n: 'h', t: 'html', html: `<p class="small muted">${esc(el.dataset.what || '')}. Once the receipt is attached the item leaves the missing list. Files can be added but never removed.</p>` }, { n: 'file', l: 'Receipt, invoice or teller (photo or PDF)', t: 'file', req: true, accept: 'image/*,application/pdf' }, { n: 'label', l: 'What is it?', t: 'select', blank: false, o: XP_LABELS, v: 'receipt' }],
    onSubmit: v => { apiAct(async () => API.post('/accounting/expenses/missing-receipts/receipt', { doc_type: t, doc_id: id, line_id: line, file: await finUpload(v.file, v.file_name), label: v.label }), { reload: ['xpMissing', 'xpSummary', 'expenses', 'xpClaims'], ok: 'Receipt attached' }); } }); };
