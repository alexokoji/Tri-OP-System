'use strict';
/* ---------- global search ----------
   Each area the role can open is searched on the server (list endpoints with a q filter); staff come from the directory. */
const SRCH = { cache: {}, timer: null, sales: null, salesAt: 0 };
const STAGE_LBL = s => capWords(s);
async function searchApi(q) {
  q = q.trim(); const key = q.toLowerCase(); if (key.length < 2) return [];
  if (SRCH.cache[key]) return SRCH.cache[key];
  const m = s => String(s || '').toLowerCase().includes(key); const out = []; const add = (g, t, s, l, ic) => out.push({ g, t, s, l, ic });
  const L = (path, ok) => ok ? API.list(path, { q, page_size: 6 }).catch(() => []) : Promise.resolve([]);
  const crm = perm('crm', 'view');
  const salesList = async () => { if (!crm) return []; if (!SRCH.sales || Date.now() - SRCH.salesAt > 60000) { SRCH.sales = await API.list('/sales').catch(() => []); SRCH.salesAt = Date.now(); } return SRCH.sales; };
  const [clients, leads, sales, plots, emps, tickets, tasks, realtors, invoices] = await Promise.all([L('/clients', crm), L('/leads', crm), salesList(), L('/plots', perm('inventory', 'view')), L('/hr/employees', perm('hr', 'view')), L('/cx/tickets', perm('cx', 'view')), L('/tasks', perm('tasks', 'view')), L('/realtors', perm('realtors', 'view')), L('/invoices', perm('invoices', 'view'))]);
  clients.slice(0, 5).forEach(c => add('Clients', c.name, c.phone, `crm/client/${c.id}`, 'user'));
  leads.slice(0, 4).forEach(c => add('Leads', c.name, STAGE_LBL(c.stage_key) + ' · ' + (c.phone || ''), `crm/leads?l=${c.id}`, 'target'));
  sales.filter(s => m(s.sale_no) || m(s.client_name)).slice(0, 3).forEach(s => add('Sales', s.sale_no, s.client_name, `crm/sales?s=${s.id}`, 'receipt'));
  plots.slice(0, 6).forEach(p => add('Plots', `${p.estate_name} · ${p.block ? p.block + ' ' : ''}Plot ${p.plot_number}`, (PLOT_LABEL[p.status === 'fully_paid' ? 'paid' : p.status] || capWords(p.status)) + ' · ' + money(naira(p.price_kobo)), `inventory/plots?p=${p.id}`, 'estate'));
  if (emps.length) emps.slice(0, 5).forEach(e => add('Staff', e.full_name, (e.job_title || '') + (e.department ? ' · ' + e.department : ''), `hr/directory?e=${e.id}`, 'users'));
  else DB.q('users').filter(u => !u.off && (m(u.name) || m(u.title) || m(u.email))).slice(0, 5).forEach(u => add('Staff', u.name, u.title + (u.dept ? ' · ' + u.dept : ''), u.employeeId ? `hr/directory?e=${u.employeeId}` : 'chat', 'users'));
  tickets.slice(0, 4).forEach(t => add('Tickets', t.ticket_no + ' · ' + t.subject, capWords(t.status), `cx/tickets?t=${t.id}`, 'headset'));
  tasks.slice(0, 4).forEach(t => add('Tasks', t.title, (t.assignee_name || userName(t.assignee_id)) + ' · ' + capWords(t.status), `work/tasks?t=${t.id}`, 'clipboard'));
  invoices.filter(v => v.invoice_no).slice(0, 4).forEach(v => add('Invoices', v.invoice_no + ' · ' + (v.customer_name || ''), capWords(v.status) + ' · ' + money(naira(v.total_kobo)), `finance/invoices?i=${v.id}`, 'receipt'));
  realtors.slice(0, 4).forEach(r => add('Realtors', r.name, capWords(r.stage), `realtors/pipeline?r=${r.id}`, 'share'));
  SRCH.cache[key] = out; setTimeout(() => { delete SRCH.cache[key]; }, 60000);
  return out;
}
/* kept for callers that expect a synchronous answer: whatever is already fetched */
function searchAll(q) { return SRCH.cache[String(q || '').trim().toLowerCase()] || []; }
function paintSearch(q) {
  const box = $('#sres'); if (!box) return; if (q.trim().length < 2) { box.classList.add('hide'); return; }
  clearTimeout(SRCH.timer);
  SRCH.timer = setTimeout(async () => {
    const res = await searchApi(q); const now = $('#gsearch'); if (!now || now.value !== q) return; const b = $('#sres'); if (!b) return;
    let g = ''; b.innerHTML = res.length ? res.map(r => { const h = (r.g !== g ? `<div class="grp">${r.g}</div>` : ''); g = r.g; return `${h}${lrow({ ic: r.ic, tone: 'sage', title: esc(r.t), sub: esc(r.s || ''), href: '#/' + r.l, act: 'sclose', cls: 'sres-row' })}`; }).join('') : dEmpty('No results. Try a name, phone number, plot or ticket number.', 'search');
    b.innerHTML += `<a class="btn sm sres-all" href="#/search?q=${encodeURIComponent(q.trim())}" data-act="sclose">See all results and filter ${icon('chevr', 'sm')}</a>`; b.classList.remove('hide');
  }, 250);
}
PAGES.search = (parts, q) => {
  const term = q.q || UI.lastSearch || ''; UI.lastSearch = term; const key = term.trim().toLowerCase();
  const ready = key.length < 2 || SRCH.cache[key]; if (!ready) searchApi(term).then(() => { if ((ROUTE.parts[0] || '') === 'search') render(); });
  const res = searchAll(term); const groups = uniq(res.map(r => r.g)); const g = UI.searchG && groups.includes(UI.searchG) ? UI.searchG : '';
  const list = res.filter(r => !g || r.g === g);
  const tones = ['', 'dark', 'sage']; const rowOf = (r, i) => lrow({ ic: r.ic, tone: tones[i % 3], title: esc(r.t), sub: esc(r.s || ''), right: g ? '' : '', href: '#/' + r.l, cls: 'sres-page' });
  const shown = groups.filter(x => !g || x === g);
  const body = list.length ? `<div class="stack">${shown.map(x => { const rs = list.filter(r => r.g === x); return card(esc(x), rs.map(rowOf).join(''), { ic: rs[0].ic, acts: dMchip(rs.length, 'dash') }); }).join('')}</div>`
    : card('', !ready ? dEmpty('Searching…', 'search') : term ? dEmpty('No results. Try a name, phone number, plot or ticket number.', 'search') : dEmpty('Start typing to search clients, plots, staff, tickets and tasks.', 'search'));
  return pageHead({ title: `Search${pi('search', true)}results`, sub: term ? (ready ? `${res.length} results for “${esc(term)}” across what your role can see` : `Searching for “${esc(term)}”…`) : 'Type at least two characters in the search box' }) + `<div class="pg-dash pg-dash-search"><form class="row sform" data-submit="search.go"><label class="chip grow">${icon('search', 'sm')}<input name="q" value="${esc(term)}" placeholder="Search clients, plots, staff, tickets, tasks" aria-label="Search"></label><button class="btn primary">Search</button></form>${groups.length ? `<div class="row wrap" style="margin-bottom:16px">${seg([{ k: '', l: 'All', n: res.length }].concat(groups.map(x => ({ k: x, l: x, n: res.filter(r => r.g === x).length }))), g, { act: 'search.g' })}</div>` : ''}${body}</div>`;
};
ACT['search.go'] = f => { const v = f.q.value.trim(); UI.searchG = ''; go('search?q=' + encodeURIComponent(v)); };
ACT['search.g'] = el => { UI.searchG = el.dataset.k || ''; render(); };
ACT['sclose'] = () => { $('#sres')?.classList.add('hide'); const s = $('#gsearch'); if (s) s.value = ''; };
