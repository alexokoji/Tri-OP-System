'use strict';
/* ---------- Navigation ----------
   Two sidebars, like Slack or ClickUp:
   1. the icon bar on the far left: one icon and name per module. Drag an icon to put it where you want it. Modules you use less sit under "More"
      and can be dragged out of it (and back in). The arrangement belongs to each person and is saved on their account.
   2. the sidebar next to it lists the sections of the module you are in (the tabs of that module's pages).
   Both stay on screen while the page scrolls and scroll on their own if they are taller than the window.
   Every module page also starts with a banner (the "hero"). The company can change its picture, per module, from the banner itself. */

const NAV_SHORT = { dashboard: 'Dashboard', mywork: 'My Work', inventory: 'Inventory', crm: 'Sales', realtors: 'TARP', marketing: 'Marketing', workspace: 'Workspace', cx: 'Customer Care', finance: 'Tri-Pay', accounting: 'Accounting', hr: 'HR', performance: 'Performance', learning: 'Learning', work: 'Projects', mail: 'Mail', library: 'Documents', forms: 'Forms', reports: 'Reports', chat: 'Connect', approvals: 'Approvals', admin: 'Admin' };
/* What a person sees in the icon bar before they arrange it. The rest sits under More. */
const NAV_FIRST = ['dashboard', 'mywork', 'inventory', 'crm', 'finance', 'accounting', 'hr', 'approvals'];
const NAV_LS = () => 'triop.nav.' + (SESS.uid || '');
const SIDE = { cache: {}, closed: false };
try { SIDE.closed = localStorage.getItem('triop.side') === '0'; } catch (e) { }

function navPrefs() {
  if (SESS.ui) return SESS.ui;
  try { SESS.ui = JSON.parse(localStorage.getItem(NAV_LS()) || '{}'); } catch (e) { SESS.ui = {}; }
  return SESS.ui;
}
/* The icon bar and the More list for this person: what they saved, with anything new appended to More. */
function navLayout() {
  const all = NAV.filter(n => n.k && allowed(n.k)).map(n => n.k); const p = navPrefs();
  let rail, more;
  if (p.rail || p.more) {
    rail = (p.rail || []).filter(k => all.includes(k));
    more = (p.more || []).filter(k => all.includes(k) && !rail.includes(k));
    more = more.concat(all.filter(k => !rail.includes(k) && !more.includes(k)));
  } else { rail = NAV_FIRST.filter(k => all.includes(k)); more = all.filter(k => !rail.includes(k)); }
  return { rail, more };
}
function navSave(L) {
  SESS.ui = { ...navPrefs(), rail: L.rail, more: L.more };
  try { localStorage.setItem(NAV_LS(), JSON.stringify(SESS.ui)); } catch (e) { }
  API.put('/ui/prefs', { rail: L.rail, more: L.more }).catch(() => { });
}
const navBadge = k => k === 'approvals' ? approvalCount() : k === 'chat' ? chatUnread() : 0;
function navItem(k, mod) {
  const n = NAV.find(x => x.k === k); if (!n) return '';
  const b = navBadge(k);
  return `<a class="r2i${k === mod ? ' on' : ''}" href="#/${k}" data-mod="${k}" draggable="true" title="${esc(n.l)}"><span class="r2ic">${icon(n.ic)}${b ? `<em class="r2b" aria-label="${b} waiting">${b > 99 ? '99+' : b}</em>` : ''}</span><span class="r2l">${esc(NAV_SHORT[k] || n.l)}</span></a>`;
}
function railHtml(mod) {
  const L = navLayout(); const inMore = L.more.includes(mod);
  return `<aside class="rail2" id="rail2" aria-label="Modules"><a class="r2logo" href="#/dashboard" aria-label="Dashboard" title="Dashboard">${logoSvg()}</a>
    <nav class="r2nav" data-zone="rail" aria-label="Modules">${L.rail.map(k => navItem(k, mod)).join('')}</nav>
    ${L.more.length ? `<div class="r2more"><button type="button" class="r2i r2morebtn${inMore ? ' on' : ''}" data-act="nav.more" data-zone="more-btn" aria-haspopup="true" aria-expanded="false"><span class="r2ic">${icon('more')}${L.more.some(k => navBadge(k)) ? '<em class="r2b dot"></em>' : ''}</span><span class="r2l">More</span></button>
      <div class="r2pop hide" id="r2pop" data-zone="more" role="menu"><div class="r2pt">More modules<small>Drag to rearrange. Drag one onto the bar to pin it.</small></div>${L.more.map(k => navItem(k, mod)).join('')}<a class="r2all" href="#/home">${icon('grid', 'sm')} All modules</a></div></div>` : `<div class="r2more"><div class="r2pop hide" id="r2pop" data-zone="more"></div></div>`}
    <div class="r2foot">${THEME.button().replace('iconbtn themebtn', 'iconbtn themebtn r2tb')}</div></aside>`;
}
function repaintRail() {
  const old = $('#rail2'); if (!old) return; const open = !$('#r2pop')?.classList.contains('hide'); const mod = ROUTE.parts[0] || '';
  old.outerHTML = railHtml(mod); if (open) openMore(true);
}

/* ---------- More ---------- */
function openMore(on) {
  const pop = $('#r2pop'), btn = $('.r2morebtn'); if (!pop) return;
  pop.classList.toggle('hide', !on); btn && btn.setAttribute('aria-expanded', String(!!on));
  if (on && btn) { const r = btn.getBoundingClientRect(); const narrow = window.innerWidth <= 860; pop.style.left = narrow ? '8px' : (r.right + 10) + 'px'; pop.style.right = narrow ? '8px' : ''; pop.style.top = narrow ? '' : Math.max(12, Math.min(r.top, window.innerHeight - pop.offsetHeight - 12)) + 'px'; pop.style.bottom = narrow ? (window.innerHeight - r.top + 10) + 'px' : ''; }
}
ACT['nav.more'] = () => openMore($('#r2pop')?.classList.contains('hide'));
document.addEventListener('click', e => { if (!e.target.closest('.r2more')) { const p = $('#r2pop'); if (p && !p.classList.contains('hide')) openMore(false); } else if (e.target.closest('#r2pop a.r2i')) openMore(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') openMore(false); });

/* ---------- drag to rearrange (icon bar and More) ---------- */
let NAVDRAG = null;
function dropIndex(zone, y) { const items = [...zone.querySelectorAll('.r2i[data-mod]')].filter(i => !i.classList.contains('dragging')); let n = 0; items.forEach(i => { const r = i.getBoundingClientRect(); if (y > r.top + r.height / 2) n++; }); return { n, items }; }
function clearDrop() { document.querySelectorAll('.drop-before,.drop-end,.drop-over').forEach(x => x.classList.remove('drop-before', 'drop-end', 'drop-over')); }
document.addEventListener('dragstart', e => {
  const i = e.target.closest && e.target.closest('.r2i[data-mod]'); if (!i) return;
  NAVDRAG = i.dataset.mod; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', NAVDRAG); } catch (x) { }
  setTimeout(() => i.classList.add('dragging'), 0); document.body.classList.add('navdrag');
});
document.addEventListener('dragend', () => { NAVDRAG = null; clearDrop(); document.querySelectorAll('.dragging').forEach(x => x.classList.remove('dragging')); document.body.classList.remove('navdrag'); });
document.addEventListener('dragover', e => {
  if (!NAVDRAG) return; const z = e.target.closest('[data-zone]'); if (!z) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; clearDrop();
  if (z.dataset.zone === 'more-btn') { z.classList.add('drop-over'); return; }
  const { n, items } = dropIndex(z, e.clientY); if (items[n]) items[n].classList.add('drop-before'); else z.classList.add('drop-end');
});
document.addEventListener('drop', e => {
  if (!NAVDRAG) return; const z = e.target.closest('[data-zone]'); if (!z) return; e.preventDefault();
  const mod = NAVDRAG, L = navLayout(); let at; const kind = z.dataset.zone;
  if (kind !== 'more-btn') at = dropIndex(z, e.clientY).n;
  L.rail = L.rail.filter(k => k !== mod); L.more = L.more.filter(k => k !== mod);
  if (kind === 'rail') { L.rail.splice(Math.min(at, L.rail.length), 0, mod); }
  else if (kind === 'more') { L.more.splice(Math.min(at, L.more.length), 0, mod); }
  else L.more.push(mod);
  NAVDRAG = null; clearDrop(); document.body.classList.remove('navdrag'); navSave(L);
  const wasOpen = !$('#r2pop')?.classList.contains('hide'); repaintRail(); if (kind === 'more' || kind === 'more-btn' || wasOpen) openMore(true);
});

/* ---------- the sections sidebar ---------- */
/* An icon for every section in the sidebar: by the section's address first, then by a word in its name. */
const SIDE_ICONS = { platforms: 'trend', capture: 'inbox', campaigns: 'target', spend: 'coins', links: 'link', content: 'calendar', audiences: 'users', vault: 'file', probation: 'clock', exit: 'lock', calls: 'phone', periods: 'lock', statements: 'pie', mine: 'user', programmes: 'cap', assignments: 'clipboard', assessments: 'check', reading: 'book', certs: 'star', appointments: 'calendar', follow: 'refresh', documentation: 'file', sla: 'clock', surveys: 'list', gantt: 'gantt', events: 'calendar', sources: 'tag', network: 'share', formA: 'list', submissions: 'inbox', review: 'eye', all: 'layers', exec: 'grid', executive: 'grid', system: 'settings', dept: 'building', department: 'building', me: 'user', personal: 'user',
  directory: 'users', 'org-chart': 'building', org: 'building', orgchart: 'building', leave: 'calendar', attendance: 'clock', loans: 'wallet', documents: 'file', onboarding: 'clipboard', announcements: 'send', payroll: 'coins', 'exit-access': 'lock', forms: 'list',
  estates: 'estate', plots: 'grid', titles: 'file', inspections: 'inspect', pipeline: 'kanban', leads: 'user', clients: 'users', sales: 'coins', 'call-list': 'phone', targets: 'target',
  confirm: 'check', payments: 'wallet', collections: 'receipt', commissions: 'trend', invoices: 'receipt', expenses: 'calc', budgets: 'pie', reports: 'pie', tripay: 'link',
  coa: 'list', accounts: 'list', journals: 'book', receivables: 'inbox', payables: 'send', bank: 'building', assets: 'layers', inventory: 'estate', liabilities: 'scale', equity: 'pie', tax: 'calc', close: 'lock', 'period-close': 'lock',
  tasks: 'check', board: 'kanban', calendar: 'calendar', timeline: 'gantt', projects: 'briefcase', issues: 'flag', facility: 'building', timesheets: 'clock', workload: 'users',
  scorecards: 'trophy', kpis: 'target', appraisals: 'star', alerts: 'bell', users: 'users', roles: 'key', audit: 'eye', integrations: 'link', settings: 'settings', security: 'shield', messaging: 'mail',
  courses: 'cap', catalog: 'book', tickets: 'headset', approvals: 'shield', realtors: 'share', library: 'book' };
const SIDE_WORDS = [[/lead|prospect/, 'user'], [/client|customer|people|staff|team|user/, 'users'], [/leave|calendar|schedule|event/, 'calendar'], [/pay|wallet|loan|bank/, 'wallet'], [/doc|file|title|policy|contract/, 'file'], [/report|chart|stat|insight/, 'pie'], [/task|check|todo/, 'check'], [/setting|config|preference/, 'settings'], [/role|permission|access|key/, 'key'], [/ticket|support|complaint/, 'headset'], [/learn|course|training|cap/, 'cap'], [/mail|message|email|announce|chat/, 'mail'], [/target|goal|kpi|performance/, 'target'], [/estate|plot|property|inventory|land/, 'estate'], [/invoice|receipt|bill/, 'receipt'], [/time|clock|attend/, 'clock'], [/alert|notice|bell/, 'bell'], [/form|list|register|log/, 'list']];
function sideIcon(href, label) {
  const slug = String(href).split('?')[0].split('/').filter(Boolean).pop() || ''; if (SIDE_ICONS[slug]) return SIDE_ICONS[slug];
  const t = String(label || slug).toLowerCase(); for (const [re, ic] of SIDE_WORDS) if (re.test(t)) return ic; return 'list';
}
function sideHtml(mod, links, title) {
  const n = NAV.find(x => x.k === mod);
  if (!n || !links) return `<aside class="side2 hide" id="side2"></aside>`;
  return `<aside class="side2" id="side2" aria-label="${esc(n.l)} sections"><div class="s2h"><span class="s2ic">${icon(n.ic)}</span><div class="s2t"><b>${esc(title || n.l)}</b><small>${esc(company().name)}</small></div><button type="button" class="iconbtn s2x" data-act="nav.side" aria-label="Hide sections" title="Hide sections">${icon('chevr')}</button></div>
    <nav class="s2nav">${links.startsWith('<div class="s2g">') ? '' : `<div class="s2g">${esc(navGroup(mod) || 'Sections')}</div>`}${links}</nav></aside>`;
}
/* Takes the module's tabs from the page, shows them in the sidebar, and (on a wide screen) hides them from the page. */
function buildSide(mod) {
  const side = $('#side2'), app = $('.app2'); if (!side || !app) return;
  /* The module's own sections: the first row of links (tabs or segments) whose every link is one step under the module, e.g. #/hr/leave. */
  const re = new RegExp('^#/' + mod + '/[^/?]+$');
  const tabs = [...document.querySelectorAll('#main .tabs, #main .seg')].find(el => { const as = [...el.querySelectorAll('a')]; return as.length >= 2 && as.every(a => re.test(a.getAttribute('href') || '')); });
  let links = '';
  if (tabs) { tabs.classList.add('side-moved'); const w = tabs.parentElement; if (w && w.classList.contains('fx-seg') && w.children.length === 1) w.classList.add('side-moved'); }
  let lastG = '';
  if (tabs) links = [...tabs.querySelectorAll('a')].map(a => { const g = a.dataset.g || ''; const head = g && g !== lastG ? `<div class="s2g">${esc(g)}</div>` : ''; if (g) lastG = g; const hasIc = !!a.querySelector('svg'); const href = a.getAttribute('href') || ''; return head + `<a class="s2i${a.classList.contains('on') ? ' on' : ''}" href="${esc(href)}">${hasIc ? '' : `<span class="s2si">${icon(sideIcon(href, a.textContent))}</span>`}${a.innerHTML}</a>`; }).join('');
  const n = NAV.find(x => x.k === mod);
  SIDE.cache[mod] = links ? sideHtml(mod, links) : '';
  side.outerHTML = links ? sideHtml(mod, links) : `<aside class="side2 hide" id="side2"></aside>`;
  app.classList.toggle('has-side', !!links); app.classList.toggle('side-closed', !!links && SIDE.closed);
  const on = $('#side2 .s2i.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  buildSecBar(mod, !!links);
}
/* On a phone the sections open from a bar under the top bar: it names where you are, and opens the same sidebar as a drawer. */
function buildSecBar(mod, has) {
  document.querySelectorAll('.secbar').forEach(x => x.remove());
  const app = $('.app2'); app && app.classList.remove('side-open');
  const tb = document.querySelector('#main .topbar'); if (!has || !tb) return;
  const n = NAV.find(x => x.k === mod); const cur = document.querySelector('#side2 .s2i.on');
  const c = cur ? cur.cloneNode(true) : null; if (c) c.querySelectorAll('.n, svg').forEach(x => x.remove());
  const name = c ? c.textContent.trim() : '';
  const b = document.createElement('button'); b.type = 'button'; b.className = 'secbar'; b.dataset.act = 'nav.side.open'; b.setAttribute('aria-label', 'Choose a section');
  b.innerHTML = `<span class="sb-ic">${icon(n ? n.ic : 'menu', 'sm')}</span><span class="sb-t"><small>${esc(n ? n.l : '')}</small><b>${esc(name || 'Sections')}</b></span><span class="sb-go">Sections ${icon('menu', 'sm')}</span>`;
  tb.after(b);
}
const isPhone = () => window.innerWidth <= 860;
ACT['nav.side'] = () => {
  if (isPhone()) { $('.app2')?.classList.toggle('side-open'); return; }
  SIDE.closed = !SIDE.closed; try { localStorage.setItem('triop.side', SIDE.closed ? '0' : '1'); } catch (e) { } $('.app2')?.classList.toggle('side-closed', SIDE.closed);
};
ACT['nav.side.open'] = () => { if (isPhone()) $('.app2')?.classList.add('side-open'); else if (SIDE.closed) ACT['nav.side'](); };
ACT['nav.side.close'] = () => $('.app2')?.classList.remove('side-open');
/* Choosing a section (or pressing Escape) closes the drawer on a phone. */
document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#side2 a')) $('.app2')?.classList.remove('side-open'); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('.app2')?.classList.remove('side-open'); });

/* ---------- the banner at the top of a module ---------- */
const HERO_KICKERS = { dashboard: 'Overview', inventory: 'Sales', crm: 'Sales', realtors: 'Sales', marketing: 'Sales', cx: 'Sales', finance: 'Money', accounting: 'Money', hr: 'People', performance: 'People', learning: 'People', work: 'Work', mail: 'Work', library: 'Work', workspace: 'Work', forms: 'Work', reports: 'Work', chat: 'Work', approvals: 'System', admin: 'System' };
const heroBanner = mod => (SESS.banners || {})[mod] || '';
function buildHero(mod) {
  const ph = document.querySelector('#main .pagehead'); if (!ph) return;
  let kick = ph.querySelector('.pgrp')?.textContent || '';
  let title = ph.querySelector('h1')?.innerHTML || '';
  /* A module's pages often share one heading (e.g. "Tri-Pay" on every section). The banner names the section being viewed, with the module as the small line above it. */
  const re = new RegExp('^#/' + mod + '/[^/?]+$'), nav = NAV.find(x => x.k === mod);
  const tabsEl = [...document.querySelectorAll('#main .tabs, #main .seg')].find(el => { const as = [...el.querySelectorAll('a')]; return as.length >= 2 && as.every(a => re.test(a.getAttribute('href') || '')); });
  const cur = tabsEl && tabsEl.querySelector('a.on');
  if (cur && ROUTE.parts.length <= 2) {
    const c = cur.cloneNode(true); c.querySelectorAll('.n, svg').forEach(x => x.remove()); const name = c.textContent.trim();
    const was = (ph.querySelector('h1')?.textContent || '').trim();
    if (mod === 'dashboard') { if (name) kick = name; }   /* the dashboard keeps its greeting (Good evening, Alex) as the title; the tab name goes above it */
    else if (name && name.toLowerCase() !== was.toLowerCase()) { title = esc(name); kick = [nav ? nav.l : '', cur.dataset.g || ''].filter(Boolean).join(' · ') || kick; }
  }
  const sub = ph.querySelector('.sub')?.innerHTML || '', acts = ph.querySelector('.acts');
  const deep = ROUTE.parts.length >= 3, pic = heroBanner(mod);
  const hero = document.createElement('section'); hero.className = 'hero' + (deep ? ' compact' : '') + (pic ? ' has-pic' : ''); hero.dataset.mod = mod;
  const canEdit = can('admin.config') && NAV.some(n => n.k === mod);
  hero.innerHTML = `<div class="hero-art" aria-hidden="true"></div>${pic ? `<img class="hero-img" data-auth-src="/files/${esc(pic)}/download" alt="">` : ''}<div class="hero-in"><div class="hero-txt">${kick ? `<span class="hero-kick">${esc(kick)}</span>` : ''}<h1>${title}</h1>${sub ? `<p class="hero-sub">${sub}</p>` : ''}</div><div class="hero-acts"></div></div>`
    + (canEdit ? `<button type="button" class="hero-edit" data-act="hero.pic" data-mod="${mod}" title="Change the picture on this banner" aria-label="Change banner picture">${icon('image', 'sm')}<span>Change picture</span></button>` : '');
  const box = hero.querySelector('.hero-acts'); if (acts) while (acts.firstChild) box.appendChild(acts.firstChild);
  if (!box.children.length) box.remove();
  ph.replaceWith(hero); if (typeof hydrateImgs === 'function') hydrateImgs(hero);
}
ACT['hero.pic'] = el => {
  const mod = el.dataset.mod, label = (NAV.find(n => n.k === mod) || {}).l || mod, has = !!heroBanner(mod);
  openModal({ title: 'Banner picture: ' + label, live: false, body: `<p class="small muted" style="margin-bottom:12px">This picture appears at the top of ${esc(label)} for everyone in the company. A wide picture works best (at least 1600 pixels across), PNG, JPG or WebP, up to 10 MB. Text on it is shown in white, so darker pictures read better.</p>`,
    foot: `<button class="btn" data-act="ov.close">Cancel</button>${has ? `<button class="btn" data-act="hero.reset" data-mod="${mod}">Use the standard picture</button>` : ''}<button class="btn primary" data-act="hero.upload" data-mod="${mod}">${icon('upload', 'sm')} Choose a picture</button>` });
};
ACT['hero.upload'] = async el => {
  const mod = el.dataset.mod; const f = await uploadPicked(await pickFile('image/png,image/jpeg,image/webp,image/gif')); if (!f) return;
  closeAllOverlays();
  apiAct(async () => { const r = await API.put('/ui/banners/' + mod, { file_ref: f.ref }); SESS.banners = r.banners; render(); }, { ok: 'Banner picture saved' });
};
ACT['hero.reset'] = el => { const mod = el.dataset.mod; closeAllOverlays(); apiAct(async () => { const r = await API.put('/ui/banners/' + mod, { file_ref: null }); SESS.banners = r.banners; render(); }, { ok: 'Standard picture restored' }); };

/* The filter row (status tabs) and the List / Kanban switcher are written as two rows; they belong on one, with the switcher at the right. */
function tidyBars() {
  document.querySelectorAll('#main .sg-bar').forEach(bar => {
    let vw = null, el = bar.nextElementSibling;   /* the switcher is in the next block, or first inside it; a one-line hint may sit between */
    for (let i = 0; i < 3 && el && !vw; i++, el = el.nextElementSibling) vw = el.classList.contains('vw') ? el : el.firstElementChild && el.firstElementChild.classList.contains('vw') ? el.firstElementChild : null;
    if (!vw) return;
    if (bar.querySelectorAll(':scope > .seg, :scope > [role="tablist"]').length >= 2) return;   /* already two switchers: a third would not fit on the row */
    const vb = [...vw.children].find(c => c.classList.contains('vw-bar')); if (!vb) return;
    while (vb.firstChild) { const c = vb.firstChild; if (c.classList && c.classList.contains('sp')) { c.remove(); continue; } bar.appendChild(c); }
    vb.remove(); bar.classList.add('wk-toolbar');
  });
}
/* The chart row is written next to the tabs; when the page has a row of figure tiles below them, the charts belong under that row. */
function placeInsights() {
  const ins = document.querySelector('#main .ins'); if (!ins) return;
  const t = [...document.querySelectorAll('#main .tile')].find(x => !x.closest('.ins') && !x.closest('.card')); if (!t) return;
  let g = t.parentElement; while (g && g.parentElement !== ins.parentElement) g = g.parentElement;
  if (g && g !== ins && (ins.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING)) g.after(ins);
}

/* Ctrl+K or ⌘K jumps to the search box. */
document.addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k') { const i = document.getElementById('gsearch'); if (i) { e.preventDefault(); i.focus(); i.select(); } } });
ACT['help'] = () => openModal({ title: 'Help', live: false, body: `<div class="stack" style="gap:10px"><p><b>Search.</b> Press ${/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘K' : 'Ctrl K'} to search clients, plots, staff, invoices and tickets.</p><p><b>Create.</b> The green Create button starts a lead, task, payment, leave request or other new record from anywhere.</p><p><b>Your menu.</b> Drag the icons on the left to put your modules in your own order. Anything you drag into More stays one click away.</p><p><b>Sections.</b> The dark panel lists the sections of the module you are in. Use the arrow at its top to hide it.</p><p class="small muted">Stuck? Ask your administrator, or message the Tri-OP team.</p></div>`, foot: '<button class="btn primary" data-act="ov.close">Close</button>' });

function navGroup(mod) { const i = NAV.findIndex(n => n.k === mod); for (let j = i; j >= 0; j--) if (NAV[j].g) return NAV[j].g; return mod === 'admin' ? 'Admin Console' : mod === 'dashboard' ? 'Overview' : ''; }
