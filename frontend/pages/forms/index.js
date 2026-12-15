'use strict';
/* Form builder: build a form for any module, publish it on a public link, read the responses.
   Public page: #/f/form/<slug>.  Builder: #/forms/<id>.  Responses: #/forms/<id>/responses.  Each module has a Forms tab. */

const FORM_MODULES = { general: 'General', crm: 'Sales & CRM', cx: 'Customer Experience', hr: 'HR', realtors: 'TARP Network', inventory: 'Property Inventory', work: 'Tasks & Projects', learning: 'Learning', finance: 'Tri-Pay', performance: 'Performance', accounting: 'Accounting', reports: 'Department Reports', chat: 'Tri-Connect', admin: 'Admin' };
const FIELD_KINDS = [['text', 'Short Text', 'edit'], ['textarea', 'Long Text', 'file'], ['email', 'Email', 'mail'], ['phone', 'Phone', 'phone'], ['number', 'Number', 'calc'], ['date', 'Date', 'calendar'], ['select', 'Dropdown', 'filter'], ['radio', 'Choose One', 'target'], ['checkboxes', 'Choose Several', 'check'], ['checkbox', 'Tick Box', 'check'], ['linear_scale', 'Linear Scale', 'target'], ['file_upload', 'File Upload', 'download'], ['heading', 'Heading', 'tag'], ['paragraph', 'Note', 'file'], ['section', 'Section', 'layers'], ['page_break', 'Page Break', 'arrowur']];
/* Shown, never answered. */
const FRM_DISPLAY = ['heading', 'paragraph', 'section', 'page_break'];
const FRM_GRADED = ['select', 'radio', 'checkboxes', 'text', 'number', 'linear_scale'];
/* The choices a later question's condition can compare with. */
const frmChoices = q => q && (q.options && q.options.length ? q.options : q.type === 'checkbox' ? [['yes', 'Ticked'], ['no', 'Not ticked']] : q.type === 'linear_scale' && q.scale ? Array.from({ length: q.scale.max - q.scale.min + 1 }, (_, i) => String(q.scale.min + i)) : null);
const FIELD_LABEL = Object.fromEntries(FIELD_KINDS.map(k => [k[0], k[1]]));
const LEAD_LINKS = [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['budget', 'Budget (₦)'], ['property_interest', 'Estate of interest'], ['location', 'Location'], ['ready', 'Ready for inspection now?']];
const TICKET_LINKS = [['subject', 'Subject'], ['description', 'Description'], ['client_name', 'Client name'], ['client_phone', 'Client phone'], ['client_email', 'Client email']];
const FORM_ACTIONS = [['none', 'Just keep the responses'], ['crm_lead', 'Create a lead in Sales & CRM'], ['cx_ticket', 'Open a ticket in Customer Experience']];
const FRM_OPS = [['is', 'is'], ['is_not', 'is not'], ['contains', 'contains'], ['gt', 'is more than'], ['lt', 'is less than'], ['is_empty', 'is empty'], ['not_empty', 'is filled in']];
const FRM_OP_LABEL = Object.fromEntries(FRM_OPS);
const FRM_PIXEL_EVENTS = [['Lead', 'Lead (someone enquired)'], ['CompleteRegistration', 'Complete registration'], ['Contact', 'Contact'], ['Schedule', 'Schedule (booked a visit)'], ['SubmitApplication', 'Submit application'], ['Subscribe', 'Subscribe'], ['ViewContent', 'View content']];
const frmNeedsValue = op => !['is_empty', 'not_empty'].includes(op);
const frmRuleText = (f, r) => { const q = f.fields.find(x => x.id === r.field); return (q ? q.label : r.field) + ' ' + (FRM_OP_LABEL[r.op] || r.op) + (frmNeedsValue(r.op) ? ' "' + (['yes', 'no'].includes(r.value) && q && q.type === 'checkbox' ? (r.value === 'yes' ? 'Ticked' : 'Not ticked') : r.value) + '"' : ''); };
const frmW = () => perm('forms', 'manage') && !readOnlyUser();
const withForms = items => perm('forms', 'view') ? items.concat([{ k: 'forms', l: 'Forms' }]) : items;
/* The short, readable address: the site, /form/, then the link word (editable on each form). */
const frmLink = slug => API_BASE + '/form/' + slug;
const FRM_STATUS = { draft: ['Draft', 'warn'], published: ['Published', 'ok'], closed: ['Closed', 'mute'] };

COLL.forms = async () => (await API.list('/forms')).map(f => ({ id: f.id, title: f.title, module: f.module, slug: f.slug, status: f.status, desc: f.description || '', fields: f.fields || [], settings: f.settings || {}, count: f.submission_count || 0, by: f.created_by_name || '', created: ms(f.created_at), updated: ms(f.updated_at) }));
let FRM_ID = '';
COLL.formSubs = async () => { const id = ROUTE.parts[1]; FRM_ID = id; return id ? (await API.list('/forms/' + id + '/submissions')).map(s => ({ id: s.id, formId: id, data: s.data || [], result: s.result || null, status: s.status, created: ms(s.created_at), score: s.score == null ? null : Number(s.score), max: s.max_score == null ? null : Number(s.max_score) })) : []; };
NEEDS.forms = parts => { if (parts[1] === 'responses') { if (FRM_ID !== parts[0]) DB.invalidate('formSubs'); return ['forms', 'users', 'formSubs']; } return ['forms', 'users']; };

/* ---------- the list of forms in one module (the Forms tab) ---------- */
function formsPanel(mod) {
  const list = DB.q('forms').filter(f => f.module === mod).sort(by(f => f.updated, -1));
  const tiles = sgTiles([{ ic: 'file', title: 'Forms', value: list.length, sub: 'For ' + FORM_MODULES[mod] }, { cls: 'lime', ic: 'check', title: 'Published', value: list.filter(f => f.status === 'published').length, sub: 'Open on a public link' }, { ic: 'inbox', title: 'Responses', value: sum(list, f => f.count), sub: 'Kept for review' }, { cls: 'dark', ic: 'clock', title: 'Drafts', value: list.filter(f => f.status === 'draft').length, sub: 'Not yet published' }]);
  const rows = () => list;
  return tiles + sgBanner('link', 'Build any form your team needs, publish it on a link, and read the responses here. A form can also <b>create a lead</b> or <b>open a ticket</b> from each response.', frmW() ? `<button class="btn primary" data-act="frm.new" data-mod="${mod}">${icon('plus', 'sm')} New Form</button>` : '')
    + table({ id: 'forms-' + mod, title: 'Forms', rows, ph: 'Search forms', sort: { k: 'updated', dir: -1 }, onRow: f => go('forms/' + f.id), empty: 'No forms yet. Press New Form to build one.',
      cols: [{ k: 'title', l: 'Form', r: f => `<div class="cellmain"><b>${esc(f.title)}</b><span>${f.fields.filter(x => !FRM_DISPLAY.includes(x.type)).length} questions${f.settings.action === 'crm_lead' ? ' · creates a lead' : f.settings.action === 'cx_ticket' ? ' · opens a ticket' : ''}</span></div>`, x: f => f.title },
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
      cols: [{ k: 'title', l: 'Form', r: f => `<div class="cellmain"><b>${esc(f.title)}</b><span>${f.fields.filter(x => !FRM_DISPLAY.includes(x.type)).length} questions</span></div>`, x: f => f.title },
        { k: 'module', l: 'Area', r: f => esc(FORM_MODULES[f.module] || f.module), x: f => FORM_MODULES[f.module] || f.module },
        { k: 'status', l: 'Status', r: f => spill(FRM_STATUS[f.status][0], FRM_STATUS[f.status][1]), x: f => FRM_STATUS[f.status][0] }, { k: 'count', l: 'Responses', num: true },
        { k: 'updated', l: 'Changed', sv: f => f.updated, r: f => ago(f.updated), x: f => fmtDate(isoDate(f.updated)) },
        { k: 'a', l: '', r: f => `<button class="btn sm ghost" data-act="frm.copylink" data-slug="${f.slug}" ${f.status === 'published' ? '' : 'disabled title="Publish the form to get a link"'}>${icon('share', 'sm')} Copy Link</button>` }] }));
}
const frmOf = id => DB.get('forms', id);
const frmNotFound = () => pageHead({ title: 'Form Not Found' }) + card('', '<p>This form does not exist or was deleted.</p><p style="margin-top:12px"><a class="btn" href="#/home">Back</a></p>');
const frmTabs = (f, cur) => `<nav class="tabs" aria-label="Form sections"><a href="#/forms/${f.id}" class="${cur === 'build' ? 'on' : ''}">Build</a><a href="#/forms/${f.id}/responses" class="${cur === 'responses' ? 'on' : ''}">Responses<span class="n">${f.count}</span></a></nav>`;
const frmQ = f => f.fields.filter(x => !FRM_DISPLAY.includes(x.type));
const frmLinks = f => f.settings.action === 'crm_lead' ? LEAD_LINKS : f.settings.action === 'cx_ticket' ? TICKET_LINKS : [];

function frmBuilder(id) {
  const f = frmOf(id); if (!f) return frmNotFound(); const w = frmW();
  const [stL, stT] = FRM_STATUS[f.status]; const links = frmLinks(f);
  const rows = f.fields.map((x, i) => {
    const kind = FIELD_KINDS.find(k => k[0] === x.type) || FIELD_KINDS[0];
    const sub = [FIELD_LABEL[x.type], x.type === 'page_break' ? 'Starts page ' + (f.fields.slice(0, i + 1).filter(y => y.type === 'page_break').length + (f.fields[0] && f.fields[0].type === 'page_break' ? 0 : 1)) : '', x.type === 'linear_scale' && x.scale ? x.scale.min + ' to ' + x.scale.max + (x.scale.min_label || x.scale.max_label ? ' (' + [x.scale.min_label, x.scale.max_label].filter(Boolean).join(' → ') + ')' : '') : '', x.type === 'file_upload' ? ({ image: 'Pictures only', document: 'Documents only', any: 'Any allowed file' }[(x.file || {}).kinds || 'any']) + ' · up to ' + ((x.file || {}).max_mb || 10) + ' MB' : '', x.required ? 'Required' : '', x.points && x.correct && x.correct.length ? x.points + (x.points === 1 ? ' point' : ' points') + ' · answer: ' + x.correct.join(' / ') : '', ['section', 'page_break'].includes(x.type) && x.help ? x.help : '', x.options && x.options.length ? x.options.join(' · ') : '', x.map ? 'Linked to ' + ((links.find(l => l[0] === x.map) || [])[1] || x.map) : '', x.show_if && x.show_if.rules && x.show_if.rules.length ? 'Shown only if ' + x.show_if.rules.map(r => frmRuleText(f, r)).join(x.show_if.match === 'any' ? ' or ' : ' and ') : ''].filter(Boolean).join(' · ');
    return lrow({ ic: kind[2], title: esc(x.label), sub: esc(sub), right: w ? `<button class="iconbtn" data-act="frm.up" data-id="${id}" data-i="${i}" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="iconbtn" data-act="frm.down" data-id="${id}" data-i="${i}" aria-label="Move down" ${i === f.fields.length - 1 ? 'disabled' : ''}>↓</button><button class="iconbtn" data-act="frm.edit" data-id="${id}" data-i="${i}" aria-label="Edit">${icon('edit', 'sm')}</button><button class="iconbtn" data-act="frm.dupq" data-id="${id}" data-i="${i}" aria-label="Duplicate" title="Duplicate">${icon('layers', 'sm')}</button><button class="iconbtn" data-act="frm.delq" data-id="${id}" data-i="${i}" aria-label="Remove">${icon('trash', 'sm')}</button>` : '' });
  }).join('');
  const adders = w ? `<div class="tagrow" style="margin-top:14px">${FIELD_KINDS.map(k => `<button class="btn sm" data-act="frm.add" data-id="${id}" data-t="${k[0]}">${icon('plus', 'sm')} ${k[1]}</button>`).join('')}</div>` : '';
  const status = w ? (f.status === 'published' ? `<button class="btn" data-act="frm.status" data-id="${id}" data-s="draft">Unpublish</button><button class="btn" data-act="frm.status" data-id="${id}" data-s="closed">Close Form</button>` : `<button class="btn primary" data-act="frm.status" data-id="${id}" data-s="published">${icon('check', 'sm')} ${f.status === 'closed' ? 'Reopen' : 'Publish'}</button>`) : '';
  const url = frmLink(f.slug);
  const share = `<div class="sg-url" style="word-break:break-all">${esc(url)}</div>${f.status === 'published' ? '' : `<p class="small muted" style="margin-top:6px">The link starts working when the form is published. ${f.status === 'closed' ? 'This form is closed.' : 'It is a draft now.'}</p>`}<div class="row wrap" style="margin-top:10px"><button class="btn" data-act="frm.copylink" data-slug="${f.slug}">${icon('share', 'sm')} Copy Link</button>${f.status === 'published' ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${icon('arrowur', 'sm')} Open</a>` : ''}${w ? `<button class="btn" data-act="frm.slug" data-id="${id}">${icon('edit', 'sm')} Change Link</button>` : ''}</div>${f.status === 'published' ? `<div class="sg-qr" style="margin-top:14px">${qrSvg(url, 4)}</div>` : ''}`;
  const set = f.settings; const notify = (set.notify_user_ids || []).map(u => userName(u)).join(', ');
  return sgPage('forms', pageHead({ title: esc(f.title), sub: `${FORM_MODULES[f.module]} · ${spill(stL, stT)}`, acts: `<a class="btn" href="#/forms/${id}/responses">${icon('inbox', 'sm')} Responses (${f.count})</a><button class="btn" data-act="frm.preview" data-id="${id}">${icon('eye', 'sm')} Preview</button>${status}` }) + frmTabs(f, 'build')
    + `<div class="grid g21" style="align-items:start"><div class="stack">${card('Questions', (rows || emptyState('No questions yet. Add the first one below.', 'file')) + adders, { ic: 'edit' })}</div>
    <div class="stack">${card('Form Link', share, { ic: 'share' })}
    ${frmEmbedCard(f)}
    ${frmBrandCard(f, w)}
    ${frmWaCard(f, w)}
    ${frmQuizCard(f, w)}
    ${card('Settings', kv([['Name', esc(f.title)], ['Area', esc(FORM_MODULES[f.module])], ['Description', esc(f.desc || '—')], ['Button says', esc(set.submit_label || 'Submit')], ['After sending', esc(set.success_message || 'Thank you. We have received your response.')], ['Each response', esc((FORM_ACTIONS.find(a => a[0] === (set.action || 'none')) || [])[1])], ['Tell', esc(notify || 'The person who built it')]]), { ic: 'settings', acts: w ? `<button class="btn sm" data-act="frm.settings" data-id="${id}">${icon('edit', 'sm')} Change</button>` : '' })}
    ${frmAfterCard(f, w)}
    ${w ? card('Danger Zone', `<div class="row wrap"><button class="btn" data-act="frm.dup" data-id="${id}">${icon('layers', 'sm')} Duplicate Form</button><button class="btn" data-act="frm.del" data-id="${id}">${icon('trash', 'sm')} Delete Form</button></div><p class="small muted" style="margin-top:8px">Deleting a form closes its link. Its responses are kept.</p>`, { ic: 'shield' }) : ''}</div></div>`);
}

/* ---------- the link: a readable word, editable by the people who manage forms ---------- */
ACT['frm.slug'] = el => {
  const f = frmOf(el.dataset.id); const pre = API_BASE + '/form/';
  openForm({ title: 'Change The Form Link', fields: [{ n: 'slug', l: 'Link word', req: true, ph: 'site-visit-booking', hint: 'The full link will be <b>' + esc(pre) + '</b>… Use small letters, numbers and single dashes (3 to 60 characters). The link stays the same when you rename the form; only this changes it.', vf: v => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && v.length >= 3 && v.length <= 60 ? '' : 'Use small letters, numbers and single dashes, 3 to 60 characters, for example site-visit-booking' },
    { t: 'html', html: '<p class="small" style="color:#9a6700">Changing the link stops the old one from working. Anything already shared with it (WhatsApp messages, flyers, QR codes, website buttons) must be updated.</p>' }],
    vals: { slug: f.slug }, submit: 'Save Link', onSubmit: v => { const slug = String(v.slug).trim().toLowerCase(); if (slug === f.slug) return; frmSave(f.id, { slug }, 'Link changed'); } });
};

/* ---------- branding (look and feel) ---------- */
const FRM_COLOURS = { page_bg: '#f3f6f4', card_bg: '#ffffff', header_bg: '#ffffff', title_color: '#14231a', section_color: '#14231a', question_color: '#14231a', text_color: '#14231a', button_bg: '#008C38', button_color: '#ffffff' };
const frmPick = (arr, cur) => arr.some(a => a[0] === cur) || cur === undefined ? arr : [[cur, cur + ' (current)'], ...arr];
function frmBrandCard(f, w) {
  const t = f.settings.theme || {}; const has = Object.keys(t).some(k => t[k] != null && t[k] !== '');
  return card('Look & Branding', kv([['Banner picture', t.header_image ? esc(t.header_image.file_name || 'Added') : 'None'], ['Logo', t.logo ? esc(t.logo.file_name || 'Added') : 'None'], ['Colours', ['page_bg', 'card_bg', 'header_bg', 'button_bg'].some(k => t[k]) ? ['page_bg', 'card_bg', 'header_bg', 'button_bg'].filter(k => t[k]).map(k => `<span title="${esc(k)}" style="display:inline-block;width:14px;height:14px;border-radius:4px;border:1px solid #0002;background:${esc(t[k])};vertical-align:middle"></span>`).join(' ') : 'Standard'], ['Font', esc((FRM_FONTS.find(x => x[0] === (t.font || '')) || FRM_FONTS[0])[1])]])
    + `<div class="row wrap" style="margin-top:10px">${w ? `<button class="btn sm" data-act="frm.brand" data-id="${f.id}">${icon('edit', 'sm')} Branding</button>` : ''}<button class="btn sm" data-act="frm.preview" data-id="${f.id}">${icon('eye', 'sm')} Preview</button>${w && has ? `<button class="btn sm" data-act="frm.brand.reset" data-id="${f.id}">Remove Branding</button>` : ''}</div><p class="small muted" style="margin-top:8px">Add a banner and logo, choose colours, fonts and button style. The preview shows the form just as people will see it.</p>`, { ic: 'palette' in ICONS ? 'palette' : 'edit' });
}
const frmBrandFields = t => {
  const colour = (n, l) => ({ n, l, t: 'color', half: true });
  return [
    { t: 'sep', l: 'Banner picture' },
    { n: 'hdr', l: 'Banner picture', t: 'file', max: 6000000, accept: 'image/png,image/jpeg,image/gif,image/webp', hint: t.header_image ? 'Current: ' + esc(t.header_image.file_name || 'a picture') + '. Choose another to replace it.' : 'PNG, JPG, GIF or WebP, up to 6 MB. A wide picture works best.' },
    { n: 'hdr_rm', l: 'Remove the banner picture', t: 'check', show: v => !!t.header_image && !v.hdr },
    { n: 'hdr_h', l: 'Banner height (pixels)', t: 'number', half: true, min: 60, hint: '60 to 500' }, { n: 'hdr_fit', l: 'Picture fills the banner by', t: 'select', blank: false, half: true, o: [['cover', 'Filling it (edges may be cut)'], ['contain', 'Showing all of it']] },
    { n: 'hdr_pos', l: 'Keep this part of the picture in view', t: 'select', blank: false, half: true, o: [['center', 'Middle'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']] },
    { t: 'sep', l: 'Logo' },
    { n: 'logo', l: 'Logo', t: 'file', max: 3000000, accept: 'image/png,image/jpeg,image/gif,image/webp', hint: t.logo ? 'Current: ' + esc(t.logo.file_name || 'a picture') + '. Choose another to replace it.' : 'PNG, JPG, GIF or WebP, up to 3 MB. A transparent PNG looks best.' },
    { n: 'logo_rm', l: 'Remove the logo', t: 'check', show: v => !!t.logo && !v.logo },
    { n: 'logo_size', l: 'Logo height (pixels)', t: 'number', half: true, min: 20, hint: '20 to 240' }, { n: 'logo_align', l: 'Logo position', t: 'select', blank: false, half: true, o: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] },
    { n: 'logo_over', l: 'Place the logo on top of the banner picture', t: 'check' },
    { t: 'sep', l: 'Colours' },
    colour('page_bg', 'Page background'), colour('card_bg', 'Form background'), colour('header_bg', 'Header background'), colour('title_color', 'Title'), colour('section_color', 'Section headings'), colour('question_color', 'Questions'), colour('text_color', 'Other text'),
    colour('button_bg', 'Button'), colour('button_color', 'Button text'),
    { t: 'sep', l: 'Text' },
    { n: 'font', l: 'Font', t: 'select', blank: false, half: true, o: FRM_FONTS.map(x => [x[0], x[1]]) },
    { n: 'font_size', l: 'Text size', t: 'select', blank: false, half: true, o: [[14, 'Small'], [16, 'Normal'], [18, 'Large'], [20, 'Extra large']] },
    { n: 'title_size', l: 'Title size', t: 'select', blank: false, half: true, o: [[22, 'Small'], [28, 'Normal'], [34, 'Large'], [44, 'Extra large']] },
    { n: 'section_size', l: 'Section heading size', t: 'select', blank: false, half: true, o: [[18, 'Small'], [22, 'Normal'], [28, 'Large'], [34, 'Extra large']] },
    { n: 'question_size', l: 'Question size', t: 'select', blank: false, half: true, o: [[14, 'Small'], [16, 'Normal'], [18, 'Large'], [22, 'Extra large']] },
    { t: 'sep', l: 'Button and layout' },
    { n: 'button_style', l: 'Button style', t: 'select', blank: false, half: true, o: [['solid', 'Filled'], ['outline', 'Outline']] }, { n: 'button_radius', l: 'Button corners', t: 'select', blank: false, half: true, o: [[0, 'Square'], [6, 'Slightly rounded'], [10, 'Rounded'], [24, 'Pill']] },
    { n: 'button_align', l: 'Button position', t: 'select', blank: false, half: true, o: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right'], ['full', 'Full width']] },
    { n: 'width', l: 'Form width', t: 'select', blank: false, half: true, o: [[520, 'Narrow'], [640, 'Standard'], [800, 'Wide'], [960, 'Extra wide']] }, { n: 'radius', l: 'Form corners', t: 'select', blank: false, half: true, o: [[0, 'Square'], [6, 'Slightly rounded'], [10, 'Rounded'], [16, 'Very rounded']] },
  ];
};
const frmBrandVals = t => ({ hdr_h: t.header_height || 160, hdr_fit: t.header_fit || 'cover', hdr_pos: t.header_position || 'center', logo_size: t.logo_size || 56, logo_align: t.logo_align || 'left', logo_over: !!t.logo_over_header,
  ...Object.fromEntries(Object.keys(FRM_COLOURS).map(k => [k, t[k] || FRM_COLOURS[k]])), font: t.font || '', font_size: t.font_size || 16, title_size: t.title_size || 28, section_size: t.section_size || 22, question_size: t.question_size || 16,
  button_style: t.button_style || 'solid', button_radius: t.button_radius != null ? t.button_radius : 10, button_align: t.button_align || 'left', width: t.width || 640, radius: t.radius != null ? t.radius : 10 });
/* The saved look from what the branding window holds. A colour left at its standard value is not saved, so the form keeps taking the page's own look there. */
function frmThemeFrom(v, cur) {
  const t = {};
  const pic = (key, fileKey, rm) => { if (v[fileKey]) t[key] = { data: v[fileKey], name: v[fileKey + '_name'] }; else if (cur[key] && !v[rm]) t[key] = cur[key]; };
  pic('header_image', 'hdr', 'hdr_rm'); pic('logo', 'logo', 'logo_rm');
  if (t.header_image) { t.header_height = Math.min(500, Math.max(60, Number(v.hdr_h) || 160)); t.header_fit = v.hdr_fit; t.header_position = v.hdr_pos; }
  if (t.logo) { t.logo_size = Math.min(240, Math.max(20, Number(v.logo_size) || 56)); t.logo_align = v.logo_align; if (t.header_image && v.logo_over) t.logo_over_header = true; }
  Object.keys(FRM_COLOURS).forEach(k => { if (v[k] && String(v[k]).toLowerCase() !== FRM_COLOURS[k].toLowerCase()) t[k] = v[k]; });
  if (v.font) t.font = v.font;
  [['font_size', 16], ['title_size', 28], ['section_size', 22], ['question_size', 16], ['button_radius', 10], ['width', 640], ['radius', 10]].forEach(([k, d]) => { const n = Number(v[k === 'width' ? 'width' : k]); if (Number.isFinite(n) && n !== d) t[k] = n; });
  if (v.button_style && v.button_style !== 'solid') t.button_style = v.button_style; if (v.button_align && v.button_align !== 'left') t.button_align = v.button_align;
  return t;
}
let FRM_BRAND = null;
ACT['frm.brand'] = el => {
  const f = frmOf(el.dataset.id); const cur = f.settings.theme || {}; const fields = frmBrandFields(cur); FRM_BRAND = { f, cur, fields };
  openForm({ title: 'Look & Branding', wide: true, fields, vals: frmBrandVals(cur), submit: 'Save Branding',
    extra: `<button class="btn" type="button" data-act="frm.brand.preview">${icon('eye', 'sm')} Preview</button><button class="btn" type="button" data-act="frm.brand.defaults">Reset Colours</button>`,
    onSubmit: v => { apiAct(async () => {
      const t = frmThemeFrom(v, cur);
      for (const k of ['header_image', 'logo']) { if (t[k] && t[k].data) t[k] = { file_ref: await finUpload(t[k].data, t[k].name) }; else if (t[k]) t[k] = { file_id: t[k].file_id }; }
      return API.patch('/forms/' + f.id, { settings: { theme: Object.keys(t).length ? t : null } }); }, { reload: ['forms'], ok: 'Branding saved' }); } });
};
ACT['frm.brand.preview'] = () => { if (!FRM_BRAND) return; const v = readForm($('#ovform'), FRM_BRAND.fields, true) || {}; const t = frmThemeFrom(v, FRM_BRAND.cur); frmShowPreview(FRM_BRAND.f, t); };
ACT['frm.brand.defaults'] = () => { if (!FRM_BRAND) return; const root = $('#ovform'); Object.entries(FRM_COLOURS).forEach(([k, d]) => { const i = root.querySelector('[name="' + k + '"]'); if (i) i.value = d; }); toast('Colours set back to standard. Save to keep them.'); };
ACT['frm.brand.reset'] = el => { const f = frmOf(el.dataset.id); confirmDlg('Remove all branding from this form? It goes back to the plain look. The pictures are deleted.', () => frmSave(f.id, { settings: { theme: null } }, 'Branding removed'), { title: 'Remove branding', yes: 'Remove', danger: true }); };

/* ---------- WhatsApp ---------- */
function frmWaCard(f, w) {
  const a = f.settings.whatsapp || {}; const on = !!frmWaNumber(a.number);
  return card('WhatsApp', kv([['Number', on ? esc(a.number) : 'Not set'], ['Chat button on the form', on && a.show_button ? esc(a.button_label || 'Chat with us on WhatsApp') : 'Off'], ['After sending', on && a.redirect ? 'Opens WhatsApp after ' + (a.delay != null ? a.delay : 3) + ' seconds' : 'Stays on the thank-you message'], ['Message', a.message ? '<span style="white-space:pre-wrap">' + esc(a.message) + '</span>' : '—']])
    + (w ? `<div class="row wrap" style="margin-top:10px"><button class="btn sm" data-act="frm.wa" data-id="${f.id}">${icon('edit', 'sm')} ${on ? 'Change' : 'Set Up'}</button></div>` : '') + '<p class="small muted" style="margin-top:8px">Add a WhatsApp chat button, or send people to WhatsApp after they send the form, with the message already typed for them.</p>', { ic: 'phone' });
}
ACT['frm.wa'] = el => {
  const f = frmOf(el.dataset.id); const a = f.settings.whatsapp || {};
  const tokens = frmQ(f).map(q => `<code>{${esc(q.id)}}</code> ${esc(q.label)}`).join(' · ');
  openForm({ title: 'WhatsApp', wide: true, fields: [
    { n: 'number', l: 'WhatsApp number', t: 'tel', ph: '0803 123 4567', hint: 'The number people chat with. Nigerian numbers can start with 0 or +234. Leave empty to switch WhatsApp off for this form.' },
    { n: 'show', l: 'Show a "Chat on WhatsApp" button on the form', t: 'check' }, { n: 'label', l: 'Button says', ph: 'Chat with us on WhatsApp', show: v => v.show },
    { n: 'redirect', l: 'Open WhatsApp after the form is sent', t: 'check' }, { n: 'delay', l: 'Wait before opening (seconds)', t: 'select', blank: false, o: [0, 2, 3, 5, 10].map(n => [n, n === 0 ? 'Straight away' : n + ' seconds']), show: v => v.redirect },
    { n: 'message', l: 'Message already typed in WhatsApp', t: 'textarea', ph: 'Hello Triconna, I am {name}. I just filled in {form}.', hint: 'Use <code>{form}</code> for the form name' + (tokens ? ' and these for what the person answered: ' + tokens : '') + '. On the form button, answers are empty because nobody has answered yet.' },
    { t: 'html', html: '<p class="small muted">If an <b>Answer Rule</b> below sends someone to another link, that link wins. Otherwise WhatsApp comes before the ordinary redirect.</p>' }],
    vals: { number: a.number || '', show: !!a.show_button, label: a.button_label || '', redirect: !!a.redirect, delay: a.delay != null ? a.delay : 3, message: a.message || '' }, submit: 'Save',
    onSubmit: v => { const number = String(v.number || '').trim();
      if (!number) return frmSave(f.id, { settings: { whatsapp: null } }, 'WhatsApp switched off');
      if (!frmWaNumber(number)) { toast('Enter the full phone number, for example 0803 123 4567 or +234 803 123 4567.', 'warn'); return false; }
      frmSave(f.id, { settings: { whatsapp: { number, show_button: !!v.show, button_label: v.label || '', redirect: !!v.redirect, ...(v.redirect ? { delay: Number(v.delay) || 0 } : {}), message: v.message || '' } } }, 'WhatsApp saved'); } });
};

/* ---------- quiz ---------- */
function frmQuizCard(f, w) {
  const q = f.settings.quiz || {}; const on = !!q.enabled; const marked = f.fields.filter(x => x.correct && x.correct.length && x.points);
  return card('Quiz', kv([['Quiz', on ? 'On' : 'Off'], ...(on ? [['Marked questions', marked.length + ' · ' + marked.reduce((n, x) => n + x.points, 0) + ' points'], ['After sending, people see', { none: 'Nothing', score: 'Their score', score_answers: 'Score and right answers' }[q.show_result || 'score']], ['Pass mark', q.pass_percent != null ? q.pass_percent + '%' : 'None']] : [])])
    + (w ? `<div class="row wrap" style="margin-top:10px"><button class="btn sm" data-act="frm.quiz" data-id="${f.id}">${icon('edit', 'sm')} ${on ? 'Change' : 'Turn On'}</button></div>` : '') + `<p class="small muted" style="margin-top:8px">${on ? 'Edit a question to give it points and its correct answer. Scores are kept with every response.' : 'Turn the form into a quiz or assessment: set correct answers and points, and every response is marked automatically.'}</p>`, { ic: 'check' });
}
ACT['frm.quiz'] = el => {
  const f = frmOf(el.dataset.id); const q = f.settings.quiz || {};
  openForm({ title: 'Quiz Settings', fields: [{ n: 'on', l: 'This form is a quiz (responses are marked)', t: 'check' },
    { n: 'show', l: 'After sending, people see', t: 'select', blank: false, o: [['score', 'Their score'], ['score_answers', 'Their score and the right answers'], ['none', 'Nothing (only your team sees the score)']], show: v => v.on },
    { n: 'pass', l: 'Pass mark (percent)', t: 'number', min: 0, hint: 'Optional. For example 60. Leave empty for no pass mark.', show: v => v.on },
    { t: 'html', html: '<p class="small muted">After saving, edit each question you want marked: give it points and the correct answer. Add a question for the person\'s name or email so you know who sent each response. Your team sees every score under Responses.</p>' }],
    vals: { on: !!q.enabled, show: q.show_result || 'score', pass: q.pass_percent != null ? q.pass_percent : '' }, submit: 'Save',
    onSubmit: v => { const quiz = v.on ? { enabled: true, show_result: v.show, ...(v.pass !== '' && v.pass != null ? { pass_percent: Number(v.pass) } : {}) } : { enabled: false }; frmSave(f.id, { settings: { quiz } }, v.on ? 'Quiz settings saved' : 'Quiz switched off'); } });
};

/* ---------- put the form on any web page: a code to copy and paste, or a frame for pages that do not allow scripts ---------- */
function frmEmbedCard(f) {
  if (f.status !== 'published') return card('Put This Form On A Website', '<p class="small muted">Publish the form first. Then this shows a code you can copy and paste into any web page.</p>', { ic: 'share' });
  const base = API_BASE; const title = String(f.title).replace(/["<>&]/g, '');
  const script = '<div data-triop-form="' + f.slug + '"></div>\n<script src="' + base + '/embed/triop-form.js" async></script>';
  const frame = '<iframe src="' + base + '/embed/form.html?f=' + f.slug + '" style="width:100%;height:800px;border:0" title="' + title + '"></iframe>';
  return card('Put This Form On A Website', `<p class="small muted" style="margin-bottom:8px">Copy this code and paste it into the page where the form should appear. The form shows there, and what people send arrives here in Responses${f.settings.action === 'crm_lead' ? ' and as a lead in Sales & CRM' : f.settings.action === 'cx_ticket' ? ' and as a ticket in Customer Experience' : ''}.</p>
    <div class="codebox" style="white-space:pre-wrap;word-break:break-all;user-select:all">${esc(script)}</div>
    <div class="row wrap" style="margin-top:10px"><button class="btn primary" data-act="copy" data-t="${esc(script)}">${icon('copy', 'sm')} Copy Code</button><a class="btn" href="${esc(base + '/embed/form.html?f=' + f.slug)}" target="_blank" rel="noopener">${icon('eye', 'sm')} Try It On A Blank Page</a></div>
    <details style="margin-top:12px"><summary class="small" style="cursor:pointer">The page does not allow scripts? Use a frame instead</summary><div class="codebox" style="white-space:pre-wrap;word-break:break-all;user-select:all;margin-top:8px">${esc(frame)}</div><div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="copy" data-t="${esc(frame)}">${icon('copy', 'sm')} Copy Frame Code</button></div></details>
    <p class="small muted" style="margin-top:10px">Colours: the form uses the page's own font. To change the button colour, set <code>--triop-accent</code> in the page's CSS.</p>`, { ic: 'share' });
}

/* ---------- after sending: where people go next, and the Meta Pixel ---------- */
const frmTargetText = t => !t ? '' : t.type === 'file' ? 'the file "' + esc(t.file_name || 'file') + '"' : esc(t.url || '');
function frmAfterCard(f, w) {
  const set = f.settings, r = set.redirect, rules = set.redirect_rules || [], px = set.meta_pixel && set.meta_pixel.pixel_id;
  const ruleRows = rules.map((x, i) => `<div class="row" style="justify-content:space-between;gap:8px;padding:6px 0"><span class="small">If <b>${esc(frmRuleText(f, x.when))}</b>, go to ${frmTargetText(x.to)}</span>${w ? `<button class="iconbtn" data-act="frm.rule.del" data-id="${f.id}" data-i="${i}" aria-label="Remove rule">${icon('x', 'sm')}</button>` : ''}</div>`).join('');
  return card('After Sending & Tracking', kv([
    ['Send people to', r ? `<span style="word-break:break-all">${frmTargetText(r)}</span> after ${r.delay ?? 3} seconds` : 'Nowhere. They see the thank-you message.'],
    ['Depending on the answer', rules.length ? rules.length + (rules.length === 1 ? ' rule' : ' rules') : 'No rules'],
    ['Meta Pixel', px ? esc(px) + ' · ' + esc(set.meta_pixel.event || 'Lead') : 'Off'],
  ]) + (ruleRows ? `<div style="margin-top:6px">${ruleRows}</div>` : '') + (w ? `<div class="row wrap" style="margin-top:10px"><button class="btn sm" data-act="frm.redirect" data-id="${f.id}">${icon('arrowur', 'sm')} Redirect</button><button class="btn sm" data-act="frm.rule.add" data-id="${f.id}">${icon('plus', 'sm')} Answer Rule</button><button class="btn sm" data-act="frm.pixel" data-id="${f.id}">${icon('target', 'sm')} Meta Pixel</button></div>` : '')
    + '<p class="small muted" style="margin-top:8px">A redirect is optional. Use it to open a WhatsApp chat with us or a group, a booking page or a file once someone has sent the form.</p>', { ic: 'arrowur' });
}
/* A link or a file, as chosen in the redirect forms below. The file is uploaded when the form is saved. */
const frmTargetFields = (pre, cur) => [
  { n: pre + 'type', l: 'Send them to', t: 'select', blank: false, o: [['url', 'A web link (for example a WhatsApp group)'], ['file', 'A file (opens a PDF or picture)']] },
  { n: pre + 'url', l: 'Web address', ph: 'https://wa.me/234XXXXXXXXXX?text=Hello%20Triconna', hint: 'To start a WhatsApp chat with us use https://wa.me/ then our number with 234 and no + or spaces, then ?text= and the first message (spaces written as %20). A WhatsApp group link also works.', show: v => (v[pre + 'type'] || 'url') === 'url' },
  { n: pre + 'file', l: 'File', t: 'file', max: 8000000, accept: '.pdf,image/*,.doc,.docx', hint: cur && cur.file_name ? 'Current file: ' + esc(cur.file_name) + '. Choose another to replace it.' : 'PDF, picture or document, up to 8 MB.', show: v => v[pre + 'type'] === 'file' },
];
async function frmTargetOut(v, pre, cur) {
  if ((v[pre + 'type'] || 'url') === 'url') { const u = String(v[pre + 'url'] || '').trim(); if (!/^https?:\/\/\S+$/i.test(u)) throw new Error('Enter a full web address that starts with https://'); return { type: 'url', url: u }; }
  if (v[pre + 'file']) return { type: 'file', file_ref: await finUpload(v[pre + 'file'], v[pre + 'file_name']) };
  if (cur && cur.type === 'file' && cur.file_id) return { type: 'file', file_id: cur.file_id };
  throw new Error('Choose the file to send people to');
}
ACT['frm.redirect'] = el => {
  const f = frmOf(el.dataset.id); const cur = f.settings.redirect;
  openForm({ title: 'Send People Somewhere After Sending', fields: [{ n: 'on', l: 'Redirect after the form is sent', t: 'check' }, ...frmTargetFields('', cur).map(x => ({ ...x, show: v => v.on && (x.show ? x.show(v) : true) })),
    { n: 'delay', l: 'Wait before going (seconds)', t: 'select', blank: false, o: [0, 2, 3, 5, 10, 20, 30].map(n => [n, n === 0 ? 'Go straight away' : n + ' seconds']), show: v => v.on, hint: 'The thank-you message shows while they wait.' }],
    vals: { on: !!cur, type: cur ? cur.type : 'url', url: cur && cur.url || '', delay: cur && cur.delay != null ? cur.delay : 3 }, submit: 'Save',
    onSubmit: v => { apiAct(async () => { const redirect = v.on ? { ...(await frmTargetOut(v, '', cur)), delay: Number(v.delay) } : null; return API.patch('/forms/' + f.id, { settings: { redirect } }); }, { reload: ['forms'], ok: 'Saved' }); } });
};
ACT['frm.rule.add'] = el => {
  const f = frmOf(el.dataset.id); const qs = f.fields.filter(x => !FRM_DISPLAY.includes(x.type));
  if (!qs.length) return toast('Add a question first.', 'warn');
  const optsOf = id => frmChoices(qs.find(p => p.id === id)) || null;
  openForm({ title: 'Answer Rule', fields: [{ n: 'q', l: 'If the answer to…', t: 'select', req: true, blank: false, o: qs.map(x => [x.id, x.label]) }, { n: 'op', l: 'is', t: 'select', blank: false, o: FRM_OPS, half: true },
    { n: 'vs', l: 'This', t: 'select', blank: 'Choose…', o: v => optsOf(v.q) || [], show: v => frmNeedsValue(v.op || 'is') && optsOf(v.q || qs[0].id) }, { n: 'vt', l: 'This', ph: 'Type the value', show: v => frmNeedsValue(v.op || 'is') && !optsOf(v.q || qs[0].id) },
    { t: 'sep', l: 'then send them to' }, ...frmTargetFields('t_', null)], vals: { q: qs[0].id, op: 'is', t_type: 'url' }, submit: 'Add Rule',
    onSubmit: v => { apiAct(async () => {
      const val = frmNeedsValue(v.op) ? String((optsOf(v.q) ? v.vs : v.vt) || '').trim() : ''; if (frmNeedsValue(v.op) && !val) throw new Error('Say what the answer should be');
      const rule = { when: { field: v.q, op: v.op, ...(val ? { value: val } : {}) }, to: await frmTargetOut(v, 't_', null) };
      return API.patch('/forms/' + f.id, { settings: { redirect_rules: (f.settings.redirect_rules || []).concat([rule]) } }); }, { reload: ['forms'], ok: 'Rule added' }); } });
};
ACT['frm.rule.del'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; apiAct(() => API.patch('/forms/' + f.id, { settings: { redirect_rules: (f.settings.redirect_rules || []).filter((_, k) => k !== i) } }), { reload: ['forms'], ok: 'Rule removed' }); };
ACT['frm.pixel'] = el => {
  const f = frmOf(el.dataset.id); const cur = f.settings.meta_pixel || {};
  openForm({ title: 'Meta Pixel', fields: [{ n: 'id', l: 'Pixel ID', ph: 'For example 123456789012345', hint: 'In Meta Events Manager open your Pixel and copy its ID (digits only). Leave empty to switch tracking off.' },
    { n: 'event', l: 'Event to record when the form is sent', t: 'select', blank: false, o: FRM_PIXEL_EVENTS, hint: 'The pixel records that the page was opened and that this event happened. The answers people give are not sent to Meta.' }],
    vals: { id: cur.pixel_id || '', event: cur.event || 'Lead' }, submit: 'Save',
    onSubmit: v => { const id = String(v.id || '').trim(); if (id && !/^\d{5,20}$/.test(id)) { toast('The Pixel ID is the number from Meta Events Manager (digits only).', 'warn'); return false; } frmSave(f.id, { settings: { meta_pixel: id ? { pixel_id: id, event: v.event } : null } }, id ? 'Meta Pixel saved' : 'Meta Pixel switched off'); } });
};
const frmSave = (id, patch, ok) => apiAct(() => API.patch('/forms/' + id, patch), { reload: ['forms'], ok });
ACT['frm.status'] = el => { const s = el.dataset.s; frmSave(el.dataset.id, { status: s }, s === 'published' ? 'Published. The link is live.' : s === 'closed' ? 'Form closed' : 'Form is now a draft'); };
ACT['frm.up'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; if (i < 1) return; const a = f.fields.slice(); [a[i - 1], a[i]] = [a[i], a[i - 1]]; frmSave(f.id, { fields: a }); };
ACT['frm.down'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; if (i >= f.fields.length - 1) return; const a = f.fields.slice(); [a[i + 1], a[i]] = [a[i], a[i + 1]]; frmSave(f.id, { fields: a }); };
ACT['frm.delq'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; confirmDlg('Remove this question? Responses already received keep their answer.', () => frmSave(f.id, { fields: f.fields.filter((_, k) => k !== i) }, 'Question removed'), { title: 'Remove question', yes: 'Remove', danger: true }); };
ACT['frm.dupq'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; const x = { ...f.fields[i], id: frmNewId(f, f.fields[i].label), map: undefined }; const a = f.fields.slice(); a.splice(i + 1, 0, x); frmSave(f.id, { fields: a }, 'Question duplicated'); };
const frmNewId = (f, label) => { const base = (String(label || 'q').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'q$1') || 'q').slice(0, 30); let id = base, n = 2; const ids = new Set(f.fields.map(x => x.id)); while (ids.has(id)) id = base + '_' + n++; return id; };
function frmQuestionForm(f, x, type, onSave, pos) {
  const links = frmLinks(f); const choice = ['select', 'radio', 'checkboxes'].includes(type); const display = FRM_DISPLAY.includes(type);
  /* A question can depend only on the questions above it. */
  const prior = f.fields.slice(0, pos === undefined ? f.fields.length : pos).filter(q => !FRM_DISPLAY.includes(q.type));
  const optsOf = id => frmChoices(prior.find(p => p.id === id)) || null;
  const quiz = !!(f.settings.quiz && f.settings.quiz.enabled) && FRM_GRADED.includes(type);
  const cond = n => [
    { n: 'c' + n + '_f', l: n === 1 ? 'Show this question only if…' : 'and / or…', t: 'select', blank: n === 1 ? 'Always show it' : 'No second condition', o: prior.map(q => [q.id, q.label]), half: true, show: v => n === 1 || v.c1_f },
    { n: 'c' + n + '_o', l: 'The answer', t: 'select', blank: false, o: FRM_OPS, half: true, show: v => v['c' + n + '_f'] && (n === 1 || v.c1_f) },
    { n: 'c' + n + '_vs', l: 'Is', t: 'select', blank: 'Choose…', o: v => optsOf(v['c' + n + '_f']) || [], show: v => v['c' + n + '_f'] && frmNeedsValue(v['c' + n + '_o'] || 'is') && optsOf(v['c' + n + '_f']) },
    { n: 'c' + n + '_vt', l: 'Is', ph: 'Type the value to compare with', show: v => v['c' + n + '_f'] && frmNeedsValue(v['c' + n + '_o'] || 'is') && !optsOf(v['c' + n + '_f']) },
  ];
  const conds = prior.length ? [{ t: 'sep', l: 'Conditional logic' }, ...cond(1), ...cond(2), { n: 'match', l: 'When there are two conditions', t: 'select', blank: false, o: [['all', 'Both must be true'], ['any', 'Either one is enough']], show: v => v.c1_f && v.c2_f }] : [];
  const rs = x && x.show_if && x.show_if.rules || [];
  const rv = (r, n) => r ? { ['c' + n + '_f']: r.field, ['c' + n + '_o']: r.op, ['c' + n + '_vs']: r.value || '', ['c' + n + '_vt']: r.value || '' } : { ['c' + n + '_o']: 'is' };
  openForm({ title: (x ? 'Edit ' : 'Add ') + FIELD_LABEL[type].toLowerCase(), fields: [
    { n: 'label', l: display ? ({ heading: 'Heading', section: 'Section title', page_break: 'Page title' }[type] || 'Text') : 'Question', req: type !== 'page_break', t: type === 'paragraph' ? 'textarea' : 'text', ph: type === 'page_break' ? 'Optional. Shown at the top of the next page' : undefined },
    ...(['section', 'page_break'].includes(type) ? [{ n: 'help', l: 'Description (optional)', t: 'textarea' }] : []),
    ...(display ? [] : [{ n: 'required', l: 'Required', t: 'check' }, { n: 'help', l: 'Help text (shown under the question)' }]),
    ...(type === 'linear_scale' ? [{ n: 'smin', l: 'Scale starts at', t: 'select', blank: false, half: true, o: [[0, '0'], [1, '1']] }, { n: 'smax', l: 'Scale ends at', t: 'select', blank: false, half: true, o: [2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => [n, String(n)]) },
      { n: 'smin_l', l: 'Label for the low end', ph: 'Poor', half: true }, { n: 'smax_l', l: 'Label for the high end', ph: 'Excellent', half: true }] : []),
    ...(type === 'file_upload' ? [{ n: 'fkinds', l: 'People can upload', t: 'select', blank: false, half: true, o: [['image', 'Pictures only'], ['document', 'Documents (PDF, Word, Excel, PowerPoint, text)'], ['any', 'Any allowed file']] }, { n: 'fmax', l: 'Largest file', t: 'select', blank: false, half: true, o: [1, 2, 5, 10].map(n => [n, n + ' MB']) }] : []),
    ...(quiz ? [{ t: 'sep', l: 'Quiz marking' }, { n: 'points', l: 'Points for a right answer', t: 'number', min: 0, half: true, hint: 'Leave empty if this question is not marked.' },
      { n: 'correct', l: 'Right answer', t: 'textarea', hint: type === 'checkboxes' ? 'One right choice on each line, written exactly as in the list above. A person must pick all of them.' : 'Written exactly as the choice appears. For a typed answer, one accepted answer on each line.' }] : []),
    ...(['text', 'textarea', 'email', 'phone', 'number'].includes(type) ? [{ n: 'placeholder', l: 'Placeholder' }] : []),
    ...(choice ? [{ n: 'options', l: 'Choices (one on each line)', t: 'textarea', req: true }] : []),
    ...(!display && links.length ? [{ n: 'map', l: 'Use this answer as', t: 'select', blank: 'Not used', o: links, hint: f.settings.action === 'crm_lead' ? 'The lead needs a name, and a phone or an email.' : 'The ticket needs a subject or a description.' }] : []),
    ...conds,
  ], vals: { label: x ? x.label : '', required: x ? !!x.required : false, help: x ? x.help || '' : '', placeholder: x ? x.placeholder || '' : '', options: x && x.options ? x.options.join('\n') : '', map: x ? x.map || '' : '', smin: x && x.scale ? x.scale.min : 1, smax: x && x.scale ? x.scale.max : 5, smin_l: x && x.scale && x.scale.min_label || '', smax_l: x && x.scale && x.scale.max_label || '',
    fkinds: x && x.file ? x.file.kinds : 'any', fmax: x && x.file && x.file.max_mb || 10, points: x && x.points || '', correct: x && x.correct ? x.correct.join('\n') : '', ...rv(rs[0], 1), ...rv(rs[1], 2), match: x && x.show_if && x.show_if.match || 'all' }, submit: x ? 'Save' : 'Add Question',
  onSubmit: v => {
    const out = { id: x ? x.id : frmNewId(f, v.label || 'page'), type, label: String(v.label || '').trim() || (type === 'page_break' ? 'Next page' : '') };
    if (type === 'linear_scale') { if (Number(v.smax) <= Number(v.smin)) { toast('The scale must end higher than it starts.', 'warn'); return false; } out.scale = { min: Number(v.smin), max: Number(v.smax), ...(String(v.smin_l || '').trim() ? { min_label: v.smin_l.trim() } : {}), ...(String(v.smax_l || '').trim() ? { max_label: v.smax_l.trim() } : {}) }; }
    if (type === 'file_upload') out.file = { kinds: v.fkinds, max_mb: Number(v.fmax) };
    if (quiz) { const cor = String(v.correct || '').split('\n').map(a => a.trim()).filter(Boolean); if (cor.length) { const pts = Number(v.points); if (!(pts > 0)) { toast('Give this question points so it counts in the score.', 'warn'); return false; } out.points = pts; out.correct = cor; } }
    else if (x && x.correct && x.correct.length) { out.points = x.points; out.correct = x.correct; } if (v.required) out.required = true; if (v.help) out.help = v.help.trim(); if (v.placeholder) out.placeholder = v.placeholder.trim(); if (choice) out.options = String(v.options).split('\n').map(s => s.trim()).filter(Boolean); if (v.map) out.map = v.map;
    const mk = n => { const fld = v['c' + n + '_f']; if (!fld || (n === 2 && !v.c1_f)) return null; const op = v['c' + n + '_o'] || 'is'; const val = frmNeedsValue(op) ? String((optsOf(fld) ? v['c' + n + '_vs'] : v['c' + n + '_vt']) || '').trim() : ''; return { field: fld, op, ...(val ? { value: val } : {}) }; };
    const rules = [mk(1), mk(2)].filter(Boolean);
    if (rules.some(r => frmNeedsValue(r.op) && !r.value)) { toast('Say what the answer should be for the condition.', 'warn'); return false; }
    out.show_if = rules.length ? { match: v.match || 'all', rules } : null;
    onSave(out);
  } });
}
ACT['frm.add'] = el => { const f = frmOf(el.dataset.id); frmQuestionForm(f, null, el.dataset.t, q => frmSave(f.id, { fields: f.fields.concat([q]) }, 'Question added')); };
ACT['frm.edit'] = el => { const f = frmOf(el.dataset.id), i = +el.dataset.i; const x = f.fields[i]; frmQuestionForm(f, x, x.type, q => frmSave(f.id, { fields: f.fields.map((y, k) => k === i ? q : y) }, 'Saved'), i); };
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
ACT['frm.preview'] = el => frmShowPreview(frmOf(el.dataset.id));

/* ---------- preview: the same script that draws the public form draws the preview, so branding, pages and the rest look exactly as they will ---------- */
const FRM_FONTS = [['', 'Page font (default)', ''], ['system', 'System', 'system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif'], ['arial', 'Arial', 'Arial,Helvetica,sans-serif'], ['verdana', 'Verdana', 'Verdana,Geneva,sans-serif'], ['trebuchet', 'Trebuchet', '"Trebuchet MS",Helvetica,sans-serif'], ['tahoma', 'Tahoma', 'Tahoma,Geneva,sans-serif'], ['georgia', 'Georgia (serif)', 'Georgia,"Times New Roman",serif'], ['times', 'Times (serif)', '"Times New Roman",Times,serif'], ['courier', 'Courier (typewriter)', '"Courier New",Courier,monospace']];
const frmEmbedReady = () => new Promise((ok, no) => {
  if (window.TriOpForms && window.TriOpForms.preview) return ok();
  const s = document.createElement('script'); s.src = API_BASE + '/embed/triop-form.js'; s.onload = () => ok(); s.onerror = () => no(new Error('The form preview could not be loaded.')); document.head.appendChild(s);
});
/* WhatsApp numbers and messages, written the way the server writes them. */
function frmWaNumber(raw) { let d = String(raw || '').replace(/[^\d]/g, ''); if (d.startsWith('00')) d = d.slice(2); else if (/^0\d{10}$/.test(d)) d = '234' + d.slice(1); return /^\d{8,15}$/.test(d) ? d : ''; }
const frmWaUrl = (w, title) => { const n = frmWaNumber(w && w.number); if (!n) return ''; const t = String(w.message || '').replace(/\{([a-z0-9_]+)\}/g, (_m, k) => k === 'form' ? title : '').trim(); return 'https://wa.me/' + n + (t ? '?text=' + encodeURIComponent(t) : ''); };
/* What a visitor's page would be sent for this form (the server's public view), built from the saved form, so the preview matches. A picture just chosen in the branding window shows from the file itself. */
function frmPubInfo(f, theme, set) {
  set = set || f.settings; const t = theme === undefined ? set.theme : theme; const q = set.quiz && set.quiz.enabled ? set.quiz : null;
  const pic = im => !im ? null : im.data || (im.file_id ? '/public/forms/' + f.slug + '/asset/' + im.file_id : null);
  const th = t ? { ...t, font_family: (FRM_FONTS.find(x => x[0] === t.font) || [])[2] || undefined, header_image: pic(t.header_image), logo: pic(t.logo) } : null;
  return { slug: f.slug, title: f.title, description: f.desc, company: '', submit_label: set.submit_label || 'Submit', theme: th,
    fields: f.fields.map(({ map, correct, points, ...x }) => q && points ? { ...x, points } : x), meta_pixel: null,
    whatsapp: set.whatsapp && set.whatsapp.show_button && frmWaUrl(set.whatsapp, f.title) ? { url: frmWaUrl(set.whatsapp, f.title), label: set.whatsapp.button_label || 'Chat with us on WhatsApp' } : null, quiz: q ? { show_result: q.show_result || 'score' } : null };
}
function frmShowPreview(f, theme, set) {
  const id = openModal({ title: 'Preview: ' + esc(f.title), wide: true, body: '<div id="frm-pv" style="min-height:200px"><p class="muted">Loading the preview…</p></div>', foot: '<button class="btn" data-act="ov.close">Close</button>' });
  frmEmbedReady().then(() => { const h = $('#frm-pv'); if (h) { h.textContent = ''; window.TriOpForms.preview(h, frmPubInfo(f, theme, set)); } }).catch(e => { const h = $('#frm-pv'); if (h) h.textContent = e.message; });
  return id;
}
/* ---------- responses ---------- */
function frmResponses(id) {
  const f = frmOf(id); if (!f) return frmNotFound(); const w = frmW();
  const subs = DB.q('formSubs').filter(s => s.formId === id).sort(by(s => s.created, -1)); const qs = frmQ(f).slice(0, 3);
  const val = (s, qid) => { const d = (s.data || []).find(x => x.id === qid); return d ? frmAnswer(d.value) : ''; };
  const quiz = !!(f.settings.quiz && f.settings.quiz.enabled); const pct = s => s.score != null && s.max > 0 ? Math.round(s.score / s.max * 100) : null;
  const pass = f.settings.quiz && f.settings.quiz.pass_percent; const scored = subs.filter(s => pct(s) != null);
  const res = s => !s.result ? '—' : s.result.error ? `<span class="pill bad nodot" title="${esc(s.result.error)}">Action failed</span>` : s.result.lead_id ? `<a href="#/crm/leads?l=${s.result.lead_id}">Lead created</a>` : s.result.ticket_id ? `<a href="#/cx/tickets?t=${s.result.ticket_id}">Ticket opened</a>` : '—';
  const tiles = quiz ? sgTiles([{ ic: 'inbox', title: 'Responses', value: subs.length, sub: 'Total received' }, { cls: 'lime', ic: 'check', title: 'Average score', value: scored.length ? Math.round(sum(scored, s => pct(s)) / scored.length) + '%' : '—', sub: 'Across marked responses' }, { ic: 'target', title: 'Highest', value: scored.length ? Math.max(...scored.map(pct)) + '%' : '—', sub: 'Best score' }, { cls: 'dark', ic: 'shield', title: pass != null ? 'Passed' : 'Lowest', value: pass != null ? scored.filter(s => pct(s) >= pass).length + ' of ' + scored.length : scored.length ? Math.min(...scored.map(pct)) + '%' : '—', sub: pass != null ? 'Pass mark ' + pass + '%' : 'Lowest score' }])
    : sgTiles([{ ic: 'inbox', title: 'Responses', value: subs.length, sub: 'Total received' }, { cls: 'lime', ic: 'bell', title: 'New', value: subs.filter(s => s.status === 'new').length, sub: 'Not reviewed yet' }, { ic: 'check', title: 'Reviewed', value: subs.filter(s => s.status === 'reviewed').length, sub: 'Looked at' }, { cls: 'dark', ic: 'file', title: 'Archived', value: subs.filter(s => s.status === 'archived').length, sub: 'Put away' }]);
  return sgPage('forms', pageHead({ title: esc(f.title), sub: 'Responses', acts: `<button class="btn" data-act="frm.csv" data-id="${id}">${icon('download', 'sm')} Export CSV</button>` }) + frmTabs(f, 'responses') + tiles
    + table({ id: 'frm-subs-' + id, title: 'Responses', rows: () => subs.map(s => ({ ...s, st: s.status })), ph: 'Search responses', sort: { k: 'created', dir: -1 }, onRow: s => frmSubOpen(s.id), empty: 'No responses yet.',
      filters: [{ k: 'st', l: 'Status', o: ['new', 'reviewed', 'archived'], get: s => s.status }],
      cols: [{ k: 'created', l: 'Received', sv: s => s.created, r: s => fmtDT(s.created), x: s => fmtDT(s.created) }, ...qs.map(q => ({ k: 'q_' + q.id, l: q.label, r: s => esc(String(val(s, q.id)).slice(0, 60)), x: s => String(val(s, q.id)) })), ...(quiz ? [{ k: 'score', l: 'Score', num: true, sv: s => pct(s) == null ? -1 : pct(s), r: s => pct(s) == null ? '—' : `<b>${s.score}/${s.max}</b> <span class="muted">${pct(s)}%</span>${pass != null ? ' ' + spill(pct(s) >= pass ? 'Passed' : 'Not passed', pct(s) >= pass ? 'ok' : 'bad') : ''}`, x: s => pct(s) == null ? '' : pct(s) + '%' }] : []),
        { k: 'st', l: 'Status', r: s => spill(capWords(s.status), s.status === 'new' ? 'info' : s.status === 'reviewed' ? 'ok' : 'mute'), x: s => s.status }, { k: 'res', l: 'Result', r: res }] }));
}
/* One answer as text: a list of choices, yes or no, an uploaded file's name, or the answer itself. */
const frmAnswer = v => Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v && typeof v === 'object' ? String(v.name || 'file') : v == null ? '' : String(v);
ACT['frm.csv'] = el => { const f = frmOf(el.dataset.id); apiAct(() => hrDownload('/forms/' + f.id + '/submissions.csv', (f.title.replace(/[^a-z0-9]+/gi, '-') || 'form') + '-responses.csv'), { render: false }); };
function frmSubOpen(sid) {
  openDrawer(() => {
    const s = DB.get('formSubs', sid); if (!s) return null; const w = frmW();
    const rows = (s.data || []).map(d => [esc(d.label) + (d.points ? ` <span class="small muted">(${d.points} ${d.points === 1 ? 'point' : 'points'})</span>` : ''),
      (d.value && typeof d.value === 'object' && d.value.file_id ? `<button class="btn sm" data-act="file.view" data-url="/files/${esc(d.value.file_id)}/download" data-name="${esc(d.value.name)}" data-type="">${icon('eye', 'sm')} ${esc(d.value.name)}</button>` : esc(frmAnswer(d.value))) + (d.points ? ` ${d.correct ? '<span style="color:#1b6e36;font-weight:600">✓ Right</span>' : '<span style="color:#b3261e;font-weight:600">✗ Wrong</span>'} <span class="small muted">${d.awarded || 0}/${d.points}</span>` : '')]);
    const quizHead = s.score != null ? `<div style="margin-bottom:12px"><div style="font-size:26px;font-weight:700">${s.score} / ${s.max}${s.max > 0 ? ` <span class="muted" style="font-size:16px">(${Math.round(s.score / s.max * 100)}%)</span>` : ''}</div></div>` : '';
    return { title: 'Response · ' + fmtDT(s.created), body: quizHead + `<div class="row wrap" style="margin-bottom:12px">${spill(capWords(s.status), s.status === 'new' ? 'info' : s.status === 'reviewed' ? 'ok' : 'mute')}${s.result && s.result.lead_id ? `<a class="btn sm" href="#/crm/leads?l=${s.result.lead_id}" data-act="ov.close">View Lead</a>` : ''}${s.result && s.result.ticket_id ? `<a class="btn sm" href="#/cx/tickets?t=${s.result.ticket_id}" data-act="ov.close">View Ticket</a>` : ''}</div>${s.result && s.result.error ? pplNote('flag', 'The form could not finish its action for this response: ' + esc(s.result.error) + '. The answers are kept here.') : ''}${kv(rows)}`,
      foot: w ? `<button class="btn" data-act="frm.sub.del" data-id="${sid}">${icon('trash', 'sm')} Delete</button>${s.status !== 'reviewed' ? `<button class="btn primary" data-act="frm.sub.st" data-id="${sid}" data-s="reviewed">Mark Reviewed</button>` : ''}${s.status !== 'archived' ? `<button class="btn" data-act="frm.sub.st" data-id="${sid}" data-s="archived">Archive</button>` : ''}` : '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
ACT['frm.sub.st'] = el => { const s = DB.get('formSubs', el.dataset.id); apiAct(() => API.patch('/forms/' + s.formId + '/submissions/' + s.id, { status: el.dataset.s }), { reload: ['formSubs', 'forms'], ok: 'Saved' }); };
ACT['frm.sub.del'] = el => { const s = DB.get('formSubs', el.dataset.id); confirmDlg('Delete this response? This cannot be undone.', () => { closeAllOverlays(); apiAct(() => API.del('/forms/' + s.formId + '/submissions/' + s.id), { reload: ['formSubs', 'forms'], ok: 'Response deleted' }); }, { title: 'Delete response', yes: 'Delete', danger: true }); };

/* ---------- the public page ----------
   A form lives at /form/<link> (a page the server draws with the same script the embed code uses). The older address #/f/form/<link> still works: it sends people on. */
function publicBuiltForm(slug) { setTimeout(() => location.replace(API_BASE + '/form/' + encodeURIComponent(slug)), 0); return publicShell('<p class="muted">Opening the form…</p>', ''); }

/* ---------- the Forms tab in each module ---------- */
const FORM_AREAS = {
  crm: ['Sales & CRM', () => tabs('crm', withForms(CRM_TABS), 'forms')], inventory: ['Property Inventory', () => tabs('inventory', withForms(INV_TABS), 'forms')], cx: ['Customer Experience', () => tabs('cx', withForms(cxTabs()), 'forms')],
  work: ['Tasks & Projects', () => workTabs('forms')], hr: ['HR', () => seg(HR_TABS(), 'forms', { base: 'hr' })], learning: ['Learning', () => seg(LND_TABS(), 'forms', { base: 'learning' })],
  finance: ['Tri-Pay', () => seg(FIN_TABS(), 'forms', { base: 'finance' })], performance: ['Performance', () => seg(PRF_TABS(), 'forms', { base: 'performance' })],
  accounting: ['Accounting', () => tabs('accounting', accTabs(), 'forms')], reports: ['Department Reports', () => tabs('reports', RPT_TABS(), 'forms')]
};
Object.entries(FORM_AREAS).forEach(([mod, [title, bar]]) => {
  const page = PAGES[mod]; PAGES[mod] = (parts, q) => parts[0] === 'forms' && perm('forms', 'view') ? formsModulePage({ mod, title, bar }) : page(parts, q);
  const needs = NEEDS[mod]; NEEDS[mod] = (parts, q) => { const n = needs ? needs(parts, q) || [] : []; return parts[0] === 'forms' ? n.concat(['forms', 'users']) : n; };
});
