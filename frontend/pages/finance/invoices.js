'use strict';
/* ----- FIN-05 invoices ----- */
const invCan = a => perm('invoices', a);
function finInvoices() {
  const rows = () => DB.q('invoices').map(i => ({ ...i }));
  const ag = FIN_INV_AGING; const bk = ag ? ag.buckets : null;
  const tiles = bk ? `<div class="grid g4 fx-tiles">${[['Not yet due', 'current'], ['1–30 days late', '0_30'], ['31–60 days late', '31_60'], ['Over 60 days late', null]].map(([l, k], i) => {
    const n = k ? bk[k].count : bk['61_90'].count + bk['90_plus'].count; const v = k ? bk[k].total_kobo : bk['61_90'].total_kobo + bk['90_plus'].total_kobo;
    return tile({ cls: i === 3 ? 'dark' : i === 0 ? 'lime' : '', ic: i === 0 ? 'check' : 'clock', title: l, value: moneyShort(naira(v)), sub: n + ' invoice' + (n === 1 ? '' : 's') });
  }).join('')}</div>` : '';
  return tiles + fxTable({ id: 'invoices', title: 'Invoices', rows, ph: 'Search invoices', sort: { k: 'created', dir: -1 }, onRow: i => openInvoice(i.id), filters: [{ k: 'label', l: 'Status', o: ['draft', 'issued', 'part paid', 'overdue', 'paid', 'void'], get: i => i.label }, { k: 'category', l: 'Category', o: ['Facility management', 'Consultancy', 'Rent', 'Other'], get: i => i.category }], tools: invCan('create') ? `<button class="btn sm primary" data-act="inv.new">${icon('plus', 'sm')} New invoice</button>` : '', cols: [{ k: 'no', l: 'Invoice', r: i => `<div class="cellmain"><b>${esc(i.no)}</b><span>${esc(i.category)}</span></div>`, x: i => i.no }, { k: 'customer', l: 'Customer', r: i => `<span class="row" style="gap:10px">${avatar(i.customer, 'sm')}<span>${esc(i.customer)}</span></span>`, x: i => i.customer }, { k: 'issued', l: 'Issued', r: i => i.issued ? fmtDate(i.issued) : '—', sv: i => i.issued }, { k: 'due', l: 'Due', r: i => fmtDate(i.due), sv: i => i.due }, { k: 'total', l: 'Total', num: true, r: i => money(i.total) }, { k: 'balance', l: 'Balance', num: true, r: i => ['sent', 'paid'].includes(i.status) ? money(i.balance) : '—', x: i => i.balance }, { k: 'label', l: 'Status', r: i => spill(i.label === 'overdue' ? 'Overdue' : capWords(i.label)), x: i => i.label }] }, { ic: 'receipt', pill: fxCount(DB.q('invoices').length, 'invoice', 'invoices') }) + fxNote('info', 'Invoices cover other income (facility management, consultancy, rent) with sequential numbers given when an invoice is issued. A payment is confirmed by a second finance officer before it counts. Property payment receipts and client statements come from Tri-Pay.');
}
const invBody = v => ({ customer_name: v.customer, income_type: INV_INCOME_KEY[v.category] || 'other', terms_days: Number(v.days) || 0, add_vat: !!v.vat });
ACT['inv.new'] = () => openForm({ title: 'New invoice', draft: 'inv-new', fields: [{ n: 'customer', l: 'Customer', req: true }, { n: 'category', l: 'Category', t: 'select', req: true, blank: false, o: ['Facility management', 'Consultancy', 'Rent', 'Other'], half: true }, { n: 'days', l: 'Payment terms (days)', t: 'number', half: true, v: 14, min: 0 }, { n: 'desc', l: 'Description', t: 'textarea', req: true }, { n: 'amount', l: 'Amount before VAT (₦)', t: 'money', req: true, min: 1 }, { n: 'vat', l: 'Add VAT at ' + (DB.setting('vatRate') || 7.5) + '%', t: 'check', v: true }], submit: 'Save draft', onSubmit: v => {
  apiAct(() => API.post('/invoices', { ...invBody(v), lines: [{ description: v.desc, quantity: 1, unit_price_kobo: kobo(v.amount) }] }), { reload: ['invoices'], ok: 'Draft saved. Issue it to give it a number.' }).then(r => { if (r) openInvoice(r.id); });
} });
async function openInvoice(id) {
  try { await loadInvoiceDetail(id); } catch (e) { toast(e.message, 'bad'); return; }
  openDrawer(() => {
    const i = DB.get('invoices', id); if (!i) return null; const st = i.state;
    const apprOf = p => (p.approvalId && DB.q('approvals').find(a => a.id === p.approvalId)) || null;
    const lines = (i.lines || []).length ? `<div class="sec"><h4>Lines</h4><table class="tbl"><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Amount</th>${st === 'draft' && invCan('create') ? '<th></th>' : ''}</tr></thead><tbody>${i.lines.map(l => `<tr><td>${esc(l.desc)}</td><td class="num">${l.qty}</td><td class="num">${money(l.unit)}${l.tax ? `<div class="small muted">${esc(l.tax)}</div>` : ''}</td><td class="num">${money(l.amount)}</td>${st === 'draft' && invCan('create') ? `<td><button class="btn sm ghost" data-act="inv.rmline" data-id="${id}" data-seq="${l.seq}" aria-label="Remove line">${icon('x', 'sm')}</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : '';
    const pays = (i.payments || []).length ? `<div class="sec"><h4>Payments</h4>${i.payments.map(p => { const a = apprOf(p); return `<div class="row" style="justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)"><div><b>${money(p.amount)}</b> · ${esc(p.method)} · ${fmtDate(p.date)}${p.ref ? ' · ' + esc(p.ref) : ''}<div class="small muted">Recorded by ${esc(p.by)}${p.receipt ? ' · Receipt ' + esc(p.receipt) : ''}${p.reason ? ' · ' + esc(p.reason) : ''}${p.status === 'pending' ? ' · waiting for a second finance officer' : ''}</div></div><div class="row" style="gap:6px">${spill(p.status === 'confirmed' ? 'Confirmed' : p.status === 'pending' ? 'Waiting' : 'Rejected', p.status === 'confirmed' ? 'ok' : p.status === 'pending' ? 'warn' : 'bad')}${p.status === 'confirmed' ? `<button class="btn sm" data-act="inv.receipt" data-id="${id}" data-pid="${p.id}">${icon('download', 'sm')} Receipt</button>` : ''}${p.status === 'pending' && a && canDecide(a) ? `<button class="btn sm primary" data-act="appr.approve" data-id="${a.id}">Confirm</button><button class="btn sm danger" data-act="appr.reject" data-id="${a.id}">Reject</button>` : ''}</div></div>`; }).join('')}</div>` : '';
    const open = ['sent'].includes(i.status);
    return {
      title: esc(i.no) + ' · ' + esc(i.customer),
      body: `<div class="row" style="margin-bottom:14px">${spill(i.label === 'overdue' ? 'Overdue' : capWords(i.label))}<span class="tag">${esc(i.category)}</span></div>${kv([['Customer', esc(i.customer)], i.ref ? ['Reference', esc(i.ref)] : null, i.desc ? ['Notes', esc(i.desc)] : null, ['Amount', money(i.amount)], ['VAT' + (i.vatRate ? ' (' + i.vatRate + '%)' : ''), money(i.vat)], ['Total', `<b>${money(i.total)}</b>`], i.paid ? ['Paid', money(i.paid)] : null, open || i.paid ? ['Balance', `<b>${money(i.balance)}</b>`] : null, ['Issued', i.issued ? fmtDate(i.issued) : 'Not issued yet'], ['Due', fmtDate(i.due)], i.journal ? ['Ledger journal', esc(i.journal)] : null, i.voidReason ? ['Voided because', esc(i.voidReason)] : null])}${lines}${pays}` + (st !== 'draft' ? xpAttachBlock('invoice', id) : ''),
      foot: (st !== 'draft' ? `<button class="btn" data-act="inv.print" data-id="${id}">${icon('download', 'sm')} Print or PDF</button>` : `<button class="btn" data-act="inv.print" data-id="${id}">${icon('download', 'sm')} Preview PDF</button>`)
        + (st === 'draft' && invCan('create') ? `<button class="btn danger" data-act="inv.void" data-id="${id}">Delete draft</button><button class="btn" data-act="inv.edit" data-id="${id}">Edit</button><button class="btn" data-act="inv.addline" data-id="${id}">Add line</button>` : '')
        + (st === 'draft' && invCan('issue') ? `<button class="btn primary" data-act="inv.issue" data-id="${id}">Issue invoice</button>` : '')
        + (open && invCan('void') && !i.paid && !i.pending ? `<button class="btn danger" data-act="inv.void" data-id="${id}">Void</button>` : '')
        + (open && invCan('pay') ? `<button class="btn primary" data-act="inv.paid" data-id="${id}">Record payment</button>` : '')
    };
  });
}
const invReload = { reload: ['invoices', 'journals', 'approvals'] };
ACT['inv.issue'] = el => confirmDlg('Issue this invoice? It gets the next invoice number and is posted to the ledger as a receivable.', () => apiAct(() => API.post('/invoices/' + el.dataset.id + '/issue'), { ...invReload, ok: r => 'Issued as ' + r.invoice_no }).then(() => loadInvoiceDetail(el.dataset.id).then(() => refresh())), { yes: 'Issue invoice' });
ACT['inv.void'] = el => {
  const i = DB.get('invoices', el.dataset.id);
  if (i.state === 'draft') return confirmDlg('Delete this draft? It has no number and nothing has been posted.', () => apiAct(() => API.del('/invoices/' + i.id), { reload: ['invoices'], ok: 'Draft deleted' }).then(() => closeAllOverlays()), { danger: true, yes: 'Delete draft' });
  askText('Void invoice ' + i.no, 'Why is it being voided? (kept in the audit log)', reason => apiAct(() => API.post('/invoices/' + i.id + '/void', { reason }), { ...invReload, ok: 'Invoice voided and reversed in the ledger' }).then(() => loadInvoiceDetail(i.id).then(() => refresh())), { submit: 'Void invoice' });
};
ACT['inv.paid'] = el => {
  const i = DB.get('invoices', el.dataset.id);
  openForm({ title: 'Record payment on ' + i.no, fields: [
    { n: 'amount', l: 'Amount received (₦)', t: 'money', req: true, min: 1, max: i.balance, v: i.balance, half: true }, { n: 'date', l: 'Date received', t: 'date', req: true, v: today(), half: true },
    { n: 'method', l: 'Method', t: 'select', req: true, blank: false, o: [['bank_transfer', 'Bank transfer'], ['cash', 'Cash'], ['cheque', 'Cheque'], ['pos', 'POS']], v: 'bank_transfer', half: true }, { n: 'ref', l: 'Reference', half: true, ph: 'Teller or transfer number' },
    { n: 'note', l: 'Note', t: 'textarea' }, { n: 'proof', l: 'Evidence (optional)', t: 'file', accept: 'image/*,application/pdf' },
    { n: 'info', t: 'html', html: '<p class="small muted">This payment is outside Tri-Pay, so a second finance officer must confirm it. Only then is it posted to the ledger and a receipt issued.</p>' }], submit: 'Submit for confirmation',
    onSubmit: v => { apiAct(async () => { const proof_file = v.proof ? await finUpload(v.proof, v.proof_name) : undefined; return API.post('/invoices/' + i.id + '/payments', { amount_kobo: kobo(v.amount), method: v.method, paid_on: v.date, reference: v.ref || undefined, note: v.note || undefined, proof_file }); }, { ...invReload, ok: 'Recorded. A second finance officer now needs to confirm it.' }).then(() => loadInvoiceDetail(i.id).then(() => refresh())); } });
};
ACT['inv.edit'] = el => {
  const i = DB.get('invoices', el.dataset.id);
  openForm({ title: 'Edit draft', fields: [{ n: 'customer', l: 'Customer', req: true }, { n: 'category', l: 'Category', t: 'select', req: true, blank: false, o: ['Facility management', 'Consultancy', 'Rent', 'Other'], half: true }, { n: 'due', l: 'Due date', t: 'date', req: true, half: true }, { n: 'ref', l: 'Reference' }, { n: 'desc', l: 'Notes', t: 'textarea' }, { n: 'vat', l: 'Add VAT', t: 'check' }],
    vals: { customer: i.customer, category: i.category, due: i.due, ref: i.ref, desc: i.desc, vat: i.vatRate > 0 }, onSubmit: v => { apiAct(() => API.put('/invoices/' + i.id, { customer_name: v.customer, income_type: INV_INCOME_KEY[v.category] || 'other', due_date: v.due, customer_ref: v.ref || null, description: v.desc || null, add_vat: !!v.vat }), { reload: ['invoices'], ok: 'Draft updated' }).then(() => loadInvoiceDetail(i.id).then(() => refresh())); } });
};
const invLinesBody = i => (i.lines || []).map(l => ({ description: l.desc, quantity: l.qty, unit_price_kobo: kobo(l.unit), tax_code: l.tax || undefined }));
ACT['inv.addline'] = el => {
  const i = DB.get('invoices', el.dataset.id);
  openForm({ title: 'Add a line', fields: [{ n: 'desc', l: 'Description', req: true }, { n: 'qty', l: 'Quantity', t: 'number', req: true, v: 1, min: 0.001, half: true }, { n: 'unit', l: 'Unit price (₦)', t: 'money', req: true, min: 0, half: true }, { n: 'tax', l: 'Tax on this line', t: 'select', o: DB.q('alTaxCodes').filter(t => t.kind === 'vat').map(t => [t.name, t.name + ' · ' + t.rate_pct + '%']), blank: 'Follow the invoice VAT setting' }], submit: 'Add line',
    onSubmit: v => { apiAct(() => API.put('/invoices/' + i.id, { lines: invLinesBody(i).concat([{ description: v.desc, quantity: Number(v.qty), unit_price_kobo: kobo(v.unit), tax_code: v.tax || undefined }]) }), { reload: ['invoices'], ok: 'Line added' }).then(() => loadInvoiceDetail(i.id).then(() => refresh())); } });
};
ACT['inv.rmline'] = el => {
  const i = DB.get('invoices', el.dataset.id); const keep = (i.lines || []).filter(l => String(l.seq) !== el.dataset.seq);
  if (!keep.length) return toast('An invoice needs at least one line. Delete the draft instead.', 'warn');
  apiAct(() => API.put('/invoices/' + i.id, { lines: keep.map(l => ({ description: l.desc, quantity: l.qty, unit_price_kobo: kobo(l.unit), tax_code: l.tax || undefined })) }), { reload: ['invoices'], ok: 'Line removed' }).then(() => loadInvoiceDetail(i.id).then(() => refresh()));
};
ACT['inv.print'] = el => { const i = DB.get('invoices', el.dataset.id); finFile('/invoices/' + i.id + '/pdf', (i.rawNo || 'invoice-draft') + '.pdf'); };
ACT['inv.receipt'] = el => { const i = DB.get('invoices', el.dataset.id); const p = (i.payments || []).find(x => x.id === el.dataset.pid); finFile('/invoices/' + i.id + '/payments/' + el.dataset.pid + '/receipt', (p ? p.receipt : 'receipt') + '.pdf'); };
