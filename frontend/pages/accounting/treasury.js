'use strict';
/* Banks and cash (specification section 11): balances by group, record payment, record receipt, transfer, and proof that must be on file. */

const TB_METHODS = [['transfer', 'Bank transfer'], ['cheque', 'Cheque'], ['pos', 'POS or card'], ['cash_withdrawal', 'Cash withdrawal']];
const TB_PROOF_LABELS = [['invoice', 'Invoice'], ['receipt', 'Receipt'], ['pos_slip', 'POS slip'], ['transfer_confirmation', 'Transfer confirmation'], ['teller', 'Teller'], ['other', 'Other']];
const TB_ST = { pending: ['Awaiting approval', 'warn'], approved: ['Posted', 'ok'], rejected: ['Rejected', 'bad'], returned: ['Returned', 'bad'] };
const tbGroups = { operations: 'Operations', sub_operations: 'Sub-operations', savings: 'Savings', investments: 'Investments', development: 'Development', cash: 'Petty cash' };

COLL.tbBalances = async () => !perm('accounting', 'view') ? [] : [{ id: 'tbb', ...(await API.get('/accounting/bank/balances', UI.tbAsAt ? { as_at: UI.tbAsAt } : {})) }];
ACT['tb.asat'] = el => { UI.tbAsAt = el.value || ''; DB.invalidate('tbBalances'); render(); };
COLL.tbPayments = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/bank/payments')).data.map(p => ({
  id: p.id, no: p.payment_no, date: day(p.pay_date), bankCode: p.paid_from_code, bank: p.bank_name, group: p.bank_group, payee: p.payee, method: p.method, total: naira(p.total_kobo), wht: naira(p.wht_kobo), charge: naira(p.bank_charge_kobo),
  status: p.status, by: p.created_by_name, approvalId: p.approval_id || '', md: !!p.md_exception, proof: p.proof, created: ms(p.created_at) }));
COLL.tbTransfers = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/bank/transfers')).data.map(t => ({
  id: t.id, no: t.transfer_no, date: day(t.transfer_date), from: t.from_code + ' · ' + t.from_name, to: t.to_code + ' · ' + t.to_name, amount: naira(t.amount_kobo), ref: t.bank_reference || '', status: t.status, by: t.created_by_name, approvalId: t.approval_id || '', proof: t.proof, created: ms(t.created_at) }));
COLL.tbMissing = async () => !perm('accounting', 'view') ? [] : [{ id: 'tbm', ...(await API.get('/accounting/bank/missing-proof')) }];
if (typeof APPROVAL_LABEL !== 'undefined') Object.assign(APPROVAL_LABEL, { bank_payment: 'Bank payment', bank_payment_md: 'Bank payment (development bank, other use)', bank_transfer: 'Transfer between banks' });
if (typeof APPR_COLL !== 'undefined') Object.assign(APPR_COLL, { bank_payment: 'tbPayments', bank_payment_md: 'tbPayments', bank_transfer: 'tbTransfers' });
const tbNeeds = () => ['depts', 'tbBalances', 'tbPayments', 'tbTransfers', 'tbMissing', 'approvals', 'rvContracts', accChartColl(accFy())];
const tbBanks = () => (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank');
const tbProofTag = p => p.proof && p.proof.missing && !['rejected', 'returned'].includes(p.status) ? ` <span class="pill bad" title="Needs ${esc(p.proof.required_text)}">Proof missing</span>` : '';

/* ---------- the top of the Bank tab ---------- */
function bankTreasury() {
  if (!perm('accounting', 'view')) return '';
  const B = DB.get('tbBalances', 'tbb'); if (!B) return '';
  const row = a => `<tr class="clk" data-act="bank.open" data-id="${a.code}"><td>${a.code}</td><td>${esc(a.name)}</td><td class="num">${a.wrong_side ? `<span class="red">${xpMoney(a.ledger_kobo)}</span>` : xpMoney(a.ledger_kobo)}</td><td class="num">${a.statement_kobo == null ? '—' : xpMoney(a.statement_kobo)}</td><td class="num">${a.unmatched ? a.unmatched + (a.unmatched === 1 ? ' line' : ' lines') : (a.statement_kobo == null ? '' : '0')}</td><td>${a.last_reconciled ? fmtDate(a.last_reconciled) : '—'}</td></tr>`;
  const group = g => { const list = B.accounts.filter(a => a.group === g); if (!list.length) return ''; return `<tr><th colspan="6">${tbGroups[g].toUpperCase()}</th></tr>${list.map(row).join('')}<tr class="sub"><td colspan="2">${tbGroups[g]} total</td><td class="num">${xpMoney(list.reduce((s, a) => s + a.ledger_kobo, 0))}</td><td colspan="3"></td></tr>`; };
  const post = accCan('post');
  const acts = `<label class="chip">As at <input type="date" value="${esc(B.as_at)}" max="${today()}" data-on="tb.asat" aria-label="As at"></label>` + (post ? `<button class="btn sm primary" data-act="tb.pay">${icon('plus', 'sm')} Record payment</button><button class="btn sm" data-act="tb.receipt">${icon('plus', 'sm')} Record receipt</button><button class="btn sm" data-act="tb.transfer">Transfer</button><button class="btn sm" data-act="bank.import">${icon('upload', 'sm')} Upload statement</button>` : '') + (accCan('view') ? `<button class="btn sm ghost" data-act="rules.open">Bank rules</button>` : '') + (post ? `<button class="btn sm ghost" data-act="bank.addacct">Add a bank</button>` : '');
  const balances = `<section class="card" style="margin-bottom:14px"><div class="ch"><span class="ci">${icon('wallet')}</span><h3>Bank accounts</h3><span class="sp"></span>${acts}</div>
    <p class="small muted" style="margin:0 0 8px">Each bank here is also an account in the chart of accounts (one list, not two). Balances are live from the ledger as at ${fmtDate(B.as_at)}; Statement is the last uploaded bank statement balance. Click a bank to see everything that came in and went out of it.</p>
    <table class="tbl fx-rep"><thead><tr><th>Code</th><th>Account</th><th class="num">Ledger balance</th><th class="num">Statement</th><th class="num">Unmatched</th><th>Last reconciled</th></tr></thead><tbody>${group('operations')}${group('sub_operations')}${group('savings')}${group('investments')}${group('development')}${group('cash')}
    <tr class="sub"><th colspan="2">TOTAL CASH AND BANK</th><th class="num">${xpMoney(B.totals.all_kobo)}</th><th colspan="3"></th></tr></tbody></table>
    ${perm('accounting', 'close') ? `<p class="small muted" style="margin-top:8px">Development banks are for estate development only. Anything else is ${B.development_bank_rule === 'block' ? '<b>blocked</b>' : '<b>sent to the Managing Director</b>'}. <button class="btn sm ghost" data-act="tb.rule">Change</button></p>` : ''}</section>`;
  const pays = DB.q('tbPayments'), trs = DB.q('tbTransfers'); const open = pays.filter(p => ['pending', 'returned'].includes(p.status)).length + trs.filter(t => ['pending', 'returned'].includes(t.status)).length;
  const M = DB.get('tbMissing', 'tbm'); const miss = M ? M.data.length : 0;
  const list = fxTable({ id: 'tbpay', title: 'Payments and transfers', rows: () => DB.q('tbPayments').map(p => ({ ...p, kind: 'Payment' })).concat(DB.q('tbTransfers').map(t => ({ id: t.id, no: t.no, date: t.date, bank: t.from, payee: 'Transfer to ' + t.to, total: t.amount, status: t.status, proof: t.proof, by: t.by, kind: 'Transfer', created: t.created }))), ph: 'Search payments', sort: { k: 'date', dir: -1 }, ps: 8,
    onRow: p => p.kind === 'Payment' ? openBankPayment(p.id) : openBankTransfer(p.id), filters: [{ k: 'status', l: 'Status', o: Object.entries(TB_ST).map(([k, v]) => [k, v[0]]), get: p => p.status }],
    cols: [{ k: 'no', l: 'No.', r: p => esc(p.no) + `<div class="small muted">${p.kind}</div>`, x: p => p.no }, { k: 'date', l: 'Date', r: p => fmtDate(p.date), x: p => p.date }, { k: 'payee', l: 'Paid to', r: p => esc(p.payee) + `<div class="small muted">${esc(p.bank)}</div>`, x: p => p.payee }, { k: 'total', l: 'Amount', num: true, r: p => money(p.total), x: p => p.total },
      { k: 'status', l: 'Status', r: p => spill(TB_ST[p.status][0], TB_ST[p.status][1]) + tbProofTag(p), x: p => TB_ST[p.status][0] }] }, { ic: 'receipt', pill: fxCount(pays.length + trs.length, 'item', 'items') });
  const missing = miss ? fxTable({ id: 'tbmiss', title: 'Missing proof', rows: () => DB.get('tbMissing', 'tbm').data.map((r, i) => ({ id: 'm' + i, ...r })), ph: 'Search', sort: { k: 'on_date', dir: -1 }, ps: 6,
    cols: [{ k: 'ref', l: 'Document', r: r => esc(r.ref) + `<div class="small muted">${esc(r.doc_type.replace('_', ' '))}</div>`, x: r => r.ref }, { k: 'on_date', l: 'Date', r: r => fmtDate(r.on_date) }, { k: 'bank', l: 'Bank' }, { k: 'staff', l: 'Staff' }, { k: 'what', l: 'What' }, { k: 'amount_kobo', l: 'Amount', num: true, r: r => xpMoney(r.amount_kobo), x: r => naira(r.amount_kobo) }, { k: 'needs', l: 'Needs' }] }, { ic: 'warn', pill: fxCount(miss, 'item', 'items') }) : '';
  return (open ? `<div class="alert info" style="margin-bottom:12px">${open} payment${open === 1 ? '' : 's'} or transfer${open === 1 ? '' : 's'} waiting for approval or proof.</div>` : '') + balances + list + missing + '<div style="height:14px"></div>';
}
ACT['tb.rule'] = () => { const B = DB.get('tbBalances', 'tbb'); openForm({ title: 'Development banks', submit: 'Save', fields: [{ n: 'rule', l: 'A payment from a development bank that is not for development', t: 'select', req: true, blank: false, o: [['block', 'Is blocked'], ['md_approval', 'Goes to the Managing Director for approval']], v: B.development_bank_rule }],
  onSubmit: v => { apiAct(() => API.put('/accounting/bank/development-rule', { development_bank_rule: v.rule }), { reload: ['tbBalances'], ok: 'Saved' }); } }); };

/* ---------- record a payment ---------- */
let PF = null;
const pfBlank = () => ({ account_code: '6200', description: '', amount: '', vat: false, estate: '', dept: '' });
function pfBody() {
  const banks = (DB.q(accChartColl(accFy())) || []).filter(a => ['bank', 'cash'].includes(a.sub_type)); const accts = (DB.q(accChartColl(accFy())) || []).filter(a => a.type === 'expense' || a.code === '1210' || a.code === '2070'); const ests = DB.q('estates');
  const dev = (banks.find(b => b.code === PF.bank) || {}).bank_group === 'development'; const inp = 'style="border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:100%"';
  const total = sum(PF.lines, l => Number(l.amount) || 0); const wht = Math.round(total * (Number(PF.wht) || 0)) / 100;
  const need = ({ transfer: 'the supplier invoice or receipt', cheque: 'the supplier invoice or receipt', pos: 'the POS slip or shop receipt', cash_withdrawal: 'the withdrawal slip or cheque stub' })[PF.method];
  return `<div class="fgrid"><div class="fld"><label>Paid from <span class="req">*</span></label><select data-pf="bank" ${inp}>${opts(banks.map(b => [b.code, b.code + ' · ' + b.name + (b.bank_group === 'development' ? ' (development)' : '')]), PF.bank, 'Choose the bank')}</select></div><div class="fld"><label>Date <span class="req">*</span></label><input type="date" data-pf="date" value="${PF.date}" ${inp}></div></div>
  <div class="fgrid" style="margin-top:10px"><div class="fld"><label>Payee <span class="req">*</span></label><input data-pf="payee" value="${esc(PF.payee)}" placeholder="Supplier, staff or other" ${inp}></div><div class="fld"><label>Method</label><select data-pf="method" ${inp}>${opts(TB_METHODS, PF.method)}</select></div></div>
  <div class="fld" style="margin-top:10px"><label>Bank reference</label><input data-pf="ref" value="${esc(PF.ref)}" placeholder="The reference on the alert or transfer receipt" ${inp}></div>
  ${dev ? '<div class="alert info" style="margin-top:10px"><span>This is a development bank. Charge the payment to 1210 Estate Development in Progress and choose the estate.</span></div>' : ''}
  <table class="tbl" style="margin-top:12px"><thead><tr><th>What was it for</th><th>Account</th><th class="num">Amount (₦)</th><th>Estate</th><th>Department</th><th></th></tr></thead><tbody>${PF.lines.map((l, i) => `<tr><td><input data-pf="ldesc" data-i="${i}" value="${esc(l.description)}" ${inp}><label class="small"><input type="checkbox" data-pf="lvat" data-i="${i}" ${l.vat ? 'checked' : ''}> VAT included</label></td><td><select data-pf="lacct" data-i="${i}" ${inp}>${opts(accts.map(a => [a.code, a.code + ' · ' + a.name]), l.account_code)}</select></td><td><input type="number" min="0" step="0.01" data-pf="lamt" data-i="${i}" value="${l.amount}" style="text-align:right;border:1px solid #CBD1CB;border-radius:10px;padding:8px;width:130px"></td><td><select data-pf="lest" data-i="${i}" ${inp}>${opts(ests.map(e => [e.id, e.name]), l.estate, 'None')}</select></td><td><select data-pf="ldept" data-i="${i}" ${inp}>${opts((DB.q('depts') || []).map(d => [d.id, d.name]), l.dept, 'None')}</select></td><td><button class="btn sm ghost" data-act="tb.pf.del" data-i="${i}" aria-label="Remove line">${icon('x', 'sm')}</button></td></tr>`).join('')}</tbody></table>
  <div class="row" style="margin-top:10px"><button class="btn sm" data-act="tb.pf.add">${icon('plus', 'sm')} Add line</button><span class="sp"></span><span id="pf-total" class="pill">Total: ${money(total)}${wht ? ' · WHT ' + money(wht) + ' · to the bank ' + money(total - wht) : ''}</span></div>
  <div class="fgrid" style="margin-top:10px"><div class="fld"><label>Withholding tax (%)</label><input type="number" min="0" max="100" step="0.01" data-pf="wht" value="${PF.wht}" placeholder="0" ${inp}></div><div class="fld"><label>Bank charge (₦)</label><input type="number" min="0" step="0.01" data-pf="charge" value="${PF.charge}" placeholder="Posted to 6800 Bank Charges" ${inp}></div></div>
  <div class="fgrid" style="margin-top:10px"><div class="fld"><label>Proof (needed to approve: ${need})</label><input type="file" accept="image/*,application/pdf" data-pf="file1"></div><div class="fld"><label>Label</label><select data-pf="label1" ${inp}>${opts(TB_PROOF_LABELS, PF.label1)}</select></div></div>
  <div class="fgrid" style="margin-top:6px"><div class="fld"><label>Also attach (optional)</label><input type="file" accept="image/*,application/pdf" data-pf="file2"></div><div class="fld"><label>Label</label><select data-pf="label2" ${inp}>${opts(TB_PROOF_LABELS, PF.label2)}</select></div></div>
  <p class="small muted" style="margin-top:8px">It goes for approval (the Accountant, and the Managing Director above ₦1,000,000) and posts when approved. Without the proof it cannot be approved. Files can be added later but never removed.</p>`;
}
const pfFoot = () => '<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" data-act="tb.pf.submit">Submit for approval</button>';
const pfRepaint = () => { const e = OV.stack[OV.stack.length - 1]; paintOverlay(e, { title: 'Record payment', body: pfBody(), foot: pfFoot() }); };
function pfRead(e) {
  const t = e.target, k = t.dataset && t.dataset.pf; if (!k || !PF) return;
  const L = { ldesc: 'description', lamt: 'amount', lacct: 'account_code', lest: 'estate', ldept: 'dept' };
  if (k in L) PF.lines[+t.dataset.i][L[k]] = t.value; else if (k === 'lvat') PF.lines[+t.dataset.i].vat = t.checked; else if (k === 'file1' || k === 'file2') PF[k] = t.files[0] || null; else PF[k] = t.value;
  if (['bank', 'method'].includes(k)) pfRepaint();
  const el = $('#pf-total'); if (el) { const total = sum(PF.lines, l => Number(l.amount) || 0), wht = Math.round(total * (Number(PF.wht) || 0)) / 100; el.textContent = 'Total: ' + money(total) + (wht ? ' · WHT ' + money(wht) + ' · to the bank ' + money(total - wht) : ''); }
}
ACT['tb.pay'] = () => {
  PF = { bank: '', date: today(), payee: '', method: 'transfer', ref: '', lines: [pfBlank()], wht: '', charge: '', file1: null, label1: 'invoice', file2: null, label2: 'transfer_confirmation' };
  const id = openModal({ title: 'Record payment', xl: true, live: false, body: pfBody(), foot: pfFoot() }); const root = OV.stack.find(e => e.id === id).root; root.addEventListener('input', pfRead); root.addEventListener('change', pfRead);
};
ACT['tb.pf.add'] = () => { PF.lines.push(pfBlank()); pfRepaint(); };
ACT['tb.pf.del'] = el => { if (PF.lines.length > 1) PF.lines.splice(+el.dataset.i, 1); pfRepaint(); };
ACT['tb.pf.submit'] = () => {
  if (!PF.bank) return toast('Choose the bank this was paid from.', 'warn'); if (!PF.payee.trim()) return toast('Say who was paid.', 'warn');
  const lines = PF.lines.filter(l => Number(l.amount) > 0); if (!lines.length) return toast('Add at least one line with an amount.', 'warn');
  apiAct(async () => {
    const r = await API.post('/accounting/bank/payments', { paid_from_code: PF.bank, pay_date: PF.date, payee: PF.payee.trim(), method: PF.method, bank_reference: PF.ref || undefined, wht_pct: Number(PF.wht) || undefined, bank_charge_kobo: PF.charge ? kobo(PF.charge) : undefined,
      lines: lines.map(l => ({ account_code: l.account_code, description: l.description || undefined, amount_kobo: kobo(l.amount), vat_included: !!l.vat, estate_id: l.estate || undefined, department_id: l.dept || undefined })) });
    for (const [f, lab] of [[PF.file1, PF.label1], [PF.file2, PF.label2]]) if (f) await API.post('/accounting/expenses/attachments', { doc_type: 'bank_payment', doc_id: r.id, file: await xpFile(f), label: lab });
    return r;
  }, { reload: ['tbPayments', 'tbMissing', 'approvals'], ok: r => 'Payment ' + (r && r.payment_no || '') + ' is waiting for approval' }).then(r => { if (r) closeAllOverlays(); });
};

/* ---------- a payment or transfer ---------- */
async function openBankPayment(id) {
  let d; try { d = await API.get('/accounting/bank/payments/' + id); } catch (e) { return toast(e.message, 'bad'); }
  const a = d.approval_id ? (await DB.ensure(['approvals']), DB.get('approvals', d.approval_id)) : null;
  openDrawer(() => ({ title: esc(d.payment_no) + ' · ' + esc(d.payee),
    body: `<div class="row" style="margin-bottom:12px">${spill(TB_ST[d.status][0], TB_ST[d.status][1])}${d.md_exception ? ' <span class="pill warn">Development bank, other use: Managing Director approves</span>' : ''}</div>${kv([['Paid from', esc(d.paid_from_code + ' · ' + d.bank_name)], ['Date', fmtDate(day(d.pay_date))], ['Method', esc((TB_METHODS.find(m => m[0] === d.method) || [0, d.method])[1])], d.bank_reference ? ['Bank reference', esc(d.bank_reference)] : null, ['For', `<b>${xpMoney(d.total_kobo)}</b>`], d.wht_kobo ? ['Withholding tax', xpMoney(d.wht_kobo)] : null, d.bank_charge_kobo ? ['Bank charge', xpMoney(d.bank_charge_kobo)] : null, ['Leaves the bank', `<b>${xpMoney(Number(d.total_kobo) - Number(d.wht_kobo) + Number(d.bank_charge_kobo))}</b>`]])}
      <div class="sec"><h4>Lines</h4><table class="tbl"><tbody>${d.lines.map(l => `<tr><td>${esc(l.description || l.account_name)}<div class="small muted">${esc(l.account_code)} · ${esc(l.account_name)}${l.estate ? ' · ' + esc(l.estate) : ''}</div></td><td class="num">${xpMoney(l.amount_kobo)}</td></tr>`).join('')}</tbody></table></div>
      ${d.proof.missing && !['rejected'].includes(d.status) ? `<div class="alert bad" style="margin:12px 0"><b>Proof missing.</b> It cannot be approved until ${esc(d.proof.required_text)} is attached.</div>` : ''}${xpProofHtml(d.attachments)}${a ? `<div class="sec"><h4>Approval</h4>${chainView(a)}</div>` : ''}`,
    foot: (a && canDecide(a) ? `<button class="btn danger" data-act="appr.reject" data-id="${a.id}">Reject</button><button class="btn" data-act="appr.return" data-id="${a.id}">Return</button><button class="btn primary" data-act="appr.approve" data-id="${a.id}">Approve and post</button>` : '') +
      (d.status === 'approved' ? `<button class="btn" data-act="pv.bank" data-id="${id}" data-no="${esc(d.payment_no)}">${icon('download', 'sm')} Payment voucher</button>` : '') + (accCan('post') && d.status !== 'rejected' ? `<button class="btn" data-act="xp.proof" data-type="bank_payment" data-id="${id}">${icon('upload', 'sm')} Add proof</button>` : '') || '<button class="btn" data-act="ov.close">Close</button>' }), { wide: true });
}
async function openBankTransfer(id) {
  const t = DB.get('tbTransfers', id); if (!t) return; const a = t.approvalId ? (await DB.ensure(['approvals']), DB.get('approvals', t.approvalId)) : null;
  openDrawer(() => ({ title: esc(t.no) + ' · transfer', body: `<div class="row" style="margin-bottom:12px">${spill(TB_ST[t.status][0], TB_ST[t.status][1])}</div>${kv([['From', esc(t.from)], ['To', esc(t.to)], ['Amount', `<b>${money(t.amount)}</b>`], ['Date', fmtDate(t.date)], t.ref ? ['Bank reference', esc(t.ref)] : null, ['Entered by', esc(t.by)]])}${t.proof.missing && t.status !== 'rejected' ? `<div class="alert bad" style="margin:12px 0"><b>Proof missing.</b> Attach ${esc(t.proof.required_text)} before it can be approved.</div>` : ''}${a ? `<div class="sec"><h4>Approval</h4>${chainView(a)}</div>` : ''}`,
    foot: (a && canDecide(a) ? `<button class="btn danger" data-act="appr.reject" data-id="${a.id}">Reject</button><button class="btn primary" data-act="appr.approve" data-id="${a.id}">Approve and post</button>` : '') + (accCan('post') && t.status !== 'rejected' ? `<button class="btn" data-act="xp.proof" data-type="bank_transfer" data-id="${id}">${icon('upload', 'sm')} Add proof</button>` : '') || '<button class="btn" data-act="ov.close">Close</button>' }), { wide: true });
}

/* ---------- transfer and receipt ---------- */
ACT['tb.transfer'] = () => {
  const banks = (DB.q(accChartColl(accFy())) || []).filter(a => ['bank', 'cash'].includes(a.sub_type)).map(b => [b.code, b.code + ' · ' + b.name]);
  openForm({ title: 'Transfer between our own accounts', submit: 'Submit for approval', fields: [{ n: 'from', l: 'From', t: 'select', req: true, o: banks, half: true, ph: 'Choose' }, { n: 'to', l: 'To', t: 'select', req: true, o: banks, half: true, ph: 'Choose' }, { n: 'amount', l: 'Amount (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'date', l: 'Date', t: 'date', req: true, v: today(), half: true }, { n: 'ref', l: 'Bank reference' }, { n: 'proof', l: 'Transfer confirmation (needed to approve)', t: 'file', accept: 'image/*,application/pdf' }, { n: 'h', t: 'html', html: () => '<p class="small muted">Moving money between our own banks is not an income or an expense. Moniepoint funding Wema for a development job is the usual case.</p>' }],
    onSubmit: v => { apiAct(async () => { const r = await API.post('/accounting/bank/transfers', { from_code: v.from, to_code: v.to, amount_kobo: kobo(v.amount), transfer_date: v.date, bank_reference: v.ref || undefined }); if (v.proof) await API.post('/accounting/expenses/attachments', { doc_type: 'bank_transfer', doc_id: r.id, file: await finUpload(v.proof, v.proof_name), label: 'transfer_confirmation' }); return r; }, { reload: ['tbTransfers', 'tbMissing', 'approvals'], ok: 'Transfer submitted for approval' }); } });
};
ACT['tb.receipt'] = () => {
  const sales = DB.q('rvContracts').filter(c => c.status === 'active' && c.price - c.paid > 0); if (!sales.length) return toast('There is no contract waiting for money.', 'warn');
  const banks = tbBanks();
  openForm({ title: 'Record receipt', submit: 'Record receipt', fields: [{ n: 'sale', l: 'Client and contract', t: 'select', req: true, blank: false, o: sales.map(c => [c.id, c.client + ' · ' + c.no + ' · owes ' + money(c.price - c.paid)]) }, { n: 'amount', l: 'Amount (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'date', l: 'Date', t: 'date', req: true, v: today(), half: true },
    { n: 'bank', l: 'Bank it entered', t: 'select', req: true, o: banks.map(b => [b.code, b.code + ' · ' + b.name]), half: true, ph: 'Choose the bank' }, { n: 'method', l: 'Method', t: 'select', req: true, blank: false, o: [['transfer', 'Transfer'], ['cash_deposit', 'Cash deposit'], ['cheque', 'Cheque'], ['pos', 'POS']], half: true }, { n: 'ref', l: 'Bank reference' }, { n: 'proof', l: 'Teller or credit alert (the stamped teller is required for cash and cheques)', t: 'file', accept: 'image/*,application/pdf' }],
    onSubmit: v => { apiAct(async () => API.post('/accounting/bank/receipts', { sale_id: v.sale, amount_kobo: kobo(v.amount), method: v.method, bank_code: v.bank, bank_reference: v.ref || undefined, paid_on: v.date, proof_file: v.proof ? await finUpload(v.proof, v.proof_name) : undefined }), { reload: ['rvReceipts', 'payments', 'approvals'], ok: 'Receipt recorded. A second officer must approve it.' }); } });
};
