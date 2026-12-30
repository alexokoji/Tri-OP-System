'use strict';
/* ---------- public pages ---------- */
function publicShell(inner, sub = 'TARP realtor network') { return `<div class="publicpage"><div class="row" style="gap:12px;margin-bottom:20px"><span style="width:44px;display:block">${logoSvg('#008C38').replace(/stroke="#001F10"/, 'stroke="#FCFFFC"')}</span><div><b style="font-size:18px">Triconna Real Estate</b><div class="muted small">${esc(sub)}</div></div></div>${inner}</div>`; }
/* Form A: the link carries the company form key (k) and decides the source (campaign link or referral code); the server records it. */
const FORMA = { ck: null, info: null };
function publicFormA() {
  const q = ROUTE.q; let key = q.k || ''; if (!key) { try { key = localStorage.getItem('triop.formkey') || ''; } catch (e) { } }
  const refc = (q.ref || '').toUpperCase(); const ck = key + '|' + (q.camp || '') + '|' + refc;
  if (key && FORMA.ck !== ck) { FORMA.ck = ck; FORMA.info = null; fetch(API_BASE + '/public/realtor-form-info' + qs({ c: q.camp, ref: refc, full: 1 }), { headers: { 'x-form-key': key } }).then(r => r.ok ? r.json() : { invalid: true }).catch(() => ({ invalid: true })).then(i => { if (FORMA.ck === ck) { FORMA.info = i; render(); } }); }
  if (key && !FORMA.info) return publicShell('<p class="muted">Loading…</p>');
  const info = key ? FORMA.info : { invalid: true };
  const src = info.valid_referral ? 'Referral' : info.valid_campaign ? (info.campaign_kind === 'consultant' ? 'Ads: Consultant campaign' : 'Ads: Triconna brand') : 'Organic';
  const srcNote = info.valid_referral ? 'Referred by ' + info.referrer_name : info.valid_campaign ? 'Campaign: ' + info.campaign_name : 'General registration link';
  const fields = [{ n: 'name', l: 'Full name', req: true }, { n: 'phone', l: 'Phone number', t: 'tel', req: true, hint: 'We use your phone number to avoid duplicate registrations.' }, { n: 'email', l: 'Email', t: 'email', req: true }, { n: 'address', l: 'Home address' }, { n: 'refcode', l: 'Referral code (if you have one)', v: refc }, { n: 'heard', l: 'How did you hear about us?', t: 'select', o: ['Instagram', 'Facebook', 'Radio', 'Billboard', 'Friend or colleague', 'Walk-in', 'Search or website', 'Other'], hint: 'For marketing reports only. It does not change your source.' }, { n: 'agree', l: 'I agree that Triconna may process my details under the Nigeria Data Protection Act 2023.', t: 'check', req: true }];
  const alert = info.invalid ? `<div class="alert bad" style="margin-bottom:16px">${icon('warn', 'sm')}<span>This registration link is incomplete or no longer valid. Use the Form A link the Triconna team shared with you.</span></div>` : `<div class="alert ok" style="margin-bottom:16px">${icon('check', 'sm')}<span>Source recorded from this link: <b>${esc(src)}</b>. ${esc(srcNote)}</span></div>`;
  return publicShell(`<div class="card white"><h2 style="font-size:24px;letter-spacing:-.02em;margin-bottom:6px">Join the TARP realtor network</h2><p class="muted" style="margin-bottom:16px">Form A: register your interest. Our Realtors Development team will guide you through onboarding.</p>${alert}<form id="forma" novalidate>${formHtml(fields, { refcode: refc }, 'fa')}</form><p style="margin-top:16px"><button class="btn primary" data-act="forma.submit" data-k="${esc(key)}" data-camp="${esc(info.valid_campaign ? q.camp : '')}" data-ml="${esc(q.ml || '')}">Register</button></p></div>`);
}
ACT['forma.submit'] = el => {
  const form = $('#forma'); const fields = [{ n: 'name', l: 'Full name', req: true }, { n: 'phone', l: 'Phone number', req: true }, { n: 'email', l: 'Email', req: true }, { n: 'address', l: 'Address' }, { n: 'refcode', l: 'Referral code' }, { n: 'heard', l: 'Heard' }, { n: 'agree', l: 'Consent', t: 'check', req: true }];
  const v = readForm(form, fields); if (!v) return; if (!v.agree) { toast('Please accept the data consent.', 'warn'); return; }
  const body = { name: v.name, phone: v.phone, email: v.email || undefined, how_heard: v.heard || undefined, ref: (v.refcode || '').trim().toUpperCase() || undefined, c: el.dataset.camp || undefined, ml: el.dataset.ml || undefined };
  el.disabled = true;
  fetch(API_BASE + '/public/realtor-signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-form-key': el.dataset.k }, body: JSON.stringify(body) })
    .then(async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new ApiError(r.status, d); return d; })
    .then(d => { $('#app').innerHTML = publicShell(d.already_registered ? card('Already registered', `<p>This phone number is already registered with the TARP network, so no new entry was created. Our team will contact you.</p>`) : card('Thank you', `<p style="font-size:16px;margin-bottom:8px">Your registration has been received, <b>${esc(v.name)}</b>.</p><p class="muted">We will contact you on ${esc(v.phone)} with your onboarding schedule. Reference ${esc(d.reference)}.</p>`)); })
    .catch(e => { el.disabled = false; toast(e.message, 'bad'); });
};
const VERIFY = { code: null, res: null };
function publicVerify(code) {
  code = String(code || '').trim();
  if (VERIFY.code !== code) {
    VERIFY.code = code; VERIFY.res = null;
    if (code) fetch(API_BASE + '/public/documents/' + encodeURIComponent(code)).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) })).catch(() => ({ status: 0, body: {} })).then(x => { if (VERIFY.code === code) { VERIFY.res = x; render(); } });
  }
  if (!code) return publicShell(card('Check a document', '<p>Open the link or scan the QR code printed on the document.</p>'));
  if (!VERIFY.res) return publicShell('<p class="muted">Checking…</p>');
  const { status, body: b } = VERIFY.res;
  if (status === 200 && b.valid) return publicShell(`<div class="card white"><div class="alert ok" style="margin-bottom:14px">${icon('check', 'sm')}<span><b>This document is genuine.</b> It was issued by ${esc(b.company)}.</span></div>${kv([['Document', esc(b.title)], ['Issued to', esc(b.holder || '—')], ['Issued on', fmtDate(b.issued_on)], ['Register number', esc(b.reference_no || '—')], ['Verification code', `<code>${esc(b.code)}</code>`]])}<p class="small muted" style="margin-top:12px">For your safety this page shows only these details. If something on your copy of the document looks different, contact Triconna Real Estate.</p></div>`);
  if (status === 200) return publicShell(`<div class="card white"><div class="alert bad" style="margin-bottom:14px">${icon('warn', 'sm')}<span><b>This document is no longer valid.</b> ${esc(b.note || 'It has been withdrawn.')}</span></div>${kv([['Document', esc(b.title)], ['Issued on', fmtDate(b.issued_on)], ['Verification code', `<code>${esc(b.code)}</code>`]])}<p class="small muted" style="margin-top:12px">Contact Triconna Real Estate if you have questions.</p></div>`);
  return publicShell(`<div class="card white"><div class="alert bad">${icon('warn', 'sm')}<span><b>We could not confirm this document.</b> ${status === 404 ? 'No document with the code ' + esc(code) + ' was issued by Triconna. Check the code, and take care with the document you were given.' : status === 0 ? 'The check could not be made. Try again in a moment.' : esc(b.message || 'The check failed.')}</span></div></div>`);
}
