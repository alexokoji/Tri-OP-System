'use strict';
/* ---------- bank (ACC-03) ---------- */
const REC_STATUS = { reconciled: ['Reconciled', 'ok'], ready: ['Ready to sign off', 'ok'], in_progress: ['In progress', 'warn'], not_started: ['Not started', 'warn'], no_statement: ['No statement yet', ''] };
const recPill = a => { const [l, t] = REC_STATUS[a.rec.status] || [a.rec.status, '']; return spill(l, t); };
const BANK_RELOAD = ['bankAccts', 'bankTxns', 'journals', 'periods'];

function accBank(acctId) {
  const accts = DB.q('bankAccts'), txns = DB.q('bankTxns'); const open = txns.filter(t => t.status === 'unmatched'), ign = txns.filter(t => t.status === 'ignored');
  const post = accCan('post'), edit = accCan('create');
  const rows = () => DB.q('bankTxns').filter(t => !acctId || t.acct === acctId);
  const multi = !acctId && accts.length > 1;
  return '' +
    fxTable({ id: 'bank', title: 'Bank statement lines', rows, ph: 'Search description or reference', sort: { k: 'date', dir: -1 }, empty: accts.length ? 'No statement lines yet. Import a statement to start.' : 'Add a bank account, then import its statement.',
      filters: [{ k: 'm', l: 'Reconciliation', o: [['unmatched', 'Unmatched'], ['matched', 'Matched'], ['ignored', 'Ignored']], get: t => t.status }, { k: 'dir', l: 'Money in or out', o: [['in', 'Money in (credits)'], ['out', 'Money out (debits)']], get: t => t.amount >= 0 ? 'in' : 'out' }].concat(multi ? [{ k: 'a', l: 'Account', o: accts.map(a => [a.id, a.name]), get: t => t.acct }] : []),
      cols: [{ k: 'date', l: 'Date', r: t => fmtDate(t.date), sv: t => t.date }].concat(multi ? [{ k: 'acctName', l: 'Account' }] : []).concat([{ k: 'desc', l: 'Description', r: t => `<div class="cellmain"><b style="font-weight:500">${esc(t.desc)}</b>${t.ref ? '<span>' + esc(t.ref) + '</span>' : ''}${t.rule && t.status === 'unmatched' ? '<span>Rule: ' + esc(t.rule.name) + ' · ' + (t.rule.action === 'transfer' ? 'transfer to ' : '') + esc(t.rule.acct) + '</span>' : ''}</div>`, x: t => t.desc + (t.ref ? ' ' + t.ref : '') }, { k: 'amount', l: 'Amount', num: true, r: t => `<span style="color:${t.amount < 0 ? 'var(--err)' : 'inherit'}">${money(t.amount)}</span>` },
        { k: 'status', l: 'Reconciliation', r: t => t.status === 'matched' ? spill('Matched', 'ok') + `<div class="small muted">${esc(t.matchedNo)}${t.matchedLabel ? ' · ' + esc(t.matchedLabel) : ''}</div>` : t.status === 'ignored' ? spill('Ignored', '') + `<div class="small muted">${esc(t.note)}</div>` : t.sug ? `<span class="small">Suggested: <b style="font-weight:500">${esc(t.sug.no)}</b> ${esc(t.sug.label)}<br><span class="muted">${esc(t.sug.reason)}</span></span>` : spill('Unmatched', 'warn'), x: t => (t.status === 'matched' ? 'Matched' : t.status === 'ignored' ? 'Ignored' : 'Unmatched') },
        { k: 'a', l: '', r: t => !edit ? '' : t.status === 'matched' ? `<button class="btn sm ghost" data-act="bank.unmatch" data-id="${t.id}">Unmatch</button>` : t.status === 'ignored' ? `<button class="btn sm ghost" data-act="bank.unmatch" data-id="${t.id}">Restore</button>` :
          (t.rule && accCan('post') ? `<button class="btn sm primary" data-act="bank.rule" data-id="${t.id}">Apply rule</button> ` : '') + (t.sug ? `<button class="btn sm primary" data-act="bank.accept" data-id="${t.id}" data-j="${t.sug.journalId}">Match</button>` : `<button class="btn sm" data-act="bank.match" data-id="${t.id}">Match</button>`) + (post ? ` <button class="btn sm ghost" data-act="bank.entry" data-id="${t.id}">Create</button>` : '') + ` <button class="btn sm ghost" data-act="bank.ignore" data-id="${t.id}">Skip</button>`, x: () => '' }]) }, { ic: 'list', pill: fxCount(txns.length, 'line', 'lines') });
}
ACT['bank.accept'] = el => { apiAct(() => API.post('/accounting/bank-transactions/' + el.dataset.id + '/match', { journal_id: el.dataset.j }), { reload: BANK_RELOAD, ok: 'Matched' }); };
ACT['bank.unmatch'] = el => { apiAct(() => API.post('/accounting/bank-transactions/' + el.dataset.id + '/unmatch'), { reload: BANK_RELOAD, ok: 'Line is open again' }); };
ACT['bank.ignore'] = el => askText('Ignore this statement line', 'Why is it ignored? (kept with the line)', n => { apiAct(() => API.post('/accounting/bank-transactions/' + el.dataset.id + '/ignore', { note: n }), { reload: BANK_RELOAD, ok: 'Line ignored' }); }, { submit: 'Ignore line' });
ACT['bank.automatch'] = () => {
  const accts = DB.q('bankAccts').filter(a => a.active && a.rec.unmatched); if (!accts.length) return toast('Nothing is waiting to be matched.', 'warn');
  openForm({ title: 'Match what is certain', submit: 'Match', fields: [{ n: 'acct', l: 'Bank account', t: 'select', req: true, blank: false, o: accts.map(a => [a.id, a.name]) }, { n: 'h', t: 'html', html: '<p class="small muted">Matches every line that has one journal with the same amount within three days. Anything less certain stays for you to decide.</p>' }], onSubmit: v => { apiAct(() => API.post('/accounting/bank-accounts/' + v.acct + '/auto-match'), { reload: BANK_RELOAD, ok: r => r.matched + ' line' + (r.matched === 1 ? '' : 's') + ' matched, ' + r.remaining + ' left' }); } });
};
ACT['bank.match'] = async el => {
  const t = DB.get('bankTxns', el.dataset.id); let c; try { c = (await API.get('/accounting/bank-transactions/' + t.id + '/candidates')).data; } catch (e) { return toast(e.message, 'bad'); }
  openModal({ title: 'Match to a journal', xl: true, live: false, body: `<p style="margin-bottom:10px"><b>${esc(t.desc)}</b> · ${fmtDate(t.date)} · ${money(t.amount)}</p>${c.length ? `<table class="tbl"><thead><tr><th>Journal</th><th>Date</th><th>Source</th><th class="num">On this account</th><th></th></tr></thead><tbody>${c.map(j => `<tr><td>${esc(j.journal_no)}<div class="small muted">${esc(j.memo || '')}</div></td><td>${fmtDate(day(j.entry_date))}</td><td>${esc(j.source_label)}</td><td class="num">${money(naira(j.net_kobo))}</td><td>${j.exact ? `<button class="btn sm primary" data-act="bank.pick" data-id="${t.id}" data-j="${j.id}">Match</button>` : '<span class="small muted">Amount differs</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No unmatched journal on this account within a month of this line. Use "Create entry" if the books do not have it yet.</p>'}`, foot: '<button class="btn" data-act="ov.close">Close</button>' });
};
ACT['bank.pick'] = el => { apiAct(() => API.post('/accounting/bank-transactions/' + el.dataset.id + '/match', { journal_id: el.dataset.j }), { reload: BANK_RELOAD, ok: 'Matched' }).then(r => { if (r) closeAllOverlays(); }); };
ACT['bank.entry'] = el => {
  const t = DB.get('bankTxns', el.dataset.id); const accts = DB.q('accounts').filter(a => ['expense', 'income'].includes(a.type)).sort(by(a => a.code));
  openForm({ title: 'Create entry for this line', submit: 'Post and match', fields: [{ n: 'h', t: 'html', html: `<p><b>${esc(t.desc)}</b> · ${fmtDate(t.date)} · ${money(t.amount)}</p><p class="small muted">Posts a journal on the statement date: ${t.amount < 0 ? 'the expense is debited and the bank credited' : 'the bank is debited and the income credited'}. For bank charges and interest; anything larger needs a manual journal with approval.</p>` }, { n: 'code', l: t.amount < 0 ? 'Expense account' : 'Income account', t: 'select', req: true, o: accts.filter(a => a.type === (t.amount < 0 ? 'expense' : 'income')).map(a => [a.code, a.code + ' · ' + a.name]), v: t.amount < 0 ? '6800' : '4040' }, { n: 'memo', l: 'Memo', v: 'Bank entry: ' + t.desc }], onSubmit: v => { apiAct(() => API.post('/accounting/bank-transactions/' + t.id + '/create-entry', { account_code: v.code, memo: v.memo || undefined }), { reload: BANK_RELOAD, ok: r => 'Posted as ' + r.journal_no + ' and matched' }); } });
};
const BANK_GROUPS = [['operations', 'Operations'], ['sub_operations', 'Sub-operations'], ['savings', 'Savings'], ['investments', 'Investments'], ['development', 'Development']];
/* One list of banks: adding a bank opens it in the chart of accounts, in its group, and registers it here in the same step. */
ACT['bank.addacct'] = () => {
  openForm({ title: 'Add a bank', submit: 'Add bank', fields: [{ n: 'name', l: 'Name', req: true, ph: 'e.g. Access – Collections' }, { n: 'group', l: 'What it is used for', t: 'select', req: true, blank: false, o: BANK_GROUPS, v: 'operations', hint: 'It is added to the chart of accounts in this group, so there is one list of banks and not two.' },
    { n: 'bank_name', l: 'Bank', req: true, half: true }, { n: 'account_no', l: 'Account number', half: true, hint: 'Can be added later.' }, { n: 'account_name', l: 'Account name' },
    { n: 'opening', l: 'Statement balance before the first line (₦)', t: 'money', step: '0.01', v: 0, half: true }, { n: 'opened', l: 'As at', t: 'date', half: true }],
    onSubmit: v => { apiAct(() => API.post('/accounting/bank-accounts', { name: v.name, bank_name: v.bank_name, account_no: v.account_no || null, account_name: v.account_name || null, group: v.group, opening_balance_kobo: kobo(v.opening), opening_date: v.opened || null }), { reload: ['bankAccts', 'tbBalances', 'accounts', accChartColl(accFy())], ok: 'Bank added' }); } });
};
ACT['bank.editacct'] = el => {
  const a = DB.get('bankAccts', el.dataset.id);
  openForm({ title: 'Details of ' + a.name, submit: 'Save', fields: [{ n: 'name', l: 'Name', req: true, v: a.name }, { n: 'group', l: 'What it is used for', t: 'select', req: true, blank: false, o: BANK_GROUPS, v: a.group },
    { n: 'bank_name', l: 'Bank', req: true, v: a.bank, half: true }, { n: 'account_no', l: 'Account number', v: a.acctNo, half: true }, { n: 'account_name', l: 'Account name', v: a.acctName }],
    onSubmit: v => { apiAct(() => API.patch('/accounting/bank-accounts/' + a.id, { name: v.name, group: v.group, bank_name: v.bank_name, account_no: v.account_no || null, account_name: v.account_name || null }), { reload: ['bankAccts', 'tbBalances', 'accounts', accChartColl(accFy())], ok: 'Bank updated' }); } });
};

/* ---- statement import: choose a file, check the columns, see what would happen, then import ---- */
let BI = null;
function biOptions(list, cur, blank) { return `<option value="">${blank || 'None'}</option>` + list.map(h => `<option value="${esc(h)}" ${h === cur ? 'selected' : ''}>${esc(h)}</option>`).join(''); }
function biBody() {
  const accts = DB.q('bankAccts').filter(a => a.active); const p = BI.preview; const m = BI.mapping || {};
  let h = `<div class="fgrid"><div class="fld"><label>Bank account</label><select data-bi="acct">${opts(accts.map(a => [a.id, a.name + (a.acctNo ? ' · ' + a.acctNo : '')]), BI.acct)}</select></div><div class="fld"><label>Statement file (CSV or Excel .xlsx)</label><input type="file" data-bi="file" accept=".csv,.xlsx,text/csv"></div></div>`;
  if (BI.busy) h += '<p class="muted" style="margin-top:12px">Reading the file…</p>';
  if (!p) return h + '<p class="small muted" style="margin-top:12px">Choose the statement your bank gave you. Nothing is saved until you press Import. Lines already imported earlier are skipped, so overlapping statements are safe. Money in (credits) and money out (debits) are both brought in, and you can filter them afterwards. Each line is matched to the ledger by its amount, date and reference.</p>';
  const col = (k, label, req) => `<div class="fld"><label>${label}${req ? ' <span class="req">*</span>' : ''}</label><select data-bi="m_${k}">${biOptions(p.headers, m[k], req ? 'Choose…' : 'None')}</select></div>`;
  h += `<div class="sec"><h4>Columns</h4><p class="small muted" style="margin-bottom:8px">${esc(BI.fileName)} · ${p.total_rows} rows${p.ready ? ' · matched automatically, check them' : ' · choose the columns'}</p><div class="fgrid">${col('date', 'Date', 1)}${col('description', 'Description', 1)}${col('reference', 'Reference')}${col('balance', 'Running balance')}</div>
    <div class="fld" style="margin-top:8px"><label>Amounts are in</label><select data-bi="amtmode"><option value="amount" ${BI.amtmode === 'amount' ? 'selected' : ''}>One column (money out is negative)</option><option value="split" ${BI.amtmode === 'split' ? 'selected' : ''}>Separate debit and credit columns</option></select></div>
    <div class="fgrid">${BI.amtmode === 'amount' ? col('amount', 'Amount', 1) : col('debit', 'Debit (money out)') + col('credit', 'Credit (money in)')}</div>
    <div class="fgrid"><div class="fld"><label>Date order</label><select data-bi="date_format"><option value="DMY" ${m.date_format !== 'MDY' ? 'selected' : ''}>Day / month / year</option><option value="MDY" ${m.date_format === 'MDY' ? 'selected' : ''}>Month / day / year</option></select></div>${BI.amtmode === 'amount' ? `<div class="fld chkr" style="align-self:end"><input type="checkbox" id="bi-inv" data-bi="invert" ${m.invert ? 'checked' : ''}><label for="bi-inv">Money out is shown as a positive number</label></div>` : ''}</div>
    <div class="row" style="margin-top:8px"><button class="btn sm" data-act="bi.check">Check these columns</button></div></div>`;
  if (p.ready) {
    h += `<div class="sec"><h4>What will happen</h4><div class="row wrap" style="gap:8px"><span class="pill ok">${p.importable} to import</span><span class="pill ${p.duplicates ? 'warn' : ''}">${p.duplicates} already imported</span><span class="pill ${p.invalid ? 'bad' : ''}">${p.invalid} rows not understood</span></div>
    <p class="small muted" style="margin-top:8px">${p.from ? fmtDate(p.from) + ' to ' + fmtDate(p.to) + ' · ' : ''}money in ${money(naira(p.money_in_kobo))} · money out ${money(naira(p.money_out_kobo))}</p>
    ${p.errors && p.errors.length ? `<div class="alert" style="margin-top:8px"><span>${p.errors.slice(0, 5).map(e => 'Row ' + e.row + ': ' + esc(e.message)).join('<br>')}${p.errors.length > 5 ? '<br>and ' + (p.errors.length - 5) + ' more' : ''}</span></div>` : ''}
    ${(p.preview || []).length ? `<table class="tbl" style="margin-top:8px"><thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${p.preview.map(l => `<tr><td>${fmtDate(l.txn_date)}</td><td>${esc(l.description)}</td><td class="num">${money(naira(l.amount_kobo))}</td></tr>`).join('')}</tbody></table>${p.importable > p.preview.length ? `<p class="small muted">and ${p.importable - p.preview.length} more</p>` : ''}` : ''}</div>`;
  } else h += `<div class="sec"><h4>Sample rows</h4><div class="twrap"><table class="tbl"><thead><tr>${p.headers.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${p.sample.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  return h;
}
const biFoot = () => `<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" data-act="bi.go" ${BI.preview && BI.preview.ready && BI.preview.importable > 0 ? '' : 'disabled'}>Import${BI.preview && BI.preview.ready ? ' ' + BI.preview.importable + ' lines' : ''}</button>`;
const biRepaint = () => { const e = OV.stack.find(x => x.id === BI.ovId); if (e) paintOverlay(e, { title: 'Import a bank statement', body: biBody(), foot: biFoot() }); };
async function biRun(dry) {
  const f = new FormData(); f.append('file', BI.file); f.append('dry_run', dry ? 'true' : 'false'); if (BI.mapping && BI.mapping.date) f.append('mapping', JSON.stringify(biMapping()));
  return API.post('/accounting/bank-accounts/' + BI.acct + '/import', undefined, { form: f });
}
function biMapping() { const m = { ...BI.mapping }; Object.keys(m).forEach(k => { if (m[k] === '' || m[k] === undefined || m[k] === false) delete m[k]; }); if (BI.amtmode === 'amount') { delete m.debit; delete m.credit; } else { delete m.amount; delete m.invert; } return m; }
ACT['bank.import'] = () => {
  const accts = DB.q('bankAccts').filter(a => a.active); if (!accts.length) return toast('Add a bank account first.', 'warn');
  BI = { acct: accts[0].id, file: null, fileName: '', preview: null, mapping: null, amtmode: 'amount', busy: false };
  BI.ovId = openModal({ title: 'Import a bank statement', xl: true, live: false, body: biBody(), foot: biFoot() });
  const root = OV.stack.find(e => e.id === BI.ovId).root;
  root.addEventListener('change', async e => {
    const t = e.target, k = t.dataset && t.dataset.bi; if (!k || !BI) return;
    if (k === 'acct') { BI.acct = t.value; return; }
    if (k === 'file') {
      BI.file = t.files[0]; BI.fileName = BI.file ? BI.file.name : ''; BI.preview = null; BI.mapping = null; if (!BI.file) return;
      BI.busy = true; biRepaint(); try { BI.preview = await biRun(true); BI.mapping = BI.preview.mapping || BI.preview.suggested_mapping || {}; BI.amtmode = BI.mapping.debit || BI.mapping.credit ? 'split' : 'amount'; } catch (x) { toast(x.message, 'bad'); BI.preview = null; } BI.busy = false; biRepaint(); return;
    }
    if (k === 'amtmode') { BI.amtmode = t.value; biRepaint(); return; }
    BI.mapping = BI.mapping || {};
    if (k === 'invert') BI.mapping.invert = t.checked; else if (k.startsWith('m_')) BI.mapping[k.slice(2)] = t.value; else if (k === 'date_format') BI.mapping.date_format = t.value;
  });
};
ACT['bi.check'] = async () => {
  if (!BI.mapping || !BI.mapping.date || !BI.mapping.description) return toast('Choose the date and description columns.', 'warn');
  if (BI.amtmode === 'amount' ? !BI.mapping.amount : !(BI.mapping.debit || BI.mapping.credit)) return toast('Choose the amount column, or the debit and credit columns.', 'warn');
  BI.busy = true; biRepaint(); try { const keep = BI.preview; BI.preview = await biRun(true); BI.preview.headers = BI.preview.headers || keep.headers; } catch (x) { toast(x.message, 'bad'); } BI.busy = false; biRepaint();
};
ACT['bi.go'] = async () => {
  if (!BI.preview || !BI.preview.ready) return; BI.busy = true; biRepaint();
  try { const r = await biRun(false); closeAllOverlays(); DB.invalidate(BANK_RELOAD); toast(r.imported + ' lines imported' + (r.duplicates ? ', ' + r.duplicates + ' skipped as already imported' : '') + (r.invalid ? ', ' + r.invalid + ' not understood' : '')); await refresh(); }
  catch (x) { toast(x.message, 'bad'); BI.busy = false; biRepaint(); }
};

/* ---- reconciliation report ---- */
async function openRecon(id) {
  let r, so; try { [r, so] = await Promise.all([API.get('/accounting/bank-accounts/' + id + '/reconciliation'), API.list('/accounting/bank-accounts/' + id + '/reconciliations')]); } catch (e) { return toast(e.message, 'bad'); }
  const a = DB.get('bankAccts', id); const [sl, st] = REC_STATUS[r.status] || [r.status, '']; const row = (l, v, b) => `<tr><td ${b ? 'style="font-weight:500"' : ''}>${l}</td><td class="num" ${b ? 'style="font-weight:500"' : ''}>${money(naira(v))}</td></tr>`;
  const cols = [{ l: 'Date', x: x => x.txn_date }, { l: 'Description', x: x => x.description }, { l: 'Status', x: x => x.status }, { l: 'Amount', x: x => naira(x.amount_kobo) }];
  openModal({ title: 'Reconciliation · ' + esc(a.name), xl: true, live: false, body: `<div class="row wrap" style="margin-bottom:12px">${spill(sl, st)} <span class="chip">As at ${fmtDate(r.as_of)}</span><span class="chip">Ledger account ${esc(r.bank_account.ledger_account_code)}</span>${r.last_signoff ? `<span class="chip">Last signed off ${fmtDate(day(r.last_signoff.signed_off_at))} by ${esc(r.last_signoff.signed_off_by_name || '')}</span>` : ''}<span class="sp"></span>${exportBtn('Bank reconciliation ' + a.name, cols, () => r.unmatched_lines)}</div>
    <table class="tbl"><tbody>${row('Balance per bank statement (opening balance ' + money(naira(r.opening_balance_kobo)) + ' plus ' + r.lines + ' lines)', r.statement_balance_kobo)}${row('Add: books not yet on the statement (' + r.unmatched_ledger_count + ')', r.unmatched_ledger_kobo)}${row('Less: statement lines not yet in the books (' + (r.unmatched + r.ignored) + ')', -(r.unmatched_kobo + r.ignored_kobo))}${row('Adjusted bank balance', r.adjusted_balance_kobo, 1)}${row('Balance per ledger (' + esc(r.bank_account.ledger_account_code) + ')', r.ledger_balance_kobo, 1)}<tr><th>Difference</th><th class="num" style="color:${r.balanced ? 'var(--deep)' : 'var(--err)'}">${money(naira(r.difference_kobo))}</th></tr></tbody></table>
    ${r.balanced ? '<div class="alert ok" style="margin-top:12px">The adjusted bank balance agrees with the ledger.</div>' : '<div class="alert bad" style="margin-top:12px">The balances do not agree. Check the opening balance of the account and any lines imported twice or missing.</div>'}
    ${r.unmatched_lines.length ? `<div class="sec"><h4>Statement lines still to resolve</h4><table class="tbl"><tbody>${r.unmatched_lines.map(x => `<tr><td>${fmtDate(x.txn_date)}</td><td>${esc(x.description)}${x.note ? '<div class="small muted">' + esc(x.note) + '</div>' : ''}</td><td>${spill(x.status === 'ignored' ? 'Ignored' : 'Unmatched', x.status === 'ignored' ? '' : 'warn')}</td><td class="num">${money(naira(x.amount_kobo))}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${r.unmatched_ledger.length ? `<div class="sec"><h4>In the books, not yet on the statement</h4><table class="tbl"><tbody>${r.unmatched_ledger.map(j => `<tr><td>${fmtDate(day(j.entry_date))}</td><td>${esc(j.journal_no)}<div class="small muted">${esc(j.memo || '')}</div></td><td>${esc(j.source_label)}</td><td class="num">${money(naira(j.net_kobo))}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${so.length ? `<div class="sec"><h4>Signed off before</h4><table class="tbl"><tbody>${so.slice(0, 6).map(s => `<tr><td>As at ${fmtDate(s.as_of)}</td><td>${esc(s.signed_off_by_name || '')}</td><td>${fmtDate(day(s.signed_off_at))}</td><td class="small muted">${esc(s.note || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}`,
    foot: '<button class="btn" data-act="ov.close">Close</button>' + (accCan('post') ? `<button class="btn" data-act="bank.opening" data-id="${id}">Set opening balance</button>` : '') + (accCan('post') && ['ready', 'reconciled'].includes(r.status) ? `<button class="btn primary" data-act="bank.signoff" data-id="${id}">Sign off reconciliation</button>` : '') });
}
ACT['bank.recon'] = el => openRecon(el.dataset.id);
ACT['bank.signoff'] = el => askText('Sign off the reconciliation', 'Note (optional)', n => { apiAct(() => API.post('/accounting/bank-accounts/' + el.dataset.id + '/reconciliation/sign-off', { note: n || undefined }), { reload: ['bankAccts'], ok: 'Reconciliation signed off' }).then(r => { if (r) { closeAllOverlays(); if (location.hash.includes('/bank/reconcile/')) location.hash = '#/accounting/bank'; } }); }, { req: false, submit: 'Sign off' });
ACT['bank.opening'] = el => { const a = DB.get('bankAccts', el.dataset.id); openForm({ title: 'Opening balance of ' + a.name, fields: [{ n: 'bal', l: 'Statement balance before the first imported line (₦)', t: 'money', step: '0.01', req: true, v: a.openBal }], onSubmit: v => { apiAct(() => API.patch('/accounting/bank-accounts/' + a.id, { opening_balance_kobo: kobo(v.bal) }), { reload: ['bankAccts'], ok: 'Opening balance saved' }).then(r => { if (r) { closeAllOverlays(); openRecon(a.id); } }); } }); };


/* A bank's own page (specification 11.2): its balance, the money in and out this month, its transactions, and [Reconcile] [Upload statement] [Cash book]. */
const BANK_PERIODS = [['month', 'This month'], ['fy', 'This financial year'], ['all', 'Everything']];
const bankRange = () => { const p = UI.bankPeriod || 'month', t = today(); return p === 'all' ? ['2000-01-01', t] : p === 'fy' ? [(accFy() - 1) + '-07-01', t] : [t.slice(0, 7) + '-01', t]; };
const bankLedgerColl = code => { const [from, to] = bankRange(); return accSpecColl('bankled:' + code + ':' + from, '/accounting/accounts/' + code + '/ledger', { from, to }); };
ACT['bank.period'] = el => { UI.bankPeriod = el.dataset.k; render(); };
function bankAcctPage(code) {
  const back = '<p class="small" style="margin-bottom:8px"><a href="#/accounting/bank">← All bank accounts</a></p>';
  const a = DB.q('bankAccts').find(x => x.code === code); if (!a) return back + emptyState('This bank account was not found.', 'building');
  const k = bankLedgerColl(code); const L = DB.get(k, k); const lines = L ? L.d.lines : []; const per = UI.bankPeriod || 'month';
  const inn = sum(lines, l => Number(l.debit_kobo)), out = sum(lines, l => Number(l.credit_kobo));
  return back + `<section class="card" style="margin-bottom:14px"><div class="ch"><span class="ci">${icon('building')}</span><h3>${esc(a.code)} · ${esc(a.name)}</h3><span class="sp"></span>${recPill(a)}</div>
    ${kv([['Balance (ledger)', `<b>${money(a.rec.ledger)}</b>`], ['Bank statement balance', a.rec.statement == null ? '—' : money(a.rec.statement)], [`Money in (${BANK_PERIODS.find(p => p[0] === per)[1].toLowerCase()})`, kn(inn)], [`Money out (${BANK_PERIODS.find(p => p[0] === per)[1].toLowerCase()})`, kn(out)], ['Used for', esc(tbGroups[a.group] || a.group)], ['Bank', esc(a.bank) + (a.acctNo ? ' · ' + esc(a.acctNo) : ' · <span class="red">account number not added yet</span>')]])}
    <div class="row wrap" style="gap:8px;margin-top:12px"><button class="btn primary" data-act="bank.recon" data-id="${a.id}">Reconcile</button>${accCan('create') ? `<button class="btn" data-act="bank.import">${icon('upload', 'sm')} Upload statement</button>` : ''}<button class="btn" data-act="bank.cashbook" data-code="${esc(code)}">${icon('download', 'sm')} Cash book</button>${accCan('post') ? `<button class="btn" data-act="bank.editacct" data-id="${a.id}">Edit details</button>` : ''}</div></section>` +
    card('Everything in and out of this bank', `<div class="row wrap" style="gap:6px;margin-bottom:10px">${BANK_PERIODS.map(([k, l]) => `<button class="btn sm ${per === k ? 'primary' : 'ghost'}" data-act="bank.period" data-k="${k}">${l}</button>`).join('')}<span class="small muted">Money in (credits) and money out (debits) from the ledger, with what each was for. Click a line to open the entry.</span></div>` + (lines.length ? `<table class="tbl"><thead><tr><th>Date</th><th>Number</th><th>Description</th><th class="num">In</th><th class="num">Out</th><th class="num">Balance</th></tr></thead><tbody>${lines.map(l => `<tr class="clk" data-act="jv.open" data-id="${l.journal_id}"><td>${fmtDate(l.date)}</td><td>${esc(l.journal_no)}</td><td>${esc(l.description || '')}</td><td class="num">${l.debit_kobo ? kn(l.debit_kobo) : ''}</td><td class="num">${l.credit_kobo ? kn(l.credit_kobo) : ''}</td><td class="num">${kn(l.balance_kobo)}</td></tr>`).join('')}</tbody></table>` : emptyState('Nothing was posted to this bank in this period.', 'list')), { ic: 'list' }) +
    accBank(a.id);
}
ACT['bank.open'] = el => { location.hash = '#/accounting/bank/acct/' + el.dataset.id; };
ACT['bank.cashbook'] = el => rdSave('/accounting/reports/doc/cash_book/download', { bank_code: el.dataset.code, from: today().slice(0, 7) + '-01', to: today(), format: 'pdf' }, 'cash-book-' + el.dataset.code + '.pdf');
