'use strict';
/* Accounting foundation (specification sections 2, 6, 15 and 20.1 to 20.3): the five cards and year picker, the reports in the specified layout with
   compare columns, the Equity page with opening balances, and an account ledger with a running balance. Figures come from the server. */

const accFy = () => UI.accFy || +fiscalYear().end.slice(0, 4);
const accFyEnd = fy => fy + '-06-30';
const accAsOf = fy => { const e = accFyEnd(fy); return e < today() ? e : today(); };
const kn = k => money(naira(k));                                   // kobo -> ₦ text
const knp = k => k < 0 ? `(${money(naira(-k))})` : money(naira(k));  // negatives in brackets, the way the statements show them
const knr = k => k < 0 ? `<span class="red">${money(naira(k))}</span>` : money(naira(k));

function accSumColl(fy) {
  const k = 'accsum:' + fy;
  if (!COLL[k]) COLL[k] = async () => [{ id: k, ...(await API.get('/accounting/summary', { fy })) }];
  return k;
}
/* The year before, for the "vs last year" lines under the cards. If there is no such year the card simply shows no line. */
function accPrevColl(fy) {
  const k = 'accsumprev:' + fy;
  if (!COLL[k]) COLL[k] = async () => { try { return [{ id: k, ...(await API.get('/accounting/summary', { fy: fy - 1 })) }]; } catch (e) { return [{ id: k, none: true }]; } };
  return k;
}
function accChartColl(fy) {
  const k = 'acchart:' + fy;
  if (!COLL[k]) COLL[k] = async () => (await API.get('/accounting/chart', { as_of: accAsOf(fy) })).data.map(a => ({ id: a.code, ...a }));
  return k;
}
COLL.accSubTypes = async () => !perm('accounting', 'view') ? [] : [{ id: 'accsub', data: (await API.get('/accounting/accounts/sub-types')).data }];
function accSpecColl(key, path, params) {
  const k = 'accspec:' + key;
  if (!COLL[k]) COLL[k] = async () => [{ id: k, d: await API.get(path, params) }];
  return k;
}
const accEquityColl = () => {
  if (!COLL.accopening) COLL.accopening = async () => [{ id: 'accopening', ...(await API.get('/accounting/opening-balances')) }];
  return 'accopening';
};

/* ---------- the five cards ---------- */
/* The year picker is on every tab; the warning and the five cards belong to the Chart of Accounts tab only. */
function accCards(full) {
  if (!perm('accounting', 'view')) return '';
  const fy = accFy(); const S = DB.get(accSumColl(fy), 'accsum:' + fy);
  const years = S ? S.years : [{ fy, label: 'FY' + (fy - 1) + '/' + String(fy).slice(2) }];
  const picker = `<div class="fx-yr"><label class="chip"><select data-on="acc.fy" aria-label="Financial year">${opts(years.map(y => [y.fy, y.label.replace('FY', 'FY ')]), fy)}</select></label>${S ? `<span class="small muted">${fmtDate(S.from)} to ${fmtDate(S.to)} · figures as at ${fmtDate(S.as_of)}</span>` : ''}</div>`;
  if (!S || !full) return picker;
  const warn = S.wrong_side.length ? `<div class="alert bad" style="margin-bottom:12px"><b>${S.wrong_side.length} account${S.wrong_side.length === 1 ? '' : 's'} on the wrong side:</b> ${S.wrong_side.slice(0, 4).map(a => esc(a.code + ' ' + a.name) + ' (' + kn(a.balance_kobo) + ')').join(', ')}${S.wrong_side.length > 4 ? ' and more' : ''}. A bank in credit or a payable in debit usually means a posting is missing.</div>` : '';
  return picker + warn + `<div id="acc-tiles">${accTiles(S, (TBL.coa && TBL.coa.f.type) || '')}</div>`;
}
/* The cards for what is selected in the Type filter: all five when nothing is, otherwise only the ones about that kind of account. They are figures, not links. */
function accTiles(S, kind) {
  const P0 = DB.get(accPrevColl(accFy()), 'accsumprev:' + accFy()); const P = P0 && !P0.none && P0.label ? P0 : null;
  const yrs = (S.years || []).find(y => y.fy === accFy() - 1);
  const d = (now, prev, lower) => P && yrs ? deltaLine(now, prev, { vs: 'vs ' + P.label.replace('FY', 'FY ') + (S.as_of < S.to ? ' (full year)' : ''), lower }) : '';
  const T = {
    assets: tile({ cls: 'lime', ic: 'building', title: 'Total assets', value: moneyShort(naira(S.assets_kobo)), sub: 'What the company owns', delta: d(S.assets_kobo, P && P.assets_kobo) }),
    liabilities: tile({ ic: 'scale', title: 'Total liabilities', value: moneyShort(naira(S.liabilities_kobo)), sub: 'What the company owes', delta: d(S.liabilities_kobo, P && P.liabilities_kobo, true) }),
    equity: tile({ ic: 'layers', title: 'Total equity', value: moneyShort(naira(S.equity_kobo)), sub: 'Capital, retained earnings and profit', delta: d(S.equity_kobo, P && P.equity_kobo) }),
    profit: tile({ cls: 'dark', ic: S.profit_kobo < 0 ? 'warn' : 'trend', title: 'Profit this year', value: moneyShort(naira(S.profit_kobo)), sub: 'Income less expenses, ' + esc(S.label), delta: d(S.profit_kobo, P && P.profit_kobo) }),
    cash: tile({ ic: 'wallet', title: 'Cash at bank', value: moneyShort(naira(S.cash_kobo)), sub: `<span title="${esc(`Operations ${moneyShort(naira(S.cash_operations_kobo))} · Sub-operations ${moneyShort(naira(S.cash_sub_operations_kobo || 0))} · Savings ${moneyShort(naira(S.cash_savings_kobo || 0))} · Investments ${moneyShort(naira(S.cash_investments_kobo || 0))} · Development ${moneyShort(naira(S.cash_development_kobo))} · Petty cash ${moneyShort(naira(S.cash_petty_kobo))}`)}">Ops ${moneyShort(naira(S.cash_operations_kobo))} · Dev ${moneyShort(naira(S.cash_development_kobo))}<br>All groups on the Bank tab</span>`, delta: d(S.cash_kobo, P && P.cash_kobo) }),
    income: tile({ cls: 'lime', ic: 'trend', title: 'Income this year', value: moneyShort(naira(S.income_kobo || 0)), sub: esc(S.label), delta: d(S.income_kobo, P && P.income_kobo) }),
    expenses: tile({ cls: 'dark', ic: 'receipt', title: 'Expenses this year', value: moneyShort(naira(S.expenses_kobo || 0)), sub: esc(S.label), delta: d(S.expenses_kobo, P && P.expenses_kobo, true) }),
  };
  const pick = { operations: ['cash'], sub_operations: ['cash'], development: ['cash'], savings: ['cash'], investments: ['cash'], investment: ['assets'], asset: ['assets'], liability: ['liabilities'], equity: ['equity'], income: ['income'], expense: ['expenses'] }[kind] || ['assets', 'liabilities', 'equity', 'profit', 'cash'];
  return `<div class="grid ${pick.length >= 5 ? 'g5' : pick.length === 1 ? 'g3 fx-one' : 'g4'} fx-tiles">${pick.map(k => T[k]).join('')}</div>`;
}
document.addEventListener('change', e => {
  if (!e.target.dataset || e.target.dataset.tf !== 'coa|type') return;
  setTimeout(() => { const el = document.getElementById('acc-tiles'); const S = DB.get(accSumColl(accFy()), 'accsum:' + accFy()); if (el && S) el.innerHTML = accTiles(S, (TBL.coa && TBL.coa.f.type) || ''); }, 0);
});
ACT['acc.fy'] = el => { UI.accFy = +el.value; render(); };

/* ---------- chart of accounts: sub-type, control flag, wrong-side balances in red ---------- */
const ACCT_KINDS = [['operations', 'Operations'], ['sub_operations', 'Sub-operations'], ['savings', 'Savings'], ['investments', 'Investments (bank)'], ['development', 'Development'], ['investment', 'Investment (other)'], ['income', 'Income'], ['expense', 'Expense']];
const ACCT_KIND_ALL = Object.fromEntries(ACCT_KINDS.concat([['asset', 'Asset'], ['liability', 'Liability'], ['equity', 'Equity']]));
const accKind = a => ACCT_KIND_ALL[a.kind || a.type] || ACCT_TYPES[a.type];
function accAccounts() {
  const fy = accFy(); const rows = () => DB.q(accChartColl(fy)); const all = rows();
  const SUB = { investment: 'Investment', bank: 'Bank', cash: 'Cash', receivable: 'Receivable', inventory: 'Inventory', prepayment: 'Prepayment', tax: 'Tax', fixed_asset: 'Fixed asset', accumulated_depreciation: 'Accumulated depreciation', other_current_asset: 'Other current asset', payable: 'Payable', accrual: 'Accrual', customer_deposit: 'Customer deposit', loan: 'Loan', other_liability: 'Other liability', capital: 'Capital', retained_earnings: 'Retained earnings', opening_balance: 'Opening balance', sales: 'Sales', other_income: 'Other income', cost_of_sales: 'Cost of sales', operating_expense: 'Operating expense', finance_cost: 'Finance cost', income_tax: 'Income tax' };
  return fxTable({
    id: 'coa', title: 'Chart of accounts', rows, ph: 'Search accounts', sort: { k: 'code', dir: 1 }, ps: 30, onRow: a => openLedger(a.code),
    filters: [{ k: 'type', l: 'Type', o: Object.entries(ACCT_KIND_ALL), get: a => a.kind || a.type }, { k: 'sub', l: 'Sub-type', o: [...new Set(all.map(a => a.category || SUB[a.sub_type]).filter(Boolean))].sort().map(x => [x, x]), get: a => a.category || SUB[a.sub_type] }],
    tools: accW() ? `<button class="btn sm primary" data-act="acct.new">${icon('plus', 'sm')} Add account</button>` : '',
    cols: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Account', r: a => esc(a.name) + (a.is_control ? ' <span class="tag" title="Control account: only the system posts to it">Control</span>' : '') + '', x: a => a.name },
      { k: 'type', l: 'Type', r: a => `<span class="tag">${esc(accKind(a))}</span>`, x: a => accKind(a) }, { k: 'sub_type', l: 'Sub-type', r: a => esc(a.category || SUB[a.sub_type] || ''), x: a => a.category || SUB[a.sub_type] || '' },
      { k: 'dr', l: 'Debits', num: true, r: a => kn(a.debit_kobo), x: a => naira(a.debit_kobo) }, { k: 'cr', l: 'Credits', num: true, r: a => kn(a.credit_kobo), x: a => naira(a.credit_kobo) },
      { k: 'balance_kobo', l: 'Balance', num: true, r: a => a.wrong_side ? `<span class="red" title="This balance is on the wrong side for this kind of account">${kn(a.balance_kobo)}</span>` : kn(a.balance_kobo), x: a => naira(a.balance_kobo) }],
  }, { ic: 'list', pill: fxCount(all.length, 'account', 'accounts') });
}
const ACCT_SUB = { asset: [['bank', 'Bank'], ['cash', 'Cash'], ['receivable', 'Receivable'], ['inventory', 'Inventory'], ['prepayment', 'Prepayment'], ['tax', 'Tax'], ['fixed_asset', 'Fixed asset'], ['accumulated_depreciation', 'Accumulated depreciation'], ['other_current_asset', 'Other current asset']], liability: [['payable', 'Payable'], ['accrual', 'Accrual'], ['customer_deposit', 'Customer deposit'], ['tax', 'Tax'], ['loan', 'Loan'], ['other_liability', 'Other liability']], equity: [['capital', 'Capital'], ['retained_earnings', 'Retained earnings']], income: [['sales', 'Sales'], ['other_income', 'Other income']], expense: [['cost_of_sales', 'Cost of sales'], ['operating_expense', 'Operating expense'], ['finance_cost', 'Finance cost']] };
/* The add and edit forms are the same screen (specification 6.2). The system makes the code. The kind is fixed once the account exists; a sub-type is a name picked or added here. */
const ACCT_NEWSUB = '__new';
function acctForm(a) {
  const edit = !!a; const chart = DB.q(accChartColl(accFy()));
  const taxes = (DB.q('alTaxCodes') || []).map(t => [t.id, t.name + ' (' + t.rate_pct + '%)']);
  const known = (DB.q('accSubTypes')[0] || {}).data || {};
  const kindOf = v => v.kind || (edit ? (a.kind || a.type) : '');
  const subOpts = v => [...(known[kindOf(v)] || []), ...(edit && a.category && !(known[kindOf(v)] || []).includes(a.category) ? [a.category] : [])].filter((x, i, arr) => arr.indexOf(x) === i).map(x => [x, x]).concat([[ACCT_NEWSUB, '＋ Add a new sub-type']]);
  openForm({
    title: edit ? 'Edit account ' + a.code : 'Add account', wide: true, fields: [
      { n: 'kind', l: 'Type', t: 'select', req: true, half: true, ro: edit, blank: edit ? false : 'Choose the type', reform: true, o: edit && !ACCT_KINDS.some(k => k[0] === (a.kind || a.type)) ? [[a.kind || a.type, accKind(a)]] : ACCT_KINDS, hint: edit ? 'The type cannot change once the account exists.' : 'Operations, Development and Savings are bank accounts. The system gives the account its code.' },
      { n: 'name', l: 'Account name', req: true, half: true },
      { n: 'subsel', l: 'Sub-type (optional)', t: 'select', half: true, blank: 'None', reform: true, o: subOpts },
      { n: 'subnew', l: 'New sub-type name', half: true, show: v => v.subsel === ACCT_NEWSUB, ph: 'For example Marketing or Fuel' },
      { n: 'parent', l: 'Parent account (groups accounts on reports)', t: 'select', half: true, o: chart.filter(x => !edit || x.code !== a.code).sort(by(x => x.code)).map(x => [x.code, x.code + ' · ' + x.name]), ph: 'None' },
      { n: 'tax', l: 'Default tax', t: 'select', half: true, o: taxes, ph: 'None' },
      { n: 'control', l: 'Control account (only its own screen posts to it)', t: 'check' },
      { n: 'description', l: 'What should be posted here, in plain words' },
      ...(edit ? [{ n: 'active', l: 'Status', t: 'select', blank: false, o: [['yes', 'Active'], ['no', 'Inactive: keeps its history, cannot be chosen for new entries']] }] : [])],
    vals: edit ? { kind: a.kind || a.type, name: a.name, subsel: a.category || '', parent: a.parent_code || '', tax: a.default_tax_code_id || '', control: !!a.is_control, description: a.description || '', active: a.active === false ? 'no' : 'yes' } : {},
    submit: edit ? 'Save' : 'Add account',
    onSubmit: v => {
      const category = v.subsel === ACCT_NEWSUB ? (v.subnew || '').trim() : (v.subsel || '');
      if (v.subsel === ACCT_NEWSUB && !category) { toast('Type the name of the new sub-type.', 'warn'); return false; }
      const body = { name: v.name, description: v.description || undefined, is_control: !!v.control, default_tax_code_id: v.tax || undefined };
      const done = { reload: [accChartColl(accFy()), 'accounts', 'accSubTypes'], ok: edit ? 'Account saved' : 'Account added' };
      if (!edit) return void apiAct(() => API.post('/accounting/accounts', { kind: v.kind, parent_code: v.parent || undefined, category: category || undefined, ...body }), done).then(r => { if (r) toast('Added as account ' + r.code, 'ok'); });
      apiAct(() => API.patch('/accounting/accounts/' + a.code, { ...body, category: category || null, description: v.description || null, parent_code: v.parent || null, default_tax_code_id: v.tax || null, active: v.active !== 'no' }), done).then(r => { if (r) closeAllOverlays(); });
    },
  });
}
ACT['acct.new'] = () => acctForm(null);
ACT['acct.edit'] = el => { const a = DB.q(accChartColl(accFy())).find(x => x.code === el.dataset.code); if (a) { closeAllOverlays(); acctForm(a); } };
ACT['acct.active'] = el => { const a = DB.q(accChartColl(accFy())).find(x => x.code === el.dataset.code); if (!a) return; const on = el.dataset.on === '1'; apiAct(() => API.patch('/accounting/accounts/' + a.code, { active: on }), { reload: [accChartColl(accFy()), 'accounts'], ok: on ? 'Account is active again' : 'Account made inactive' }).then(r => { if (r) closeAllOverlays(); }); };
ACT['acct.dl'] = el => rdSave('/accounting/reports/doc/general_ledger/download', { account: el.dataset.code, from: el.dataset.from, to: el.dataset.to, format: el.dataset.f }, 'ledger-' + el.dataset.code + '.' + el.dataset.f);

/* the account's ledger with a running balance, straight from the server */
function openLedger(code, from, to) {
  const fy = accFy(); const range = { from: from || undefined, to: to || accAsOf(fy) };
  API.get('/accounting/accounts/' + code + '/ledger', range).then(L => {
    openDrawer(() => ({
      title: esc(code + ' · ' + L.account.name),
      body: `<div class="stat" style="margin-bottom:14px"><b>${L.wrong_side ? `<span class="red">${kn(L.closing_kobo)}</span>` : kn(L.closing_kobo)}</b><span>${esc(ACCT_TYPES[L.account.type])} · ${L.lines.length} postings · ${fmtDate(L.from)} to ${fmtDate(L.to)}</span></div>${L.wrong_side ? '<div class="alert bad" style="margin-bottom:12px">This balance is on the wrong side for this kind of account.</div>' : ''}
        <table class="tbl"><thead><tr><th>Date</th><th>Journal</th><th>Estate / department</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead><tbody>
        <tr><td colspan="5"><b>Opening balance</b></td><td class="num"><b>${kn(L.opening_kobo)}</b></td></tr>
        ${L.lines.map(l => `<tr class="clk" data-act="jv.open" data-id="${l.journal_id}"><td>${fmtDate(l.date)}</td><td>${esc(l.journal_no)}<div class="small muted">${esc(l.description || '')}</div></td><td class="small">${esc([l.estate, l.department].filter(Boolean).join(' · '))}</td><td class="num">${l.debit_kobo ? kn(l.debit_kobo) : ''}</td><td class="num">${l.credit_kobo ? kn(l.credit_kobo) : ''}</td><td class="num">${l.balance_kobo < 0 ? `<span class="red">${kn(l.balance_kobo)}</span>` : kn(l.balance_kobo)}</td></tr>`).join('')}
        <tr><td colspan="5"><b>Closing balance</b></td><td class="num"><b>${kn(L.closing_kobo)}</b></td></tr></tbody></table>`,
      foot: (accW() ? `<button class="btn" data-act="acct.edit" data-code="${esc(code)}">${icon('edit', 'sm')} Edit</button><button class="btn" data-act="acct.active" data-code="${esc(code)}" data-on="${L.account.active === false ? 1 : 0}">${L.account.active === false ? 'Reactivate' : 'Deactivate'}</button>` : '') + `<button class="btn" data-act="acct.dl" data-code="${esc(code)}" data-from="${L.from}" data-to="${L.to}" data-f="pdf">${icon('download', 'sm')} PDF</button><button class="btn" data-act="acct.dl" data-code="${esc(code)}" data-from="${L.from}" data-to="${L.to}" data-f="xlsx">${icon('download', 'sm')} Excel</button><button class="btn" data-act="ov.close">Close</button>`,
    }), { wide: true });
  }).catch(e => toast(e.message || 'Could not load the ledger', 'bad'));
}

/* ---------- reports in the specified layout (trial balance, income statement, balance sheet) ---------- */
const REP_TABS = [{ k: 'pnl', l: 'Income statement' }, { k: 'bs', l: 'Balance sheet' }, { k: 'tb', l: 'Trial balance' }, { k: 'cf', l: 'Cash flow' }];
function repState() {
  const fy = accFy(); const to = accAsOf(fy); const r = UI.rep && UI.rep.fy === fy ? UI.rep : (UI.rep = { fy, from: (fy - 1) + '-07-01', to, cmp: false, hideZero: true });
  r.cfrom = r.cfrom || (fy - 2) + '-07-01'; r.cto = r.cto || (fy - 2) + '-' + to.slice(5);
  return r;
}
function repColl(sub) {
  const r = repState();
  const f = rdState(); const tag = (f.estate || '') + ':' + (f.dept || '');
  if (sub === 'pnl') return accSpecColl(`is:${r.from}:${r.to}:${r.cmp ? r.cfrom + ':' + r.cto : ''}:${tag}`, '/accounting/reports/income-statement', { from: r.from, to: r.to, compare_from: r.cmp ? r.cfrom : undefined, compare_to: r.cmp ? r.cto : undefined, estate_id: f.estate || undefined, department_id: f.dept || undefined });
  if (sub === 'bs') return accSpecColl(`bs:${r.to}:${r.cmp ? r.cto : ''}`, '/accounting/reports/balance-sheet', { as_at: r.to, compare_as_at: r.cmp ? r.cto : undefined });
  return accSpecColl(`tb:${r.to}:${r.hideZero}:${tag}`, '/accounting/reports/trial-balance', { as_at: r.to, hide_zero: r.hideZero, estate_id: f.estate || undefined, department_id: f.dept || undefined });
}
/* Reports (specification 19): the report list on the left, the controls and the report on the right. */
function accReports(sub) { return `<div class="rp-layout">${rdList(sub)}<div class="rp-main">${accReportBody(sub)}</div></div>`; }
function accReportBody(sub) {
  if (!['pnl', 'bs', 'tb'].includes(sub)) return rdReport(sub);
  if (UI.stmtGroup && SESS.groupWide) return accStatements(sub);
  const r = repState(); const k = repColl(sub); const R = DB.get(k, k); const co = esc(company().name);
  const bar = `<div class="row wrap fx-bar">${rdPicker(sub)}
    ${sub === 'pnl' ? rdPeriodChips() : `<label class="chip">As at <input type="date" value="${r.to}" data-on="rep.to"></label>`}
    ${sub !== 'tb' ? `<label class="chip"><input type="checkbox" data-on="rep.cmp" ${r.cmp ? 'checked' : ''}> Compare</label>` : `<label class="chip"><input type="checkbox" data-on="rep.zero" ${r.hideZero ? 'checked' : ''}> Hide zero balances</label>`}
    ${r.cmp && sub !== 'tb' ? `${sub === 'pnl' ? `<label class="chip">With <input type="date" value="${r.cfrom}" data-on="rep.cfrom"></label>` : ''}<label class="chip">${sub === 'pnl' ? 'to' : 'Compared with'} <input type="date" value="${r.cto}" data-on="rep.cto"></label>` : ''}
    ${sub !== 'bs' ? `<label class="chip"><select data-on="rd.set" data-k="estate" aria-label="Estate">${opts(DB.q('estates').map(e => [e.id, e.name]), rdState().estate, 'All estates')}</select></label><label class="chip"><select data-on="rd.set" data-k="dept" aria-label="Department">${opts(DB.q('depts').map(d => [d.id, d.name]), rdState().dept, 'All departments')}</select></label>` : ''}
    <button class="btn sm primary" data-act="rd.run">Run</button><span class="sp"></span><button class="btn sm" data-act="rep.dl" data-key="${sub}" data-f="pdf">${icon('download', 'sm')} PDF</button><button class="btn sm" data-act="rep.dl" data-key="${sub}" data-f="xlsx">${icon('download', 'sm')} Excel</button><button class="btn sm" data-act="rep.print">Print</button>${perm('workspace', 'upload') ? `<button class="btn sm" data-act="rep.ws" data-key="${sub}">${icon('upload', 'sm')} Workspace</button>` : ''}${perm('accounting', 'export') ? `<button class="btn sm" data-act="rd.email" data-key="${sub}">Email</button>` : ''}</div>`;
  if (!R) return bar + emptyState('The report could not be loaded.', 'list');
  const d = R.d; const head = t => `<div class="fx-cap"><b>${co}</b><div>${t}</div><div class="small muted">All amounts in Nigerian Naira (₦)</div></div>`;
  if (sub === 'tb') {
    const bad = !d.balanced ? '<div class="alert bad" style="margin-bottom:12px"><b>Trial balance does not balance.</b> Debits and credits differ. This should never happen, so please tell the accountant.</div>' : '';
    return bar + `<div class="card fx-stmt fx-rep">${head('<h3>Trial Balance</h3>As at ' + fmtDate(d.as_at))}${bad}<table class="tbl"><thead><tr><th>Code</th><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>${d.accounts.map(a => `<tr class="clk" data-act="acc.ledger" data-id="${a.code}"><td>${a.code}</td><td>${esc(a.name)}${a.wrong_side ? ' <span class="red small">wrong side</span>' : ''}</td><td class="num">${a.debit_kobo ? kn(a.debit_kobo) : ''}</td><td class="num">${a.credit_kobo ? kn(a.credit_kobo) : ''}</td></tr>`).join('')}<tr class="sub"><th colspan="2">Totals</th><th class="num">${kn(d.totals.debit_kobo)}</th><th class="num">${kn(d.totals.credit_kobo)}</th></tr></tbody></table><p class="small muted" style="margin-top:8px">Income and expense accounts show the current financial year only. Click an account to see its postings.</p></div>`;
  }
  if (sub === 'pnl') {
    const c = !!d.compare_totals; const lab = x => c ? `<th class="num">${fmtDate(d.from)} to ${fmtDate(d.to)}</th><th class="num">${fmtDate(d.compare_from)} to ${fmtDate(d.compare_to)}</th>` : '<th class="num">Amount</th>';
    const cell = (a, b, neg) => `<td class="num">${neg ? knp(-a) : knp(a)}</td>${c ? `<td class="num">${neg ? knp(-(b || 0)) : knp(b || 0)}</td>` : ''}`;
    const group = (g, neg) => g.lines.map(l => `<tr class="clk" data-act="acc.ledger" data-id="${l.code}"><td class="ind">${esc(l.label)}</td>${cell(l.amount_kobo, l.compare_kobo, neg)}</tr>`).join('');
    const sec = (t) => `<tr><th colspan="${c ? 3 : 2}">${t}</th></tr>`;
    const tot = (t, a, b, strong) => `<tr class="sub"><${strong ? 'th' : 'td'}>${t}</${strong ? 'th' : 'td'}>${cell(a, b, false).replace(/<td/g, strong ? '<th' : '<td').replace(/<\/td>/g, strong ? '</th>' : '</td>')}</tr>`;
    const T = d.totals, C = d.compare_totals || {};
    return bar + `<div class="card fx-stmt fx-rep">${head('<h3>Income Statement</h3>For the period ' + fmtDate(d.from) + ' to ' + fmtDate(d.to))}<table class="tbl"><thead><tr><th></th>${lab()}</tr></thead><tbody>
      ${sec('Revenue')}${group(d.revenue)}${d.cost_of_sales.lines.length ? group(d.cost_of_sales, true) : ''}${tot('Gross profit', T.gross_profit_kobo, C.gross_profit_kobo)}
      ${d.other_income.lines.length ? sec('Other income') + group(d.other_income) : ''}
      ${sec('Operating expenses')}${group(d.operating_expenses, true)}${tot('Total operating expenses', -d.operating_expenses.total_kobo, c ? -d.operating_expenses.compare_total_kobo : 0)}
      ${tot('Operating profit', T.operating_profit_kobo, C.operating_profit_kobo)}
      ${d.finance_costs.lines.length || (c && d.finance_costs.compare_total_kobo) ? group(d.finance_costs, true) : ''}${tot('Profit before tax', T.profit_before_tax_kobo, C.profit_before_tax_kobo)}
      ${d.income_tax.lines.length || (c && d.income_tax.compare_total_kobo) ? group(d.income_tax, true) : ''}${tot('Profit for the period', T.profit_kobo, C.profit_kobo, 1)}</tbody></table></div>`;
  }
  /* balance sheet */
  const B = d.current, P = d.compare; const c = !!P;
  const row = (l, f, ind, strong) => `<tr ${strong ? 'class="sub"' : ''}><${strong ? 'th' : 'td'} ${ind ? 'class="ind"' : ''}>${l}</${strong ? 'th' : 'td'}><${strong ? 'th' : 'td'} class="num">${f(B)}</${strong ? 'th' : 'td'}>${c ? `<${strong ? 'th' : 'td'} class="num">${f(P)}</${strong ? 'th' : 'td'}>` : ''}</tr>`;
  const sec = t => `<tr><th colspan="${c ? 3 : 2}">${t}</th></tr>`; const v = k => x => knr(k(x));
  const dash = f => x => f(x) ? kn(f(x)) : '–';
  const bad = !B.balanced || (c && !P.balanced) ? '<div class="alert bad" style="margin-bottom:12px"><b>The balance sheet does not balance.</b> Total assets differ from total equity and liabilities. This should never happen, so please tell the accountant.</div>' : '';
  return bar + `<div class="card fx-stmt fx-rep">${head('<h3>Balance Sheet</h3>As at ' + fmtDate(B.as_at))}${bad}<table class="tbl"><thead><tr><th></th><th class="num">${fmtDate(B.as_at)}</th>${c ? `<th class="num">${fmtDate(P.as_at)}</th>` : ''}</tr></thead><tbody>
    ${sec('Assets')}${sec('Non-current assets')}${row(`Property, plant &amp; equipment <span class="small muted">(cost ${kn(B.ppe_cost)} less depreciation ${kn(B.accumulated_depreciation)})</span>`, v(x => x.ppe_net), 1)}
    ${sec('Current assets')}${row('Inventory – plots held for sale', v(x => x.current.inventory), 1)}${row('Estate development in progress', v(x => x.current.development), 1)}${row('Trade receivables', v(x => x.current.receivables), 1)}${row('Prepayments and input tax', v(x => x.current.prepayments), 1)}${B.other_current || (c && P.other_current) ? row('Other current assets', v(x => x.other_current), 1) : ''}${row('Cash and bank', v(x => x.current.cash), 1)}
    ${row('Total current assets', v(x => x.total_current_assets), 0, 1)}${row('TOTAL ASSETS', v(x => x.total_assets), 0, 1)}
    ${sec('Equity and liabilities')}${sec('Equity')}${row('Share capital', v(x => x.capital), 1)}${row('Retained earnings', v(x => x.retained), 1)}${row('Profit for the period', dash(x => x.profit), 1)}${row('Total equity', v(x => x.total_equity), 0, 1)}
    ${sec('Non-current liabilities')}${row('Bank loan and other long-term', v(x => x.non_current_liabilities), 1)}
    ${sec('Current liabilities')}${row('Trade payables', v(x => x.current_liabilities.payables), 1)}${row('Customer deposits &amp; instalments', v(x => x.current_liabilities.deposits), 1)}${row('Accrued expenses', v(x => x.current_liabilities.accruals), 1)}${row('Realtor commission payable', v(x => x.current_liabilities.commission), 1)}${row('VAT &amp; WHT payable', v(x => x.current_liabilities.vat_wht), 1)}${row('Income tax payable', dash(x => x.current_liabilities.income_tax), 1)}${row('Loan instalments due within 12 months', dash(x => x.current_liabilities.loan_current), 1)}${row('Other current liabilities', dash(x => x.current_liabilities.other), 1)}
    ${row('Total current liabilities', v(x => x.total_current_liabilities), 0, 1)}${row('Total liabilities', v(x => x.total_liabilities), 0, 1)}${row('TOTAL EQUITY AND LIABILITIES', v(x => x.total_equity_and_liabilities), 0, 1)}</tbody></table></div>`;
}
ACT['rep.from'] = el => { repState().from = el.value; render(); };
ACT['rep.to'] = el => { repState().to = el.value; render(); };
ACT['rep.cmp'] = el => { repState().cmp = el.checked; render(); };
ACT['rep.zero'] = el => { repState().hideZero = el.checked; render(); };
ACT['rep.cfrom'] = el => { repState().cfrom = el.value; render(); };
ACT['rep.cto'] = el => { repState().cto = el.value; render(); };
ACT['rep.print'] = () => window.print();
ACT['acc.ledger'] = el => { const r = repState(); openLedger(el.dataset.id, r.from, r.to); };

/* ---------- equity page and opening balances ---------- */
function accEquity() {
  const fy = accFy(); const S = DB.get(accSumColl(fy), 'accsum:' + fy); const O = DB.get(accEquityColl(), 'accopening');
  const chart = DB.q(accChartColl(fy)).filter(a => ['asset', 'liability', 'equity'].includes(a.type) && a.code !== '3900');
  const eq = chart.filter(a => a.type === 'equity');
  const status = O ? (O.journals.length ? (O.finished ? '<div class="alert ok">Opening balances are posted and 3900 Opening Balance Equity is clear.</div>' : `<div class="alert bad"><b>3900 Opening Balance Equity holds ${kn(O.opening_balance_equity_kobo)}.</b> It is a temporary account and must reach zero. Enter client, supplier, asset and plot balances until it clears.</div>`) : '<div class="alert">No opening balances have been entered yet.</div>') : '';
  const sum = '';
  const eqTable = `<div class="card"><div class="ch"><span class="ci">${icon('layers')}</span><h3>Equity accounts</h3></div><table class="tbl"><thead><tr><th>Code</th><th>Account</th><th class="num">Balance</th></tr></thead><tbody>${eq.map(a => `<tr class="clk" data-act="acc.ledger" data-id="${a.code}"><td>${a.code}</td><td>${esc(a.name)}</td><td class="num">${a.wrong_side ? `<span class="red">${kn(a.balance_kobo)}</span>` : kn(a.balance_kobo)}</td></tr>`).join('')}${S ? `<tr><td></td><td>Profit this year (not yet closed)</td><td class="num">${kn(S.profit_kobo)}</td></tr><tr class="sub"><th colspan="2">Total equity</th><th class="num">${kn(S.equity_kobo)}</th></tr>` : ''}</tbody></table></div>`;
  const done = O && O.journals.length ? `<p class="small muted" style="margin-top:8px">Posted: ${O.journals.map(j => esc(j.journal_no) + ' as at ' + fmtDate(j.date)).join(', ')}.</p>` : '';
  const form = accW() ? `<div class="card" style="margin-top:14px"><div class="ch"><span class="ci">${icon('list')}</span><h3>Opening balances</h3></div>
    <p class="small muted">Enter what each balance-sheet account held on the day you start using Tri-OP. Debit side for assets, credit side for liabilities and equity. Income and expense accounts start at zero each year, so they are not listed. Any difference goes to 3900 Opening Balance Equity.</p>
    <div class="row wrap" style="margin:10px 0"><label class="chip">As at <input type="date" id="ob-date" value="${(fy - 1)}-06-30"></label></div>
    <table class="tbl fx-rep"><thead><tr><th>Code</th><th>Account</th><th class="num">Debit (₦)</th><th class="num">Credit (₦)</th></tr></thead><tbody>${chart.map(a => `<tr><td>${a.code}</td><td>${esc(a.name)}</td><td class="num"><input type="number" min="0" step="0.01" class="ob-dr" data-code="${a.code}" data-live="ob.sum"></td><td class="num"><input type="number" min="0" step="0.01" class="ob-cr" data-code="${a.code}" data-live="ob.sum"></td></tr>`).join('')}
    <tr class="sub"><th colspan="2">Totals · difference to 3900: <span id="ob-diff">₦0</span></th><th class="num" id="ob-dr">₦0</th><th class="num" id="ob-cr">₦0</th></tr></tbody></table>
    <div class="row" style="margin-top:12px"><span class="sp"></span><button class="btn primary" data-act="ob.post">Post opening balances</button></div></div>` : '';
  return sum + status + eqTable + done + form;
}
const obRead = () => {
  const lines = []; let dr = 0, cr = 0;
  document.querySelectorAll('.ob-dr').forEach(i => { const code = i.dataset.code; const d = Math.round((parseFloat(i.value) || 0) * 100); const c = Math.round((parseFloat(document.querySelector(`.ob-cr[data-code="${code}"]`).value) || 0) * 100); if (d || c) { lines.push({ account_code: code, debit_kobo: d, credit_kobo: c }); dr += d; cr += c; } });
  return { lines, dr, cr };
};
ACT['ob.sum'] = () => { const o = obRead(); const set = (id, t) => { const e = document.getElementById(id); if (e) e.textContent = t; }; set('ob-dr', kn(o.dr)); set('ob-cr', kn(o.cr)); set('ob-diff', kn(Math.abs(o.dr - o.cr))); };
ACT['ob.post'] = () => {
  const o = obRead(); const as_at = (document.getElementById('ob-date') || {}).value;
  if (!as_at) return toast('Choose the date the balances are as at', 'bad');
  if (!o.lines.length) return toast('Enter at least one balance', 'bad');
  if (o.lines.some(l => l.debit_kobo && l.credit_kobo)) return toast('Use the debit or the credit column for an account, not both', 'bad');
  const diff = o.dr - o.cr;
  confirmDlg(`This posts one journal as at ${fmtDate(as_at)} for ${o.lines.length} accounts.${diff ? ` The difference of ${kn(Math.abs(diff))} goes to 3900 Opening Balance Equity.` : ' Debits and credits agree.'} It cannot be edited afterwards, only reversed.`, () => {
    apiAct(() => API.post('/accounting/opening-balances', { as_at, lines: o.lines.map(l => ({ account_code: l.account_code, debit_kobo: l.debit_kobo || undefined, credit_kobo: l.credit_kobo || undefined })) }), { reload: ['accopening', accChartColl(accFy()), accSumColl(accFy()), 'journals', 'accounts'], ok: 'Opening balances posted' });
  }, { title: 'Post opening balances', yes: 'Post' });
};
