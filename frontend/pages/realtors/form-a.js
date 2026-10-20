'use strict';
/* ----- Form A links ----- */
function rltFormA() {
  try { if (rltFormKey()) localStorage.setItem('triop.formkey', rltFormKey()); } catch (e) { }   // lets the sign-in page's Form A link work in this browser
  const links = [['General (Organic)', rltBase()]].concat(DB.q('campaigns').filter(c => c.active !== false).map(c => [c.name + (c.kind === 'consultant' ? ' · Consultant' : ' · Triconna brand'), rltLink('camp', c.code)])).concat(DB.q('realtors').filter(r => r.code).slice(0, 4).map(r => ['Referral · ' + r.name, rltLink('ref', r.code)]));
  return `<div class="alert info" style="margin-bottom:14px">${icon('link', 'sm')}<span>Online Form A replaces the Google Form. The link decides the source. Duplicates are matched by phone number.</span></div><div class="grid g3">${links.map(([l, u]) => `<div class="card"><b style="font-weight:500">${esc(l)}</b><div style="width:110px;margin:10px 0">${qrSvg(u, 4)}</div><div class="small muted" style="word-break:break-all;margin-bottom:10px">${esc(u)}</div><div class="row"><a class="btn sm" href="${esc(u)}" target="_blank" rel="noopener">Open form</a><button class="btn sm" data-act="copy" data-t="${esc(u)}">Copy</button></div></div>`).join('')}</div>`;
}
