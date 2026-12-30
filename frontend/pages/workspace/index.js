'use strict';
/* ----- Workspace: the company's Zoho WorkDrive inside Tri-OP ----- */

const WS_STEPS = `<ol class="ws-steps small" style="margin:6px 0 0 18px;display:grid;gap:6px">
  <li>Open the <b>Zoho API Console</b> (<code>api-console.zoho.com</code>, or the same address ending in your data centre, for example <code>.eu</code>) and sign in with the Zoho account whose files Tri-OP should use.</li>
  <li>Choose <b>Add Client</b>, then <b>Self Client</b>, then <b>Create</b>. Open the <b>Client Secret</b> tab and copy the <b>Client ID</b> and <b>Client Secret</b>.</li>
  <li>Open the <b>Generate Code</b> tab. In <b>Scope</b> paste the line below, choose <b>10 minutes</b>, write any description, and click <b>Create</b>. Copy the code it shows.</li>
  <li>Paste the three values here and press <b>Connect</b> straight away. The code works once.</li></ol>`;
const WS_RANK = { view: 1, upload: 2, manage: 3 };
const wsAtLeast = (lv, need) => (WS_RANK[lv] || 0) >= WS_RANK[need];
const WS_LEVELS = { view: 'View and download', upload: 'Add files', manage: 'Change and share' };

PAGES.workspace = (parts, q) => {
  const s = wsStatus();
  const here = WS.stack.length ? WS.stack[WS.stack.length - 1] : null; const lv = WS.level;
  const canAdd = here && wsAtLeast(lv, 'upload'); const canAdmin = here ? wsAtLeast(lv, 'manage') && wsCan('manage') : wsCan('connect');
  const head = pageHead({ title: 'Workspace', sub: s && s.connected ? `Zoho WorkDrive · ${esc(s.account_email || 'connected')}${s.team_name ? ' · ' + esc(s.team_name) : ''}` : 'Your Zoho WorkDrive files, inside Tri-OP',
    acts: s && s.connected ? `${wsCan('connect') ? `<button class="btn" data-act="ws.settings">${icon('settings', 'sm')} Connection</button>` : ''}<button class="btn" data-act="ws.search">${icon('search', 'sm')} Search</button><button class="btn" data-act="ws.refresh">${icon('refresh', 'sm')} Refresh</button>${here && canAdmin ? `<button class="btn" data-act="ws.trash">${icon('trash', 'sm')} Trash</button>` : ''}${here && canAdmin ? `<button class="btn" data-act="ws.access" data-id="${esc(here.id)}" data-name="${esc(here.name)}">${icon('key', 'sm')} Who can open this</button>` : ''}${!here && wsCan('connect') ? `<button class="btn" data-act="ws.overview">${icon('key', 'sm')} Who can open what</button>` : ''}${canAdd ? `<button class="btn" data-act="ws.upload">${icon('upload', 'sm')} Upload</button><button class="btn" data-act="ws.new" data-k="writer">${icon('file', 'sm')} Document</button><button class="btn" data-act="ws.new" data-k="sheet">${icon('grid', 'sm')} Spreadsheet</button><button class="btn" data-act="ws.new" data-k="show">${icon('image', 'sm')} Presentation</button><button class="btn primary" data-act="ws.folder">${icon('plus', 'sm')} New folder</button>` : ''}` : '' });
  if (!s) return sgPage('ws', head + card('Workspace', '<p class="muted">Workspace is not available to your role.</p>', { ic: 'layers' }));
  if (!s.connected) return sgPage('ws', head + wsSetup(s));
  return sgPage('ws', head + wsBrowser());
};

function wsSetup(s) {
  if (!wsCan('connect')) return card('Zoho is not connected yet', '<p class="muted">An administrator needs to connect the company\'s Zoho account. Once that is done, the files appear here.</p>', { ic: 'link' });
  return card('Connect Zoho WorkDrive', `<p class="muted">Tri-OP uses one Zoho account for the company. Who may open which folder is decided here in Tri-OP, folder by folder, so people only see what they should.</p>${WS_STEPS}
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
  const body = table({ id: 'wsitems', title: WS.stack.length ? WS.stack[WS.stack.length - 1].name : 'Team folders', rows: () => rows, ph: 'Search this folder', sort: WS.stack.length ? { k: 'name', dir: 1 } : undefined, empty: WS.note ? 'Nothing to show.' : WS.stack.length ? 'This folder is empty.' : 'You have no folders in Workspace yet. A Workspace manager decides who can open which folder.',
    onRow: r => r.folder ? wsOpenFolder(r) : wsIsNative(r) ? wsEdit(r) : wsView(r.id),
    cols: [{ k: 'name', l: 'Name', r: r => `<div class="row" style="gap:10px;flex-wrap:nowrap"><span class="lead">${icon(r.folder ? 'layers' : 'file')}</span><div class="cellmain"><b>${esc(r.name)}</b><span>${r.root ? (r.kind === 'mine' ? 'Your own folders' : 'Team folder') : r.folder ? 'Folder' : wsIsNative(r) ? wsKindName(r) : esc((r.ext || (r.name.split('.').pop() || 'file')).toUpperCase())}</span></div></div>`, x: r => r.name, sv: r => (r.folder ? '0' : '1') + r.name.toLowerCase() },
      { k: 'level', l: 'You can', r: r => spill({ view: 'View', upload: 'Add', manage: 'Manage' }[r.level] || '', r.level === 'manage' ? 'ok' : r.level === 'upload' ? 'info' : 'mute'), sv: r => WS_RANK[r.level] || 0 },
      { k: 'sz', l: 'Size', r: r => r.folder ? '' : wsSize(r.size), sv: r => r.sz }, { k: 'ts', l: 'Changed', r: r => r.ts ? fmtDate(new Date(r.ts).toISOString().slice(0, 10)) : '', sv: r => r.ts },
      { k: 'a', l: '', r: r => `<span class="row" style="gap:6px;flex-wrap:nowrap;justify-content:flex-end">${r.root && wsAtLeast(r.level, 'manage') && wsCan('manage') ? `<button class="btn sm" data-act="ws.access" data-id="${esc(r.id)}" data-name="${esc(r.name)}" title="Who can open it">${icon('key', 'sm')}</button>` : ''}${r.folder || wsIsNative(r) ? '' : `<button class="btn sm" data-act="ws.dl" data-id="${esc(r.id)}" title="Download">${icon('download', 'sm')}</button>`}${r.root ? '' : `<button class="btn sm" data-act="ws.more" data-id="${esc(r.id)}" title="More">${icon('more', 'sm')}</button>`}</span>`, x: () => '' }] });
  return wsCrumbs() + note + body;
}

async function wsReload() { DB.invalidate(['wsItems']); await refresh(); }
function wsOpenFolder(r) { WS.stack = WS.stack.concat([{ id: r.id, name: r.name }]); wsReload(); }
ACT['ws.go'] = el => { const i = +el.dataset.i; WS.stack = i < 0 ? [] : WS.stack.slice(0, i + 1); wsReload(); };
ACT['ws.refresh'] = () => wsReload();
const wsItem = id => DB.q('wsItems').find(x => x.id === id);
function wsView(id) { const r = wsItem(id); viewFile('/zoho/items/' + id + '/download', r ? r.name : 'file', r && r.content_type); }
ACT['ws.dl'] = async el => {
  try { const r = await apiRequest('GET', '/zoho/items/' + el.dataset.id + '/download', { raw: true }); const b = await r.blob(); const it = wsItem(el.dataset.id); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = it ? it.name : 'file'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  catch (e) { toast(e.message || 'Could not download the file', 'bad'); }
};
ACT['ws.upload'] = async () => {
  const f = await pickFile(''); if (!f) return; if (f.size > 50 * 1024 * 1024) return toast('That file is larger than 50 MB. Upload it in Zoho instead.', 'bad');
  const form = new FormData(); form.append('folder_id', WS.stack[WS.stack.length - 1].id); form.append('file', f);
  toast('Uploading ' + f.name + '…');
  apiAct(() => apiRequest('POST', '/zoho/upload', { form }), { ok: 'Uploaded to Zoho', render: false }).then(r => { if (r) wsReload(); });
};
ACT['ws.folder'] = () => openForm({ title: 'New folder', fields: [{ n: 'name', l: 'Folder name', req: true }], submit: 'Create', onSubmit: v => apiAct(() => API.post('/zoho/folders', { parent_id: WS.stack[WS.stack.length - 1].id, name: v.name }), { ok: 'Folder created', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } return false; }) });

/* ---- one item: everything that can be done with it ---- */
ACT['ws.more'] = el => {
  const r = wsItem(el.dataset.id); if (!r) return; const lv = r.level; const mg = wsAtLeast(lv, 'manage') && wsCan('manage'), up = wsAtLeast(lv, 'upload') && wsCan('upload');
  const b = (act, ic, label, cls = '') => `<button class="btn ${cls}" data-act="${act}" data-id="${esc(r.id)}" data-name="${esc(r.name)}" style="justify-content:flex-start">${icon(ic, 'sm')} ${label}</button>`;
  openModal({ title: esc(r.name), live: false, body: `<div class="stack" style="gap:8px">${b('ws.details', 'eye', 'Details')}${!r.folder && !wsIsNative(r) ? b('ws.dl', 'download', 'Download') : ''}${r.permalink ? `<a class="btn" href="${esc(r.permalink)}" target="_blank" rel="noopener" style="justify-content:flex-start">${icon('arrowur', 'sm')} Open in Zoho</a>` : ''}${mg ? b('ws.rename', 'edit', 'Rename') : ''}${mg ? b('ws.move', 'share', 'Move to another folder') : ''}${up && !r.folder ? b('ws.copy', 'copy', 'Copy to another folder') : ''}${mg ? b('ws.share', 'link', 'Get a share link') : ''}${mg ? b('ws.invite', 'users', 'Invite someone in Zoho') : ''}${!r.folder && !wsIsNative(r) ? b('ws.versions', 'clock', 'Versions') : ''}${!r.folder && !wsIsNative(r) && perm('library', 'upload') ? b('ws.keep', 'inbox', 'Keep a copy in Tri-OP Documents') : ''}${r.folder && wsAtLeast(lv, 'manage') && wsCan('manage') ? b('ws.access', 'key', 'Who can open this folder') : ''}${mg ? b('ws.del', 'trash', 'Move to Zoho\'s trash', 'danger') : ''}</div>`, foot: `<button class="btn primary" data-act="ov.close">Close</button>` });
};
ACT['ws.details'] = async el => {
  closeAllOverlays();
  try { const i = await API.get('/zoho/items/' + el.dataset.id); openModal({ title: esc(i.name), live: false, body: kv([['Kind', i.folder ? 'Folder' : wsIsNative(i) ? wsKindName(i) : esc((i.ext || i.content_type || 'File').toString().toUpperCase())], ['Size', i.size ? wsSize(i.size) : '—'], ['Changed', i.modified ? fmtDT(Date.parse(i.modified)) : '—'], ['Owner', esc(i.owner || '—')], ['You can', WS_LEVELS[i.level] || '—'], ['In Zoho', i.permalink ? `<a href="${esc(i.permalink)}" target="_blank" rel="noopener">Open</a>` : '—']]), foot: `<button class="btn primary" data-act="ov.close">Close</button>` }); }
  catch (e) { toast(e.message || 'Could not read the details', 'bad'); }
};
ACT['ws.rename'] = el => { closeAllOverlays(); openForm({ title: 'Rename', fields: [{ n: 'name', l: 'New name', req: true }], vals: { name: el.dataset.name }, submit: 'Rename', onSubmit: v => apiAct(() => API.patch('/zoho/items/' + el.dataset.id, { name: v.name }), { ok: 'Renamed', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } return false; }) }); };
ACT['ws.del'] = el => { closeAllOverlays(); confirmDlg(`Move <b>${esc(el.dataset.name)}</b> to Zoho's trash? You can undo it right after.`, () => apiAct(() => API.del('/zoho/items/' + el.dataset.id), { render: false }).then(r => { if (!r) return; wsReload(); wsUndo(el.dataset.id, el.dataset.name); }), { title: 'Delete', yes: 'Move to trash', danger: true }); };
function wsUndo(id, name) {
  const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = `${esc(name)} moved to the trash. <button class="btn sm" style="margin-left:10px" type="button">Undo</button>`;
  t.querySelector('button').onclick = () => { t.remove(); apiAct(() => API.post('/zoho/items/' + id + '/restore', {}), { ok: 'Brought back', render: false }).then(r => { if (r) wsReload(); }); };
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), 12000);
}
ACT['ws.keep'] = el => { closeAllOverlays(); confirmDlg('Keep a copy of this file in Tri-OP Documents? Only you can see it until you share it.', () => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/save-to-documents', {}), { reload: ['library'], ok: 'Saved in Documents', render: false }), { title: 'Keep in Documents', yes: 'Keep a copy' }); };
ACT['ws.share'] = el => { closeAllOverlays(); openForm({ title: 'Share link', fields: [{ n: 'download', l: 'People with the link may download it', t: 'check' }, { n: 'expires', l: 'Stops working on (optional)', t: 'date' }, { t: 'html', n: 'h', html: '<div class="small muted">Anyone with the link can open it in Zoho, without signing in to Tri-OP.</div>' }], vals: { download: true }, submit: 'Make the link',
  onSubmit: v => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/share', { allow_download: !!v.download, expires: v.expires || undefined }), { render: false }).then(r => { if (!r) return false; closeAllOverlays(); openModal({ title: 'Share link', live: false, body: `<div class="sg-url small" style="word-break:break-all">${esc(r.url)}</div>`, foot: `<button class="btn" data-act="copy" data-t="${esc(r.url)}">${icon('copy', 'sm')} Copy link</button><a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open in Zoho</a><button class="btn primary" data-act="ov.close">Close</button>` }); return false; }) }); };

/* ---- choosing a folder (for moving and copying) ---- */
const WSP = { stack: [], items: [], verb: '', onPick: null, exclude: '' };
async function wsPicker(verb, exclude, onPick) {
  WSP.stack = []; WSP.verb = verb; WSP.onPick = onPick; WSP.exclude = exclude; closeAllOverlays();
  openModal({ title: verb + ' to…', live: false, wide: true, body: '<div id="wsp"></div>', foot: `<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" data-act="wsp.pick" id="wsp-pick" disabled>${verb} here</button>` });
  await wsPickerLoad();
}
async function wsPickerLoad() {
  const box = $('#wsp'); if (!box) return; box.innerHTML = '<p class="muted">Loading…</p>';
  try {
    if (!WSP.stack.length) { const r = await API.get('/zoho/roots'); WSP.items = r.roots.filter(x => wsAtLeast(x.level, 'upload')).map(x => ({ id: x.id, name: x.name, folder: true })); WSP.can = false; }
    else { const r = await API.get('/zoho/folders/' + WSP.stack[WSP.stack.length - 1].id); WSP.items = r.items.filter(x => x.folder && x.id !== WSP.exclude); WSP.can = wsAtLeast(r.level, 'upload'); }
  } catch (e) { box.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
  const pick = $('#wsp-pick'); if (pick) pick.disabled = !WSP.stack.length || !WSP.can;
  const crumb = ['<a href="#" data-act="wsp.go" data-i="-1">Workspace</a>'].concat(WSP.stack.map((f, i) => i === WSP.stack.length - 1 ? `<b>${esc(f.name)}</b>` : `<a href="#" data-act="wsp.go" data-i="${i}">${esc(f.name)}</a>`)).join(' <span class="muted">/</span> ');
  box.innerHTML = `<div class="row wrap" style="gap:8px;margin-bottom:10px">${crumb}</div>${WSP.items.length ? `<div class="stack" style="gap:6px">${WSP.items.map(f => lrow({ ic: 'layers', title: esc(f.name), sub: 'Folder', right: icon('chevr', 'sm'), act: 'wsp.open', data: `data-id="${esc(f.id)}" data-name="${esc(f.name)}"` })).join('')}</div>` : emptyState(WSP.stack.length ? 'No folders in here. You can still choose this folder.' : 'No folders you can add to.', 'layers')}${WSP.stack.length && !WSP.can ? '<p class="small muted" style="margin-top:8px">You can open this folder but not add to it.</p>' : ''}`;
}
ACT['wsp.open'] = el => { WSP.stack.push({ id: el.dataset.id, name: el.dataset.name }); wsPickerLoad(); };
ACT['wsp.go'] = el => { const i = +el.dataset.i; WSP.stack = i < 0 ? [] : WSP.stack.slice(0, i + 1); wsPickerLoad(); };
ACT['wsp.pick'] = () => { const to = WSP.stack.length && WSP.stack[WSP.stack.length - 1]; if (to && WSP.onPick) WSP.onPick(to.id, to.name); };
ACT['ws.move'] = el => wsPicker('Move', el.dataset.id, (to, name) => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/move', { to }), { ok: 'Moved to ' + name, render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } }));
ACT['ws.copy'] = el => wsPicker('Copy', '', (to, name) => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/copy', { to }), { ok: 'Copied to ' + name, render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } }));

/* ---- who may open what ---- */
ACT['ws.access'] = async el => {
  closeAllOverlays(); const id = el.dataset.id, name = el.dataset.name || '';
  let r, dir; try { [r, dir] = await Promise.all([API.get('/zoho/access/' + id, { name }), API.get('/zoho/access/directory')]); } catch (e) { return toast(e.message || 'Could not open the access settings', 'bad'); }
  WSA.id = id; WSA.name = name; WSA.rules = r.own.map(x => ({ kind: x.kind, target_id: x.target_id, level: x.level, who: x.who })); WSA.dir = dir; WSA.base = r;
  wsAccessDialog();
};
const WSA = { id: '', name: '', rules: [], dir: null, base: null };
function wsAccessDialog() {
  const r = WSA.base, d = WSA.dir; const kinds = [['role', 'A role'], ['department', 'A department'], ['user', 'A person']];
  const list = WSA.rules.length ? WSA.rules.map((x, i) => `<div class="lrow"><div class="lm"><b>${esc(x.who)}</b><span>${x.kind === 'role' ? 'Role' : x.kind === 'department' ? 'Department' : 'Person'}</span></div><div class="rt">${spill(WS_LEVELS[x.level], x.level === 'manage' ? 'ok' : x.level === 'upload' ? 'info' : 'mute')}<button class="btn sm danger" data-act="wsa.del" data-i="${i}" title="Remove" type="button">${icon('x', 'sm')}</button></div></div>`).join('') : '<p class="muted small">No rules on this folder.</p>';
  const intro = WSA.rules.length ? 'Only the people below can open this folder and what is inside it (unless a folder inside has its own rules). Whoever looks after Workspace can always open it.' : (r.inherited_from ? 'This folder follows the rules of the folder it sits in.' : 'No rules yet, so each role\'s Workspace permission decides who can open it. Add a rule to limit it to the people who should see it.');
  openModal({ title: 'Who can open “' + esc(WSA.name) + '”', live: false, wide: true, body: `<p class="small muted" style="margin-bottom:10px">${intro}</p><div class="stack" style="gap:6px;margin-bottom:14px">${list}</div>
    <div class="row wrap" style="gap:8px;align-items:flex-end"><label class="fld" style="flex:1;min-width:130px;margin:0"><span class="small muted">Add</span><select id="wsa-kind">${kinds.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label><label class="fld" style="flex:2;min-width:170px;margin:0"><span class="small muted">Who</span><select id="wsa-target">${wsaTargets('role')}</select></label><label class="fld" style="flex:1;min-width:150px;margin:0"><span class="small muted">May</span><select id="wsa-level">${Object.entries(WS_LEVELS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label><button class="btn" type="button" data-act="wsa.add">${icon('plus', 'sm')} Add</button></div>`,
    foot: `<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" data-act="wsa.save">Save</button>` });
}
const wsaTargets = k => { const d = WSA.dir; const list = k === 'role' ? d.roles.map(x => [x.key, x.name]) : k === 'department' ? d.departments.map(x => [x.id, x.name]) : d.users.map(x => [x.id, x.name]); return list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join(''); };
document.addEventListener('change', e => { if (e.target && e.target.id === 'wsa-kind') $('#wsa-target').innerHTML = wsaTargets(e.target.value); });
ACT['wsa.add'] = () => { const k = $('#wsa-kind').value, t = $('#wsa-target'), lv = $('#wsa-level').value; if (!t.value) return; if (WSA.rules.some(x => x.kind === k && x.target_id === t.value)) { WSA.rules = WSA.rules.filter(x => !(x.kind === k && x.target_id === t.value)); } WSA.rules.push({ kind: k, target_id: t.value, level: lv, who: t.options[t.selectedIndex].text }); closeAllOverlays(); wsAccessDialog(); };
ACT['wsa.del'] = el => { WSA.rules.splice(+el.dataset.i, 1); closeAllOverlays(); wsAccessDialog(); };
ACT['wsa.save'] = () => apiAct(() => API.put('/zoho/access/' + WSA.id, { name: WSA.name, rules: WSA.rules.map(x => ({ kind: x.kind, target_id: x.target_id, level: x.level })) }), { ok: 'Saved', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } });
ACT['ws.overview'] = async () => {
  try { const rows = await API.get('/zoho/access/overview'); openModal({ title: 'Who can open what', live: false, wide: true, body: rows.length ? `<div class="stack" style="gap:10px">${rows.map(f => `<div><b>${esc(f.name)}</b><div class="row wrap" style="gap:6px;margin-top:4px">${f.rules.map(x => `<span class="tag">${esc(x.who)} · ${esc(WS_LEVELS[x.level])}</span>`).join('')}</div></div>`).join('')}</div>` : '<p class="muted">No folder has its own rules yet. Everyone with the Workspace permission sees what their role allows. Open a folder and press <b>Who can open this</b> to limit it.</p>', foot: `<button class="btn primary" data-act="ov.close">Close</button>` }); }
  catch (e) { toast(e.message || 'Could not read the rules', 'bad'); }
};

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
  openModal({ title: esc(name || 'Document'), xl: true, live: false, body: `<div class="vwr"><p class="small muted" style="margin-bottom:8px">Edited in Zoho and saved there. If the editor stays blank below, Zoho is not allowing it inside Tri-OP: use <b>Open in Zoho</b>.</p><iframe class="vwr-frame" title="${esc(name || 'Editor')}" src="${esc(url)}" allow="clipboard-read; clipboard-write; fullscreen" sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"></iframe></div>`,
    foot: `<button class="btn" data-act="vwr.full">${icon('arrowur', 'sm')} Full screen</button><a class="btn primary" href="${esc(url)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open in Zoho</a><button class="btn" data-act="ov.close">Close</button>` });
}

/* From Documents: a copy of a file goes into Zoho. */
ACT['ws.send'] = async el => {
  let st; try { st = await API.get('/zoho/status'); } catch (e) { return toast('Workspace is not available to your role.', 'warn'); }
  if (!st.connected) return toast('Zoho is not connected yet. An administrator connects it in Workspace.', 'warn');
  wsPicker('Send', '', (to, name) => apiAct(() => API.post('/zoho/send', { file_id: el.dataset.file, folder_id: to }), { ok: 'Sent to ' + name, render: false }).then(r => { if (r) closeAllOverlays(); }));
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

/* ---- search across all of Workspace ---- */
ACT['ws.search'] = () => {
  openModal({ title: 'Search Workspace', live: false, wide: true, body: `<form id="wss-form" class="row" style="gap:8px;margin-bottom:12px"><input id="wss-q" type="search" placeholder="Name or words inside the file" style="flex:1" autocomplete="off"><button class="btn primary" type="submit">${icon('search', 'sm')} Search</button></form><div id="wss-out"><p class="muted small">Searches every folder you can open.</p></div>` });
  setTimeout(() => { const f = $('#wss-form'), q = $('#wss-q'); if (q) q.focus(); if (f) f.addEventListener('submit', async ev => { ev.preventDefault(); const out = $('#wss-out'); const text = q.value.trim(); if (text.length < 2) { out.innerHTML = '<p class="muted small">Type at least two letters.</p>'; return; } out.innerHTML = '<p class="muted">Searching…</p>';
    try { const r = await API.get('/zoho/search', { q: text }); WSS.items = r.items; out.innerHTML = r.items.length ? `<div class="stack" style="gap:6px">${r.items.map(i => lrow({ ic: i.folder ? 'layers' : 'file', title: esc(i.name), sub: (i.folder ? 'Folder' : wsIsNative(i) ? wsKindName(i) : esc((i.ext || 'File').toUpperCase())) + (i.size ? ' · ' + wsSize(i.size) : ''), right: spill({ view: 'View', upload: 'Add', manage: 'Manage' }[i.level] || '', 'mute'), act: 'wss.open', data: `data-id="${esc(i.id)}"` })).join('')}</div>${r.next_offset != null ? '<p class="small muted" style="margin-top:8px">More results exist. Make the search more specific.</p>' : ''}` : emptyState('Nothing found that you can open.', 'search'); }
    catch (e) { out.innerHTML = `<p class="muted">${esc(e.message)}</p>`; } }); }, 50);
};
const WSS = { items: [] };
ACT['wss.open'] = el => { const i = WSS.items.find(x => x.id === el.dataset.id); if (!i) return; closeAllOverlays();
  if (i.folder) { WS.stack = [{ id: i.id, name: i.name }]; if (location.hash !== '#/workspace') location.hash = '#/workspace'; wsReload(); }
  else if (wsIsNative(i)) wsEdit(i); else { DB.d.wsItems = (DB.d.wsItems || []).filter(x => x.id !== i.id).concat([i]); wsView(i.id); } };

/* ---- the trash of a folder ---- */
ACT['ws.trash'] = async () => {
  const here = WS.stack[WS.stack.length - 1]; if (!here) return;
  openModal({ title: 'Trash in “' + esc(here.name) + '”', live: false, wide: true, body: '<div id="wst">Loading…</div>', foot: `<button class="btn primary" data-act="ov.close">Close</button>` });
  try { const r = await API.get('/zoho/folders/' + here.id + '/trash'); $('#wst').innerHTML = r.items.length ? `<div class="stack" style="gap:6px">${r.items.map(i => lrow({ ic: i.folder ? 'layers' : 'file', title: esc(i.name), sub: i.folder ? 'Folder' : esc((i.ext || 'File').toUpperCase()), right: `<button class="btn sm" data-act="wst.restore" data-id="${esc(i.id)}">Restore</button>` })).join('')}</div>` : emptyState('The trash is empty.', 'trash'); }
  catch (e) { $('#wst').innerHTML = `<p class="muted">${esc(e.message)}</p><p class="small muted">Zoho's own trash always lists everything that was removed.</p>`; }
};
ACT['wst.restore'] = el => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/restore', {}), { ok: 'Brought back', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } });

/* ---- versions of a file ---- */
ACT['ws.versions'] = async el => {
  closeAllOverlays(); const id = el.dataset.id, name = el.dataset.name; const it = wsItem(id); const canUp = it && wsAtLeast(it.level, 'upload') && wsCan('upload');
  openModal({ title: 'Versions of ' + esc(name), live: false, wide: true, body: '<div id="wsv">Loading…</div>', foot: `${canUp ? `<button class="btn primary" data-act="ws.newversion" data-id="${esc(id)}">${icon('upload', 'sm')} Upload a new version</button>` : ''}<button class="btn" data-act="ov.close">Close</button>` });
  try { const r = await API.get('/zoho/items/' + id + '/versions'); $('#wsv').innerHTML = r.versions.length ? `<div class="stack" style="gap:6px">${r.versions.map((v, i) => lrow({ ic: 'clock', title: 'Version ' + esc(v.number) + (i === 0 ? ' (current)' : ''), sub: [v.modified ? fmtDT(Date.parse(v.modified)) : '', v.by ? esc(v.by) : '', v.size ? wsSize(v.size) : ''].filter(Boolean).join(' · ') })).join('')}</div><p class="small muted" style="margin-top:8px">Older versions can be opened or made current in Zoho.</p>` : emptyState('Only one version so far.', 'clock'); }
  catch (e) { $('#wsv').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
};
ACT['ws.newversion'] = async el => {
  const f = await pickFile(''); if (!f) return; if (f.size > 50 * 1024 * 1024) return toast('That file is larger than 50 MB.', 'bad');
  const form = new FormData(); form.append('file', f); toast('Uploading the new version…');
  apiAct(() => apiRequest('POST', '/zoho/items/' + el.dataset.id + '/versions', { form }), { ok: 'New version saved. The old one is kept in Zoho\'s history.', render: false }).then(r => { if (r) { closeAllOverlays(); wsReload(); } });
};

/* ---- inviting a named person in Zoho ---- */
ACT['ws.invite'] = el => { closeAllOverlays(); openForm({ title: 'Invite someone in Zoho', fields: [{ n: 'email', l: 'Their email address (a Zoho user)', t: 'email', req: true }, { n: 'role', l: 'They may', t: 'select', blank: false, o: [['view', 'View'], ['edit', 'Edit']] }, { n: 'note', l: 'Message (optional)', t: 'textarea' }, { t: 'html', n: 'h', html: '<div class="small muted">Zoho emails them and gives them access to this in Zoho. It does not change who can open it in Tri-OP.</div>' }], vals: { role: 'view' }, submit: 'Invite',
  onSubmit: v => apiAct(() => API.post('/zoho/items/' + el.dataset.id + '/invite', { email: v.email, role: v.role, note: v.note || undefined }), { ok: 'Invitation sent', render: false }).then(() => closeAllOverlays()) }); };
