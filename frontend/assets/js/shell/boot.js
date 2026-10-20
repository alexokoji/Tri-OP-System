'use strict';
/* ---------- boot ---------- */
async function boot() {
  try { await startSession(); } catch (e) { console.error(e); toast('Could not reach the Tri-OP server. Check your connection and try again.', 'bad'); }
  render();
  setInterval(() => refreshCounters(), 60000);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { });
}
