// Tri-OP client for Node.js 18 or newer (no libraries needed).
import { randomUUID } from 'node:crypto';
const BASE_URL = process.env.TRIOP_BASE_URL || 'https://ops.triconna.com';
const API_KEY  = process.env.TRIOP_API_KEY;            // the key Triconna gave you. Keep it on your server.

export async function triop(method, path, { query, body, idempotencyKey, file, fileName } = {}) {
  const url = new URL(BASE_URL + '/api/v1' + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  const headers = { Authorization: `Bearer ${API_KEY}` };
  let payload;
  if (file) { payload = new FormData(); payload.append('file', new Blob([file]), fileName || 'file'); }
  else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (method === 'POST' && !file) headers['Idempotency-Key'] = idempotencyKey || randomUUID();   // a retry with the same key never creates a second record
  const res = await fetch(url, { method, headers, body: payload });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.message || res.statusText), { status: res.status, body: data });
  return data;
}

// ---- examples: remove the comment marks to try them ----
// const available = await triop('GET', '/plots', { query: { status: 'available', page_size: 5 } });
// console.log('plots:', available.data.map(p => `${p.estate_code} ${p.plot_number} ${p.status}`).join(', '));

// const booking = await triop('POST', '/inspections', { idempotencyKey: 'website-form-1001', body: {
//   name: 'Ada Obi', phone: '08035550101', email: 'ada@example.com', estate_code: available.data[0].estate_code,
//   preferred_date: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), preferred_time: '10:00', mode: 'physical' } });
// console.log('inspection code:', booking.data.inspection_code);

// const look = await triop('GET', '/inspection-codes/' + booking.data.inspection_code);
// console.log('can pay yet?', look.data.can_proceed_to_payment);
