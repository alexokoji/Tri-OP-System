'use strict';
/* Form builder: build a form for any module, publish it on a public link, read the responses.
   Public page: #/f/form/<slug>.  Builder: #/forms/<id>.  Responses: #/forms/<id>/responses.  Each module has a Forms tab. */

const FORM_MODULES = { general: 'General', crm: 'Sales & CRM', cx: 'Customer Experience', hr: 'HR', realtors: 'TARP Network', inventory: 'Property Inventory', work: 'Tasks & Projects', learning: 'Learning', finance: 'Tri-Pay', performance: 'Performance', accounting: 'Accounting', reports: 'Department Reports', library: 'Documents', chat: 'Tri-Connect', admin: 'Admin' };
const FIELD_KINDS = [['text', 'Short Text', 'edit'], ['textarea', 'Long Text', 'file'], ['email', 'Email', 'mail'], ['phone', 'Phone', 'phone'], ['number', 'Number', 'calc'], ['date', 'Date', 'calendar'], ['select', 'Dropdown', 'filter'], ['radio', 'Choose One', 'target'], ['checkboxes', 'Choose Several', 'check'], ['checkbox', 'Tick Box', 'check'], ['heading', 'Heading', 'tag'], ['paragraph', 'Note', 'file']];
const FIELD_LABEL = Object.fromEntries(FIELD_KINDS.map(k => [k[0], k[1]]));
const LEAD_LINKS = [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['budget', 'Budget (₦)'], ['property_interest', 'Estate of interest'], ['location', 'Location'], ['ready', 'Ready for inspection now?']];
const TICKET_LINKS = [['subject', 'Subject'], ['description', 'Description'], ['client_name', 'Client name'], ['client_phone', 'Client phone'], ['client_email', 'Client email']];
const FORM_ACTIONS = [['none', 'Just keep the responses'], ['crm_lead', 'Create a lead in Sales & CRM'], ['cx_ticket', 'Open a ticket in Customer Experience']];
const frmW = () => perm('forms', 'manage') && !readOnlyUser();
const withForms = items => perm('forms', 'view') ? items.concat([{ k: 'forms', l: 'Forms' }]) : items;
const frmLink = slug => location.href.split('#')[0] + '#/f/form/' + slug;
const FRM_STATUS = { draft: ['Draft', 'warn'], published: ['Published', 'ok'], closed: ['Closed', 'mute'] };

COLL.forms = async () => (await API.list('/forms')).map(f => ({ id: f.id, title: f.title, module: f.module, slug: f.slug, status: f.status, desc: f.description || '', fields: f.fields || [], settings: f.settings || {}, count: f.submission_count || 0, by: f.created_by_name || '', created: ms(f.created_at), updated: ms(f.updated_at) }));
let FRM_ID = '';
COLL.formSubs = async () => { const id = ROUTE.parts[1]; FRM_ID = id; return id ? (await API.list('/forms/' + id + '/submissions')).map(s => ({ id: s.id, formId: id, data: s.data || [], result: s.result || null, status: s.status, created: ms(s.created_at) })) : []; };
NEEDS.forms = parts => { if (parts[1] === 'responses') { if (FRM_ID !== parts[0]) DB.invalidate('formSubs'); return ['forms', 'users', 'formSubs']; } return ['forms', 'users']; };

/* ---------- the list of forms in one module (the Forms tab) ---------- */
function formsPanel(mod) {
  const list = DB.q('forms').filter(f => f.module === mod).sort(by(f => f.updated, -1));
  const tiles = sgTiles([{ ic: 'file', title: 'Forms', value: list.length, sub: 'For ' + FORM_MODULES[mod] }, { cls: 'lime', ic: 'check', title: 'Published', value: list.filter(f => f.status === 'published').length, sub: 'Open on a public link' }, { ic: 'inbox', title: 'Responses', value: sum(list, f => f.count), sub: 'Kept for review' }, { cls: 'dark', ic: 'clock', title: 'Drafts', value: list.filter(f => f.status === 'draft').length, sub: 'Not yet published' }]);
  const rows = () => list;
  return tiles + sgBanner('link', 'Build any form your team needs, publish it on a link, and read the responses here. A form can also <b>create a lead</b> or <b>open a ticket</b> from each response.', frmW() ? `<button class="btn primary" data-act="frm.new" data-mod="${mod}">${icon('plus', 'sm')} New Form</button>` : '')
    + table({ id: 'forms-' + mod, title: 'Forms', rows, ph: 'Search forms', sort: { k: 'updated', dir: -1 }, onRow: f => go('forms/' + f.id), empty: 'No forms yet. Press New Form to build one.',
      cols: [{ k: 'title', l: 'Form', r: f => `<div class="cellmain"><b>${esc(f.title)}</b><span>${f.fields.filter(x => !['heading', 'paragraph'].includes(x.type)).length} questions${f.settings.action === 'crm_lead' ? ' · creates a lead' : f.settings.action === 'cx_ticket' ? ' · opens a ticket' : ''}</span></div>`, x: f => f.title },
        { k: 'status', l: 'Status', r: f => spill(FRM_STATUS[f.status][0], FRM_STATUS[f.status][1]), x: f => FRM_STATUS[f.status][0] }, { k: 'count', l: 'Responses', num: true },
        { k: 'by', l: 'Built by', r: f => esc(f.by || '—') }, { k: 'updated', l: 'Changed', sv: f => f.updated, r: f => ago(f.updated), x: f => fmtDate(isoDate(f.updated)) },
        { k: 'a', l: '', r: f => `<button class="btn sm ghost" data-act="frm.copylink" data-slug="${f.slug}" ${f.status === 'published' ? '' : 'disabled title="Publish the form to get a link"'}>${icon('share', 'sm')} Copy Link</button>` }] });
}
/* A module's Forms tab page: the module's own heading and tab bar around the list. */
function formsModulePage({ mod, title, bar }) {
  return sgPage('forms pg-forms', pageHead({ title, sub: 'Forms for this area', acts: frmW() ? `<button class="btn primary" data-act="frm.new" data-mod="${mod}">${icon('plus', 'sm')} New Form</button>` : '' }) + bar() + formsPanel(mod));
}
ACT['frm.copylink'] = el => { const u = frmLink(el.dataset.slug); (navigator.clipboard ? navigator.clipboard.writeText(u) : Promise.reject()).then(() => toast('Link copied'), () => { prompt('Copy this link', u); }); };

/* ---------- new form, with a few starting points ---------- */
const FRM_TEMPLATES = {
  blank: { name: 'Blank form', fields: [], settings: { action: 'none' } },
  lead: { name: 'Lead enquiry (creates a lead)', settings: { action: 'crm_lead', success_message: 'Thank you. A property adviser will contact you shortly.' }, fields: [
    { id: 'name', type: 'text', label: 'Full name', required: true, map: 'name' }, { id: 'phone', type: 'phone', label: 'Phone number', required: true, map: 'phone' }, { id: 'email', type: 'email', label: 'Email', map: 'email' },
    { id: 'location', type: 'text', label: 'Where do you live?', map: 'location' }, { id: 'ready', type: 'radio', label: 'Are you ready for inspection now?', options: ['Yes', 'No'], required: true, map: 'ready' }, { id: 'budget', type: 'number', label: 'Budget (₦)', map: 'budget' }] },
  ticket: { name: 'Support request (opens a ticket)', settings: { action: 'cx_ticket', success_message: 'Thank you. Our team will get back to you.' }, fields: [
    { id: 'client_name', type: 'text', label: 'Your name', required: true, map: 'client_name' }, { id: 'client_phone', type: 'phone', label: 'Your phone number', required: true, map: 'client_phone' }, { id: 'client_email', type: 'email', label: 'Your email', map: 'client_email' },
    { id: 'subject', type: 'text', label: 'What is the problem?', required: true, map: 'subject' }, { id: 'description', type: 'textarea', label: 'Tell us more', map: 'description' }] },
  feedback: { name: 'Feedback survey', settings: { action: 'none', success_message: 'Thank you for your feedback.' }, fields: [
    { id: 'rating', type: 'radio', label: 'How was your experience?', options: ['Excellent', 'Good', 'Fair', 'Poor'], required: true }, { id: 'comments', type: 'textarea', label: 'Comments' }, { id: 'name', type: 'text', label: 'Your name (optional)' }] },
};
ACT['frm.new'] = el => {
  if (!frmW()) return;
  openForm({ title: 'New Form', fields: [{ n: 'title', l: 'Form name', req: true, ph: 'e.g. Site visit booking' }, { n: 'module', l: 'For which area?', t: 'select', blank: false, o: Object.entries(FORM_MODULES) }, { n: 'tpl', l: 'Start from', t: 'select', blank: false, o: Object.entries(FRM_TEMPLATES).map(([k, v]) => [k, v.name]) }], vals: { module: el.dataset.mod || 'general', tpl: 'blank' }, submit: 'Create Form',
    onSubmit: v => { const t = FRM_TEMPLATES[v.tpl]; apiAct(async () => { const f = await API.post('/forms', { title: v.title, module: v.module, fields: t.fields, settings: t.settings }); DB.invalidate(['forms']); return f; }, { reload: ['forms'], ok: 'Form created', render: false }).then(f => { if (f) go('forms/' + f.id); }); } });
};

/* ---------- builder page ---------- */
PAGES.forms = parts => parts[0] ? (parts[1] === 'responses' ? frmResponses(parts[0]) : frmBuilder(parts[0])) : frmAll();

/* ---------- every form, from every area, on one page (the Forms entry in the menu) ---------- */
function frmAll() {
  const list = DB.q('forms').sort(by(f => f.updated, -1));
  const tiles = sgTiles([{ ic: 'file', title: 'Forms', value: list.length, sub: 'Across all areas' }, { cls: 'lime', ic: 'check', title: 'Published', value: list.filter(f => f.status === 'published').length, sub: 'Open on a public link' }, { ic: 'inbox', title: 'Responses', value: list.reduce((n, f) => n + f.count, 0), sub: 'Received so far' }]);
  return sgPage('forms pg-forms', pageHead({ title: 'Forms', sub: 'Build a form for any area, publish it on a link, read the responses', acts: frmW() ? `<button class="btn primary" data-act="frm.new" data-mod="general">${icon('plus', 'sm')} New Form</button>` : '' }) + tiles
    + table({ id: 'forms-all', title: 'All Forms', rows: () => list, ph: 'Search forms', sort: { k: 'updated', dir: -1 }, onRow: f => go('forms/' + f.id), empty: 'No forms yet. Press New Form to build one.',
      cols: [{ k: 'title', l: 'Form', r: f => `<div class="cellmain"><b>${esc(f.title)}</b><span>${f.fields.filter(x => !['heading', 'paragraph'].includes(x.type)).length} questions</span></div>`, x: f => f.title },
        { k: 'module', l: 'Area', r: f => esc(FORM_MODULES[f.module] || f.module), x: f => FORM_MODULES[f.module] || f.module },
        { k: 'status', l: 'Status', r: f => spill(FRM_STATUS[f.status][0], FRM_STATUS[f.status][1]), x: f => FRM_STATUS[f.status][0] }, { k: 'count', l: 'Responses', num: true },
        { k: 'updated', l: 'Changed', sv: f => f.updated, r: f => ago(f.updated), x: f => fmtDate(isoDate(f.updated)) },
        { k: 'a', l: '', r: f => `<button class="btn sm ghost" data-act="frm.copylink" data-slug="${f.slug}" ${f.status === 'published' ? '' : 'disabled title="Publish the form to get a link"'}>${icon('share', 'sm')} Copy Link</button>` }] }));
}
const frmOf = id => DB.get('forms', id);
const frmNotFound = () => pageHead({ title: 'Form Not Found' }) + card('', '<p>This form does not exist or was deleted.</p><p style="margin-top:12px"><a class="btn" href="#/home">Back</a></p>');
const frmTabs = (f, cur) => `<nav class="tabs" aria-label="Form sections"><a href="#/forms/${f.id}" class="${cur === 'build' ? 'on' : ''}">Build</a><a href="#/forms/${f.id}/responses" class="${cur === 'responses' ? 'on' : ''}">Responses<span class="n">${f.count}</span></a></nav>`;
const frmQ = f => f.fields.filter(x => !['heading', 'paragraph'].includes(x.type));
const frmLinks = f => f.settings.action === 'crm_lead' ? LEAD_LINKS : f.settings.action === 'cx_ticket' ? TICKET_LINKS : [];

function frmBuilder(id) {
  const f = frmOf(id); if (!f) return frmNotFound(); const w = frmW();
  const [stL, stT] = FRM_STATUS[f.status]; const links = frmLinks(f);
  const rows = f.fields.map((x, i) => {
    const kind = FIELD_KINDS.find(k => k[0] === x.type) || FIELD_KINDS[0];
    const sub = [FIELD_LABEL[x.type], x.required ? 'Required' : '', x.options && x.options.length ? x.options.join(' · ') : '', x.map ? 'Linked to ' + ((links.find(l => l[0] === x.map) || [])[1] || x.map) : ''].filter(Boolean).join(' · ');
    return lrow({ ic: kind[2], title: esc(x.label), sub: esc(sub), right: w ? `<button class="iconbtn" data-act="frm.up" data-id="${id}" data-i="${i}" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="iconbtn" data-act="frm.down" data-id="${id}" data-i="${i}" aria-label="Move down" ${i === f.fields.length - 1 ? 'disabled' : ''}>↓</button><button class="iconbtn" data-act="frm.edit" data-id="${id}" data-i="${i}" aria-label="Edit">${icon('edit', 'sm')}</button><button class="iconbtn" data-act="frm.dupq" data-id="${id}" data-i="${i}" aria-label="Duplicate" title="Duplicate">${icon('layers', 'sm')}</button><button class="iconbtn" data-act="frm.delq" data-id="${id}" data-i="${i}" aria-label="Remove">${icon('trash', 'sm')}</button>` : '' });
  }).join('');
  const adders = w ? `<div class="tagrow" style="margin-top:14px">${FIELD_KINDS.map(k => `<button class="btn sm" data-act="frm.add" data-id="${id}" data-t="${k[0]}">${icon('plus', 'sm')} ${k[1]}</button>`).join('')}</div>` : '';
  const status = w ? (f.status === 'published' ? `<button class="btn" data-act="frm.status" data-id="${id}" data-s="draft">Unpublish</button><button class="btn" data-act="frm.status" data-id="${id}" data-s="closed">Close Form</button>` : `<button class="btn primary" data-act="frm.status" data-id="${id}" data-s="published">${icon('check', 'sm')} ${f.status === 'closed' ? 'Reopen' : 'Publish'}</button>`) : '';
  const share = f.status === 'published' ? `<div class="sg-url" style="word-break:break-all">${esc(frmLink(f.slug))}</div><div class="row wrap" style="margin-top:10px"><button class="btn" data-act="frm.copylink" data-slug="${f.slug}">${icon('share', 'sm')} Copy Link</button><a class="btn" href="${esc(frmLink(f.slug))}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open</a></div><div class="sg-qr" style="margin-top:14px">${qrSvg(frmLink(f.slug), 4)}</div>` : `<p class="muted">The link works once the form is published. ${f.status === 'closed' ? 'This form is closed.' : 'It is a draft now.'}</p>`;
  const set = f.settings; const notify = (set.notify_user_ids || []).map(u => userName(u)).join(', ');
  return sgPage('forms', pageHead({ title: esc(f.title), sub: `${FORM_MODULES[f.module]} · ${spill(stL, stT)}`, acts: `<a class="btn" href="#/forms/${id}/responses">${icon('inbox', 'sm')} Responses (${f.count})</a><button class="btn" data-act="frm.preview" data-id="${id}">${icon('eye', 'sm')} Preview</button>${status}` }) + frmTabs(f, 'build')
    + `<div class="grid g21" style="align-items:start"><div class="stack">${card('Questions', (rows || emptyState('No questions yet. Add the first one below.', 'file')) + adders, { ic: 'edit' })}</div>
    <div class="stack">${card('Form Link', share, { ic: 'share' })}
    ${card('Settings', kv([['Name', esc(f.title)], ['Area', esc(FORM_MODULES[f.module])], ['Description', esc(f.desc || '—')], ['Button says', esc(set.submit_label || 'Submit')], ['After sending', esc(set.success_message || 'Thank you. We have received your response.')], ['Each response', esc((FORM_ACTIONS.find(a => a[0] === (set.action || 'none')) || [])[1])], ['Tell', esc(notify || 'The person who built it')]]), { ic: 'settings', acts: w ? `<button class="btn sm" data-act="frm.settings" data-id="${id}">${icon('edit', 'sm')} Change</button>` : '' })}
    ${w ? card('Danger Zone', `<div class="row wrap"><button class="btn" data-act="frm.dup" data-id="${id}">${icon('layers', 'sm')} Duplicate Form</button><button class="btn" data-act="frm.del" data-id="${id}">${icon('trash', 'sm')} Delete Form</button></div><p class="small muted" style="margin-top:8px">Deleting a form closes its link. Its responses are kept.</p>`, { ic: 'shield' }) : ''}</div></div>`);
}
const frmSave = (id, patch, ok) => apiAct(() => API.patch('/forms/' + id, patch), { reload: ['forms'], ok });
ACT['frm.status'] = el => { const s = el.dataset.s; frmSave(el.dataset.id, { status: s }, s === 'published' ? 'Published. The link is live.' : s === 'closed' ? 'Form closed' : 'Form is now a draft'); };
ACT['frm.up'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; if (i < 1) return; const a = f.fields.slice(); [a[i - 1], a[i]] = [a[i], a[i - 1]]; frmSave(f.id, { fields: a }); };
ACT['frm.down'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; if (i >= f.fields.length - 1) return; const a = f.fields.slice(); [a[i + 1], a[i]] = [a[i], a[i + 1]]; frmSave(f.id, { fields: a }); };
ACT['frm.delq'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; confirmDlg('Remove this question? Responses already received keep their answer.', () => frmSave(f.id, { fields: f.fields.filter((_, k) => k !== i) }, 'Question removed'), { title: 'Remove question', yes: 'Remove', danger: true }); };
ACT['frm.dupq'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; const x = { ...f.fields[i], id: frmNewId(f, f.fields[i].label), map: undefined }; const a = f.fields.slice(); a.splice(i + 1, 0, x); frmSave(f.id, { fields: a }, 'Question duplicated'); };
const frmNewId = (f, label) => { const base = (String(label || 'q').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'q$1') || 'q').slice(0, 30); let id = base, n = 2; const ids = new Set(f.fields.map(x => x.id)); while (ids.has(id)) id = base + '_' + n++; return id; };
function frmQuestionForm(f, x, type, onSave) {
  const links = frmLinks(f); const choice = ['select', 'radio', 'checkboxes'].includes(type); const display = ['heading', 'paragraph'].includes(type);
  openForm({ title: (x ? 'Edit ' : 'Add ') + FIELD_LABEL[type].toLowerCase(), fields: [
    { n: 'label', l: display ? (type === 'heading' ? 'Heading' : 'Text') : 'Question', req: true, t: type === 'paragraph' ? 'textarea' : 'text' },
    ...(display ? [] : [{ n: 'required', l: 'Required', t: 'check' }, { n: 'help', l: 'Help text (shown under the question)' }]),
    ...(['text', 'textarea', 'email', 'phone', 'number'].includes(type) ? [{ n: 'placeholder', l: 'Placeholder' }] : []),
    ...(choice ? [{ n: 'options', l: 'Choices (one on each line)', t: 'textarea', req: true }] : []),
    ...(!display && links.length ? [{ n: 'map', l: 'Use this answer as', t: 'select', blank: 'Not used', o: links, hint: f.settings.action === 'crm_lead' ? 'The lead needs a name, and a phone or an email.' : 'The ticket needs a subject or a description.' }] : []),
  ], vals: { label: x ? x.label : '', required: x ? !!x.required : false, help: x ? x.help || '' : '', placeholder: x ? x.placeholder || '' : '', options: x && x.options ? x.options.join('\n') : '', map: x ? x.map || '' : '' }, submit: x ? 'Save' : 'Add Question',
  onSubmit: v => { const out = { id: x ? x.id : frmNewId(f, v.label), type, label: v.label.trim() }; if (v.required) out.required = true; if (v.help) out.help = v.help.trim(); if (v.placeholder) out.placeholder = v.placeholder.trim(); if (choice) out.options = String(v.options).split('\n').map(s => s.trim()).filter(Boolean); if (v.map) out.map = v.map; onSave(out); } });
}
ACT['frm.add'] = el => { const f = frmOf(el.dataset.id); frmQuestionForm(f, null, el.dataset.t, q => frmSave(f.id, { fields: f.fields.concat([q]) }, 'Question added')); };
ACT['frm.edit'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; const x = f.fields[i]; frmQuestionForm(f, x, x.type, q => frmSave(f.id, { fields: f.fields.map((y, k) => k === i ? q : y) }, 'Saved')); };
ACT['frm.settings'] = el => {
  const f = frmOf(el.dataset.id); const s = f.settings;
  openForm({ title: 'Form Settings', wide: true, fields: [{ n: 'title', l: 'Form name', req: true }, { n: 'module', l: 'Area', t: 'select', blank: false, o: Object.entries(FORM_MODULES), half: true }, { n: 'description', l: 'Description (shown above the questions)', t: 'textarea' },
    { n: 'action', l: 'What should each response do?', t: 'select', blank: false, o: FORM_ACTIONS, hint: 'After choosing, link each question to what it fills in (Edit on a question).' },
    { n: 'submit_label', l: 'Button says', half: true, ph: 'Submit' }, { n: 'success', l: 'Message after sending', t: 'textarea', ph: 'Thank you. We have received your response.' }, { n: 'closed', l: 'Message when the form is closed', t: 'textarea' },
    { n: 'notify', l: 'Tell these people about each response', t: 'multi', o: coUsers().sort(by(u => u.name)).map(u => [u.id, u.name]) }],
    vals: { title: f.title, module: f.module, description: f.desc, action: s.action || 'none', submit_label: s.submit_label || '', success: s.success_message || '', closed: s.closed_message || '', notify: s.notify_user_ids || [] }, submit: 'Save',
    onSubmit: v => {
      const patch = { title: v.title, module: v.module, description: v.description || '', settings: { action: v.action, submit_label: v.submit_label || '', success_message: v.success || '', closed_message: v.closed || '', notify_user_ids: v.notify || [] } };
      if (v.action !== (s.action || 'none')) patch.fields = f.fields.map(x => ({ ...x, map: undefined }));          // links belong to the old action
      frmSave(f.id, patch, 'Saved');
    } });
};
ACT['frm.dup'] = el => apiAct(() => API.post('/forms/' + el.dataset.id + '/duplicate'), { reload: ['forms'], ok: 'Form duplicated', render: false }).then(f => { if (f) go('forms/' + f.id); });
ACT['frm.del'] = el => { const f = frmOf(el.dataset.id); confirmDlg(`Delete <b>${esc(f.title)}</b>? Its link stops working. The ${f.count} responses are kept.`, () => apiAct(() => API.del('/forms/' + f.id), { reload: ['forms'], ok: 'Form deleted', render: false }).then(r => { if (r) go('home'); }), { title: 'Delete form', yes: 'Delete', danger: true }); };
ACT['frm.preview'] = el => { const f = frmOf(el.dataset.id); openModal({ title: 'Preview: ' + esc(f.title), wide: true, body: frmFormBody(f, 'pv') + '<p class="small muted" style="margin-top:12px">This is how the form looks. Nothing is sent from the preview.</p>', foot: '<button class="btn" data-act="ov.close">Close</button>' }); };

/* ---------- drawing a form (preview and the public page) ---------- */
const frmUiFields = fields => fields.map(x => {
  const base = { n: x.id, l: x.label, req: !!x.required, hint: x.help ? esc(x.help) : undefined, ph: x.placeholder };
  switch (x.type) {
    case 'heading': return { t: 'sep', l: x.label }; case 'paragraph': return { t: 'html', html: `<p class="muted" style="white-space:pre-wrap">${esc(x.label)}</p>` };
    case 'textarea': return { ...base, t: 'textarea' }; case 'email': return { ...base, t: 'email' }; case 'phone': return { ...base, t: 'tel' }; case 'number': return { ...base, t: 'number' }; case 'date': return { ...base, t: 'date' };
    case 'select': return { ...base, t: 'select', o: x.options, blank: 'Choose…' }; case 'radio': return { ...base, t: 'radio', o: x.options }; case 'checkboxes': return { ...base, t: 'multi', o: x.options }; case 'checkbox': return { ...base, t: 'check' };
    default: return { ...base, t: 'text' };
  }
});
const frmFormBody = (f, idp) => `<form id="${idp}form" novalidate>${formHtml(frmUiFields(f.fields), {}, idp)}</form>`;

/* ---------- responses ---------- */
function frmResponses(id) {
  const f = frmOf(id); if (!f) return frmNotFound(); const w = frmW();
  const subs = DB.q('formSubs').filter(s => s.formId === id).sort(by(s => s.created, -1)); const qs = frmQ(f).slice(0, 3);
  const val = (s, qid) => { const d = (s.data || []).find(x => x.id === qid); const v = d ? d.value : ''; return Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v; };
  const res = s => !s.result ? '—' : s.result.error ? `<span class="pill bad nodot" title="${esc(s.result.error)}">Action failed</span>` : s.result.lead_id ? `<a href="#/crm/leads?l=${s.result.lead_id}">Lead created</a>` : s.result.ticket_id ? `<a href="#/cx/tickets?t=${s.result.ticket_id}">Ticket opened</a>` : '—';
  const tiles = sgTiles([{ ic: 'inbox', title: 'Responses', value: subs.length, sub: 'Total received' }, { cls: 'lime', ic: 'bell', title: 'New', value: subs.filter(s => s.status === 'new').length, sub: 'Not reviewed yet' }, { ic: 'check', title: 'Reviewed', value: subs.filter(s => s.status === 'reviewed').length, sub: 'Looked at' }, { cls: 'dark', ic: 'file', title: 'Archived', value: subs.filter(s => s.status === 'archived').length, sub: 'Put away' }]);
  return sgPage('forms', pageHead({ title: esc(f.title), sub: 'Responses', acts: `<button class="btn" data-act="frm.csv" data-id="${id}">${icon('download', 'sm')} Export CSV</button>` }) + frmTabs(f, 'responses') + tiles
    + table({ id: 'frm-subs-' + id, title: 'Responses', rows: () => subs.map(s => ({ ...s, st: s.status })), ph: 'Search responses', sort: { k: 'created', dir: -1 }, onRow: s => frmSubOpen(s.id), empty: 'No responses yet.',
      filters: [{ k: 'st', l: 'Status', o: ['new', 'reviewed', 'archived'], get: s => s.status }],
      cols: [{ k: 'created', l: 'Received', sv: s => s.created, r: s => fmtDT(s.created), x: s => fmtDT(s.created) }, ...qs.map(q => ({ k: 'q_' + q.id, l: q.label, r: s => esc(String(val(s, q.id)).slice(0, 60)), x: s => String(val(s, q.id)) })), { k: 'st', l: 'Status', r: s => spill(capWords(s.status), s.status === 'new' ? 'info' : s.status === 'reviewed' ? 'ok' : 'mute'), x: s => s.status }, { k: 'res', l: 'Result', r: res }] }));
}
ACT['frm.csv'] = el => { const f = frmOf(el.dataset.id); apiAct(() => hrDownload('/forms/' + f.id + '/submissions.csv', (f.title.replace(/[^a-z0-9]+/gi, '-') || 'form') + '-responses.csv'), { render: false }); };
function frmSubOpen(sid) {
  openDrawer(() => {
    const s = DB.get('formSubs', sid); if (!s) return null; const w = frmW();
    const rows = (s.data || []).map(d => [esc(d.label), Array.isArray(d.value) ? esc(d.value.join(', ')) : typeof d.value === 'boolean' ? (d.value ? 'Yes' : 'No') : esc(String(d.value))]);
    return { title: 'Response · ' + fmtDT(s.created), body: `<div class="row wrap" style="margin-bottom:12px">${spill(capWords(s.status), s.status === 'new' ? 'info' : s.status === 'reviewed' ? 'ok' : 'mute')}${s.result && s.result.lead_id ? `<a class="btn sm" href="#/crm/leads?l=${s.result.lead_id}" data-act="ov.close">View Lead</a>` : ''}${s.result && s.result.ticket_id ? `<a class="btn sm" href="#/cx/tickets?t=${s.result.ticket_id}" data-act="ov.close">View Ticket</a>` : ''}</div>${s.result && s.result.error ? pplNote('flag', 'The form could not finish its action for this response: ' + esc(s.result.error) + '. The answers are kept here.') : ''}${kv(rows)}`,
      foot: w ? `<button class="btn" data-act="frm.sub.del" data-id="${sid}">${icon('trash', 'sm')} Delete</button>${s.status !== 'reviewed' ? `<button class="btn primary" data-act="frm.sub.st" data-id="${sid}" data-s="reviewed">Mark Reviewed</button>` : ''}${s.status !== 'archived' ? `<button class="btn" data-act="frm.sub.st" data-id="${sid}" data-s="archived">Archive</button>` : ''}` : '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
ACT['frm.sub.st'] = el => { const s = DB.get('formSubs', el.dataset.id); apiAct(() => API.patch('/forms/' + s.formId + '/submissions/' + s.id, { status: el.dataset.s }), { reload: ['formSubs', 'forms'], ok: 'Saved' }); };
ACT['frm.sub.del'] = el => { const s = DB.get('formSubs', el.dataset.id); confirmDlg('Delete this response? This cannot be undone.', () => { closeAllOverlays(); apiAct(() => API.del('/forms/' + s.formId + '/submissions/' + s.id), { reload: ['formSubs', 'forms'], ok: 'Response deleted' }); }, { title: 'Delete response', yes: 'Delete', danger: true }); };

/* ---------- the public page: #/f/form/<slug> ---------- */
const PUBFORM = { slug: '', info: null, sent: null };
function publicBuiltForm(slug) {
  if (PUBFORM.slug !== slug) { PUBFORM.slug = slug; PUBFORM.info = null; PUBFORM.sent = null; fetch(API_BASE + '/public/forms/' + encodeURIComponent(slug)).then(async r => { const d = await r.json().catch(() => null); PUBFORM.info = r.ok ? d : { error: true }; }).catch(() => { PUBFORM.info = { error: true }; }).then(() => render()); }
  if (PUBFORM.sent) return publicShell(card('Thank you', `<p style="white-space:pre-wrap">${esc(PUBFORM.sent)}</p>`), '');
  const i = PUBFORM.info; if (!i) return publicShell('<p class="muted">Loading…</p>', '');
  if (i.error) return publicShell(card('Form unavailable', '<p>This form link is not valid or the form is not open. Please ask for the current link.</p>'), '');
  if (i.closed) return publicShell(card(esc(i.title), `<p>${esc(i.message)}</p>`), '');
  return publicShell(`<div class="card white"><h2 style="font-size:24px;letter-spacing:-.02em;margin-bottom:6px">${esc(i.title)}</h2>${i.description ? `<p class="muted" style="margin-bottom:16px;white-space:pre-wrap">${esc(i.description)}</p>` : ''}${frmFormBody(i, 'pf')}<div style="position:absolute;left:-9999px" aria-hidden="true"><input id="pf-website" tabindex="-1" autocomplete="off"></div><p style="margin-top:16px"><button class="btn primary" data-act="pubform.submit">${esc(i.submit_label || 'Submit')}</button></p></div>`, '');
}
ACT['pubform.submit'] = el => {
  const i = PUBFORM.info; if (!i || !$('#pfform')) return; const v = readForm($('#pfform'), frmUiFields(i.fields)); if (!v) { toast('Please check the highlighted answers.', 'warn'); return; }
  el.disabled = true;
  fetch(API_BASE + '/public/forms/' + encodeURIComponent(PUBFORM.slug) + '/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answers: v, website: ($('#pf-website') || {}).value || undefined }) })
    .then(async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new Error((d && (Array.isArray(d.message) ? d.message[0] : d.message)) || 'Could not send'); PUBFORM.sent = d.message || 'Thank you. We have received your response.'; render(); }).catch(e => { el.disabled = false; toast(e.message, 'bad'); });
};

/* ---------- the Forms tab in each module ---------- */
const FORM_AREAS = {
  crm: ['Sales & CRM', () => tabs('crm', withForms(CRM_TABS), 'forms')], inventory: ['Property Inventory', () => tabs('inventory', withForms(INV_TABS), 'forms')], cx: ['Customer Experience', () => tabs('cx', withForms(CX_TABS), 'forms')],
  work: ['Tasks & Projects', () => workTabs('forms')], hr: ['HR', () => seg(HR_TABS(), 'forms', { base: 'hr' })], learning: ['Learning', () => seg(LND_TABS(), 'forms', { base: 'learning' })],
  finance: ['Tri-Pay', () => seg(FIN_TABS(), 'forms', { base: 'finance' })], performance: ['Performance', () => seg(PRF_TABS(), 'forms', { base: 'performance' })],
  accounting: ['Accounting', () => tabs('accounting', accTabs(), 'forms')], reports: ['Department Reports', () => tabs('reports', RPT_TABS(), 'forms')], library: ['Documents', () => tabs('library', withForms(LIB_TABS), 'forms')],
};
Object.entries(FORM_AREAS).forEach(([mod, [title, bar]]) => {
  const page = PAGES[mod]; PAGES[mod] = (parts, q) => parts[0] === 'forms' && perm('forms', 'view') ? formsModulePage({ mod, title, bar }) : page(parts, q);
  const needs = NEEDS[mod]; NEEDS[mod] = (parts, q) => { const n = needs ? needs(parts, q) || [] : []; return parts[0] === 'forms' ? n.concat(['forms', 'users']) : n; };
});
