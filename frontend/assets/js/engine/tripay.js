'use strict';
/* ---------- Tri-Pay integration (sandbox) ---------- */
function tripaySend(event, payload, dir = 'out') {
  const key = event + ':' + rid(); const sig = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return DB.add('webhooks', { event, dir, key, sig, payload, status: 'delivered', attempts: 1, ts: Date.now() }, { quiet: true });
}
