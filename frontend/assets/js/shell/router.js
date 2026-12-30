'use strict';
/* Tri-OP shell: router, navigation, login, search, notifications, profile */

const PAGES = {}; const AFTER = []; const UI = { open: false };
try { Object.assign(UI, JSON.parse(localStorage.getItem(LS_UI) || '{}')); } catch (e) { }
let ROUTE = { parts: [], q: {} };

const NAV = [
  { k: 'dashboard', l: 'Dashboard', ic: 'home' }, { k: 'mywork', l: 'My Work', ic: 'check' },
  { g: 'Sales' }, { k: 'inventory', l: 'Property Inventory', ic: 'estate' }, { k: 'crm', l: 'Sales & CRM', ic: 'users' }, { k: 'realtors', l: 'TARP Network', ic: 'share' }, { k: 'marketing', l: 'Marketing', ic: 'target' }, { k: 'cx', l: 'Customer Experience', ic: 'headset' },
  { g: 'Money' }, { k: 'finance', l: 'Tri-Pay', ic: 'coins' }, { k: 'accounting', l: 'Accounting', ic: 'calc' },
  { g: 'People' }, { k: 'hr', l: 'HR', ic: 'briefcase' }, { k: 'performance', l: 'Performance', ic: 'trophy' }, { k: 'learning', l: 'Learning', ic: 'cap' },
  { g: 'Work' }, { k: 'work', l: 'Tasks & Projects', ic: 'clipboard' }, { k: 'mail', l: 'Mail', ic: 'mail' }, { k: 'library', l: 'Documents', ic: 'file' }, { k: 'workspace', l: 'Workspace', ic: 'layers' }, { k: 'forms', l: 'Forms', ic: 'clipboard' }, { k: 'reports', l: 'Department Reports', ic: 'file' }, { k: 'chat', l: 'Tri-Connect', ic: 'chat' },
  { g: 'System' }, { k: 'approvals', l: 'Approvals', ic: 'shield' }, { k: 'admin', l: 'Admin Console', ic: 'settings' }
];
const OPEN_MODS = ['home', 'approvals', 'notifications', 'search', 'profile'];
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
/* Going from a menu (Home, or the Admin console menu) to a page shows the loading screen until that page has its data and is drawn. */
let NAVLOAD = false; let NAVLOAD_T = 0;
const isMenuRoute = r => r === 'home' || r === 'admin';
function routeLabel(parts) {
  if (parts[0] === 'admin' && parts[1] && typeof ADM_TITLE !== 'undefined' && ADM_TITLE[parts[1]]) return ADM_TITLE[parts[1]];
  return (NAV.find(n => n.k === parts[0]) || {}).l || 'the page';
}
/* The page counts as loaded once its pictures (if any) and fonts are ready, but never wait more than a few seconds for them. */
function pageReady() {
  const imgs = [...document.querySelectorAll('#main img')].filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r; }));
  const fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  return Promise.race([Promise.all([fonts, ...imgs]), new Promise(r => setTimeout(r, 3000))]);
}
/* Collections a route needs: the module's NEEDS plus anything the shell itself shows. */
function routeNeeds(mod, parts, q) { let n = []; try { n = NEEDS[mod] ? NEEDS[mod](parts, q) || [] : []; } catch (e) { console.error(e); } if (typeof insNeeds === 'function') n = n.concat(insNeeds(mod, parts)); return n; }
/* Draws the current route. Data the page needs is loaded first; meanwhile the page frame stays on screen. */
function render() {
  ROUTE = parseHash(); const mod = ROUTE.parts[0] || '';
  const app = $('#app');
  if (mod === 'f' || mod === 'verify') {
    const need = routeNeeds(mod, ROUTE.parts.slice(1), ROUTE.q);
    if (need.some(c => !DB.has(c))) { const seq = ++renderSeq; DB.ensure(need).then(() => { if (seq === renderSeq) render(); }); if (!app.innerHTML) app.innerHTML = publicShell('<p class="muted">Loading…</p>'); return; }
    app.innerHTML = mod === 'f' ? (ROUTE.parts[1] === 'lead' ? publicLeadForm() : ROUTE.parts[1] === 'form' ? publicBuiltForm(ROUTE.parts[2]) : publicFormA()) : publicVerify(ROUTE.parts[1]); document.title = 'Triconna Real Estate'; return;
  }
  if (!SESS.uid || !me()) { if (mod && mod !== 'login') SESS.after = location.hash; app.innerHTML = loginPage(); document.title = 'Sign in · Tri-OP'; if (typeof paintLoginAccounts === 'function') paintLoginAccounts(); return; }
  if (!mod || mod === 'login') { location.hash = '#/dashboard'; return; }
  const routeKey = ROUTE.parts.join('/');
  if (!NAVLOAD && lastRoute !== routeKey && isMenuRoute(lastRoute) && !isMenuRoute(routeKey) && typeof preShow === 'function') {
    NAVLOAD = true; preShow('Opening ' + routeLabel(ROUTE.parts) + '…');
    clearTimeout(NAVLOAD_T); NAVLOAD_T = setTimeout(() => { NAVLOAD = false; preHide(0); }, 15000);   // never leave the loading screen up for good
  }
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
  else { try { html = PAGES[mod](ROUTE.parts.slice(1), ROUTE.q); } catch (e) { console.error(e); html = card('Something went wrong', `<p>${esc(e.message)}</p><p class="muted small">Try again, or go back to the menu.</p>`); } }
  const keepSearch = $('#gsearch')?.value;
  app.innerHTML = shell(html, mod);
  if (keepSearch) $('#gsearch').value = keepSearch;
  placeHeader(mod);
  if (same) $('#main')?.classList.add('no-anim');
  document.title = (mod === 'home' ? 'Menu' : NAV.find(n => n.k === mod)?.l || 'Tri-OP') + ' · Tri-OP';
  AFTER.forEach(f => { try { f(); } catch (e) { console.error(e); } });
  if (typeof motion === 'function') motion(same);
  refreshOverlays(); if (same) window.scrollTo(0, scrollY); else window.scrollTo(0, 0);
  if (NAVLOAD) { NAVLOAD = false; clearTimeout(NAVLOAD_T); pageReady().then(() => preHide(500)); }
  window.dispatchEvent(new Event('scroll'));   // bring the sticky header's state up to date
}
/* The sections of the module go to the sidebar, and the title, summary and action buttons become the banner at the top of the page. */
function placeHeader(mod) {
  const ph = document.querySelector('#main .pagehead');
  if (ph) {
    let g = ''; const i = NAV.findIndex(n => n.k === mod); for (let j = i; j >= 0; j--) { if (NAV[j].g) { g = NAV[j].g; break; } }
    if (!g && mod === 'forms') g = 'Work';
    if (mod === 'admin') g = 'Admin Console';
    if (!g && mod === 'dashboard') g = 'Overview';
    if (g) ph.insertAdjacentHTML('afterbegin', `<div class="pgrp">${esc(g)}</div>`);
  }
  if (typeof buildSide === 'function') buildSide(mod);
  if (ph && typeof buildHero === 'function') buildHero(mod);
  if (typeof placeInsights === 'function') placeInsights();
  if (typeof tidyBars === 'function') tidyBars();
}
/* Reloads anything that was invalidated, then draws again. */
async function refresh() { const mod = ROUTE.parts[0] || ''; await DB.ensure(routeNeeds(mod, ROUTE.parts.slice(1), ROUTE.q)); render(); }
function noAccess(mod) { return pageHead({ title: 'No access' }) + card('', `<p>Your role (${esc(me().roleLabel)}) does not include this area. Access is scoped by role, department and record. Ask an administrator if you need it.</p><p style="margin-top:12px"><a class="btn" href="#/home">Back to the menu</a></p>`); }

function approvalCount() { return SHELLC.approvals; }
function chatUnread() { return SHELLC.chat; }
function shell(content, mod) {
  const u = me(); const cos = DB.q('companies');
  if (typeof loadMyPic === 'function') loadMyPic();
  return `<div class="app2${SIDE.cache[mod] ? ' has-side' : ''}${SIDE.cache[mod] && SIDE.closed ? ' side-closed' : ''}">${railHtml(mod)}${SIDE.cache[mod] || '<aside class="side2 hide" id="side2"></aside>'}<div class="s2scrim" data-act="nav.side.close"></div><button type="button" class="s2open" data-act="nav.side.open" aria-label="Show sections" title="Show sections">${icon('menu')}</button>
  <main class="main${mod === 'home' ? ' is-home' : ''}" id="main"><div class="topbar">${['dashboard', 'home'].includes(mod) && ROUTE.parts.length < 2 ? '' : `<button class="backbtn" data-act="back" aria-label="Back to the previous page">${icon('chevl')}<span>Back</span></button>`}${cos.length > 1 ? `<label class="chip co">${icon('building', 'sm')}<select id="cosw" aria-label="Company">${opts(cos.map(c => [c.id, c.name]), CO)}</select></label>` : `<span class="chip co">${icon('building', 'sm')}${esc(company().name)}${icon('chevd', 'sm')}</span>`}
  <div class="search"><label class="chip">${icon('search', 'sm')}<input id="gsearch" type="search" placeholder="${window.innerWidth <= 560 ? 'Search…' : 'Search Tri-OP…'}" autocomplete="off" aria-label="Global search"><kbd class="kbd">${/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘K' : 'Ctrl K'}</kbd></label><div class="sresults hide" id="sres"></div></div><span class="sp"></span>
  ${readOnlyUser() ? '' : `<button class="btn primary" data-act="quick">${icon('plus', 'sm')}<span class="qlbl"> Create</span>${icon('chevd', 'sm')}</button>`}
  <button class="iconbtn" data-act="bell" aria-label="Notifications">${icon('bell')}${SHELLC.unread ? '<span class="dot"></span>' : ''}</button>
  <button class="iconbtn" data-act="help" aria-label="Help" title="Help">${icon('help')}</button>
  <button class="usrbtn" data-act="profile" aria-label="Profile" title="${esc(u.name)}">${photoAvatar(u.name, MYPIC.id)}<i class="on-dot"></i>${icon('chevd', 'sm')}<span class="wt"><b>${esc(u.name)}</b><small>${esc(u.email || u.roleLabel)}</small></span></button></div>${content}</main></div>`;
}
function renderBadge() { if (SESS.uid && me()) render(); }

/* The top bar stays at the top while the page scrolls. It gets a soft edge once the page has moved, and on a phone it is one fixed row (search, Create, bell, profile) that never changes height, so nothing jumps while scrolling. */
(function () {
  window.addEventListener('scroll', () => {
    const t = document.querySelector('.topbar'); if (!t) return; const y = window.scrollY;
    t.classList.toggle('scrolled', y > 6);
  }, { passive: true });
})();

