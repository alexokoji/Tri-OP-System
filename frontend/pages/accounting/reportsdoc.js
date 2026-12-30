'use strict';
/* Reports (specification sections 19 to 21): every report as a document with the same frame, a PDF and Excel download for each, Download All (the management pack),
   and the year-end close. The three statements with compare columns keep their own views in foundation.js; everything else is drawn from the server's report document. */

const RD_CATALOG = [
  ['Financial statements', [['pnl', 'Income Statement', 'period'], ['bs', 'Balance Sheet', 'asat'], ['tb', 'Trial Balance', 'asat'], ['cash_flow', 'Cash Flow Statement', 'period'], ['equity', 'Changes in Equity', 'period']]],
  ['Ledgers', [['general_ledger', 'General Ledger', 'period'], ['journal_listing', 'Journal listing', 'period'], ['exceptions_to_close', 'Edited after close', 'period']]],
  ['Clients', [['statement_of_account', 'Statement of Account', 'client'], ['receivables_aging', 'Receivables Aging', 'asat'], ['instalments_due', 'Instalments due', 'period']]],
  ['Suppliers', [['payables_aging', 'Payables Aging', 'asat'], ['supplier_statement', 'Supplier statement', 'vendor']]],
  ['Bank & cash', [['bank_balances', 'Cash & Bank Balances', 'period'], ['bank_reconciliation', 'Bank Reconciliation', 'bank'], ['cash_book', 'Cash book (per bank)', 'bank'], ['missing_proof', 'Missing proof', 'period']]],
  ['Assets & inventory', [['fixed_assets', 'Fixed Asset Register', 'asat'], ['depreciation_schedule', 'Depreciation schedule', 'period'], ['inventory', 'Plots & Inventory Valuation', 'asat']]],
  ['Expenses', [['expense_report', 'Expense report', 'period'], ['missing_receipts', 'Missing receipts', 'period'], ['requisitions_advances', 'Requisitions & advances', 'period']]],
  ['Tax', [['wht_schedule', 'WHT schedule', 'month'], ['vat_schedule', 'VAT schedule', 'month'], ['payroll_remittance', 'PAYE and pension schedule', 'month']]],
  ['Pack', [['pack', 'Management Pack (Download All)', 'pack']]],
];
const rdFlat = RD_CATALOG.flatMap(g => g[1]);
const rdKind = key => (rdFlat.find(r => r[0] === key) || [0, 0, 'period'])[2];
const rdState = () => { const fy = accFy(); const to = accAsOf(fy); return UI.rd = UI.rd && UI.rd.fy === fy ? UI.rd : { fy, from: (fy - 1) + '-07-01', to, asAt: to, month: to.slice(0, 7), bank: '1010', compare: 'none', estate: '', dept: '', client: '', sale: '', vendor: '', account: '' }; };
const rdServerKey = key => ({ pnl: 'income_statement', bs: 'balance_sheet', tb: 'trial_balance' }[key] || key);
function rdParams(key) {
  const s = rdState(); const kind = rdKind(key); const p = {};
  if (kind === 'period') { p.from = s.from; p.to = s.to; if (['general_ledger'].includes(key) && s.account) p.account = s.account; } else if (kind === 'asat') p.as_at = s.asAt;
  else if (kind === 'vendor') { p.vendor_id = s.vendor || undefined; p.from = s.from; p.to = s.to; } else if (kind === 'month') p.month = s.month; else if (kind === 'bank') { p.bank_code = s.bank; p.from = s.from; p.to = s.to; p.as_at = s.to; } else if (kind === 'client') { p.client_id = s.client || undefined; p.sale_id = s.sale || undefined; p.from = s.from; p.to = s.to; }
  if (['income_statement', 'key_figures', 'cash_flow'].includes(rdServerKey(key)) && s.compare !== 'none') p.compare = s.compare;
  if (['expense_report', 'income_statement', 'cash_flow', 'general_ledger', 'trial_balance'].includes(rdServerKey(key))) { if (s.estate) p.estate_id = s.estate; if (s.dept) p.department_id = s.dept; }
  return p;
}
const rdColl = key => accSpecColl('rd:' + key + ':' + JSON.stringify(rdParams(key)), '/accounting/reports/doc/' + rdServerKey(key), rdParams(key));
const rdNeeds = key => key === 'pack' ? ['rdPacks'] : ['rvContracts', 'estates', 'depts', 'vendors', accChartColl(accFy())].concat((rdKind(key) === 'client' && !rdState().client) || (rdKind(key) === 'vendor' && !rdState().vendor) ? [] : [rdColl(key)]);
COLL.rdPacks = async () => !perm('accounting', 'view') ? [] : (await API.get('/accounting/reports/packs')).data.map(p => ({ id: p.id, ...p }));
const rdMoney = k => k == null || k === '' ? '' : k === 0 ? '–' : k < 0 ? '(' + money(naira(-k)) + ')' : money(naira(k));
const rdCell = (c, v) => v == null || v === '' ? '' : c.type === 'money' ? rdMoney(Number(v)) : c.type === 'date' ? (/^\d{4}-\d{2}-\d{2}/.test(String(v)) ? fmtDate(String(v).slice(0, 10)) : esc(v)) : c.type === 'pct' ? Number(v).toFixed(1) + '%' : c.type === 'int' ? String(Number(v)) : esc(v);

/* The report list on the left (specification 19): every report, in its group. It replaces the old dropdown. */
const rdPicker = () => '';
function rdList(key) {
  const k = key === 'cf' ? 'cash_flow' : key;
  return `<nav class="rp-list" aria-label="Reports">${RD_CATALOG.map(([g, items]) => `<div class="rp-grp">${esc(g)}</div>${items.map(([id, l]) => `<a href="#/accounting/statements/${id}" class="${id === k ? 'on' : ''}">${esc(l)}</a>`).join('')}`).join('')}</nav>`;
}
/* Period: a month, a quarter, the financial year to date, or any dates (specification 19.1). It writes to both report screens' dates. */
const RD_PERIODS = [['ytd', 'Financial year to date'], ['month', 'A month'], ['quarter', 'A quarter'], ['custom', 'Custom dates']];
const rdP = () => { const fy = accFy(); const to = accAsOf(fy); return UI.rdp = UI.rdp && UI.rdp.fy === fy ? UI.rdp : { fy, pk: 'ytd', month: to.slice(0, 7), q: 1 }; };
function rdApplyPeriod() {
  const P = rdP(), fy = P.fy, to = accAsOf(fy); let from = (fy - 1) + '-07-01', end = to;
  if (P.pk === 'month') { from = P.month + '-01'; end = new Date(Date.UTC(+P.month.slice(0, 4), +P.month.slice(5, 7), 0)).toISOString().slice(0, 10); }
  else if (P.pk === 'quarter') { const m = [[7, 9, fy - 1], [10, 12, fy - 1], [1, 3, fy], [4, 6, fy]][P.q - 1]; from = m[2] + '-' + String(m[0]).padStart(2, '0') + '-01'; end = new Date(Date.UTC(m[2], m[1], 0)).toISOString().slice(0, 10); }
  else if (P.pk === 'custom') return;
  Object.assign(rdState(), { from, to: end, asAt: end, month: end.slice(0, 7) }); Object.assign(repState(), { from, to: end });
}
function rdPeriodChips(asAtToo) {
  const P = rdP(); const s = rdState(); const qs = [[1, 'Q1 · Jul to Sep'], [2, 'Q2 · Oct to Dec'], [3, 'Q3 · Jan to Mar'], [4, 'Q4 · Apr to Jun']];
  return `<label class="chip">Period <select data-on="rd.pk" aria-label="Period">${opts(RD_PERIODS, P.pk)}</select></label>${P.pk === 'month' ? `<label class="chip"><input type="month" value="${P.month}" data-on="rd.pmonth"></label>` : ''}${P.pk === 'quarter' ? `<label class="chip"><select data-on="rd.pq">${opts(qs, P.q)}</select></label>` : ''}
    ${P.pk === 'custom' ? `<label class="chip">From <input type="date" value="${s.from}" data-on="rd.set" data-k="from"></label><label class="chip">To <input type="date" value="${s.to}" data-on="rd.set" data-k="to"></label>` : `<span class="small muted">${fmtDate(s.from)} to ${fmtDate(s.to)}</span>`}`;
}
ACT['rd.pk'] = el => { rdP().pk = el.value; rdApplyPeriod(); render(); };
ACT['rd.pmonth'] = el => { rdP().month = el.value || rdP().month; rdApplyPeriod(); render(); };
ACT['rd.pq'] = el => { rdP().q = +el.value; rdApplyPeriod(); render(); };
ACT['rd.run'] = () => { DB.invalidate(Object.keys(DB.d).filter(k => k.startsWith('accspec:rd:') || k.startsWith('accspec:rep'))); render(); };
ACT['rd.email'] = el => openForm({ title: 'Email this report', submit: 'Send', fields: [{ n: 'to', l: 'Send to', t: 'email', req: true, ph: 'name@company.com' }, { n: 'note', l: 'Message (optional)', t: 'textarea' }, { n: 'h', t: 'html', html: '<p class="small muted">The report is sent as a PDF, exactly as it would download.</p>' }],
  onSubmit: v => { const key = el.dataset.key; const q = key === 'pnl' || key === 'bs' || key === 'tb' ? (() => { const r = repState(); return { from: r.from, to: r.to, as_at: r.to }; })() : rdParams(key); const qs = Object.entries(q).filter(([, x]) => x != null && x !== '').map(([k, x]) => k + '=' + encodeURIComponent(x)).join('&');
    apiAct(() => API.post('/accounting/reports/doc/' + rdServerKey(key) + '/email?' + qs, { to: v.to, note: v.note || undefined }), { ok: 'Queued: the PDF is on its way to ' + v.to }); } });
ACT['rd.pick'] = el => { location.hash = '#/accounting/statements/' + el.value; };

function rdReport(key) {
  key = key === 'cf' ? 'cash_flow' : key; if (!rdFlat.some(r => r[0] === key)) key = 'pnl';
  if (key === 'pack') return `<div class="row wrap fx-bar">${rdPicker(key)}</div>` + rdPackPage();
  const s = rdState(); const kind = rdKind(key); const banks = (DB.q(accChartColl(accFy())) || []).filter(a => a.sub_type === 'bank');
  const clients = []; DB.q('rvContracts').forEach(c => { if (!clients.some(x => x[0] === c.clientId)) clients.push([c.clientId, c.client]); });
  const sales = DB.q('rvContracts').filter(c => c.clientId === s.client);
  const filt = ['expense_report', 'income_statement', 'cash_flow', 'general_ledger', 'trial_balance'].includes(rdServerKey(key));
  const vendors = DB.q('vendors').filter(v => v.status !== 'rejected').map(v => [v.id, v.name]);
  const bar = `<div class="row wrap fx-bar rp-bar">
    ${['period', 'bank', 'client', 'vendor'].includes(kind) ? rdPeriodChips() : ''}
    ${kind === 'asat' ? `<label class="chip">As at <input type="date" value="${s.asAt}" data-on="rd.set" data-k="asAt"></label>` : ''}${kind === 'month' ? `<label class="chip">Month <input type="month" value="${s.month}" data-on="rd.set" data-k="month"></label>` : ''}
    ${kind === 'bank' ? `<label class="chip"><select data-on="rd.set" data-k="bank">${opts(banks.map(b => [b.code, b.code + ' · ' + b.name]), s.bank)}</select></label>` : ''}
    ${kind === 'client' ? `<label class="chip"><select data-on="rd.client">${opts(clients, s.client, 'Choose a client')}</select></label>${s.client ? `<label class="chip"><select data-on="rd.set" data-k="sale">${opts(sales.map(x => [x.id, x.no]), s.sale, 'All contracts')}</select></label>` : ''}` : ''}
    ${kind === 'vendor' ? `<label class="chip"><select data-on="rd.set" data-k="vendor">${opts(vendors, s.vendor, 'Choose a supplier')}</select></label>` : ''}
    ${['income_statement', 'key_figures', 'cash_flow'].includes(rdServerKey(key)) ? `<label class="chip">Compare <select data-on="rd.set" data-k="compare">${opts([['none', 'No comparison'], ['previous', 'Previous period'], ['last_year', 'Same period last year']], s.compare)}</select></label>` : ''}
    ${filt ? `<label class="chip"><select data-on="rd.set" data-k="estate" aria-label="Estate">${opts(DB.q('estates').map(e => [e.id, e.name]), s.estate, 'All estates')}</select></label><label class="chip"><select data-on="rd.set" data-k="dept" aria-label="Department">${opts(DB.q('depts').map(d => [d.id, d.name]), s.dept, 'All departments')}</select></label>` : ''}
    <button class="btn sm primary" data-act="rd.run">Run</button>
    <span class="sp"></span><button class="btn sm" data-act="rd.dl" data-key="${key}" data-f="pdf">${icon('download', 'sm')} PDF</button><button class="btn sm" data-act="rd.dl" data-key="${key}" data-f="xlsx">${icon('download', 'sm')} Excel</button><button class="btn sm" data-act="rep.print">Print</button>${perm('workspace', 'upload') ? `<button class="btn sm" data-act="rd.ws" data-key="${key}">${icon('upload', 'sm')} Workspace</button>` : ''}${perm('accounting', 'export') ? `<button class="btn sm" data-act="rd.email" data-key="${key}">Email</button>` : ''}</div>`;
  if (kind === 'client' && !s.client) return bar + emptyState('Choose a client to see their statement of account.', 'receipt');
  if (kind === 'vendor' && !s.vendor) return bar + emptyState('Choose a supplier to see what they were billed, what was paid and what is still owed.', 'receipt');
  const k = rdColl(key); const R = DB.get(k, k); if (!R) return bar + emptyState('The report could not be loaded.', 'list'); const d = R.d;
  const checks = (d.checks || []).map(c => `<div class="alert ${c.ok ? 'ok' : 'bad'}" style="margin-bottom:8px"><span><b>${esc(c.label)}.</b> ${esc(c.detail)}</span></div>`).join('');
  const body = d.rows.map(r => { const bold = ['section', 'sub', 'total'].includes(r.kind); const link = r.link && r.link.account ? ` class="clk" data-act="acc.ledger" data-id="${r.link.account}"` : '';
    return `<tr${link ? link : bold ? ' class="sub"' : ''}>${d.columns.map((c, i) => `<${bold ? 'th' : 'td'} class="${c.type && !['text', 'date'].includes(c.type) ? 'num' : ''}" ${i === 0 && r.indent ? `style="padding-left:${14 + r.indent * 18}px"` : ''}>${rdCell(c, r.cells[c.key])}</${bold ? 'th' : 'td'}>`).join('')}</tr>`; }).join('');
  return bar + checks + `<div class="card fx-stmt fx-rep"><div class="fx-cap"><b>${esc(company().name)}</b><div><h3>${esc(d.title)}</h3>${esc(d.period)}</div>${d.subtitle ? `<div class="small">${esc(d.subtitle)}</div>` : ''}<div class="small muted">All amounts in Nigerian Naira (₦)</div></div>
    <table class="tbl"><thead><tr>${d.columns.map(c => `<th class="${c.type && !['text', 'date'].includes(c.type) ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>${(d.notes || []).map(n => `<p class="small muted" style="margin-top:8px">${esc(n)}</p>`).join('')}
    ${d.signoff ? '<div class="row" style="margin-top:22px;gap:18px">' + ['Prepared by', 'Reviewed by', 'Approved by'].map(t => `<div style="flex:1;border-top:1px solid #888;padding-top:4px" class="small muted">${t} <span style="float:right">Date</span></div>`).join('') + '</div>' : ''}</div>`;
}
ACT['rd.set'] = el => { rdState()[el.dataset.k] = el.value; if (['from', 'to'].includes(el.dataset.k)) repState()[el.dataset.k] = el.value; render(); };
ACT['rd.client'] = el => { Object.assign(rdState(), { client: el.value, sale: '', from: '2020-01-01' }); render(); };
/* an authenticated download: the file is fetched with the session, then saved */
async function rdSave(path, query, fallbackName) {
  try {
    const r = await apiRequest('GET', path, { raw: true, query }); const blob = await r.blob();
    const cd = r.headers.get('content-disposition') || ''; const m = /filename="?([^";]+)"?/.exec(cd); const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = m ? m[1] : fallbackName; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  } catch (e) { toast(e.message || 'The download failed', 'bad'); }
}
ACT['rd.dl'] = el => rdSave('/accounting/reports/doc/' + rdServerKey(el.dataset.key) + '/download', { ...rdParams(el.dataset.key), format: el.dataset.f }, 'report.' + el.dataset.f);
/* the three statements with compare columns (foundation.js) download through the same route */
ACT['rd.ws'] = el => serverToWorkspace('/accounting/reports/doc/' + rdServerKey(el.dataset.key) + '/download', rdParams(el.dataset.key), 'Report', [['pdf', 'PDF'], ['xlsx', 'Excel']]);
ACT['rep.ws'] = el => { const r = repState(); const key = { pnl: 'income_statement', bs: 'balance_sheet', tb: 'trial_balance' }[el.dataset.key]; serverToWorkspace('/accounting/reports/doc/' + key + '/download', { from: r.from, to: r.to, as_at: r.to, compare: r.cmp ? 'last_year' : undefined, estate_id: el.dataset.key !== 'bs' ? rdState().estate || undefined : undefined, department_id: el.dataset.key !== 'bs' ? rdState().dept || undefined : undefined }, 'Statement', [['pdf', 'PDF'], ['xlsx', 'Excel']]); };
ACT['rep.dl'] = el => { const r = repState(); const key = { pnl: 'income_statement', bs: 'balance_sheet', tb: 'trial_balance' }[el.dataset.key]; rdSave('/accounting/reports/doc/' + key + '/download', { from: r.from, to: r.to, as_at: r.to, compare: r.cmp ? 'last_year' : undefined, estate_id: el.dataset.key !== 'bs' ? rdState().estate || undefined : undefined, department_id: el.dataset.key !== 'bs' ? rdState().dept || undefined : undefined, format: el.dataset.f }, 'report.' + el.dataset.f); };

/* ---------- Download All: the management pack ---------- */
const RD_SECTIONS = [['cover', 'Cover & contents'], ['key_figures', 'Key figures'], ['income_statement', 'Income Statement'], ['balance_sheet', 'Balance Sheet'], ['cash_flow', 'Cash Flow'], ['equity', 'Changes in Equity'], ['trial_balance', 'Trial Balance'], ['fixed_assets', 'Fixed Asset Register'], ['inventory', 'Plots & Inventory'], ['receivables_aging', 'Receivables Aging'], ['payables_aging', 'Payables Aging'], ['bank_balances', 'Cash & Bank Balances'], ['bank_reconciliation', 'Bank Reconciliations'], ['expense_report', 'Expense Report'], ['tax', 'Tax schedules'], ['general_ledger', 'General Ledger (all accounts, large)']];
ACT['pack.open'] = () => {
  const months = Array.from({ length: 13 }, (_, i) => monthKey(addMonths(monthKey(today()) + '-01', -i))); const fy = accFy(); const quarters = [1, 2, 3, 4].map(q => [fy + '-Q' + q, 'FY ' + (fy - 1) + '/' + String(fy).slice(2) + ' Q' + q]);
  openForm({ title: 'Download All: Management Pack', submit: 'Generate', wide: true, vals: { kind: 'month', month: months[1], quarter: quarters[0][0], compare: 'last_year', format: 'both', include: RD_SECTIONS.filter(s => s[0] !== 'general_ledger').map(s => s[0]) }, fields: [
    { n: 'kind', l: 'Period', t: 'select', blank: false, reform: true, o: [['month', 'Month'], ['quarter', 'Quarter'], ['ytd', 'Year to date'], ['custom', 'Custom date range']] },
    { n: 'month', l: 'Month', t: 'select', blank: false, o: months.map(m => [m, monthLabel(m)]), show: v => v.kind === 'month', half: true }, { n: 'quarter', l: 'Quarter', t: 'select', blank: false, o: quarters, show: v => v.kind === 'quarter', half: true },
    { n: 'from', l: 'From', t: 'date', show: v => v.kind === 'custom', half: true }, { n: 'to', l: 'To', t: 'date', show: v => v.kind === 'custom', half: true },
    { n: 'compare', l: 'Compare with', t: 'select', blank: false, o: [['last_year', 'Same period last year'], ['previous', 'Previous period'], ['none', 'Nothing']], half: true }, { n: 'estate', l: 'Estate', t: 'select', o: DB.q('estates').map(e => [e.id, e.name]), ph: 'All estates', half: true },
    { n: 'include', l: 'Include', t: 'multi', o: RD_SECTIONS }, { n: 'comments', l: 'Comments for management (printed on page 2)', t: 'textarea' },
    { n: 'format', l: 'Format', t: 'radio', o: [['pdf', 'One PDF'], ['xlsx', 'One Excel workbook'], ['both', 'Both (ZIP)']] }],
    onSubmit: v => {
      const period = { kind: v.kind, month: v.month, quarter: v.quarter, from: v.from || undefined, to: v.to || undefined };
      apiAct(() => API.post('/accounting/reports/pack', { period, compare: v.compare, estate_id: v.estate || undefined, include: v.include, comments: v.comments || undefined, format: v.format }), { reload: ['rdPacks'], ok: 'Building the pack in the background. You can keep working; you will be notified when it is ready.' }).then(r => { if (r && r.id) rdWatchPack(r.id); });
    } });
};
/* The pack is built on the server in the background: look every few seconds and open the result when it is done. */
function rdWatchPack(id, n) {
  n = n || 0; if (n > 60) return;
  setTimeout(async () => {
    let p; try { p = ((await API.get('/accounting/reports/packs')).data || []).find(x => x.id === id); } catch (e) { return rdWatchPack(id, n + 1); }
    if (!p || p.status === 'building') return rdWatchPack(id, n + 1);
    DB.invalidate(['rdPacks']); try { await refresh(); } catch (e) { }
    if (p.status === 'ready') rdPackReady(p); else toast('The pack could not be built: ' + (p.error || 'unknown error'), 'bad');
  }, 3000);
}
function rdPackReady(p) {
  const bad = p.checks.filter(c => !c.ok);
  openModal({ title: 'Management pack ready', body: `<p><b>${esc(p.file_name)}</b> · ${esc(p.period)} · saved as version ${p.version}${p.library_doc_id ? ' · a copy is in your Documents library' : ''}</p>${bad.length ? `<div class="alert bad" style="margin:10px 0"><span><b>${bad.length} accuracy check${bad.length === 1 ? '' : 's'} did not pass.</b> The pack is still produced; please review before it goes out.<ul style="margin:6px 0 0 16px">${bad.slice(0, 8).map(c => `<li>${esc(c.label)}: ${esc(c.detail)}</li>`).join('')}</ul></span></div>` : '<div class="alert ok" style="margin:10px 0">All accuracy checks passed: the trial balance and balance sheet balance, and the agings agree with their control accounts.</div>'}`,
    foot: `<button class="btn" data-act="ov.close">Close</button>${[['pdf_url', 'PDF'], ['xlsx_url', 'Excel'], ['zip_url', 'ZIP']].filter(([k]) => p[k]).map(([k, l]) => `<button class="btn primary" data-act="rd.file" data-url="${esc(p[k])}" data-name="${esc(p.file_name + '.' + (l === 'Excel' ? 'xlsx' : l.toLowerCase()))}">${icon('download', 'sm')} ${l}</button>`).join('')}` });
}
ACT['rd.file'] = el => rdSave(el.dataset.url, {}, el.dataset.name);
function rdPackPage() {
  const packs = DB.q('rdPacks');
  return `<div class="alert info" style="margin-bottom:12px">Download All builds the management accounts in one PDF, one Excel workbook, or both in a ZIP. Each pack is saved with a version number below. Before it is built the system checks that the trial balance and balance sheet balance and that the agings agree with their control accounts.</div>` +
    fxTable({ id: 'rdpacks', title: 'Management packs', rows: () => DB.q('rdPacks'), ph: 'Search packs', sort: { k: 'created', dir: -1 }, empty: 'No pack has been built yet.', tools: perm('accounting', 'export') ? `<button class="btn sm primary" data-act="pack.open">${icon('download', 'sm')} Download All</button>` : '',
      cols: [{ k: 'file_name', l: 'Pack' }, { k: 'period', l: 'Period' }, { k: 'created', l: 'Built', r: p => fmtDate(day(p.created_at)) + '<div class="small muted">' + esc(p.created_by_name || '') + '</div>', x: p => p.created_at }, { k: 'failed_checks', l: 'Checks', r: p => p.status === 'building' ? spill('Building…', 'warn') : p.status === 'failed' ? spill('Failed', 'bad') + `<div class="small muted">${esc(p.error || '')}</div>` : p.failed_checks ? spill(p.failed_checks + ' did not pass', 'bad') : spill('All passed', 'ok') },
        { k: 'a', l: '', r: p => [['pdf_url', 'PDF'], ['xlsx_url', 'Excel'], ['zip_url', 'ZIP']].filter(([k]) => p[k]).map(([k, l]) => `<button class="btn sm" data-act="rd.file" data-url="${esc(p[k])}" data-name="${esc(p.file_name)}.${l === 'Excel' ? 'xlsx' : l.toLowerCase()}">${l}</button>`).join(' ') }] }, { ic: 'download', pill: fxCount(packs.length, 'pack', 'packs') });
}

/* ---------- year-end close, on the Equity page ---------- */
COLL.rdYears = async () => !perm('accounting', 'view') ? [] : [{ id: 'rdy', ...(await API.get('/accounting/year-end')) }];
function rdYearEnd() {
  const Y = DB.get('rdYears', 'rdy'); if (!Y) return '';
  const done = new Set(Y.closed.map(y => y.fy)); const ended = Y.years.filter(y => y.to < today());
  const rows = Y.years.map(y => `<tr><td>${esc(y.label)}</td><td>${fmtDate(y.from)} to ${fmtDate(y.to)}</td><td>${done.has(y.fy) ? spill('Closed into retained earnings', 'ok') : y.to >= today() ? spill('Still running', '') : spill('Ended, not closed', 'warn')}</td><td>${!done.has(y.fy) && y.to < today() && perm('accounting', 'close') ? `<button class="btn sm primary" data-act="rd.closeyear" data-fy="${y.fy}" data-label="${esc(y.label)}">Close year</button>` : ''}</td></tr>`).join('');
  return `<section class="card" style="margin-top:14px"><div class="ch"><span class="ci">${icon('calendar')}</span><h3>Year-end close</h3></div><p class="small muted" style="margin:0 0 8px">At the end of the financial year, Close year moves the year's profit into 3020 Retained Earnings and starts income and expense accounts from zero in the new year. The year's income statement is not changed. ${ended.length ? '' : 'No year has ended yet.'}</p>
    <table class="tbl"><thead><tr><th>Year</th><th>Dates</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></section>`;
}
ACT['rd.closeyear'] = el => confirmDlg(`Close ${esc(el.dataset.label)}? Its profit moves into retained earnings and income and expense accounts start again from zero. It is one journal dated the last day of the year, and it can only be reversed.`, () => {
  apiAct(() => API.post('/accounting/year-end/close', { fy: Number(el.dataset.fy) }), { reload: ['rdYears', accChartColl(accFy()), accSumColl(accFy()), 'journals', 'accopening'], ok: r => r ? r.label + ' closed: ' + kn(r.profit_kobo) + ' moved to retained earnings' : 'Closed' });
}, { title: 'Close the financial year', yes: 'Close year' });
