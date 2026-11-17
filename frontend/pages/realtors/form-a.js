'use strict';
/* ----- Form links: Form A (realtor registration) and the forms built in the Form Builder for the TARP network ----- */
function rltFormALinks() {
  try { if (rltFormKey()) localStorage.setItem('triop.formkey', rltFormKey()); } catch (e) { }   // lets the sign-in page's Form A link work in this browser
  const links = [['General (Organic)', rltBase()]].concat(DB.q('campaigns').filter(c => c.active !== false).map(c => [c.name + (c.kind === 'consultant' ? ' · Consultant' : ' · Triconna brand'), rltLink('camp', c.code)])).concat(DB.q('realtors').filter(r => r.code).slice(0, 4).map(r => ['Referral · ' + r.name, rltLink('ref', r.code)]));
  return sgBanner('link', 'Online Form A replaces the Google Form. The link decides the source. Duplicates are matched by phone number.') + `<div class="grid g3 sg-estates">${links.map(([l, u]) => card(esc(l), `<div class="sg-qr">${qrSvg(u, 4)}</div><div class="sg-url" style="margin:12px 0">${esc(u)}</div><div class="row wrap"><a class="btn sm" href="${esc(u)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open form</a><button class="btn sm" data-act="copy" data-t="${esc(u)}">${icon('copy', 'sm')} Copy link</button></div>`, { ic: 'link' })).join('')}</div>`;
}

function rltFormA() { return rltFormALinks() + (perm('forms', 'view') ? '<h2 class="sg-h2" style="margin:28px 0 12px;font-size:20px;letter-spacing:-.02em">Custom Forms</h2>' + formsPanel('realtors') : ''); }
