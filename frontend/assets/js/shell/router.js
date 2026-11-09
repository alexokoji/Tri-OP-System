'use strict';
/* Tri-OP shell: router, navigation, login, search, notifications, profile */

const PAGES = {}; const AFTER = []; const UI = { open: false };
try { Object.assign(UI, JSON.parse(localStorage.getItem(LS_UI) || '{}')); } catch (e) { }
let ROUTE = { parts: [], q: {} };

const NAV = [
  { k: 'dashboard', l: 'Dashboard', ic: 'home' }, { k: 'mywork', l: 'My work', ic: 'check' },
  { g: 'Sales' }, { k: 'inventory', l: 'Property inventory', ic: 'estate' }, { k: 'crm', l: 'Sales and CRM', ic: 'users' }, { k: 'realtors', l: 'Realtors (TARP)', ic: 'share' }, { k: 'cx', l: 'Customer experience', ic: 'headset' },
  { g: 'Money' }, { k: 'finance', l: 'Finance', ic: 'coins' }, { k: 'accounting', l: 'Accounting', ic: 'calc' },
  { g: 'People' }, { k: 'hr', l: 'HR and admin', ic: 'briefcase' }, { k: 'performance', l: 'Performance', ic: 'trophy' }, { k: 'learning', l: 'Learning', ic: 'cap' },
  { g: 'Work' }, { k: 'work', l: 'Tasks and projects', ic: 'clipboard' }, { k: 'reports', l: 'Department reports', ic: 'file' }, { k: 'chat', l: 'Team chat', ic: 'chat' },
  { g: 'System' }, { k: 'approvals', l: 'Approvals', ic: 'shield' }, { k: 'admin', l: 'Admin console', ic: 'settings' }
];
const OPEN_MODS = ['approvals', 'notifications', 'search', 'profile'];
const allowed = m => OPEN_MODS.includes(m) || !!modAccess(m);

function parseHash() {
  const h = location.hash.replace(/^#\/?/, ''); const [path, qs] = h.split('?'); const q = {};
  (qs || '').split('&').filter(Boolean).forEach(p => { const [k, v] = p.split('='); q[decodeURIComponent(k)] = decodeURIComponent(v || ''); });
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), q };
}
function go(path) { if (location.hash === '#/' + path) render(); else location.hash = '#/' + path; }
function openFromQuery(key, fn) { if (ROUTE.q[key]) { const id = ROUTE.q[key]; history.replaceState(null, '', location.pathname + location.search + '#/' + ROUTE.parts.join('/')); delete ROUTE.q[key]; setTimeout(() => fn(id), 20); } }

/* ---------- render ---------- */
let lastRoute = ''; let renderSeq = 0;
/* Collections a route needs: the module's NEEDS plus anything the shell itself shows. */
function routeNeeds(mod, parts, q) { let n = []; try { n = NEEDS[mod] ? NEEDS[mod](parts, q) || [] : []; } catch (e) { console.error(e); } return n; }
/* Draws the current route. Data the page needs is loaded first; meanwhile the page frame stays on screen. */
function render() {
  ROUTE = parseHash(); const mod = ROUTE.parts[0] || '';
  const app = $('#app');
  if (mod === 'f' || mod === 'verify') {
    const need = routeNeeds(mod, ROUTE.parts.slice(1), ROUTE.q);
    if (need.some(c => !DB.has(c))) { const seq = ++renderSeq; DB.ensure(need).then(() => { if (seq === renderSeq) render(); }); if (!app.innerHTML) app.innerHTML = publicShell('<p class="muted">Loading…</p>'); return; }
    app.innerHTML = mod === 'f' ? (ROUTE.parts[1] === 'lead' ? publicLeadForm() : publicFormA()) : publicVerify(ROUTE.parts[1]); document.title = 'Triconna Real Estate'; return;
  }
  if (!SESS.uid || !me()) { if (mod && mod !== 'login') SESS.after = location.hash; app.innerHTML = loginPage(); document.title = 'Sign in · Tri-OP'; if (typeof paintLoginAccounts === 'function') paintLoginAccounts(); return; }
  if (!mod || mod === 'login') { location.hash = '#/dashboard'; return; }
  const need = allowed(mod) ? routeNeeds(mod, ROUTE.parts.slice(1), ROUTE.q) : [];
  if (need.some(c => !DB.has(c))) {
    const seq = ++renderSeq;
    if (!$('#main') || lastRoute.split('/')[0] !== mod) app.innerHTML = shell(pageHead({ title: esc(NAV.find(n => n.k === mod)?.l || 'Tri-OP') }) + card('', `<div class="empty">${icon('refresh')}<div>Loading…</div></div>`), mod);
    DB.ensure(need).then(() => { if (seq === renderSeq) render(); });
    return;
  }
  ++renderSeq;
  const scrollY = window.scrollY, same = lastRoute === ROUTE.parts.join('/'); lastRoute = ROUTE.parts.join('/');
  AFTER.length = 0;
  refreshCounters();
  let html;
  if (!allowed(mod)) html = noAccess(mod);
  else if (!PAGES[mod]) html = card('Not found', '<p>This page does not exist.</p>');
  else { try { html = PAGES[mod](ROUTE.parts.slice(1), ROUTE.q); } catch (e) { console.error(e); html = card('Something went wrong', `<p>${esc(e.message)}</p><p class="muted small">Try again, or go back to the dashboard.</p>`); } }
  const keepSearch = $('#gsearch')?.value;
  app.innerHTML = shell(html, mod);
  if (keepSearch) $('#gsearch').value = keepSearch;
  if (same) $('#main')?.classList.add('no-anim');
  document.title = (NAV.find(n => n.k === mod)?.l || 'Tri-OP') + ' · Tri-OP';
  AFTER.forEach(f => { try { f(); } catch (e) { console.error(e); } });
  if (typeof motion === 'function') motion(same);
  refreshOverlays(); if (same) window.scrollTo(0, scrollY); else window.scrollTo(0, 0);
}
/* Reloads anything that was invalidated, then draws again. */
async function refresh() { const mod = ROUTE.parts[0] || ''; await DB.ensure(routeNeeds(mod, ROUTE.parts.slice(1), ROUTE.q)); render(); }
function noAccess(mod) { return pageHead({ title: 'No access' }) + card('', `<p>Your role (${esc(me().roleLabel)}) does not include this area. Access is scoped by role, department and record. Ask an administrator if you need it.</p><p style="margin-top:12px"><a class="btn" href="#/dashboard">Back to dashboard</a></p>`); }

function approvalCount() { return SHELLC.approvals; }
function chatUnread() { return SHELLC.chat; }
function shell(content, mod) {
  const u = me(); const badges = { approvals: approvalCount(), chat: chatUnread() };
  const rail = NAV.map(n => { if (n.g) return `<div class="grp">${n.g}</div>`; if (!allowed(n.k)) return ''; return `<a class="nl ${mod === n.k ? 'on' : ''}" href="#/${n.k}" aria-label="${esc(n.l)}">${icon(n.ic)}<span>${n.l}</span>${badges[n.k] ? `<em class="badge" style="font-style:normal">${badges[n.k]}</em>` : ''}</a>`; }).join('').replace(/<div class="grp">[^<]*<\/div>(?=<div class="grp">|$)/g, '');
  const mn = [['dashboard', 'home', 'Home'], ['mywork', 'check', 'My work'], ['chat', 'chat', 'Chat'], ['approvals', 'shield', 'Approvals']].filter(x => allowed(x[0])).map(([k, ic, l]) => `<a href="#/${k}" class="${mod === k ? 'on' : ''}">${icon(ic)}<span>${l}</span></a>`).join('') + `<button data-act="more" aria-label="More">${icon('menu')}<span>More</span></button>`;
  const cos = DB.q('companies');
  return `<div class="shell"><aside class="rail ${UI.open ? 'open' : ''}"><div class="brand"><button class="logo" data-act="nav.toggle" aria-label="Open or pin the menu" style="cursor:pointer;display:grid;place-items:center;color:#fff">${logoSvg('#fff')}</button><div class="bt"><b>Tri-OP</b><span>${esc(u.roleLabel)}</span></div></div><nav aria-label="Main">${rail}</nav><div class="rb"><a class="nl me" href="#/profile" aria-label="Profile and security">${avatar(u.name)}<span><b>${esc(u.name)}</b><small>${esc(u.title || u.roleLabel)}</small></span></a></div></aside>
  <main class="main" id="main"><div class="topbar">${cos.length > 1 ? `<label class="chip co">${icon('building', 'sm')}<select id="cosw" aria-label="Company">${opts(cos.map(c => [c.id, c.name]), CO)}</select></label>` : `<span class="chip co">${icon('building', 'sm')}${esc(company().name)}</span>`}
  <div class="search"><label class="chip">${icon('search', 'sm')}<input id="gsearch" type="search" placeholder="Search clients, plots, staff, invoices, tickets" autocomplete="off" aria-label="Global search"></label><div class="sresults hide" id="sres"></div></div><span class="sp"></span>
  ${readOnlyUser() ? '' : `<button class="btn primary" data-act="quick">${icon('plus', 'sm')} Quick create</button>`}
  ${THEME.button()}
  <button class="iconbtn" data-act="bell" aria-label="Notifications">${icon('bell')}${SHELLC.unread ? '<span class="dot"></span>' : ''}</button>
  <button class="iconbtn" style="padding:0;border:0" data-act="profile" aria-label="Profile">${avatar(u.name)}</button></div>${content}</main></div><nav class="mnav" aria-label="Mobile">${mn}</nav>`;
}
function renderBadge() { if (SESS.uid && me()) render(); }
