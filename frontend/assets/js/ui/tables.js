'use strict';
/* ---------- tables ---------- */
const TBL = {};
function table(def) {
  const old = TBL[def.id]; const st = { q: '', sort: def.sort || null, f: {}, page: 0, sel: new Set(), ...(old ? { q: old.q, sort: old.sort, f: old.f, page: old.page, sel: old.sel } : {}) };
  TBL[def.id] = Object.assign(st, { def });
  const fl = (def.filters || []).map(f => `<label class="chip"><select data-tf="${def.id}|${f.k}" aria-label="${esc(f.l)}">${opts(f.o.map(x => Array.isArray(x) ? x : [x, x]), st.f[f.k] || '', f.l + ': all')}</select></label>`).join('');
  const views = def.id && def.views !== false ? `<label class="chip"><select data-tv="${def.id}" aria-label="Saved views">${viewOpts(def.id)}</select></label>` : '';
  const ex = def.export === false ? '' : `<span class="sp"></span>${def.tools || ''}<div style="position:relative"><button class="btn sm" data-act="t.exmenu" data-t="${def.id}">${icon('download', 'sm')} Export</button></div>`;
  return `<div class="tcard" id="t-${def.id}"><div class="ttools"><label class="chip" style="flex:1;min-width:160px;max-width:300px">${icon('search', 'sm')}<input type="search" placeholder="${esc(def.ph || 'Search')}" value="${esc(st.q)}" data-ts="${def.id}" aria-label="Search table"></label>${fl}${views}${ex}</div><div id="tb-${def.id}">${tableBody(def.id)}</div></div>`;
}
function viewOpts(id) { let v = []; try { v = JSON.parse(localStorage.getItem('triop.views.' + id) || '[]'); } catch (e) { } return `<option value="">Views</option>${v.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('')}<option value="__save">＋ Save current view…</option>${v.length ? '<option value="__clear">Remove saved views</option>' : ''}`; }
function tableRows(id) {
  const st = TBL[id], def = st.def; let rows = typeof def.rows === 'function' ? def.rows() : def.rows; const q = st.q.trim().toLowerCase();
  if (q) rows = rows.filter(r => (def.search ? def.search(r) : def.cols.map(c => c.sv ? c.sv(r) : r[c.k]).join(' ')).toString().toLowerCase().includes(q));
  for (const f of (def.filters || [])) { const v = st.f[f.k]; if (v) rows = rows.filter(r => f.match ? f.match(v, f.get(r)) : String(f.get(r)) === v); }
  if (st.sort) { const c = def.cols.find(c => c.k === st.sort.k); if (c) rows = rows.slice().sort(by(r => { const x = c.sv ? c.sv(r) : r[c.k]; return typeof x === 'string' ? x.toLowerCase() : (x ?? 0); }, st.sort.dir)); }
  return rows;
}
function tableBody(id) {
  const st = TBL[id], def = st.def; const rows = tableRows(id); const ps = def.ps || 14; const pages = Math.max(1, Math.ceil(rows.length / ps)); if (st.page >= pages) st.page = pages - 1; const slice = rows.slice(st.page * ps, st.page * ps + ps);
  const bulk = def.bulk && def.bulk.length;
  const head = `<tr>${bulk ? `<th class="chk"><input type="checkbox" data-tall="${id}" aria-label="Select all"></th>` : ''}${def.cols.map(c => `<th class="${c.num ? 'num' : ''} ${c.sv || c.k ? 's' : ''}" ${c.k ? `data-tsort="${id}|${c.k}"` : ''}>${esc(c.l)}${st.sort && st.sort.k === c.k ? (st.sort.dir > 0 ? ' ↑' : ' ↓') : ''}</th>`).join('')}</tr>`;
  const body = slice.map(r => `<tr class="${def.onRow ? 'clk' : ''} ${st.sel.has(r.id) ? 'sel' : ''}" data-t="${id}" data-r="${esc(r.id)}">${bulk ? `<td class="chk"><input type="checkbox" data-tsel="${id}|${esc(r.id)}" ${st.sel.has(r.id) ? 'checked' : ''} aria-label="Select row"></td>` : ''}${def.cols.map(c => `<td class="${c.num ? 'num' : ''}">${c.r ? c.r(r) : esc(r[c.k] ?? '—')}</td>`).join('')}</tr>`).join('');
  const bb = bulk && st.sel.size ? `<div class="bulkbar"><span>${st.sel.size} selected</span>${def.bulk.map((b, i) => `<button class="btn sm" data-act="t.bulk" data-t="${id}" data-i="${i}">${esc(b.l)}</button>`).join('')}<button class="btn sm ghost" style="color:#fff" data-act="t.clearsel" data-t="${id}">Clear</button></div>` : '';
  return `${bb}<div class="twrap"><table class="tbl"><thead>${head}</thead><tbody>${body || `<tr><td colspan="${def.cols.length + (bulk ? 1 : 0)}">${emptyState(def.empty || 'Nothing to show yet.')}</td></tr>`}</tbody></table></div><div class="tfoot"><span>${rows.length} ${rows.length === 1 ? 'record' : 'records'}</span><span class="sp"></span>${pages > 1 ? `<button class="btn sm" data-act="t.page" data-t="${id}" data-d="-1" ${st.page === 0 ? 'disabled' : ''}>${icon('chevl', 'sm')}</button><span>Page ${st.page + 1} of ${pages}</span><button class="btn sm" data-act="t.page" data-t="${id}" data-d="1" ${st.page >= pages - 1 ? 'disabled' : ''}>${icon('chevr', 'sm')}</button>` : ''}</div>`;
}
function retable(id) { const el = $('#tb-' + id); if (el) el.innerHTML = tableBody(id); }
ACT['t.page'] = el => { TBL[el.dataset.t].page += +el.dataset.d; retable(el.dataset.t); };
ACT['t.clearsel'] = el => { TBL[el.dataset.t].sel.clear(); retable(el.dataset.t); };
ACT['t.bulk'] = el => { const st = TBL[el.dataset.t]; st.def.bulk[+el.dataset.i].f([...st.sel]); };
ACT['t.exmenu'] = el => {
  const id = el.dataset.t; openModal({ title: 'Export', body: `<p class="muted" style="margin-bottom:14px">Exports the rows matching your current search and filters.</p><div class="stack" style="gap:8px"><button class="btn" data-act="t.ex" data-t="${id}" data-f="xlsx">${icon('file', 'sm')} Excel</button><button class="btn" data-act="t.ex" data-t="${id}" data-f="csv">${icon('file', 'sm')} CSV</button><button class="btn" data-act="t.ex" data-t="${id}" data-f="pdf">${icon('file', 'sm')} PDF (print)</button></div>`, live: false });
};
ACT['t.ex'] = el => {
  const st = TBL[el.dataset.t], def = st.def; const rows = tableRows(el.dataset.t);
  const cols = def.cols.map(c => ({ l: c.l, x: r => c.x ? c.x(r) : c.sv ? c.sv(r) : c.r ? textOf(c.r(r)) : r[c.k] }));
  exportRows(def.title || def.id, cols, rows, el.dataset.f); closeOverlay();
};
function exportRows(title, cols, rows, fmt) {
  const name = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + today();
  audit('export', 'export', title, rows.length + ' rows as ' + fmt);
  if (fmt === 'csv') download(name + '.csv', toCSV(cols, rows), 'text/csv');
  else if (fmt === 'xlsx') download(name + '.xls', tableToXls(title, cols, rows), 'application/vnd.ms-excel');
  else { const th = cols.map(c => `<th>${esc(c.l)}</th>`).join(''), tr = rows.map(r => '<tr>' + cols.map(c => `<td>${esc(typeof c.x === 'function' ? c.x(r) : r[c.k])}</td>`).join('') + '</tr>').join(''); printHtml(`<div class="doc"><div class="lh"><b>${esc(title)}</b><span>${esc(company().name)} · ${fmtDate(today())}</span></div><table><tr>${th}</tr>${tr}</table><div class="foot">Exported from Tri-OP by ${esc(me().name)}</div></div>`); }
}
function printHtml(html) { $('#print-root').innerHTML = html; setTimeout(() => window.print(), 80); }
function exportBtn(title, cols, rowsFn) { const id = 'ex_' + rid(); EXP[id] = { title, cols, rowsFn }; return `<button class="btn sm" data-act="ex.menu" data-i="${id}">${icon('download', 'sm')} Export</button>`; }
const EXP = {};
ACT['ex.menu'] = el => { const id = el.dataset.i; openModal({ title: 'Export', body: `<div class="stack" style="gap:8px"><button class="btn" data-act="ex.go" data-i="${id}" data-f="xlsx">Excel</button><button class="btn" data-act="ex.go" data-i="${id}" data-f="csv">CSV</button><button class="btn" data-act="ex.go" data-i="${id}" data-f="pdf">PDF (print)</button></div>`, live: false }); };
ACT['ex.go'] = el => { const e = EXP[el.dataset.i]; exportRows(e.title, e.cols, e.rowsFn(), el.dataset.f); closeOverlay(); };

/* table input handlers (wired from app.js) */
function tableInput(e) {
  const t = e.target;
  if (t.dataset.ts) { TBL[t.dataset.ts].q = t.value; TBL[t.dataset.ts].page = 0; retable(t.dataset.ts); return true; }
  return false;
}
function tableChange(e) {
  const t = e.target;
  if (t.dataset.tf) { const [id, k] = t.dataset.tf.split('|'); TBL[id].f[k] = t.value; TBL[id].page = 0; retable(id); return true; }
  if (t.dataset.tv) {
    const id = t.dataset.tv, v = t.value; const key = 'triop.views.' + id; let list = []; try { list = JSON.parse(localStorage.getItem(key) || '[]'); } catch (x) { }
    if (v === '__save') { askText('Save view', 'View name', name => { const st = TBL[id]; list.push({ name, q: st.q, f: { ...st.f }, sort: st.sort }); localStorage.setItem(key, JSON.stringify(list)); render(); toast('View saved'); }, { t: 'text', submit: 'Save view' }); t.value = ''; }
    else if (v === '__clear') { localStorage.removeItem(key); render(); }
    else if (v !== '') { const s = list[+v]; Object.assign(TBL[id], { q: s.q, f: { ...s.f }, sort: s.sort, page: 0 }); render(); }
    return true;
  }
  if (t.dataset.tall) { const id = t.dataset.tall; const rows = tableRows(id); const st = TBL[id]; if (t.checked) rows.forEach(r => st.sel.add(r.id)); else st.sel.clear(); retable(id); return true; }
  if (t.dataset.tsel) { const [id, rid2] = t.dataset.tsel.split('|'); const st = TBL[id]; t.checked ? st.sel.add(rid2) : st.sel.delete(rid2); retable(id); return true; }
  return false;
}
function tableClick(e) {
  const th = e.target.closest('[data-tsort]'); if (th) { const [id, k] = th.dataset.tsort.split('|'); const st = TBL[id]; st.sort = st.sort && st.sort.k === k ? (st.sort.dir === 1 ? { k, dir: -1 } : null) : { k, dir: 1 }; retable(id); return true; }
  const tr = e.target.closest('tr[data-t]'); if (tr && !e.target.closest('a,button,input,select,label')) { const st = TBL[tr.dataset.t]; if (st && st.def.onRow) { const row = (typeof st.def.rows === 'function' ? st.def.rows() : st.def.rows).find(r => r.id === tr.dataset.r); if (row) st.def.onRow(row); } return true; }
  return false;
}
