'use strict';
/* ---------- boot ---------- */
function boot() {
  DB.init(); if (typeof applyRoleOverrides === 'function') applyRoleOverrides(); loadSession(); if (SESS.uid && !me()) { SESS.uid = null; }
  Jobs.run(); setInterval(() => { if (!OV.stack.length && !(document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) Jobs.run(); }, 60000);
  render();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { });
}
