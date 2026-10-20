'use strict';
/* ---------- global search ---------- */
function searchAll(q) {
  q = q.toLowerCase().trim(); if (q.length < 2) return []; const m = s => String(s || '').toLowerCase().includes(q); const out = [];
  const add = (g, t, s, l, ic) => out.push({ g, t, s, l, ic });
  if (modAccess('crm') || modAccess('crm:read')) { DB.q('clients').filter(c => m(c.name) || m(c.phone) || m(c.email)).slice(0, 5).forEach(c => add('Clients', c.name, c.phone, `crm/client/${c.id}`, 'user')); DB.q('leads').filter(c => m(c.name) || m(c.phone)).slice(0, 4).forEach(c => add('Leads', c.name, c.stage + ' · ' + c.phone, `crm/leads?l=${c.id}`, 'target')); DB.q('sales').filter(s => m(s.no)).slice(0, 3).forEach(s => add('Sales', s.no, DB.get('clients', s.clientId)?.name, `crm/sales?s=${s.id}`, 'receipt')); }
  if (modAccess('inventory') || modAccess('inventory:read')) DB.q('plots').filter(p => m(plotLabel(p)) || m(p.survey)).slice(0, 6).forEach(p => add('Plots', plotLabel(p), PLOT_LABEL[p.status] + ' · ' + money(p.price), `inventory/plots?p=${p.id}`, 'estate'));
  if (modAccess('hr') || can('read.all')) DB.q('employees').filter(e => m(e.name) || m(e.title)).slice(0, 5).forEach(e => add('Staff', e.name, e.title + ' · ' + e.dept, `hr/directory?e=${e.id}`, 'users')); else DB.q('employees').filter(e => m(e.name)).slice(0, 4).forEach(e => add('Staff', e.name, e.title, `hr/directory?e=${e.id}`, 'users'));
  if (modAccess('finance')) DB.q('invoices').filter(i => m(i.no) || m(i.customer)).slice(0, 4).forEach(i => add('Invoices', i.no, i.customer + ' · ' + money(i.total), `finance/invoices?i=${i.id}`, 'receipt'));
  if (modAccess('cx')) DB.q('tickets').filter(t => m(t.no) || m(t.subject)).slice(0, 4).forEach(t => add('Tickets', t.no + ' · ' + t.subject, t.status, `cx/tickets?t=${t.id}`, 'headset'));
  DB.q('tasks').filter(t => m(t.title) && (can('task.manage') || t.assignee === SESS.uid || (t.followers || []).includes(SESS.uid))).slice(0, 4).forEach(t => add('Tasks', t.title, userName(t.assignee) + ' · ' + t.status, `work/tasks?t=${t.id}`, 'clipboard'));
  if (modAccess('realtors') || modAccess('realtors:read')) DB.q('realtors').filter(r => m(r.name) || m(r.code)).slice(0, 4).forEach(r => add('Realtors', r.name, r.stage, `realtors/pipeline?r=${r.id}`, 'share'));
  return out;
}
function paintSearch(q) {
  const box = $('#sres'); if (!box) return; const res = searchAll(q); if (q.trim().length < 2) { box.classList.add('hide'); return; }
  let g = ''; box.innerHTML = res.length ? res.map(r => { const h = (r.g !== g ? `<div class="grp">${r.g}</div>` : ''); g = r.g; return `${h}<a href="#/${r.l}" data-act="sclose">${icon(r.ic, 'sm')}<span class="grow"><b style="font-weight:500">${esc(r.t)}</b><br><span class="small muted">${esc(r.s || '')}</span></span></a>`; }).join('') : '<div class="empty">No results. Try a name, phone number, plot or invoice number.</div>';
  box.innerHTML += `<a href="#/search?q=${encodeURIComponent(q.trim())}" data-act="sclose" style="justify-content:center;color:var(--forest)">See all results and filter</a>`; box.classList.remove('hide');
}
PAGES.search = (parts, q) => {
  const term = q.q || UI.lastSearch || ''; UI.lastSearch = term; const res = searchAll(term); const groups = uniq(res.map(r => r.g)); const g = UI.searchG && groups.includes(UI.searchG) ? UI.searchG : '';
  const list = res.filter(r => !g || r.g === g);
  return pageHead({ title: `Search${pi('search', true)}results`, sub: term ? `${res.length} results for “${esc(term)}” across what your role can see` : 'Type at least two characters in the search box' }) + `<form class="row" style="margin-bottom:14px" data-submit="search.go"><label class="chip grow">${icon('search', 'sm')}<input name="q" value="${esc(term)}" placeholder="Search clients, plots, staff, invoices, tickets" aria-label="Search"></label><button class="btn primary">Search</button></form><div class="tabs">${[''].concat(groups).map(x => `<a href="#" data-act="search.g" data-g="${esc(x)}" class="${x === g ? 'on' : ''}">${x || 'All'}${x ? `<span class="n">${res.filter(r => r.g === x).length}</span>` : ''}</a>`).join('')}</div>` + (list.length ? `<div class="stack" style="gap:8px">${list.map(r => `<a class="tilebtn" href="#/${r.l}">${icon(r.ic)}<span class="grow"><b style="font-weight:500">${esc(r.t)}</b><br><span class="small muted">${esc(r.s || '')}</span></span><span class="tag">${esc(r.g)}</span></a>`).join('')}</div>` : card('', emptyState(term ? 'No results. Try a name, phone number, plot or invoice number.' : 'Start typing to search.', 'search')));
};
ACT['search.go'] = f => { const v = f.q.value.trim(); UI.searchG = ''; go('search?q=' + encodeURIComponent(v)); };
ACT['search.g'] = el => { UI.searchG = el.dataset.g; render(); };
ACT['sclose'] = () => { $('#sres')?.classList.add('hide'); const s = $('#gsearch'); if (s) s.value = ''; };
