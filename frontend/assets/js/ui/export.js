'use strict';
/* ---------- exporting ----------
   One export window for every table and report: Excel, CSV, PDF, Word, or print, and "Save to Workspace", which puts the same file in a folder of the
   company's Zoho WorkDrive (see Workspace) so it can be found there and in Tri-OP. The files are made in the browser from the rows on screen,
   so what is exported is what the person sees, with their search and filters applied. */

const XP = { loading: null };
const xpEsc = s => String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const xpBytes = s => new TextEncoder().encode(s);
function xpZip() { return XP.loading || (XP.loading = vwoScript('assets/vendor/fflate.umd.js')); }
const XP_FORMATS = { xlsx: ['Excel', '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], csv: ['CSV', '.csv', 'text/csv'], pdf: ['PDF', '.pdf', 'application/pdf'], docx: ['Word', '.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'] };
const xpCell = (c, r) => { const v = typeof c.x === 'function' ? c.x(r) : r[c.k]; return v === undefined || v === null ? '' : v; };
const xpCol = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

/* ---- Excel (.xlsx) ---- */
async function xpXlsx(title, cols, rows) {
  await xpZip();
  const widths = cols.map((c, i) => Math.min(60, Math.max(8, String(c.l).length + 2, ...rows.slice(0, 200).map(r => String(xpCell(c, r)).length + 2))));
  const cell = (v, ref, st) => { if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${st}"><v>${v}</v></c>`; const s = String(v); return s === '' ? `<c r="${ref}" s="${st}"/>` : `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xpEsc(s)}</t></is></c>`; };
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1">${cols.map((c, i) => cell(c.l, xpCol(i) + '1', 1)).join('')}</row>${rows.map((r, n) => `<row r="${n + 2}">${cols.map((c, i) => cell(xpCell(c, r), xpCol(i) + (n + 2), 0)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const name = xpEsc(String(title).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31) || 'Sheet1');
  const files = {
    '[Content_Types].xml': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`),
    '_rels/.rels': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE3EFE6"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`),
    'xl/worksheets/sheet1.xml': xpBytes(sheet),
  };
  return new Blob([fflate.zipSync(files)], { type: XP_FORMATS.xlsx[2] });
}

/* ---- Word (.docx) ---- */
async function xpDocx(title, cols, rows) {
  await xpZip();
  const land = cols.length > 5; const tw = land ? 14400 : 9360; const w = Math.floor(tw / cols.length);
  const run = (t, b) => `<w:r><w:rPr>${b ? '<w:b/>' : ''}<w:sz w:val="${cols.length > 8 ? 14 : 18}"/></w:rPr><w:t xml:space="preserve">${xpEsc(t)}</w:t></w:r>`;
  const tc = (t, b, shade) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${shade ? '<w:shd w:val="clear" w:color="auto" w:fill="E3EFE6"/>' : ''}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run(String(t), b)}</w:p></w:tc>`;
  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="B7C7BB"/>`).join('');
  const table = `<w:tbl><w:tblPr><w:tblW w:w="${tw}" w:type="dxa"/><w:tblBorders>${border}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${cols.map(() => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr>${cols.map(c => tc(c.l, true, true)).join('')}</w:tr>${rows.map(r => `<w:tr>${cols.map(c => tc(xpCell(c, r), false, false)).join('')}</w:tr>`).join('')}</w:tbl>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:after="60"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${xpEsc(title)}</w:t></w:r></w:p><w:p><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:rPr><w:color w:val="6B7A70"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${xpEsc(company().name + ' · ' + fmtDate(today()) + ' · ' + rows.length + ' row' + (rows.length === 1 ? '' : 's'))}</w:t></w:r></w:p>${table}<w:sectPr><w:pgSz w:w="${land ? 16838 : 11906}" w:h="${land ? 11906 : 16838}"${land ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const files = {
    '[Content_Types].xml': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': xpBytes(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': xpBytes(doc),
  };
  return new Blob([fflate.zipSync(files)], { type: XP_FORMATS.docx[2] });
}

/* ---- PDF: made by hand (no library), Helvetica, a header on every page ---- */
function xpPdf(title, cols, rows) {
  const land = cols.length > 5; const W = land ? 842 : 595, H = land ? 595 : 842, M = 36; const FS = cols.length > 9 ? 6.5 : cols.length > 6 ? 7.5 : 9; const RH = FS + 7;
  const latin = s => String(s ?? '').replace(/₦/g, 'N').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/\s+/g, ' ').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
  const esc = s => latin(s).replace(/[\\()]/g, m => '\\' + m);
  const cw = FS * 0.52;                                   // an average character
  const want = cols.map((c, i) => Math.min(48, Math.max(String(c.l).length, ...rows.slice(0, 150).map(r => latin(xpCell(c, r)).length), 4)));
  const total = want.reduce((a, b) => a + b, 0), avail = W - 2 * M; const widths = want.map(w => Math.max(28, avail * w / total));
  const fit = (s, w) => { s = latin(s); const n = Math.max(1, Math.floor((w - 6) / cw)); return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '~' : s; };
  const perPage = Math.max(1, Math.floor((H - 2 * M - 52) / RH) - 1);
  const pages = []; for (let i = 0; i < Math.max(1, rows.length); i += perPage) pages.push(rows.slice(i, i + perPage));
  const objs = []; const add = s => { objs.push(s); return objs.length; };
  const fReg = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), fBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pagesIdx = add(''); const pageIds = [];
  pages.forEach((chunk, pn) => {
    let y = H - M; const out = [];
    out.push(`BT /F2 14 Tf ${M} ${y - 10} Td (${esc(title)}) Tj ET`); y -= 26;
    out.push(`BT /F1 8 Tf 0.42 0.48 0.44 rg ${M} ${y - 6} Td (${esc(company().name + '  ' + fmtDate(today()) + '  ' + rows.length + ' row' + (rows.length === 1 ? '' : 's'))}) Tj ET 0 g`); y -= 20;
    let x = M; out.push(`0.89 0.94 0.9 rg ${M} ${y - RH + 3} ${avail} ${RH} re f 0 g`);
    cols.forEach((c, i) => { out.push(`BT /F2 ${FS} Tf ${x + 3} ${y - FS - 0} Td (${esc(fit(c.l, widths[i]))}) Tj ET`); x += widths[i]; }); y -= RH;
    chunk.forEach((r, n) => { x = M; if (n % 2) out.push(`0.96 0.97 0.96 rg ${M} ${y - RH + 3} ${avail} ${RH} re f 0 g`); cols.forEach((c, i) => { out.push(`BT /F1 ${FS} Tf ${x + 3} ${y - FS} Td (${esc(fit(xpCell(c, r), widths[i]))}) Tj ET`); x += widths[i]; }); y -= RH; });
    out.push(`BT /F1 7 Tf 0.42 0.48 0.44 rg ${M} ${M - 14} Td (Exported from Tri-OP by ${esc(me().name)}) Tj ET BT /F1 7 Tf ${W - M - 40} ${M - 14} Td (Page ${pn + 1} of ${pages.length}) Tj ET 0 g`);
    const stream = out.join('\n'); const sid = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesIdx} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${fReg} 0 R /F2 ${fBold} 0 R >> >> /Contents ${sid} 0 R >>`));
  });
  objs[pagesIdx - 1] = `<< /Type /Pages /Kids [${pageIds.map(i => i + ' 0 R').join(' ')}] /Count ${pageIds.length} >>`;
  const cat = add(`<< /Type /Catalog /Pages ${pagesIdx} 0 R >>`);
  let pdf = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length; pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R /Info << /Title (${esc(title)}) /Producer (Tri-OP) >> >>\nstartxref\n${xref}\n%%EOF`;
  const bytes = new Uint8Array(pdf.length); for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 255;
  return new Blob([bytes], { type: 'application/pdf' });
}

/* ---- one file in the chosen format ---- */
async function exportFile(title, cols, rows, fmt) {
  const name = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') + '-' + today() + XP_FORMATS[fmt][1];
  const blob = fmt === 'xlsx' ? await xpXlsx(title, cols, rows) : fmt === 'docx' ? await xpDocx(title, cols, rows) : fmt === 'pdf' ? xpPdf(title, cols, rows) : new Blob(['\ufeff' + toCSV(cols, rows)], { type: 'text/csv;charset=utf-8' });
  return { name, blob };
}
function xpSave(name, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800); }

/* The window every Export button opens. `get()` returns { title, cols, rows } as they are at that moment. */
const XPW = { get: null };
function openExport(get) {
  XPW.get = get; const { title, rows } = get();
  const ws = perm('workspace', 'upload');
  openModal({ title: 'Export', live: false, body: `<p class="muted" style="margin-bottom:14px">${esc(title)}: ${rows.length} row${rows.length === 1 ? '' : 's'}, as they are on screen with your search and filters.</p>
    <div class="grid g2" style="gap:8px">${Object.entries(XP_FORMATS).map(([k, v]) => `<button class="btn" data-act="xp.go" data-f="${k}">${icon('download', 'sm')} ${v[0]} (${v[1]})</button>`).join('')}<button class="btn" data-act="xp.go" data-f="print">${icon('file', 'sm')} Print</button></div>
    ${ws ? `<div class="sep" style="margin:16px 0 10px"></div><div class="fld" style="margin:0"><label>Save to Workspace (Zoho WorkDrive)</label><div class="row wrap" style="gap:8px"><select id="xp-ws" style="flex:1;min-width:150px">${Object.entries(XP_FORMATS).map(([k, v]) => `<option value="${k}">${v[0]} (${v[1]})</option>`).join('')}</select><button class="btn primary" data-act="xp.ws">${icon('upload', 'sm')} Choose folder…</button></div><div class="hint small muted" style="margin-top:6px">Puts a copy in a Zoho folder you can add to, so it is there in Workspace and in Zoho.</div></div>` : ''}` });
}
ACT['xp.go'] = async el => {
  const { title, cols, rows } = XPW.get(); const f = el.dataset.f;
  try {
    if (f === 'print') { exportRows(title, cols, rows, 'pdf'); closeOverlay(); return; }
    toast('Preparing the ' + XP_FORMATS[f][0] + ' file…'); const file = await exportFile(title, cols, rows, f);
    audit('export', 'export', title, rows.length + ' rows as ' + f); xpSave(file.name, file.blob); closeOverlay();
  } catch (e) { toast(e.message || 'Could not make the file', 'bad'); }
};
ACT['xp.ws'] = async () => {
  const { title, cols, rows } = XPW.get(); const f = ($('#xp-ws') || {}).value || 'xlsx';
  try { await sendToWorkspace(() => exportFile(title, cols, rows, f), title + ' (' + XP_FORMATS[f][0] + ')'); } catch (e) { toast(e.message || 'Could not save to Workspace', 'bad'); }
};

/* Puts a file in a Zoho folder chosen by the person (only folders they may add to are offered). `make` returns { name, blob }. */
async function sendToWorkspace(make, label) {
  const st = await API.maybe('/zoho/status');
  if (!st) return toast('Workspace is not available to your role.', 'warn');
  if (!st.connected) return toast('Zoho is not connected yet. An administrator connects it in Workspace.', 'warn');
  wsPicker('Save', '', async (to, name) => {
    toast('Saving to ' + name + '…');
    try {
      const file = await make(); if (file.blob.size > 50 * 1024 * 1024) return toast('That file is larger than 50 MB.', 'bad');
      const form = new FormData(); form.append('folder_id', to); form.append('file', file.blob, file.name);
      await apiRequest('POST', '/zoho/upload', { form }); audit('export', 'export', label || file.name, 'saved to Workspace folder ' + name);
      const path = WSP.stack.map(x => ({ id: x.id, name: x.name })); closeAllOverlays();
      const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = `Saved ${esc(file.name)} in ${esc(name)}. <button class="btn sm" style="margin-left:10px" type="button">Open Workspace</button>`;
      t.querySelector('button').onclick = () => { t.remove(); WS.stack = path; DB.invalidate(['wsItems']); location.hash = '#/workspace'; };
      $('#toasts').appendChild(t); setTimeout(() => t.remove(), 9000);
    } catch (e) { toast(e.message || 'Could not save to Workspace', 'bad'); }
  });
}

/* A file the server makes (a report as PDF or Excel, a data export): fetched with the person's own sign-in, as { name, blob }. */
async function serverFile(path, query, fallback) {
  const r = await apiRequest('GET', path, { raw: true, query }); const blob = await r.blob();
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(r.headers.get('content-disposition') || '');
  return { name: m ? decodeURIComponent(m[1]) : fallback, blob };
}
/* Asks which format, then which Zoho folder, for a file the server makes. */
function serverToWorkspace(path, query, label, formats) {
  openForm({ title: 'Save to Workspace', fields: [{ n: 'f', l: 'Format', t: 'select', blank: false, o: formats }], vals: { f: formats[0][0] }, submit: 'Choose folder…',
    onSubmit: v => { closeAllOverlays(); sendToWorkspace(() => serverFile(path, { ...query, format: v.f }, 'report.' + v.f), label); return false; } });
}

/* ---- printed documents: print, a PDF file, or Workspace ---- */
const PRN = { html: '' };
const prnTitle = html => { const d = document.createElement('div'); d.innerHTML = html; const h = d.querySelector('.lh b, h1, h2, b'); return (h ? h.textContent : 'document').trim().slice(0, 80) || 'document'; };
function openPrintChoice(html) {
  PRN.html = html; const ws = perm('workspace', 'upload');
  openModal({ title: 'Print or save', live: false, body: `<p class="muted" style="margin-bottom:12px">${esc(prnTitle(html))}</p><div class="stack" style="gap:8px"><button class="btn primary" data-act="prn.print">${icon('file', 'sm')} Print</button><button class="btn" data-act="prn.pdf">${icon('download', 'sm')} Download as PDF</button>${ws ? `<button class="btn" data-act="prn.ws">${icon('upload', 'sm')} Save PDF to Workspace (Zoho WorkDrive)</button>` : ''}</div>` });
}
/* The document as a PDF, made in the browser the way it looks on screen. */
async function documentPdf(html, title) {
  await Promise.all([vwoScript('assets/vendor/html2canvas.min.js'), vwoScript('assets/vendor/jspdf.umd.min.js')]);
  const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;background:#fff'; host.innerHTML = html; document.body.appendChild(host);
  let canvas; try { canvas = await html2canvas(host, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false }); } finally { host.remove(); }
  const pdf = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' }); const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight(); const mg = 24;
  const k = (pw - 2 * mg) / canvas.width, slice = Math.floor((ph - 2 * mg) / k);
  for (let y = 0, n = 0; y < canvas.height; y += slice, n++) {
    const h = Math.min(slice, canvas.height - y); const c = document.createElement('canvas'); c.width = canvas.width; c.height = h; c.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
    if (n) pdf.addPage(); pdf.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', mg, mg, pw - 2 * mg, h * k);
  }
  pdf.setProperties({ title }); const name = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') + '-' + today() + '.pdf';
  return { name, blob: pdf.output('blob') };
}
ACT['prn.print'] = () => { closeOverlay(); printNow(PRN.html); };
ACT['prn.pdf'] = async () => { const html = PRN.html, t = prnTitle(html); try { toast('Making the PDF…'); const f = await documentPdf(html, t); audit('export', 'export', t, 'document as PDF'); xpSave(f.name, f.blob); closeOverlay(); } catch (e) { toast(e.message || 'Could not make the PDF', 'bad'); } };
ACT['prn.ws'] = () => { const html = PRN.html, t = prnTitle(html); sendToWorkspace(() => documentPdf(html, t), t); };
