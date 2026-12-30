'use strict';
/* ----- Workspace: the company's Zoho WorkDrive inside Tri-OP ----- */

const WS_STEPS = `<ol class="ws-steps small" style="margin:6px 0 0 18px;display:grid;gap:6px">
  <li>Open the <b>Zoho API Console</b> (<code>api-console.zoho.com</code>, or the same address ending in your data centre, for example <code>.eu</code>) and sign in with the Zoho account whose files Tri-OP should use.</li>
  <li>Choose <b>Add Client</b>, then <b>Self Client</b>, then <b>Create</b>. Open the <b>Client Secret</b> tab and copy the <b>Client ID</b> and <b>Client Secret</b>.</li>
  <li>Open the <b>Generate Code</b> tab. In <b>Scope</b> paste the line below, choose <b>10 minutes</b>, write any description, and click <b>Create</b>. Copy the code it shows.</li>
  <li>Paste the three values here and press <b>Connect</b> straight away. The code works once.</li></ol>`;

PAGES.workspace = (parts, q) => {
  const s = wsStatus();
  const head = pageHead({ title: 'Workspace', sub: s && s.connected ? `Zoho WorkDrive · ${esc(s.account_email || 'connected')}${s.team_name ? ' · ' + esc(s.team_name) : ''}` : 'Your Zoho WorkDrive files, inside Tri-OP',
    acts: s && s.connected ? `${wsCan('connect') ? `<button class="btn" data-act="ws.settings">${icon('settings', 'sm')} Connection</button>` : ''}<button class="btn" data-act="ws.refresh">${icon('refresh', 'sm')} Refresh</button>${WS.stack.length && wsCan('upload') ? `<button class="btn" data-act="ws.upload">${icon('upload', 'sm')} Upload</button>` : ''}${WS.stack.length && wsCan('upload') ? `<button class="btn" data-act="ws.new" data-k="writer">${icon('file', 'sm')} Document</button><button class="btn" data-act="ws.new" data-k="sheet">${icon('grid', 'sm')} Spreadsheet</button><button class="btn" data-act="ws.new" data-k="show">${icon('image', 'sm')} Presentation</button>` : ''}${WS.stack.length && wsCan('manage') ? `<button class="btn primary" data-act="ws.folder">${icon('plus', 'sm')} New folder</button>` : ''}` : '' });
  if (!s) return sgPage('ws', head + card('Workspace', '<p class="muted">Workspace is not available to your role.</p>', { ic: 'layers' }));
  if (!s.connected) return sgPage('ws', head + wsSetup(s));
  return sgPage('ws', head + wsBrowser());
};

function wsSetup(s) {
  if (!wsCan('connect')) return card('Zoho is not connected yet', '<p class="muted">An administrator needs to connect the company\'s Zoho account. Once that is done, the files appear here.</p>', { ic: 'link' });
  return card('Connect Zoho WorkDrive', `<p class="muted">Tri-OP uses one Zoho account for the company. Everyone with the Workspace permission works in that account\'s files from here, and Zoho\'s own links and permissions keep working.</p>${WS_STEPS}
    <div class="fld" style="margin-top:12px"><label>Scope to paste in Zoho</label><div class="sg-url small">${esc(s.scopes)}</div></div>
    <p style="margin-top:12px"><button class="btn primary" data-act="ws.connect">${icon('link', 'sm')} Enter the Zoho details</button></p>`, { ic: 'link' });
}

/* Where you are: Workspace / team folder / folder ... */
function wsCrumbs() {
  const parts = [`<a href="#/workspace" data-act="ws.go" data-i="-1">Workspace</a>`].concat(WS.stack.map((f, i) => i === WS.stack.length - 1 ? `<b>${esc(f.name)}</b>` : `<a href="#/workspace" data-act="ws.go" data-i="${i}">${esc(f.name)}</a>`));
  return `<div class="row wrap" style="gap:8px;margin-bottom:12px">${parts.join('<span class="muted">/</span>')}</div>`;
}
function wsBrowser() {
  const rows = DB.q('wsItems').map(r => ({ ...r, ts: r.modified ? Date.parse(r.modified) : 0, sz: r.size || 0 }));
  const note = WS.note ? sgBanner('warn', esc(WS.note)) : '';
  const folders = rows.filter(r => r.folder).length;
  const body = table({ id: 'wsitems', title: WS.stack.length ? WS.stack[WS.stack.length - 1].name : 'Team folders', rows: () => rows, ph: 'Search this folder', sort: WS.stack.length ? { k: 'name', dir: 1 } : undefined, empty: WS.note ? 'Nothing to show.' : WS.stack.length ? 'This folder is empty.' : 'No team folders were found for this Zoho account.',
    onRow: r => r.folder ? wsOpenFolder(r) : wsIsNative(r) ? wsEdit(r) : wsView(r.id),
    cols: [{ k: 'name', l: 'Name', r: r => `<div class="row" style="gap:10px;flex-wrap:nowrap"><span class="lead">${icon(r.folder ? 'layers' : 'file')}</span><div class="cellmain"><b>${esc(r.name)}</b><span>${r.root ? (r.kind === 'mine' ? 'Your own folders' : 'Team folder') : r.folder ? 'Folder' : wsIsNative(r) ? wsKindName(r) : esc((r.ext || (r.name.split('.').pop() || 'file')).toUpperCase())}</span></div></div>`, x: r => r.name, sv: r => (r.folder ? '0' : '1') + r.name.toLowerCase() },
      { k: 'sz', l: 'Size', r: r => r.folder ? '' : wsSize(r.size), sv: r => r.sz, cls: 'num' }, { k: 'ts', l: 'Changed', r: r => r.ts ? fmtDate(new Date(r.ts).toISOString().slice(0, 10)) : '', sv: r => r.ts },
      { k: 'a', l: '', r: r => r.root ? '' : `<span class="row" style="gap:6px;flex-wrap:nowrap;justify-content:flex-end">${r.folder || wsIsNative(r) ? '' : `${perm('library', 'upload') ? `<button class="btn sm" data-act="ws.keep" data-id="${esc(r.id)}" title="Keep a copy in Tri-OP Documents">${icon('inbox', 'sm')}</button>` : ''}<button class="btn sm" data-act="ws.dl" data-id="${esc(r.id)}" title="Download">${icon('download', 'sm')}</button>`}${wsCan('manage') ? `<button class="btn sm" data-act="ws.share" data-id="${esc(r.id)}" title="Get a share link">${icon('link', 'sm')}</button><button class="btn sm" data-act="ws.rename" data-id="${esc(r.id)}" data-name="${esc(r.name)}" title="Rename">${icon('edit', 'sm')}</button><button class="btn sm danger" data-act="ws.del" data-id="${esc(r.id)}" data-name="${esc(r.name)}" title="Move to Zoho's trash">${icon('trash', 'sm')}</button>` : ''}</span>`, x: () => '' }] });
  return wsCrumbs() + note + body;
}

async function wsReload() { DB.invalidate(['wsItems']); await refresh(); }
function wsOpenFolder(r) { WS.stack = WS.stack.concat([{ id: r.id, name: r.name }]); wsReload(); }
ACT['ws.go'] = el => { const i = +el.dataset.i; WS.stack = i < 0 ? [] : WS.stack.slice(0, i + 1); wsReload(); };
ACT['ws.refresh'] = () => wsReload();
function wsView(id) { const r = DB.q('wsItems').find(x => x.id === id); viewFile('/zoho/items/' + id + '/download', r ? r.name : 'file', r && r.content_type); }
ACT['ws.dl'] = async el => {
  try { const r = await apiRequest('GET', '/zoho/items/' + el.dataset.id + '/download', { raw: true }); const b = await r.blob(); const it = DB.q('wsItems').find(x => x.id === el.dataset.id); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = it ? it.name : 'file'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  catch (e) { toast(e.message || 'Could not download the file', 'bad'); }
};
ACT['ws.upload'] = async () => {
  const f = await pickFile(''); if (!f) return; if (f.size > 50 * 1024 * 1024) return toast('That file is larger than 50 MB. Upload it in Zoho instead.', 'bad');
  const form = new FormData(); form.append('folder_id', WS.stack[WS.stack.length - 1].id); form.append('file', f);
  toast('Uploading ' + f.name + '…');
  apiAct(() => apiRequest('POST', '/zoho/upload', { form }), { ok: 'Uploaded to Zoho', render: false }).then(r => { if (r) wsReload(); });
};
ACT['ws.folder'] = () => openForm({ title: 'New folder', fields: [{ n: 'name', l: 'Folder name', req: true }], submit: 'Create', onSubmit: v => apiAct(() => API.post('/zoho/folders', { parent_id: WS.stack[WS.stack.length - 1].id, name: v.name }), { ok: 'Folder created', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } return false; }) });
ACT['ws.rename'] = el => openForm({ title: 'Rename', fields: [{ n: 'name', l: 'New name', req: true }], vals: { name: el.dataset.name }, submit: 'Rename', onSubmit: v => apiAct(() => API.patch('/zoho/items/' + el.dataset.id, { name: v.name }), { ok: 'Renamed', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } return false; }) });
ACT['ws.del'] = el => confirmDlg(`Move <b>${esc(el.dataset.name)}</b> to Zoho's trash? It can be restored from Zoho.`, () => apiAct(() => API.del('/zoho/items/' + el.dataset.id), { ok: 'Moved to the trash', render: false }).then(r => { if (r) wsReload(); }), { title: 'Delete', yes: 'Move to trash', danger: true });
ACT['ws.share'] = async el => {
  try { const r = await API.post('/zoho/items/' + el.dataset.id + '/share', {}); openModal({ title: 'Share link', live: false, body: `<p class="muted">Anyone with this link can view the file in Zoho.</p><div class="sg-url small" style="word-break:break-all">${esc(r.url)}</div>`, foot: `<button class="btn" data-act="copy" data-t="${esc(r.url)}">${icon('copy', 'sm')} Copy link</button><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open in Zoho</a><button class="btn primary" data-act="ov.close">Close</button>` }); }
  catch (e) { toast(e.message || 'Could not make a link', 'bad'); }
};

/* ---- connecting (administrators) ---- */
function wsConnectForm(s) {
  openForm({ title: s && s.connected ? 'Zoho connection' : 'Connect Zoho WorkDrive', wide: true, submit: 'Connect', fields: [
    { t: 'html', n: 'h', html: `<div class="small muted" style="margin-bottom:8px">Scope to give the Self Client: <code>${esc(s ? s.scopes : '')}</code></div>` },
    { n: 'dc', l: 'Zoho data centre', t: 'select', o: (s ? s.dcs : ['com']).map(d => [d, 'zoho.' + d]), hint: 'The ending of the address you sign in to Zoho at.', half: true }, { n: 'client_id', l: 'Client ID', req: true, half: true },
    { n: 'client_secret', l: 'Client secret', t: 'password', req: !(s && s.has_secret), hint: s && s.has_secret ? 'Leave blank to keep the saved one.' : '' }, { n: 'code', l: 'Grant code (from Generate Code)', req: true, hint: 'It works once and expires after ten minutes.' }],
  vals: { dc: s ? s.dc : 'com', client_id: s && s.client_id || '' },
  onSubmit: v => apiAct(() => API.post('/zoho/connect', { dc: v.dc, client_id: v.client_id, client_secret: v.client_secret || undefined, code: v.code }), { ok: 'Zoho is connected', render: false }).then(r => { if (r) { closeAllOverlays(); WS.stack = []; DB.invalidate(['wsStatus', 'wsItems']); refresh(); } return false; }) });
}
ACT['ws.connect'] = () => wsConnectForm(wsStatus());
ACT['ws.settings'] = () => { const s = wsStatus(); openModal({ title: 'Zoho connection', live: false, body: `${kv([['Account', esc(s.account_email || '—')], ['Name', esc(s.account_name || '—')], ['Team', esc(s.team_name || '—')], ['Data centre', 'zoho.' + esc(s.dc)], ['Connected', s.connected_at ? fmtDT(Date.parse(s.connected_at)) : '—']])}`,
  foot: `<button class="btn danger" data-act="ws.disconnect">Disconnect</button><button class="btn" data-act="ws.reconnect">Connect again</button><button class="btn primary" data-act="ov.close">Close</button>` }); };
ACT['ws.reconnect'] = () => { closeAllOverlays(); wsConnectForm(wsStatus()); };
ACT['ws.disconnect'] = () => confirmDlg('Disconnect Zoho? Nobody can open the files from Tri-OP until it is connected again. Nothing in Zoho is deleted.', () => apiAct(() => API.post('/zoho/disconnect', {}), { ok: 'Zoho disconnected', render: false }).then(r => { if (r) { closeAllOverlays(); WS.stack = []; DB.invalidate(['wsStatus', 'wsItems']); refresh(); } }), { title: 'Disconnect Zoho', yes: 'Disconnect', danger: true });

/* ---- Zoho's own documents (Writer, Sheet, Show): made here, edited in Zoho's editor ---- */
const wsIsNative = r => !r.folder && !!r.type && !['file', 'folder'].includes(String(r.type).toLowerCase()) || ['zdoc', 'zsheet', 'zshow'].includes(String(r.ext || '').toLowerCase());
const wsKindName = r => { const t = String(r.type || r.ext || '').toLowerCase(); return /sheet/.test(t) ? 'Zoho Sheet' : /show/.test(t) ? 'Zoho Show' : 'Zoho Writer'; };
const WS_KINDS = { writer: ['Document', 'Zoho Writer'], sheet: ['Spreadsheet', 'Zoho Sheet'], show: ['Presentation', 'Zoho Show'] };
ACT['ws.new'] = el => { const k = el.dataset.k; const [label, app] = WS_KINDS[k];
  openForm({ title: 'New ' + label.toLowerCase(), fields: [{ n: 'name', l: 'Name', req: true, ph: label === 'Document' ? 'e.g. Board minutes' : label === 'Spreadsheet' ? 'e.g. Marketing budget' : 'e.g. Estate launch deck' }, { t: 'html', n: 'h', html: `<div class="small muted">It is made in ${app} inside this folder in Zoho, and opens in Zoho's editor.</div>` }], submit: 'Create',
    onSubmit: v => apiAct(() => API.post('/zoho/documents', { parent_id: WS.stack[WS.stack.length - 1].id, name: v.name, kind: k }), { render: false }).then(r => { if (!r) return false; closeAllOverlays(); wsReload(); if (r.url) wsEditor(r.url, r.name); else toast(label + ' created in Zoho. Refresh to see it.'); return false; }) }); };
function wsEdit(r) { if (r.permalink) return wsEditor(r.permalink, r.name); API.get('/zoho/items/' + r.id).then(i => i.permalink ? wsEditor(i.permalink, i.name) : toast('Zoho has no link for this document. Open it in Zoho.', 'warn')).catch(e => toast(e.message, 'bad')); }
/* Opens Zoho's editor. Zoho decides whether its editor may appear inside another site, so the new tab is always offered. */
function wsEditor(url, name) {
  openModal({ title: esc(name || 'Document'), xl: true, live: false, body: `<p class="small muted" style="margin-bottom:8px">Edited in Zoho and saved there. If the editor stays blank below, Zoho is not allowing it inside Tri-OP: use <b>Open in Zoho</b>.</p><iframe class="vwr-frame" title="${esc(name || 'Editor')}" src="${esc(url)}" allow="clipboard-read; clipboard-write" sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"></iframe>`,
    foot: `<a class="btn primary" href="${esc(url)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open in Zoho</a><button class="btn" data-act="ov.close">Close</button>` });
}
ACT['ws.keep'] = el => confirmDlg('Keep a copy of this file in Tri-OP Documents? Only you can see it until you share it.', () => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/save-to-documents', {}), { reload: ['library'], ok: 'Saved in Documents', render: false }).then(), { title: 'Keep in Documents', yes: 'Keep a copy' });

/* From Documents: a copy of a file goes into Zoho. */
ACT['ws.send'] = async el => {
  let st; try { st = await API.get('/zoho/status'); } catch (e) { return toast('Workspace is not available to your role.', 'warn'); }
  if (!st.connected) return toast('Zoho is not connected yet. An administrator connects it in Workspace.', 'warn');
  let roots; try { roots = (await API.get('/zoho/roots')).roots; } catch (e) { return toast(e.message || 'Could not read Zoho', 'bad'); }
  if (!roots.length) return toast('No Zoho folders were found to send it to.', 'warn');
  const here = WS.stack.length ? WS.stack[WS.stack.length - 1].id : '';
  openForm({ title: 'Send to Zoho', fields: [{ n: 'folder', l: 'Folder', t: 'select', req: true, o: (here ? [[here, 'The folder open in Workspace: ' + WS.stack[WS.stack.length - 1].name]] : []).concat(roots.map(r => [r.id, r.name])) }], submit: 'Send',
    onSubmit: v => apiAct(() => API.post('/zoho/send', { file_id: el.dataset.file, folder_id: v.folder }), { ok: 'Sent to Zoho', render: false }).then(() => closeAllOverlays()) });
};
