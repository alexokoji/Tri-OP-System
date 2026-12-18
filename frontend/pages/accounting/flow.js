'use strict';
/* The QuickBooks-style flow: bank rules, pay runs, recurring entries, undoing a reconciliation sign-off. */
Object.assign(APPROVAL_LABEL, { reconciliation_undo: 'Undo reconciliation sign-off' });
if (typeof APPR_COLL !== 'undefined') Object.assign(APPR_COLL, { reconciliation_undo: 'bankAccts' });
const FLOW_FREQ = [['weekly', 'Every week'], ['monthly', 'Every month'], ['quarterly', 'Every 3 months'], ['yearly', 'Every year']];
const flowFreq = k => (FLOW_FREQ.find(f => f[0] === k) || [k, k])[1];
const flowAcctOpts = types => DB.q('accounts').filter(a => a.active !== false && types.includes(a.type)).sort(by(a => a.code)).map(a => [a.code, a.code + ' · ' + a.name]);

/* ---------- collections ---------- */
COLL.bankRules = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/bank-rules')).data.map(r => ({
  id: r.id, name: r.name, text: r.match_text, type: r.match_type, dir: r.direction, bankId: r.bank_account_id || '', bankName: r.bank_account_name || 'All bank accounts', action: r.action, code: r.account_code,
  acctName: r.account_name || r.account_code, memo: r.memo || '', auto: !!r.auto_apply, active: !!r.active, used: r.times_used || 0, min: r.min_kobo == null ? '' : naira(r.min_kobo), max: r.max_kobo == null ? '' : naira(r.max_kobo) }));
COLL.payRuns = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/pay-runs')).data.map(r => ({ id: r.id, no: r.run_no, date: day(r.pay_date), status: r.status, total: naira(r.total_kobo), bank: r.bank_account_name, bills: r.bills, by: r.created_by_name || '', note: r.note || '' }));
COLL.payBills = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/pay-runs/bills')).data.map(b => ({ id: b.id, no: b.bill_no, vendor: b.vendor_name, vinv: b.vendor_invoice_no || '', due: day(b.due_date), open: naira(b.open_kobo), ready: b.vendor_status === 'approved' && !!b.bank_account_no && !!b.bank_name, desc: b.description }));
COLL.recurring = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/recurring')).data.map(t => ({ id: t.id, name: t.name, kind: t.kind, freq: t.frequency, next: day(t.next_date), end: t.end_date ? day(t.end_date) : '', active: !!t.active, runs: t.runs, last: t.last_run_on ? day(t.last_run_on) : '', err: t.last_error || '', by: t.created_by_name || '' }));
const recSignColl = id => accSpecColl('recsign:' + id, '/accounting/bank-accounts/' + id + '/reconciliations');

/* ---------- bank rules ---------- */
function openRules() {
  const R = DB.q('bankRules'), post = accCan('post');
  const when = r => `${r.dir === 'in' ? 'Money in' : r.dir === 'out' ? 'Money out' : 'Any line'} · ${r.type === 'equals' ? 'is exactly' : r.type === 'starts_with' ? 'starts with' : 'contains'} “${esc(r.text)}”${r.min !== '' || r.max !== '' ? ' · ' + (r.min !== '' ? 'from ' + money(r.min) : '') + (r.max !== '' ? ' up to ' + money(r.max) : '') : ''}<div class="small muted">${esc(r.bankName)}</div>`;
  openModal({ title: 'Bank rules', xl: true, live: false, body: `<p class="small muted" style="margin-bottom:10px"><b>What is a bank rule?</b> A shortcut for lines that keep repeating on your bank statement, like the monthly account charge or interest. You say "if a line has these words, record it against this account". When you upload a statement, a line that fits a rule is suggested that entry (or posted straight away if the rule is automatic). Rules are tried from the top; the first that fits wins. You do not need any to use the bank pages.</p>${R.length ? `<table class="tbl"><thead><tr><th>Rule</th><th>When the line</th><th>Then</th><th class="num">Used</th><th></th></tr></thead><tbody>${R.map(r => `<tr><td><b>${esc(r.name)}</b>${r.active ? '' : ' ' + spill('Paused', '')}</td><td>${when(r)}</td><td>${r.action === 'transfer' ? 'Transfer to ' : 'Record as '}${esc(r.acctName)}<div class="small muted">${r.auto ? 'Posted automatically' : 'Suggested for a click'}</div></td><td class="num">${r.used}</td><td>${post ? `<button class="btn sm ghost" data-act="rules.edit" data-id="${r.id}">Edit</button><button class="btn sm ghost" data-act="rules.toggle" data-id="${r.id}">${r.active ? 'Pause' : 'Resume'}</button><button class="btn sm ghost" data-act="rules.del" data-id="${r.id}">Delete</button>` : ''}</td></tr>`).join('')}</tbody></table>` : emptyState('No rules yet. Make one for the bank charges and interest that repeat every month.', 'bolt')}`,
    foot: '<button class="btn" data-act="ov.close">Close</button>' + (post ? '<button class="btn" data-act="rules.run">Apply rules to open lines</button><button class="btn primary" data-act="rules.new">New rule</button>' : '') });
}
ACT['rules.open'] = () => openRules();
const ruleBack = () => { closeAllOverlays(); setTimeout(openRules, 50); };
function ruleForm(r) {
  const banks = DB.q('bankAccts').filter(a => a.active); const bankCodes = new Set(banks.map(a => a.code));
  openForm({ title: r ? 'Edit rule' : 'New bank rule', submit: r ? 'Save rule' : 'Create rule', wide: true,
    fields: [{ n: 'name', l: 'Name', req: true, ph: 'e.g. Monthly account charge' }, { n: 'text', l: 'Statement line has these words', req: true, half: true, ph: 'e.g. maintenance charge' },
      { n: 'type', l: 'How it matches', t: 'select', blank: false, half: true, o: [['contains', 'Contains the words'], ['starts_with', 'Starts with the words'], ['equals', 'Is exactly the words']] },
      { n: 'dir', l: 'Money', t: 'select', blank: false, half: true, o: [['any', 'In or out'], ['in', 'Money in'], ['out', 'Money out']] }, { n: 'bank', l: 'Bank account', t: 'select', half: true, blank: 'All bank accounts', o: banks.map(a => [a.id, a.name]) },
      { n: 'min', l: 'Smallest amount (₦, optional)', t: 'money', half: true, min: 0 }, { n: 'max', l: 'Largest amount (₦, optional)', t: 'money', half: true, min: 0 },
      { n: 'code', l: 'Then post it to', t: 'select', req: true, blank: false, o: flowAcctOpts(['expense', 'income']).concat(banks.map(a => [a.code, 'Transfer to ' + a.name])) },
      { n: 'memo', l: 'Description on the entry (optional)' }, { n: 'auto', t: 'check', l: 'Post it automatically when a statement is imported' }],
    vals: r ? { name: r.name, text: r.text, type: r.type, dir: r.dir, bank: r.bankId, min: r.min, max: r.max, code: r.code, memo: r.memo, auto: r.auto } : { type: 'contains', dir: 'any' },
    onSubmit: v => {
      const body = { name: v.name.trim(), match_text: v.text.trim(), match_type: v.type || 'contains', direction: v.dir || 'any', bank_account_id: v.bank || null, min_kobo: v.min ? kobo(v.min) : null, max_kobo: v.max ? kobo(v.max) : null, account_code: v.code, action: bankCodes.has(v.code) ? 'transfer' : 'entry', memo: v.memo || null, auto_apply: !!v.auto };
      apiAct(() => r ? API.patch('/accounting/bank-rules/' + r.id, body) : API.post('/accounting/bank-rules', body), { reload: ['bankRules'], ok: r ? 'Rule saved' : 'Rule created' }).then(x => { if (x) ruleBack(); });
    } });
}
ACT['rules.new'] = () => ruleForm(null);
ACT['rules.edit'] = el => ruleForm(DB.get('bankRules', el.dataset.id));
ACT['rules.toggle'] = el => { const r = DB.get('bankRules', el.dataset.id); apiAct(() => API.patch('/accounting/bank-rules/' + r.id, { active: !r.active }), { reload: ['bankRules'], ok: r.active ? 'Rule paused' : 'Rule resumed' }).then(x => { if (x) ruleBack(); }); };
ACT['rules.del'] = el => { const r = DB.get('bankRules', el.dataset.id); confirmDlg(`Delete the rule “${esc(r.name)}”? Entries it already made stay.`, () => { apiAct(() => API.del('/accounting/bank-rules/' + r.id), { reload: ['bankRules', 'bankTxns'], ok: 'Rule deleted' }).then(x => { if (x) ruleBack(); }); }, { title: 'Delete rule', yes: 'Delete' }); };
ACT['rules.run'] = () => { apiAct(() => API.post('/accounting/bank-rules/run', {}), { reload: ['bankTxns', 'bankAccts', 'journals'] }).then(r => { if (r) { closeAllOverlays(); toast(r.tagged ? `${r.tagged} lines fit a rule` + (r.applied ? `, ${r.applied} posted automatically` : '') + (r.skipped ? `, ${r.skipped} could not be posted and stay as suggestions` : '') : 'No open line fits a rule.'); } }); };
ACT['bank.rule'] = el => { apiAct(() => API.post('/accounting/bank-transactions/' + el.dataset.id + '/apply-rule'), { reload: BANK_RELOAD, ok: 'Rule applied' }); };

/* ---------- pay runs (shown under Payables) ---------- */
const PR_STATUS = { prepared: ['Waiting for the bank', 'warn'], paid: ['Paid', 'ok'], cancelled: ['Cancelled', ''] };
function prSection() {
  if (!perm('accounting', 'view')) return '';
  const runs = DB.q('payRuns'), post = accCan('post');
  return fxTable({ id: 'payruns', title: 'Pay runs', rows: () => DB.q('payRuns'), ph: 'Search pay runs', sort: { k: 'date', dir: -1 }, empty: 'No pay run yet. Choose several approved bills and pay them together.',
    tools: post ? `<button class="btn sm primary" data-act="pr.new">${icon('plus', 'sm')} Pay several bills</button>` : '',
    cols: [{ k: 'no', l: 'Run', r: r => `<div class="cellmain"><b>${esc(r.no)}</b><span>${esc(r.note || r.by)}</span></div>`, x: r => r.no }, { k: 'date', l: 'Pay date', r: r => fmtDate(r.date), sv: r => r.date }, { k: 'bank', l: 'From' }, { k: 'bills', l: 'Bills', num: true }, { k: 'total', l: 'Total', num: true, r: r => money(r.total) },
      { k: 'status', l: 'Status', r: r => spill(...(PR_STATUS[r.status] || [r.status, ''])), x: r => r.status },
      { k: 'a', l: '', r: r => r.status === 'cancelled' ? '' : `<button class="btn sm" data-act="pr.file" data-id="${r.id}" data-no="${esc(r.no)}">${icon('download', 'sm')} Bank file</button>` + (r.status === 'prepared' && post ? ` <button class="btn sm primary" data-act="pr.paid" data-id="${r.id}">Mark paid</button> <button class="btn sm ghost" data-act="pr.cancel" data-id="${r.id}">Cancel</button>` : ''), x: () => '' }] }, { ic: 'wallet', pill: fxCount(runs.length, 'run', 'runs') });
}
ACT['pr.new'] = () => {
  const bills = DB.q('payBills'), banks = DB.q('bankAccts').filter(a => a.active);
  if (!bills.length) return toast('There is no approved bill waiting to be paid.', 'warn'); if (!banks.length) return toast('Add a bank account on the Bank tab first.', 'warn');
  openModal({ title: 'Pay several bills', xl: true, live: false, body: `<div class="fgrid"><div class="fld"><label>Pay from</label><select id="pr-bank">${opts(banks.map(a => [a.id, a.name + ' · ' + a.bank + ' ' + a.acctNo]))}</select></div><div class="fld"><label>Pay date</label><input type="date" id="pr-date" value="${today()}"></div></div>
    <div class="fld" style="margin-top:8px"><label>Note (optional)</label><input id="pr-note" placeholder="e.g. Friday supplier run"></div>
    <table class="tbl" style="margin-top:12px"><thead><tr><th></th><th>Bill</th><th>Supplier</th><th>Due</th><th class="num">To pay</th></tr></thead><tbody>${bills.map(b => `<tr><td><input type="checkbox" class="pr-chk" data-id="${b.id}" data-amt="${Math.round(b.open * 100)}" ${b.ready ? '' : 'disabled'} aria-label="Pay ${esc(b.no)}"></td><td>${esc(b.no)}${b.vinv ? '<div class="small muted">' + esc(b.vinv) + '</div>' : ''}</td><td>${esc(b.vendor)}${b.ready ? '' : '<div class="small">' + spill('No approved bank details', 'warn') + '</div>'}</td><td>${fmtDate(b.due)}${b.due < today() ? ' ' + spill('Overdue', 'bad') : ''}</td><td class="num">${money(b.open)}</td></tr>`).join('')}</tbody></table>
    <p class="small muted" style="margin-top:8px">The whole balance of each chosen bill is scheduled. Nothing is posted to the ledger until you mark the run paid, after the bank has paid.</p>`,
    foot: '<button class="btn" data-act="ov.close">Cancel</button><button class="btn" data-act="pr.all">Choose every bill that is ready</button><button class="btn primary" data-act="pr.create">Create pay run</button>' });
};
ACT['pr.all'] = () => document.querySelectorAll('.pr-chk:not([disabled])').forEach(x => { x.checked = true; });
ACT['pr.create'] = () => {
  const ids = [...document.querySelectorAll('.pr-chk:checked')].map(x => x.dataset.id); if (!ids.length) return toast('Choose at least one bill.', 'warn');
  const body = { bank_account_id: $('#pr-bank').value, bill_ids: ids, pay_date: $('#pr-date').value || undefined, note: $('#pr-note').value || undefined };
  apiAct(() => API.post('/accounting/pay-runs', body), { reload: ['payRuns', 'payBills', 'billPayments', 'bills'] }).then(r => { if (r) { closeAllOverlays(); toast(r.run_no + ' created: ' + money(naira(r.total_kobo)) + '. Download the bank file next.'); } });
};
ACT['pr.file'] = el => rdSave('/accounting/pay-runs/' + el.dataset.id + '/file', {}, el.dataset.no + '.csv');
ACT['pr.paid'] = el => { const r = DB.get('payRuns', el.dataset.id); openForm({ title: 'Mark ' + r.no + ' paid', submit: 'Mark paid and post', fields: [{ n: 'h', t: 'html', html: `<p>${money(r.total)} to ${r.bills} bill${r.bills === 1 ? '' : 's'}. Every payment is posted to the ledger now.</p>` }, { n: 'on', l: 'Paid on', t: 'date', req: true, v: r.date || today(), half: true }, { n: 'ref', l: 'Bank reference', half: true }],
  onSubmit: v => { apiAct(() => API.post('/accounting/pay-runs/' + r.id + '/mark-paid', { paid_on: v.on, reference: v.ref || undefined }), { reload: ['payRuns', 'billPayments', 'bills', 'journals', 'bankAccts', 'payablesAging'], ok: 'Pay run paid and posted' }); } }); };
ACT['pr.cancel'] = el => { const r = DB.get('payRuns', el.dataset.id); confirmDlg(`Cancel ${esc(r.no)}? Its bills go back to the list of bills waiting to be paid.`, () => { apiAct(() => API.post('/accounting/pay-runs/' + r.id + '/cancel'), { reload: ['payRuns', 'payBills', 'billPayments'], ok: 'Pay run cancelled' }); }, { title: 'Cancel pay run', yes: 'Cancel run' }); };

/* ---------- recurring entries (shown under Journals) ---------- */
function rcSection() {
  if (!perm('accounting', 'view')) return '';
  const T = DB.q('recurring'), post = accCan('post'), due = T.filter(t => t.active && t.next <= today()).length;
  return fxTable({ id: 'recurring', title: 'Recurring entries', rows: () => DB.q('recurring'), ph: 'Search recurring entries', sort: { k: 'next', dir: 1 }, empty: 'Nothing repeats yet. Set up rent, subscriptions or a monthly accrual once.',
    tools: post ? `${due ? `<button class="btn sm" data-act="rc.due">Create ${due} due now</button>` : ''}<button class="btn sm" data-act="rc.newj">New recurring journal</button><button class="btn sm primary" data-act="rc.newb">New recurring bill</button>` : '',
    cols: [{ k: 'name', l: 'Name', r: t => `<div class="cellmain"><b>${esc(t.name)}</b><span>${t.kind === 'bill' ? 'Supplier bill' : 'Manual journal'} · ${esc(flowFreq(t.freq))}</span></div>`, x: t => t.name }, { k: 'next', l: 'Next', r: t => fmtDate(t.next) + (t.active && t.next <= today() ? ' ' + spill('Due', 'warn') : ''), sv: t => t.next }, { k: 'runs', l: 'Made', num: true },
      { k: 'status', l: 'Status', r: t => (t.err ? spill('Last run failed', 'bad') + `<div class="small muted">${esc(t.err)}</div>` : spill(t.active ? 'Active' : 'Paused', t.active ? 'ok' : '')), x: t => t.active ? 'Active' : 'Paused' },
      { k: 'a', l: '', r: t => post ? `<button class="btn sm" data-act="rc.run" data-id="${t.id}">Make one now</button> <button class="btn sm ghost" data-act="rc.toggle" data-id="${t.id}">${t.active ? 'Pause' : 'Resume'}</button> <button class="btn sm ghost" data-act="rc.del" data-id="${t.id}">Delete</button>` : '', x: () => '' }] }, { ic: 'calendar', pill: fxCount(T.length, 'entry', 'entries') });
}
const rcBase = [{ n: 'name', l: 'Name', req: true, ph: 'e.g. Monthly rent' }, { n: 'freq', l: 'Repeats', t: 'select', blank: false, req: true, half: true, o: FLOW_FREQ }, { n: 'start', l: 'First date', t: 'date', req: true, half: true }, { n: 'end', l: 'Stop after (optional)', t: 'date', half: true }];
const rcSend = (body, ok) => apiAct(() => API.post('/accounting/recurring', body), { reload: ['recurring'], ok });
ACT['rc.newj'] = () => { const all = DB.q('accounts').filter(a => a.active !== false).sort(by(a => a.code)).map(a => [a.code, a.code + ' · ' + a.name]);
  openForm({ title: 'New recurring journal', submit: 'Save', wide: true, vals: { freq: 'monthly', start: today() }, fields: rcBase.concat([{ n: 'memo', l: 'Description', req: true }, { n: 'dr', l: 'Debit account', t: 'select', req: true, half: true, o: all }, { n: 'cr', l: 'Credit account', t: 'select', req: true, half: true, o: all }, { n: 'amt', l: 'Amount (₦)', t: 'money', req: true, min: 1 }, { n: 'h', t: 'html', html: '<p class="small muted">Each time it comes due a normal manual journal is made for approval. Nothing posts by itself.</p>' }]),
    onSubmit: v => { if (v.dr === v.cr) { toast('Choose two different accounts.', 'bad'); return false; } const a = kobo(v.amt); rcSend({ kind: 'journal', name: v.name, frequency: v.freq, start_date: v.start, end_date: v.end || null, payload: { memo: v.memo, lines: [{ account_code: v.dr, debit_kobo: a }, { account_code: v.cr, credit_kobo: a }] } }, 'Recurring journal saved'); } }); };
ACT['rc.newb'] = () => { const vs = DB.q('vendors').filter(v => v.status === 'approved'); if (!vs.length) return toast('There is no approved supplier yet.', 'warn');
  openForm({ title: 'New recurring bill', submit: 'Save', wide: true, vals: { freq: 'monthly', start: today() }, fields: rcBase.concat([{ n: 'vendor', l: 'Supplier', t: 'select', req: true, blank: false, o: vs.map(v => [v.id, v.name]) }, { n: 'desc', l: 'What is it for?', req: true }, { n: 'acct', l: 'Expense account', t: 'select', req: true, blank: false, half: true, o: flowAcctOpts(['expense']) }, { n: 'amt', l: 'Amount before VAT (₦)', t: 'money', req: true, min: 1, half: true }, { n: 'vat', t: 'check', l: 'Add VAT' }, { n: 'h', t: 'html', html: '<p class="small muted">Each time it comes due a normal supplier bill is made and goes for approval.</p>' }]),
    onSubmit: v => { rcSend({ kind: 'bill', name: v.name, frequency: v.freq, start_date: v.start, end_date: v.end || null, payload: { vendor_id: v.vendor, description: v.desc, vat_applies: !!v.vat, lines: [{ description: v.desc, quantity: 1, unit_cost_kobo: kobo(v.amt), expense_account_code: v.acct }] } }, 'Recurring bill saved'); } }); };
ACT['rc.due'] = () => { apiAct(() => API.post('/accounting/recurring/run-due'), { reload: ['recurring', 'journals', 'bills', 'approvals'] }).then(r => { if (r) toast(`${r.created} made and sent for approval` + (r.failed ? `, ${r.failed} could not be made (see the status)` : '')); }); };
ACT['rc.run'] = el => { const t = DB.get('recurring', el.dataset.id); confirmDlg(`Make “${esc(t.name)}” now, for ${fmtDate(t.next)}? It goes for approval like any other and the next date moves on.`, () => { apiAct(() => API.post('/accounting/recurring/' + t.id + '/run'), { reload: ['recurring', 'journals', 'bills', 'approvals'], ok: 'Made and sent for approval' }); }, { title: 'Make one now', yes: 'Make it' }); };
ACT['rc.toggle'] = el => { const t = DB.get('recurring', el.dataset.id); apiAct(() => API.patch('/accounting/recurring/' + t.id + '/active', { active: !t.active }), { reload: ['recurring'], ok: t.active ? 'Paused' : 'Resumed' }); };
ACT['rc.del'] = el => { const t = DB.get('recurring', el.dataset.id); confirmDlg(`Delete “${esc(t.name)}”? What it already made stays.`, () => { apiAct(() => API.del('/accounting/recurring/' + t.id), { reload: ['recurring'], ok: 'Deleted' }); }, { title: 'Delete', yes: 'Delete' }); };

/* ---------- sign-off history with Undo (shown on the one-screen reconcile page) ---------- */
function recSignCard(id) {
  const k = 'accspec:recsign:' + id; const D = DB.get(k, k); const list = ((D && D.d && D.d.data) || []);
  const live = list.filter(s => !s.voided_at); const latest = live[0] ? live[0].id : null;
  return card('Sign-off history', list.length ? `<table class="tbl"><thead><tr><th>As at</th><th>Signed off by</th><th>When</th><th>Status</th><th></th></tr></thead><tbody>${list.map(s => `<tr><td>${fmtDate(s.as_of)}</td><td>${esc(s.signed_off_by_name || '')}${s.note ? '<div class="small muted">' + esc(s.note) + '</div>' : ''}</td><td>${fmtDate(day(s.signed_off_at))}</td><td>${s.voided_at ? spill('Undone', 'bad') + `<div class="small muted">${esc(s.void_reason || '')}</div>` : s.pending_undo_id ? spill('Undo waiting for approval', 'warn') : spill('Signed off', 'ok')}</td><td>${accCan('post') && s.id === latest && !s.pending_undo_id ? `<button class="btn sm ghost" data-act="rec.undo" data-id="${s.id}" data-acct="${id}">Undo sign-off</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">This account has not been signed off yet.</div>', { ic: 'check' });
}
ACT['rec.undo'] = el => askText('Undo this sign-off', 'Why does it need to be undone?', why => { apiAct(() => API.post('/accounting/bank-reconciliations/' + el.dataset.id + '/undo', { reason: why }), { reload: ['accspec:recsign:' + el.dataset.acct, 'approvals'], ok: 'Sent to an executive for approval. The sign-off stays until they approve.' }); }, { submit: 'Send for approval' });
