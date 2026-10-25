'use strict';
/* ---------- toasts & overlays ---------- */
function toast(msg, t = '') { const el = document.createElement('div'); el.className = 'toast ' + t; el.textContent = msg; $('#toasts').appendChild(el); setTimeout(() => el.remove(), t === 'bad' ? 5200 : 3200); }
const OV = { stack: [] };
function openOverlay({ kind, title, body, foot = '', wide, xl, live, fn, onClose, noscrim }) {
  const id = rid(); const root = document.createElement('div'); root.className = 'scrim fresh ' + (kind === 'drawer' ? 'dr' : ''); setTimeout(() => root.classList.remove('fresh'), 500); root.dataset.ov = id;
  const entry = { id, kind, root, fn, live: live ?? (kind === 'drawer'), onClose, wide, xl };
  OV.stack.push(entry); $('#overlay').appendChild(root); paintOverlay(entry, { title, body, foot }); document.body.style.overflow = 'hidden';
  root.addEventListener('mousedown', e => { if (e.target === root && !noscrim) closeOverlay(id); });
  setTimeout(() => { const f = root.querySelector('[autofocus],input:not([type=hidden]):not([readonly]),select,textarea'); if (f && kind !== 'drawer') f.focus(); }, 30);
  return id;
}
function paintOverlay(e, c) {
  const cls = e.kind === 'drawer' ? 'drawer' + (e.wide ? ' wide' : '') : 'modal' + (e.wide ? ' wide' : '') + (e.xl ? ' xl' : '');
  const keepScroll = e.root.querySelector('.mb')?.scrollTop || 0;
  e.root.innerHTML = `<div class="${cls}" role="dialog" aria-modal="true" aria-label="${esc(c.title)}"><div class="mh"><h2>${c.title}</h2><button class="iconbtn" data-act="ov.close" aria-label="Close">${icon('x')}</button></div><div class="mb">${c.body}</div>${c.foot ? `<div class="mf">${c.foot}</div>` : ''}</div>`;
  const mb = e.root.querySelector('.mb'); if (mb) mb.scrollTop = keepScroll;
}
function openModal(o) { return openOverlay({ kind: 'modal', ...o }); }
function openDrawer(fn, o = {}) { const c = fn(); return openOverlay({ kind: 'drawer', fn, ...c, ...o }); }
function closeOverlay(id) {
  const i = id ? OV.stack.findIndex(e => e.id === id) : OV.stack.length - 1; if (i < 0) return;
  const [e] = OV.stack.splice(i, 1); e.root.remove(); if (e.onClose) e.onClose(); if (!OV.stack.length) document.body.style.overflow = '';
}
function closeAllOverlays() { while (OV.stack.length) closeOverlay(); }
function refreshOverlays() { OV.stack.forEach(e => { if (e.live && e.fn) { const c = e.fn(); if (!c) { closeOverlay(e.id); return; } paintOverlay(e, c); } }); }
function confirmDlg(msg, onYes, { title = 'Please confirm', yes = 'Confirm', danger = false } = {}) {
  const id = openModal({ title, body: `<p>${msg}</p>`, foot: `<button class="btn" data-act="ov.close">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cf-${'y'}" data-act="ov.yes">${esc(yes)}</button>` });
  OV.stack.find(e => e.id === id).yes = onYes;
}
ACT['ov.close'] = () => closeOverlay();
ACT['ov.yes'] = () => { const e = OV.stack[OV.stack.length - 1]; const f = e.yes; closeOverlay(); f && f(); };
