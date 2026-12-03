// Tri-Pay: send a signed event to Tri-OP (Node.js 18 or newer).
import { createHmac, randomUUID } from 'node:crypto';
const TRIOP = process.env.TRIOP_BASE_URL || 'https://ops.triconna.com';
const SECRET = process.env.TRIPAY_WEBHOOK_SECRET;       // the shared secret Triconna gave you

export async function sendEvent(type, data, eventId = randomUUID()) {
  const body = JSON.stringify({ event_id: eventId, type, company_code: 'TRC', data });   // sign exactly these bytes
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
  const res = await fetch(TRIOP + '/integrations/tripay/webhooks', {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'x-tripay-timestamp': ts, 'x-tripay-signature': signature },
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Tri-OP answered ${res.status}: ${answer.message}`);   // not 2xx: send it again later with the same eventId
  return answer;                                         // { status: 'processed' | 'duplicate', type }
}

// ---- example (remove the comment marks to try it): the price list of an estate ----
// const first = await sendEvent('estate.prices.synced', { estate_ref: 'TP-EST-ACH', prices: [{ size_sqm: 450, price_kobo: 405000000 }, { size_sqm: 500, price_kobo: 450000000 }] }, 'price-sync-1');
// console.log(first);
// console.log(await sendEvent('estate.prices.synced', { estate_ref: 'TP-EST-ACH', prices: [{ size_sqm: 450, price_kobo: 405000000 }] }, 'price-sync-1'));   // same event id: answered as a duplicate
