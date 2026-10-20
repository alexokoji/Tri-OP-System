'use strict';
/* ---------- public pages ---------- */
function publicShell(inner) { return `<div class="publicpage"><div class="row" style="gap:12px;margin-bottom:20px"><span style="width:44px;display:block">${logoSvg('#008C38').replace(/stroke="#001F10"/, 'stroke="#FCFFFC"')}</span><div><b style="font-size:18px">Triconna Real Estate</b><div class="muted small">TARP realtor network</div></div></div>${inner}</div>`; }
function publicFormA() {
  const q = ROUTE.q; const camp = DB.d.campaigns.find(c => c.code === q.camp); const refc = (q.ref || '').toUpperCase();
  const ups = DB.d.realtors.find(r => r.code && r.code === refc);
  const src = ups ? 'Referral' : camp ? (camp.kind === 'consultant' ? 'Ads: Consultant campaign' : 'Ads: Triconna brand') : 'Organic';
  const srcNote = ups ? 'Referred by ' + ups.name : camp ? 'Campaign: ' + camp.name : 'General registration link';
  const fields = [{ n: 'name', l: 'Full name', req: true }, { n: 'phone', l: 'Phone number', t: 'tel', req: true, hint: 'We use your phone number to avoid duplicate registrations.' }, { n: 'email', l: 'Email', t: 'email', req: true }, { n: 'address', l: 'Home address' }, { n: 'refcode', l: 'Referral code (if you have one)', v: refc }, { n: 'heard', l: 'How did you hear about us?', t: 'select', o: ['Instagram', 'Facebook', 'Radio', 'Billboard', 'Friend or colleague', 'Walk-in', 'Search or website', 'Other'], hint: 'For marketing reports only. It does not change your source.' }, { n: 'agree', l: 'I agree that Triconna may process my details under the Nigeria Data Protection Act 2023.', t: 'check', req: true }];
  return publicShell(`<div class="card white"><h2 style="font-size:24px;letter-spacing:-.02em;margin-bottom:6px">Join the TARP realtor network</h2><p class="muted" style="margin-bottom:16px">Form A: register your interest. Our Realtors Development team will guide you through onboarding.</p><div class="alert ok" style="margin-bottom:16px">${icon('check', 'sm')}<span>Source recorded from this link: <b>${esc(src)}</b>. ${esc(srcNote)}</span></div><form id="forma" novalidate>${formHtml(fields, { refcode: refc }, 'fa')}</form><p style="margin-top:16px"><button class="btn primary" data-act="forma.submit" data-src="${esc(src)}" data-camp="${esc(camp?.id || '')}">Register</button></p></div>`);
}
ACT['forma.submit'] = el => {
  const form = $('#forma'); const fields = [{ n: 'name', l: 'Full name', req: true }, { n: 'phone', l: 'Phone number', req: true }, { n: 'email', l: 'Email', req: true }, { n: 'address', l: 'Address' }, { n: 'refcode', l: 'Referral code' }, { n: 'heard', l: 'Heard' }, { n: 'agree', l: 'Consent', t: 'check', req: true }];
  const v = readForm(form, fields); if (!v) return; if (!v.agree) { toast('Please accept the data consent.', 'warn'); return; }
  const coId = DB.d.companies[0].id; const co0 = CO; CO = coId;
  const dup = DB.q('realtors').find(r => phoneNorm(r.phone) === phoneNorm(v.phone));
  if (dup) { CO = co0; $('#app').innerHTML = publicShell(card('Already registered', `<p>This phone number is already registered with the TARP network, so no new entry was created. Our team will contact you.</p>`)); return; }
  const refc = (v.refcode || '').trim().toUpperCase(); const up = refc && DB.q('realtors').find(r => r.code === refc);
  let source = el.dataset.src, ref = el.dataset.camp; if (up) { source = 'Referral'; ref = up.id; }
  const r = DB.add('realtors', { name: v.name, phone: v.phone, email: v.email, address: v.address, stage: 'Entry registered', source, sourceRef: ref, heard: v.heard, batch: '', created: Date.now(), lastActivity: Date.now(), checklist: Object.fromEntries(['formB', 'physical', 'cbt', 'tour', 'formC', 'docs'].map(k => [k, { done: false }])), level: '', code: '', upline: up ? up.id : '', formA: true, locked: true }, { quiet: true });
  audit('form-a', 'realtors', r.id, 'Online Form A · source ' + source);
  const head = deptHead('Realtors Development'); notify(head, 'New Form A sign-up: ' + v.name, 'Source: ' + source, '#/realtors/pipeline');
  CO = co0; $('#app').innerHTML = publicShell(card('Thank you', `<p style="font-size:16px;margin-bottom:8px">Your registration has been received, <b>${esc(v.name)}</b>.</p><p class="muted">We will contact you on ${esc(v.phone)} with your onboarding schedule.</p>`));
};
function publicVerify(code) {
  const d = DB.d.docsLog.find(x => x.code === code);
  return publicShell(d ? `<div class="card white"><div class="alert ok" style="margin-bottom:14px">${icon('check', 'sm')}<span><b>Valid document.</b> This was issued by Triconna Real Estate.</span></div>${kv([['Document', esc(d.title)], ['Reference', esc(d.code)], ['Issued', fmtDT(d.ts)], ['Client', esc(d.client || '—')], ['Sale', esc(d.saleNo || '—')]])}</div>` : `<div class="card white"><div class="alert bad">${icon('warn', 'sm')}<span><b>We could not verify this code.</b> Check the code on the document, or contact Triconna.</span></div></div>`);
}
