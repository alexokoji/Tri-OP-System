'use strict';
/* ---------- documents (PLT-03) ---------- */
function qrSvg(text, cell = 3) {
  try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: cell, margin: 0, scalable: true }); } catch (e) { return ''; }
}
const verifyUrl = code => location.href.split('#')[0] + '#/verify/' + code;
function fillTpl(body, ctx) { return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, p) => { const v = p.split('.').reduce((o, k) => o == null ? o : o[k], ctx); return v == null ? '' : esc(v); }); }
function docContext(type, o) {
  const c = company(); const sale = o.sale, client = o.client || (sale && DB.get('clients', sale.clientId)); const plots = o.plots || (sale ? sale.plotIds.map(i => DB.get('plots', i)) : []); const estate = sale ? estateOf(sale.estateId) : (plots[0] && estateOf(plots[0].estate));
  return { company: c, date: fmtDate(today()), client: client || {}, sale: sale ? { ...sale, totalF: money(sale.total), paidF: money(sale.paid), balanceF: money(saleBalance(sale)), depositF: money(sale.deposit), dateF: fmtDate(sale.date) } : {}, estate: estate || {}, plotsText: plots.map(p => p.no + (p.sqm ? ' (' + p.sqm + ' sqm)' : '')).join(', '), payment: o.payment ? { ...o.payment, amountF: money(o.payment.amount), dateF: fmtDate(o.payment.date) } : {}, refund: money(o.refund || 0), officer: sale ? userName(sale.officer) : '', balanceF: sale ? money(saleBalance(sale)) : '' };
}
function issueDoc(type, o) {
  const tpl = DB.q('templates').find(t => t.type === type); const ctx = docContext(type, o); const code = 'TRC-' + (Math.random().toString(36).slice(2, 6) + Date.now().toString(36).slice(-4)).toUpperCase();
  const html = tpl ? fillTpl(tpl.body, ctx) : '<p>No template configured for ' + esc(type) + '.</p>';
  return DB.add('docsLog', { code, type, title: tpl ? tpl.name : type, ref: (o.payment?.id) || (o.sale?.id) || '', html, ts: Date.now(), issuedBy: SESS.uid || 'system', client: ctx.client.name || '', saleNo: ctx.sale.no || '' }, { quiet: true });
}
function docSheet(d) {
  const c = company();
  return `<div class="doc"><div class="lh"><div class="row" style="gap:12px"><span style="width:42px;display:block">${logoSvg('#008C38').replace('#001F10', '#fff')}</span><b>${esc(c.name)}</b></div><span class="small">${esc(c.address || '')}</span></div><div class="qr">${qrSvg(verifyUrl(d.code))}<div class="small" style="text-align:center;margin-top:2px">${esc(d.code)}</div></div><h2 style="font-size:19px;margin-bottom:12px">${esc(d.title)}</h2>${d.html}<div class="foot">Verify this document: scan the QR code or visit ${esc(verifyUrl(d.code))} · Issued ${fmtDT(d.ts)}</div></div>`;
}
function openDoc(code) {
  const d = DB.d.docsLog.find(x => x.code === code); if (!d) return toast('Document not found.', 'bad');
  openModal({ title: esc(d.title), xl: true, body: docSheet(d), foot: `<button class="btn" data-act="ov.close">Close</button><button class="btn primary" data-act="doc.print" data-code="${code}">${icon('download', 'sm')} Print or save PDF</button>`, live: false });
}
ACT['doc.print'] = el => { const d = DB.d.docsLog.find(x => x.code === el.dataset.code); printHtml(docSheet(d)); };
ACT['doc.open'] = el => openDoc(el.dataset.code);
