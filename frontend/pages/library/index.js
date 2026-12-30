'use strict';
/* Documents: files people upload and share with departments, named people or everyone. */

const LIB_CATEGORIES = ['Policy', 'Contract', 'Template', 'Report', 'Form', 'Legal', 'Finance', 'HR', 'Procedure', 'Other'];
const LIB = { file: null };                           // the file chosen in the open upload form
const libW = () => perm('library', 'upload') && !readOnlyUser();
const libSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

COLL.library = async () => (await API.list('/library')).map(d => ({
  id: d.id, title: d.title, desc: d.description || '', category: d.category || '', access: d.access, fileId: d.file_id, fileName: d.file_name, type: d.content_type, size: d.size_bytes,
  owner: d.owner_id, ownerName: d.owner_name, created: ms(d.created_at), updated: ms(d.updated_at), depts: d.departments || [], people: d.people || [], canEdit: !!d.can_edit,
}));
NEEDS.library = () => ['library', 'users'];

const LIB_TABS = [{ k: 'all', l: 'All Documents' }, { k: 'mine', l: 'My Uploads' }];
PAGES.library = (parts, q) => {
  const tab = parts[0] === 'mine' ? 'mine' : 'all'; const all = DB.q('library'); const mine = all.filter(d => d.owner === SESS.uid);
  const shared = all.filter(d => d.owner !== SESS.uid);
  const tiles = sgTiles([
    { ic: 'file', title: 'Documents', delta: monthDelta(all, d => d.created), value: all.length, sub: 'You can open' },
    { cls: 'lime', ic: 'upload', title: 'My uploads', value: mine.length, sub: 'Added by you' },
    { ic: 'users', title: 'Shared with you', value: shared.length, sub: 'By colleagues' },
    { cls: 'dark', ic: 'share', title: 'Company-wide', value: all.filter(d => d.access === 'company').length, sub: 'Open to everyone' }
  ]);
  const rows = () => (tab === 'mine' ? mine : all).map(d => ({ ...d, sharedWith: libShared(d) }));
  const cats = uniq(all.map(d => d.category).filter(Boolean)).sort();
  return sgPage('lib pg-lib-' + tab, pageHead({ title: 'Documents', sub: `${all.length} ${all.length === 1 ? "document" : "documents"} you can open`, acts: libW() ? `<button class="btn primary" data-act="lib.new">${icon('upload', 'sm')} Upload Document</button>` : '' }) + tabs('library', LIB_TABS, tab) + tiles + insStrip('library', tab)
    + table({ id: 'library-' + tab, title: tab === 'mine' ? 'My Uploads' : 'Documents', rows, ph: 'Search documents', sort: { k: 'created', dir: -1 }, onRow: d => libOpen(d.id), empty: tab === 'mine' ? 'You have not uploaded anything yet.' : 'No documents have been shared with you yet.',
      filters: [{ k: 'category', l: 'Category', o: cats, get: d => d.category }, { k: 'owner', l: 'Owner', o: uniq(all.map(d => d.ownerName)).sort(), get: d => d.ownerName }],
      cols: [{ k: 'title', l: 'Document', r: d => `<div class="cellmain"><b>${esc(d.title)}</b><span>${esc(d.fileName)} · ${libSize(d.size)}</span></div>`, x: d => d.title },
        { k: 'category', l: 'Category', r: d => d.category ? `<span class="tag">${esc(d.category)}</span>` : '—', x: d => d.category },
        { k: 'sharedWith', l: 'Shared with', r: d => d.access === 'company' ? spill('Everyone', 'ok') : (d.depts.map(x => `<span class="tag">${esc(x.name)}</span>`).join(' ') + (d.people.length ? ` <span class="tag">${d.people.length} ${d.people.length === 1 ? 'person' : 'people'}</span>` : '') || '<span class="pill mute nodot">Only the owner</span>'), x: d => libShared(d) },
        { k: 'ownerName', l: 'Owner', r: d => esc(d.ownerName) }, { k: 'created', l: 'Added', sv: d => d.created, r: d => fmtDate(isoDate(d.created)), x: d => fmtDate(isoDate(d.created)) }] }));
};
const libShared = d => d.access === 'company' ? 'Everyone' : [...d.depts.map(x => x.name), ...(d.people.length ? [d.people.length + ' people'] : [])].join(', ') || 'Only the owner';

/* One document: view it, download it, see who has access, change or delete it. */
function libOpen(id) {
  openDrawer(() => {
    const d = DB.get('library', id); if (!d) return null;
    const acts = `<button class="btn primary" data-act="file.view" data-url="/files/${esc(d.fileId)}/download" data-name="${esc(d.fileName)}" data-type="${esc(d.type)}">${icon('eye', 'sm')} View</button><button class="btn" data-act="lib.save" data-id="${d.id}">${icon('download', 'sm')} Download</button>${perm('workspace', 'upload') ? `<button class="btn" data-act="ws.send" data-file="${esc(d.fileId)}">${icon('share', 'sm')} Send to Zoho</button>` : ''}`;
    const who = d.access === 'company' ? '<span class="pill ok">Everyone in the company</span>' : `<div class="tagrow">${d.depts.map(x => `<span class="tag">${esc(x.name)} department</span>`).join('')}${d.people.map(x => `<span class="tag">${esc(x.name)}</span>`).join('')}${!d.depts.length && !d.people.length ? '<span class="muted">Only the owner</span>' : ''}</div>`;
    return { title: esc(d.title), body: `<div class="row wrap" style="margin-bottom:14px">${d.category ? `<span class="tag">${esc(d.category)}</span>` : ''}<span class="tag">${libSize(d.size)}</span></div><div class="row wrap" style="margin-bottom:14px">${acts}</div>`
      + (d.desc ? `<p style="white-space:pre-wrap;margin-bottom:14px">${esc(d.desc)}</p>` : '') + kv([['File', esc(d.fileName)], ['Owner', esc(d.ownerName)], ['Added', fmtDate(isoDate(d.created))], ['Last changed', fmtDate(isoDate(d.updated))], ['Who can open it', who]]),
      foot: d.canEdit ? `<button class="btn" data-act="lib.delete" data-id="${d.id}">${icon('trash', 'sm')} Delete</button><button class="btn primary" data-act="lib.edit" data-id="${d.id}">${icon('edit', 'sm')} Edit &amp; Share</button>` : '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
ACT['lib.save'] = el => { const d = DB.get('library', el.dataset.id); if (d) apiAct(() => hrDownload('/files/' + d.fileId + '/download', d.fileName), { render: false }); };

/* The form (upload and edit). The file is uploaded as soon as it is chosen; the form saves its reference. */
function libFields(d) {
  const deps = DB.q('depts').map(x => [x.id, x.name]); const people = coUsers().filter(u => u.id !== SESS.uid).sort(by(u => u.name)).map(u => [u.id, u.name + (u.dept ? ' · ' + u.dept : '')]);
  return [
    { n: 'file', t: 'html', html: () => `<div class="fld"><label>${d ? 'Replace the file (optional)' : 'File'}${d ? '' : '<span class="req"> *</span>'}</label><div class="row"><button type="button" class="btn" data-act="lib.pick">${icon('upload', 'sm')} Choose File</button><span id="libfile" class="small muted" style="margin-left:10px">${LIB.file ? esc(LIB.file.name) : d ? esc(d.fileName) : 'PDF, picture, Word, Excel, PowerPoint, CSV, text or ZIP (up to 10 MB)'}</span></div></div>` },
    { n: 'title', l: 'Title', req: true }, { n: 'category', l: 'Category', t: 'select', o: LIB_CATEGORIES, blank: 'None', half: true },
    { n: 'description', l: 'Description', t: 'textarea' },
    { n: 'access', l: 'Who can open it', t: 'select', blank: false, reform: true, o: [['restricted', 'Only the departments and people I choose'], ['company', 'Everyone in the company']] },
    { n: 'departments', l: 'Departments', t: 'multi', o: deps, show: v => v.access === 'restricted', hint: 'Everyone in these departments (and the teams under them) can open it.' },
    { n: 'people', l: 'Named people', t: 'multi', o: people, show: v => v.access === 'restricted' },
  ];
}
ACT['lib.pick'] = async () => {
  const f = await uploadPicked(await pickFile('')); if (!f) return; LIB.file = f;
  const s = $('#libfile'); if (s) s.textContent = f.name;
};
ACT['lib.new'] = () => { LIB.file = null; openForm({ title: 'Upload Document', wide: true, fields: libFields(), vals: { access: 'restricted', departments: [], people: [] }, submit: 'Upload', onSubmit: v => {
  if (!LIB.file) { toast('Choose a file first.', 'warn'); return false; }
  apiAct(() => API.post('/library', { title: v.title, description: v.description || undefined, category: v.category || undefined, file_ref: LIB.file.ref, access: v.access, department_ids: v.departments || [], user_ids: v.people || [] }), { reload: ['library'], ok: 'Document uploaded' });
} }); };
ACT['lib.edit'] = el => {
  const d = DB.get('library', el.dataset.id); if (!d) return; LIB.file = null; closeAllOverlays();
  openForm({ title: 'Edit & Share', wide: true, fields: libFields(d), vals: { title: d.title, category: d.category, description: d.desc, access: d.access, departments: d.depts.map(x => x.id), people: d.people.map(x => x.id) }, submit: 'Save', onSubmit: v => {
    apiAct(() => API.patch('/library/' + d.id, { title: v.title, description: v.description || '', category: v.category || '', access: v.access, department_ids: v.departments || [], user_ids: v.people || [], ...(LIB.file ? { file_ref: LIB.file.ref } : {}) }), { reload: ['library'], ok: 'Saved' });
  } });
};
ACT['lib.delete'] = el => { const d = DB.get('library', el.dataset.id); if (!d) return; confirmDlg(`Delete <b>${esc(d.title)}</b>? It disappears for everyone who could open it. The record is kept for the audit trail.`, () => { closeAllOverlays(); apiAct(() => API.del('/library/' + d.id), { reload: ['library'], ok: 'Document deleted' }); }, { title: 'Delete document', yes: 'Delete', danger: true }); };
