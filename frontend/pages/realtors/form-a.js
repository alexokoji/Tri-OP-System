'use strict';
/* ----- Form links: Form A (realtor registration) and the forms built in the Form Builder for the TARP network ----- */
/* Every link that registers a realtor, as one searchable list: the general form, each campaign, and one for EVERY inducted realtor, made from their referral code as soon as the code exists. */
function rltFormLinkRows() {
  const rows = [{ id: 'general', name: 'General (Organic)', type: 'General', code: '', url: rltBase(), sub: 'Anyone, no referrer' }];
  DB.q('campaigns').filter(c => c.active !== false).forEach(c => rows.push({ id: 'camp-' + c.id, name: c.name, type: c.kind === 'consultant' ? 'Consultant campaign' : 'Triconna brand campaign', code: c.code, url: rltLink('camp', c.code), sub: c.kind === 'consultant' ? 'Consultant' : 'Triconna brand' }));
  DB.q('realtors').filter(r => r.code && r.stage !== 'Exited').forEach(r => rows.push({ id: 'rlt-' + r.id, rid: r.id, name: r.name, type: 'Realtor referral', code: r.code, url: rltLink('ref', r.code), sub: (r.level || 'Realtor') + (r.stage === 'Inactive' ? ' · inactive' : '') }));
  return rows;
}
/* A QR code at a fixed size on a white tile, so it shows (and scans) wherever it is placed: in a table row or in a window. */
function rltQr(url, px) { return `<div style="background:#fff;border-radius:${Math.round(px / 10)}px;padding:${Math.round(px / 12)}px;width:${px}px;height:${px}px;box-sizing:content-box;flex:none">${qrSvg(url, 4).replace('<svg ', '<svg style="display:block;width:100%;height:100%" ')}</div>`; }
function rltFormALinks() {
  try { if (rltFormKey()) localStorage.setItem('triop.formkey', rltFormKey()); } catch (e) { }   // lets the sign-in page's Form A link work in this browser
  const rows = rltFormLinkRows(); const nr = rows.filter(r => r.type === 'Realtor referral').length;
  return sgBanner('link', 'Online Form A replaces the Google Form. The link decides the source, and duplicates are matched by phone number. Every inducted realtor gets their own link with their referral code the moment they are inducted: anyone who fills it in is that realtor\'s referral.')
    + `<p class="small muted" style="margin:4px 0 12px">${nr} inducted realtor${nr === 1 ? '' : 's'} ${nr === 1 ? 'has' : 'have'} their own link, plus the general form and ${rows.length - nr - 1} campaign link${rows.length - nr - 1 === 1 ? '' : 's'}.</p>`
    + table({ id: 'formlinks', title: 'Form links', rows: () => rltFormLinkRows(), ph: 'Search by name or referral code', sort: { k: 'type', dir: 1 }, empty: 'No links yet.',
      filters: [{ k: 'type', l: 'For', o: ['General', 'Realtor referral', 'Consultant campaign', 'Triconna brand campaign'], get: r => r.type }],
      onRow: r => ACT['fl.qr']({ dataset: { id: r.id } }),
      cols: [{ k: 'name', l: 'Link for', r: r => `<div class="row" style="gap:10px;flex-wrap:nowrap">${avatar(r.name, 'sm')}<div class="cellmain"><b>${esc(r.name)}</b><span>${esc(r.sub)}</span></div></div>`, x: r => r.name + ' ' + r.code },
        { k: 'qr', l: 'QR code', r: r => `<button type="button" data-act="fl.qr" data-id="${esc(r.id)}" title="Show it larger" style="background:none;border:0;padding:0;cursor:pointer">${rltQr(r.url, 64)}</button>`, x: () => '' },
        { k: 'type', l: 'Type', r: r => spill(r.type, r.type === 'Realtor referral' ? 'ok' : 'mute') },
        { k: 'code', l: 'Referral code', r: r => r.code ? `<code>${esc(r.code)}</code>` : '<span class="muted">—</span>' },
        { k: 'url', l: 'Link', r: r => `<span class="small" style="display:block;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.url)}">${esc(r.url)}</span>`, x: r => r.url },
        { k: 'a', l: '', r: r => `<span class="row" style="gap:6px;flex-wrap:nowrap;justify-content:flex-end"><button class="btn sm" data-act="fl.qr" data-id="${esc(r.id)}" title="Show the QR code">QR</button><button class="btn sm" data-act="copy" data-t="${esc(r.url)}" title="Copy the link">${icon('copy', 'sm')}</button><a class="btn sm" href="${esc(r.url)}" target="_blank" rel="noopener" title="Open the form">${icon('arrowur', 'sm')}</a></span>`, x: () => '' }] });
}
ACT['fl.qr'] = el => { const r = rltFormLinkRows().find(x => x.id === el.dataset.id); if (!r) return;
  openModal({ title: esc(r.name), live: false, body: `<div class="stack" style="align-items:center;gap:14px">${rltQr(r.url, 240)}${r.code ? `<div>Referral code <code>${esc(r.code)}</code></div>` : ''}<div class="sg-url small" style="word-break:break-all;text-align:center">${esc(r.url)}</div><p class="small muted" style="text-align:center">${r.type === 'Realtor referral' ? 'Anyone who fills this form is recorded as ' + esc(r.name) + '\'s referral.' : 'The link decides where the registration is counted from.'}</p></div>`,
    foot: `<button class="btn" data-act="copy" data-t="${esc(r.url)}">${icon('copy', 'sm')} Copy link</button><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open form</a><button class="btn primary" data-act="ov.close">Close</button>` }); };

function rltFormA() { return rltFormALinks() + (perm('forms', 'view') ? '<h2 class="sg-h2" style="margin:28px 0 12px;font-size:20px;letter-spacing:-.02em">Custom Forms</h2>' + formsPanel('realtors') : ''); }
