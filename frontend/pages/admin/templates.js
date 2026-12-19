'use strict';
/* ----- templates (PLT-03) ----- */
function admTemplates() {
  const canEdit = perm('documents', 'templates');
  const tpls = DB.q('templates'), docs = DB.q('docsLog'); const edited = tpls.filter(t => !t.isDefault).length, voided = docs.filter(d => d.status === 'void').length;
  const fields = MERGE_FIELDS.slice(0, 6).map(f => `<code title="${esc(f.about)}">{{${esc(f.field)}}}</code>`).join(' ');
  const kpis = admKpis(
    tile({ ic: 'file', title: 'Document templates', value: tpls.length, unit: 'templates', sub: `${edited} with edited wording · ${tpls.length - edited} standard` }),
    tile({ cls: 'lime', ic: 'receipt', title: 'Documents issued', delta: monthDelta(docs, d => d.at), value: docs.length, unit: 'documents', sub: `${docs.length - voided} valid` }),
    admDark({ ic: 'shield', title: voided ? `${voided} ${voided === 1 ? 'document was' : 'documents were'} withdrawn` : 'No document has been withdrawn', sub: 'Anyone who scans the QR code sees whether a document is genuine.' }));
  const list = card('Templates', tpls.length ? tpls.map(t => lrow({ ic: 'file', tone: t.isDefault ? 'sage' : '', title: esc(t.name), sub: esc(textOf(t.body).slice(0, 110)) + '…', right: `<span class="tag">${esc(t.type)}</span> ${spill(t.isDefault ? 'Standard' : 'Edited', t.isDefault ? 'mute' : 'ok')}`, act: canEdit ? 'tpl.open' : '', data: `data-id="${esc(t.id)}"` })).join('') : emptyState('No templates yet.', 'file'), { ic: 'file' });
  return kpis + admNote('file', `Branded documents (offer letters, allocation letters, receipts) are made on the server from these templates as PDF with a QR code. Merge fields such as ${fields} are filled in when a document is issued.`)
    + list
    + `<div class="adm-gap">${table({ id: 'docs', title: 'Issued documents', rows: () => DB.q('docsLog').slice().sort(by(d => d.ts, -1)), ps: 10, ph: 'Search by code, client or sale', onRow: d => openDoc(d.code),
      filters: [{ k: 'type', l: 'Type', o: uniq(DB.q('docsLog').map(d => d.type)).map(t => [t, capWords(t)]), get: d => d.type }, { k: 'status', l: 'Status', o: [['valid', 'Valid'], ['void', 'Withdrawn']], get: d => d.status }],
      cols: [{ k: 'title', l: 'Document' }, { k: 'client', l: 'Client' }, { k: 'saleNo', l: 'Sale' }, { k: 'code', l: 'Verification code', r: d => `<code>${esc(d.code)}</code>` }, { k: 'refNo', l: 'Register no.' }, { k: 'issuedByName', l: 'Issued by', r: d => esc(d.issuedByName || userName(d.issuedBy)), x: d => d.issuedByName || userName(d.issuedBy) }, { k: 'ts', l: 'Issued', r: d => fmtDT(d.ts), sv: d => d.ts }, { k: 'status', l: 'Status', r: d => spill(d.status === 'void' ? 'Withdrawn' : 'Valid', d.status === 'void' ? 'bad' : 'ok'), x: d => d.status === 'void' ? 'Withdrawn' : 'Valid' }] })}<p class="small muted" style="margin:10px 6px 0">Every letter and receipt issued from Tri-OP, with the person and the record it was issued for. Click one to open it, print it or download the PDF${perm('documents', 'void') ? ', or withdraw it' : ''}.</p></div>`;
}
ACT['tpl.open'] = el => editTemplate(el.dataset.id);
function editTemplate(id) {
  if (!perm('documents', 'templates')) return;
  const t = DB.get('templates', id);
  openForm({ title: 'Edit template · ' + esc(t.name), wide: true, vals: t, submit: 'Save template',
    fields: [{ n: 'name', l: 'Name', req: true }, { n: 'body', l: 'Body (HTML with {{placeholders}})', t: 'textarea', req: true, hint: 'You can use paragraphs, bold, italic, lists, headings and tables. Anything else is removed when you save.' },
      { n: 'pv', t: 'html', html: `<div class="small muted" style="margin-bottom:4px">Merge fields (they are filled in from the sale, client or payment when a document is issued):</div><div class="row wrap" style="gap:6px">${MERGE_FIELDS.map(f => `<code title="${esc(f.about)}" style="cursor:help">{{${esc(f.field)}}}</code>`).join('')}</div>` }],
    extra: `<button class="btn" type="button" data-act="tpl.preview">Preview</button>${t.isDefault ? '' : `<button class="btn" type="button" data-act="tpl.reset" data-type="${esc(t.type)}">Restore standard wording</button>`}`,
    onSubmit: v => { apiAct(() => API.put('/documents/templates/' + encodeURIComponent(t.type), { name: v.name.trim(), body: v.body }), { reload: ['templates'], ok: 'Template saved. New documents use it; documents already issued do not change.' }); } });
}
ACT['tpl.preview'] = async () => {
  const body = $('#ovform [name=body]')?.value || ''; if (!body.trim()) return toast('Write the template first.', 'warn');
  try { const r = await API.post('/documents/templates/preview', { body }); openModal({ title: 'Preview with sample details', xl: true, live: false, body: `<div class="doc"><div class="lh"><b>${esc(company().name)}</b><span class="small">Sample details</span></div>${r.html}</div>`, foot: '<button class="btn primary" data-act="ov.close">Close preview</button>' }); } catch (e) { toast(e.message, 'bad'); }
};
ACT['tpl.reset'] = el => confirmDlg('Go back to the standard wording for this template? Your edits will be replaced.', () => { closeAllOverlays(); apiAct(() => API.post('/documents/templates/' + encodeURIComponent(el.dataset.type) + '/reset', {}), { reload: ['templates'], ok: 'Standard wording restored' }); }, { yes: 'Restore' });
