'use strict';
/* ---------- documents (PLT-03) ----------
   Letters and receipts are made by the server from the company's templates (POST /documents/issue). Each has a verification code,
   an entry in the register of issued documents and a PDF with a QR code. The screens keep calling issueDoc / openDoc / docSheet. */
function qrSvg(text, cell = 3) {
  try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: cell, margin: 0, scalable: true }); } catch (e) { return ''; }
}
const verifyUrl = code => location.href.split('#')[0] + '#/verify/' + code;
const DOC_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newDocCode = () => { const a = new Uint8Array(8); (window.crypto || window.msCrypto).getRandomValues(a); return 'TRC-' + Array.from(a, x => DOC_CODE_CHARS[x % DOC_CODE_CHARS.length]).join(''); };

/* a register row from the API, in the field names the screens use */
function mapDoc(r) {
  return { id: r.id || r.code, code: r.code, type: r.type, title: r.title, ref: r.related_id || '', saleId: r.sale_id || '', paymentId: r.payment_id || '', clientId: r.client_id || '', ts: ms(r.issued_at),
    issuedBy: r.issued_by || '', issuedByName: r.issued_by_name || '', client: r.client_name || '', saleNo: r.sale_no || '', refNo: r.reference_no || '', status: r.status || 'valid', voidReason: r.void_reason || '',
    html: r.body_html || '', verifyUrl: r.verify_url || '' };
}

/* Issues a document on the server and returns at once with its code, so the caller can open it. The details arrive a moment later (openDoc waits for them).
   o: { sale, payment, client } records from the screens, data: extra merge values, title and html for a custom letter. */
function issueDoc(type, o = {}) {
  const code = newDocCode();
  const d = { id: code, code, type, title: type === 'custom' ? (o.title || 'Letter') : capWords(type), ref: o.payment?.id || o.sale?.id || o.client?.id || '', ts: Date.now(), issuedBy: SESS.uid, client: o.client?.name || '', saleNo: o.sale?.no || '', html: '', status: 'valid', pending: true };
  const body = { type, code, sale_id: o.sale?.id || undefined, payment_id: o.payment?.id || undefined, client_id: o.client?.id || (o.sale && o.sale.clientId) || undefined, data: o.data, title: o.title, body_html: o.html };
  if (o.refund != null) body.data = { ...(body.data || {}), refund: money(o.refund) };
  d.promise = API.post('/documents/issue', body).then(r => { Object.assign(d, mapDoc(r), { pending: false }); DB.invalidate(['docsLog']); return d; })
    .catch(e => { d.pending = false; d.failed = e.message || 'The document could not be made'; toast(d.failed, 'bad'); throw e; });
  d.promise.catch(() => { });
  DB.add('docsLog', d);
  return d;
}

/* The letter as it is shown on screen and printed. Used for server documents and for local sheets (invoices, exit slips, statements) with a code of their own. */
function docSheet(d) {
  const c = company();
  return `<div class="doc"><div class="lh"><div class="row" style="gap:12px"><span style="width:42px;display:block">${logoSvg('#003D20').replace('#001F10', '#fff')}</span><b>${esc(c.name)}</b></div><span class="small">${esc(c.address || DB.setting('companyAddress') || '')}</span></div><div class="qr">${qrSvg(d.verifyUrl || verifyUrl(d.code))}<div class="small" style="text-align:center;margin-top:2px">${esc(d.code)}</div></div><h2 style="font-size:19px;margin-bottom:12px">${esc(d.title)}</h2>${d.html}${d.status === 'void' ? `<div class="alert bad" style="margin-top:14px">${icon('warn', 'sm')}<span>This document has been withdrawn${d.voidReason ? ': ' + esc(d.voidReason) : ''}.</span></div>` : ''}<div class="foot">Verify this document: scan the QR code or visit ${esc(d.verifyUrl || verifyUrl(d.code))} · ${d.refNo ? esc(d.refNo) + ' · ' : ''}Issued ${fmtDT(d.ts)}</div></div>`;
}

/* Finds a document by code: the cache first, then the register on the server. */
async function loadDoc(code) {
  let d = DB.q('docsLog').find(x => x.code === code);
  if (d && d.promise) { try { await d.promise; } catch (e) { return null; } }
  if (!d || !d.html) {
    try { const r = await API.get('/documents/' + encodeURIComponent(code)); const m = mapDoc(r); if (d) Object.assign(d, m); else d = DB.add('docsLog', m); } catch (e) { toast(e.status === 403 || e.status === 404 ? 'This document is not in your records.' : e.message, 'warn'); return null; }
  }
  return d;
}
async function openDoc(code) {
  const d = await loadDoc(code); if (!d) return;
  openModal({ title: esc(d.title), xl: true, body: docSheet(d), foot: `<button class="btn" data-act="ov.close">Close</button>${perm('documents', 'void') && d.status !== 'void' && d.id !== d.code ? `<button class="btn danger" data-act="doc.void" data-code="${esc(d.code)}">Withdraw</button>` : ''}<button class="btn" data-act="doc.print" data-code="${esc(d.code)}">${icon('download', 'sm')} Print</button><button class="btn primary" data-act="doc.pdf" data-code="${esc(d.code)}">${icon('download', 'sm')} Download PDF</button>`, live: false });
}
/* the server's PDF, saved through the browser */
async function downloadDocPdf(code) {
  try {
    const r = await API.get('/documents/' + encodeURIComponent(code) + '/pdf', null, { raw: true });
    const blob = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = code + '.pdf'; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  } catch (e) { toast(e.message || 'The PDF could not be made', 'bad'); }
}
ACT['doc.pdf'] = el => downloadDocPdf(el.dataset.code);
ACT['doc.print'] = async el => { const d = await loadDoc(el.dataset.code); if (d) printHtml(docSheet(d)); };
ACT['doc.open'] = el => openDoc(el.dataset.code);
ACT['doc.void'] = el => askText('Withdraw this document', 'Why is it being withdrawn?', reason => { closeAllOverlays(); apiAct(() => API.post('/documents/' + encodeURIComponent(el.dataset.code) + '/void', { reason }), { reload: ['docsLog'], ok: 'The document has been withdrawn. Its code now shows as withdrawn.' }); }, { submit: 'Withdraw' });
