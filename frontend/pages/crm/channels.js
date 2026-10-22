'use strict';
/* Channels: Google Drive links on any record, and the WhatsApp conversation on a client or a realtor.
   Shared by the client page, the plot, sale and ticket drawers, the document vault and the realtor drawer. Data is fetched when a record
   is opened and kept in DL / WA; saving always goes through the API and then reloads what changed. */

/* ───── Google Drive links (Brief 8.2, sections 2 and 8.3) ───── */
const DL = { rows: {}, state: {}, err: {} };
const DL_CATS = [['receipt', 'Old receipt'], ['archive', 'Archived sheet'], ['survey', 'Survey plan'], ['contract', 'Contract or agreement'], ['other', 'Other']];
const DL_VIEW = { client: ['crm', 'view'], sale: ['crm', 'view'], plot: ['inventory', 'view'], ticket: ['cx', 'view'], project: ['projects', 'view'], employee_document: ['hr', 'documents'] };
const DL_EDIT = { client: ['crm', 'edit'], sale: ['crm', 'edit'], plot: ['inventory', 'edit'], ticket: ['cx', 'edit'], project: ['projects', 'edit'], employee_document: ['hr', 'documents'] };
const dlKey = (type, id) => type + ':' + id;
const dlCan = (type, how) => { const p = (how === 'edit' ? DL_EDIT : DL_VIEW)[type]; return !!p && perm(p[0], p[1]); };
const DL_KIND = { folder: 'Folder', file: 'File', document: 'Google Doc', spreadsheet: 'Google Sheet', presentation: 'Google Slides', form: 'Google Form' };

function dlLoad(type, id, force) {
  const k = dlKey(type, id); const st = DL.state[k];
  if (st === 'loading' || (st && !force)) return;
  DL.state[k] = 'loading';
  API.get('/linked-documents', { entity_type: type, entity_id: id })
    .then(r => { DL.rows[k] = r.data || []; DL.state[k] = 'ok'; })
    .catch(e => { DL.state[k] = e.status === 403 || e.status === 404 ? 'denied' : 'error'; DL.err[k] = e.message; })
    .finally(() => { if (typeof render === 'function') render(); });
}
function dlRow(l, type) {
  const canEdit = dlCan(type, 'edit'); const mine = l.added_by === SESS.uid;
  return `<div class="row" style="padding:9px 0;border-top:1px solid var(--line);gap:10px;align-items:flex-start"><span style="margin-top:2px">${icon(l.kind === 'folder' ? 'layers' : 'file', 'sm')}</span><div class="grow">
    <a href="${esc(l.url)}" data-act="dl.open" data-id="${l.id}" data-url="${esc(l.url)}"><b style="font-weight:500">${esc(l.title)}</b></a> <span class="tag">${esc((DL_CATS.find(c => c[0] === l.category) || [0, 'Other'])[1])}</span> <span class="tag">${esc(DL_KIND[l.kind] || 'File')}</span>${l.verified ? ' ' + spill('Found in Drive', 'ok') : ''}
    ${l.drive_name && l.drive_name !== l.title ? `<div class="small muted">In Drive as ${esc(l.drive_name)}</div>` : ''}${l.note ? `<div class="small">${esc(l.note)}</div>` : ''}
    <div class="small muted">Added by ${esc(l.added_by_name || '—')} on ${fmtDate(day(l.created_at))}</div>${l.check_error ? `<div class="small" style="color:var(--err)">${esc(l.check_error)}</div>` : ''}</div>
    ${canEdit || mine ? `<button class="iconbtn" style="width:32px;height:32px" data-act="dl.remove" data-id="${l.id}" data-type="${type}" aria-label="Remove link" title="Remove link (the file stays in Drive)">${icon('trash', 'sm')}</button>` : ''}</div>`;
}
/* The list and the add button, for a record. */
function driveLinksBody(type, id) {
  const k = dlKey(type, id); dlLoad(type, id);
  const st = DL.state[k]; const rows = DL.rows[k];
  const add = dlCan(type, 'edit') ? `<button class="btn sm" data-act="dl.add" data-type="${type}" data-id="${id}">${icon('plus', 'sm')} Add a Drive link</button>` : '';
  if (st === 'error') return `<p class="muted small">Could not load the links: ${esc(DL.err[k] || 'try again')}.</p>${add}`;
  if (!rows) return '<p class="muted small">Loading…</p>';
  return `${rows.length ? `<div style="margin-top:-6px">${rows.map(l => dlRow(l, type)).join('')}</div>` : '<p class="muted small" style="margin-bottom:8px">No Drive files or folders are linked here yet.</p>'}${add ? `<div class="row" style="margin-top:8px">${add}</div>` : ''}`;
}
/* A section for a drawer, or '' when the role may not see links on this kind of record. */
function driveLinksSection(type, id) { return dlCan(type, 'view') ? `<div class="sec"><h4>Drive links</h4>${driveLinksBody(type, id)}</div>` : ''; }
/* A card for a page. */
function driveLinksCard(type, id) { return dlCan(type, 'view') ? card('Drive links', driveLinksBody(type, id), { ic: 'link' }) : ''; }
ACT['dl.add'] = el => {
  const type = el.dataset.type, id = el.dataset.id;
  openForm({ title: 'Add a Drive link', fields: [
    { n: 'url', l: 'Link to the file or folder', req: true, ph: 'https://drive.google.com/…', hint: 'In Google Drive, open the file or folder, choose Share, then Copy link. Only drive.google.com and docs.google.com links are accepted.' },
    { n: 'title', l: 'Title', req: true, ph: 'Old receipts 2022' },
    { n: 'category', l: 'What is it', t: 'select', blank: false, o: DL_CATS, v: 'other' },
    { n: 'note', l: 'Note (optional)', t: 'textarea' }], vals: { category: type === 'client' ? 'receipt' : 'other' }, submit: 'Add link',
    onSubmit: v => { apiAct(() => API.post('/linked-documents', { entity_type: type, entity_id: id, url: v.url.trim(), title: v.title.trim(), category: v.category, note: v.note || undefined }), { render: false, ok: l => 'Linked' + (l.verified ? ' and found in Drive' : '') }).then(r => { if (r) dlLoad(type, id, true); }); } });
};
/* The link opens in a new tab; the server is told so the audit trail shows who opened it. */
ACT['dl.open'] = el => {
  const u = el.dataset.url || '';
  if (/^https:\/\/(drive|docs)\.google\.com\//.test(u)) window.open(u, '_blank', 'noopener,noreferrer');
  API.post('/linked-documents/' + el.dataset.id + '/open', {}).catch(() => { });
};
ACT['dl.remove'] = el => confirmDlg('Remove this link? The file stays in Google Drive; only the link on this record is removed.', () => { apiAct(() => API.del('/linked-documents/' + el.dataset.id), { render: false, ok: 'Link removed' }).then(r => { if (r) dlLoad(el.dataset.type, null, true); const k = Object.keys(DL.state).filter(x => x.startsWith(el.dataset.type + ':')); k.forEach(x => dlLoad(...x.split(':'), true)); }); }, { yes: 'Remove', danger: true, title: 'Remove link' });

/* ───── WhatsApp (CRM-05, RLT-07) ───── */
const WA = { conv: {}, state: {}, err: {}, templates: null };
const WA_KNOWN = ['name', 'full_name', 'officer', 'sender', 'company'];
const waKey = (kind, id) => kind + ':' + id;
const waCanSee = kind => kind === 'client' ? perm('crm', 'view') : perm('realtors', 'view');
const waCanSend = kind => kind === 'client' ? perm('crm', 'edit') : perm('realtors', 'message');
async function waLoadTemplates(force) {
  if (WA.templates && !force) return WA.templates;
  try { WA.templates = await API.list('/channels/whatsapp/templates'); } catch (e) { WA.templates = []; }
  return WA.templates;
}
const waTplParams = id => ((WA.templates || []).find(t => t.id === id) || { fields: [] }).fields.filter(f => !WA_KNOWN.includes(f));
function waLoad(kind, id, force) {
  const k = waKey(kind, id); const st = WA.state[k];
  if (st === 'loading' || (st && !force)) return Promise.resolve();
  WA.state[k] = 'loading';
  return API.get('/channels/whatsapp/conversation', { [kind + '_id']: id })
    .then(r => { WA.conv[k] = r; WA.state[k] = 'ok'; })
    .catch(e => { WA.state[k] = e.status === 403 || e.status === 404 ? 'denied' : 'error'; WA.err[k] = e.message; })
    .finally(() => { if (typeof render === 'function') render(); });
}
/* After a send the message is handed to the provider within a few seconds; look again so the ticks show. */
function waWatch(kind, id) { [1500, 6000, 20000].forEach(t => setTimeout(() => { if (WA.conv[waKey(kind, id)]) { WA.state[waKey(kind, id)] = null; waLoad(kind, id, true); } }, t)); }
function waTicks(m) {
  switch (m.status) {
    case 'queued': case 'sending': return m.error ? 'Waiting to retry' : 'Queued';
    case 'sent': return 'Sent';
    case 'delivered': return m.read_at ? 'Read' : 'Delivered';
    case 'suppressed': return 'Not sent: opted out';
    case 'failed': case 'dead': case 'bounced': return 'Failed';
    default: return capWords(m.status || '');
  }
}
function waBubble(m) {
  const out = m.direction === 'out'; const bad = out && ['failed', 'dead', 'bounced', 'suppressed'].includes(m.status);
  const meta = [out && m.template ? 'Template: ' + esc(m.template) : '', out && m.by ? esc(m.by) : (!out && m.from_name ? esc(m.from_name) : ''), fmtDT(ms(m.at)), out ? `<span style="${bad ? 'color:var(--err)' : m.read_at ? 'color:var(--forest)' : ''}">${esc(waTicks(m))}</span>` : ''].filter(Boolean).join(' · ');
  return `<div style="display:flex;justify-content:${out ? 'flex-end' : 'flex-start'};margin:6px 0"><div style="max-width:84%;padding:8px 12px;border-radius:14px;border:1px solid var(--line);background:${out ? 'var(--tea)' : 'var(--white)'}"><div style="white-space:pre-wrap;word-break:break-word">${esc(m.body)}</div><div class="small muted" style="margin-top:4px;text-align:${out ? 'right' : 'left'}">${meta}</div>${bad && m.error ? `<div class="small" style="color:var(--err);margin-top:2px">${esc(m.error)}</div>` : ''}</div></div>`;
}
/* The conversation and the send button, for a client or a realtor. */
function waBody(kind, id) {
  const k = waKey(kind, id); waLoad(kind, id); const c = WA.conv[k];
  if (!c) return WA.state[k] === 'error' ? `<p class="muted small">Could not load the conversation: ${esc(WA.err[k] || 'try again')}.</p>` : '<p class="muted small">Loading…</p>';
  const send = waCanSend(kind), open = c.window && c.window.open;
  const note = c.opted_out ? `<div class="alert info" style="margin-bottom:10px">${icon('info', 'sm')}<span>This person has asked not to receive WhatsApp messages. Nothing can be sent until they write START${send ? ' or you record that they agreed' : ''}.</span></div>`
    : open ? `<div class="small muted" style="margin-bottom:8px">${icon('clock', 'sm')} They wrote ${ago(ms(c.window.last_inbound_at))}. You can reply freely until ${fmtDT(ms(c.window.expires_at))}.</div>`
      : `<div class="small muted" style="margin-bottom:8px">${icon('clock', 'sm')} ${c.window && c.window.last_inbound_at ? 'The 24-hour reply window has closed.' : 'No reply yet.'} WhatsApp only lets you start a conversation with an approved template.</div>`;
  const list = (c.messages || []).length ? `<div id="wa-${esc(kind)}-${esc(id)}" style="max-height:340px;overflow-y:auto;padding:2px 2px 0">${c.messages.map(waBubble).join('')}</div>` : emptyState('No WhatsApp messages yet.', 'chat');
  AFTER.push(() => { const el = document.getElementById(`wa-${kind}-${id}`); if (el) el.scrollTop = el.scrollHeight; });
  return `${note}${list}<div class="row wrap" style="margin-top:10px;gap:8px">${send && !c.opted_out ? `<button class="btn sm primary" data-act="wa.send" data-kind="${kind}" data-id="${id}">${icon('send', 'sm')} Send WhatsApp</button>` : ''}<button class="btn sm" data-act="wa.refresh" data-kind="${kind}" data-id="${id}">${icon('refresh', 'sm')} Refresh</button>${c.phone ? `<span class="small muted">${esc(c.phone)}</span>` : ''}<span class="sp"></span>${send ? `<label class="row small" style="gap:6px;cursor:pointer"><input type="checkbox" data-act="wa.optout" data-kind="${kind}" data-id="${id}" ${c.opted_out ? 'checked' : ''}> Does not want WhatsApp</label>` : ''}</div>`;
}
function waCard(kind, id) { return waCanSee(kind) ? card('WhatsApp', waBody(kind, id), { ic: 'chat' }) : ''; }
function waSection(kind, id) { return waCanSee(kind) ? `<div class="sec"><h4>WhatsApp</h4>${waBody(kind, id)}</div>` : ''; }
ACT['wa.refresh'] = el => { WA.state[waKey(el.dataset.kind, el.dataset.id)] = null; waLoad(el.dataset.kind, el.dataset.id, true); };
ACT['wa.optout'] = el => {
  const kind = el.dataset.kind, id = el.dataset.id, want = el.checked;
  apiAct(() => API.put('/channels/whatsapp/preference', { [kind + '_id']: id, opted_out: want }), { render: false, ok: want ? 'Recorded: no WhatsApp messages' : 'Recorded: WhatsApp messages allowed' }).then(() => { WA.state[waKey(kind, id)] = null; waLoad(kind, id, true); });
};
/* Values a template takes by itself, for the preview and for the field list. */
function waKnown(subjectName) {
  return { name: String(subjectName || '').split(' ')[0], full_name: subjectName || '', officer: me().name.split(' ')[0], sender: me().name, company: company().name };
}
function waPreviewText(tpl, vals, known) {
  const v = { ...known }; for (const f of tpl.fields) if (vals['p_' + f]) v[f] = vals['p_' + f];
  return tpl.body.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (_m, f) => v[f.toLowerCase()] || '{{' + f.toLowerCase() + '}}');
}
/* Fields for the values a template needs that are not known already, one per distinct field name. */
function waParamFields(show) {
  const names = uniq((WA.templates || []).flatMap(t => t.fields).filter(f => !WA_KNOWN.includes(f)));
  return names.map(f => ({ n: 'p_' + f, l: capWords(f), req: true, show: v => show(v) && waTplParams(v.tpl).includes(f) }));
}
const waParamsOf = (tplId, v) => Object.fromEntries(waTplParams(tplId).map(f => [f, (v['p_' + f] || '').trim()]));
ACT['wa.send'] = async el => {
  const kind = el.dataset.kind, id = el.dataset.id; await waLoadTemplates(); const c = WA.conv[waKey(kind, id)];
  if (!c) return; const open = c.window && c.window.open; const tpls = WA.templates || [];
  if (!open && !tpls.length) return toast('There are no approved WhatsApp templates yet. An administrator adds them under Admin, Integrations.', 'warn');
  const known = waKnown(c.name);
  openForm({ title: 'Send WhatsApp to ' + esc(c.name), submit: 'Send', fields: [
    open ? { n: 'mode', l: 'Send', t: 'select', blank: false, reform: true, o: [['text', 'A reply (they wrote in the last 24 hours)'], ['template', 'An approved template']] } : { t: 'html', html: '<p class="small muted">They have not written in the last 24 hours, so WhatsApp only allows an approved template.</p>' },
    { n: 'text', l: 'Message', t: 'textarea', req: true, show: v => open && v.mode !== 'template' },
    { n: 'tpl', l: 'Template', t: 'select', req: true, reform: true, blank: 'Choose a template…', o: tpls.map(t => [t.id, t.title]), show: v => !open || v.mode === 'template' },
    ...waParamFields(v => !open || v.mode === 'template'),
    { t: 'html', html: v => { const t = tpls.find(x => x.id === v.tpl); return t && (!open || v.mode === 'template') ? `<div class="small muted" style="margin-bottom:4px">What they will read</div><div style="padding:8px 12px;border-radius:12px;background:var(--honey);border:1px solid var(--line);white-space:pre-wrap">${esc(waPreviewText(t, v, known))}</div>` : ''; } }],
    vals: { mode: open ? 'text' : 'template' },
    onSubmit: v => {
      const isTpl = !open || v.mode === 'template';
      const body = { [kind + '_id']: id, ...(isTpl ? { template_id: v.tpl, params: waParamsOf(v.tpl, v) } : { text: v.text.trim() }) };
      apiAct(() => API.post('/channels/whatsapp/send', body), { render: false, ok: 'Message queued. It is logged on the ' + kind + '.' }).then(r => { if (r) { WA.state[waKey(kind, id)] = null; if (kind === 'client') DB.invalidate(['clients']); waLoad(kind, id, true); waWatch(kind, id); } });
    } });
};
