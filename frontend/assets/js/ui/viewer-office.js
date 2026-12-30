'use strict';
/* ---------- document viewer: Word, Excel and PowerPoint ----------
   A browser cannot open these, so the viewer reads them itself, on the person's own computer (nothing is sent anywhere):
   Word files become a page of text and pictures (mammoth), Excel files a table per sheet and PowerPoint files the text of each slide (read with fflate).
   Layout is simplified: it is for reading. Download the file to see it exactly as it was made. */
const VWO = { loading: {} };
function vwoScript(src) { return VWO.loading[src] || (VWO.loading[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete VWO.loading[src]; rej(new Error('Could not load the viewer parts. Check your connection and try again.')); }; document.head.appendChild(s); })); }
const vwoXml = (txt) => new DOMParser().parseFromString(txt, 'application/xml');
const vwoText = (bytes) => new TextDecoder('utf-8').decode(bytes);
const vwoCol = (ref) => { let n = 0; for (const ch of String(ref).replace(/[0-9]/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
const vwoColName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

/* The page for a Word file, shown in a locked frame: no scripts, no outside connections. */
async function vwoDocx(blob) {
  await vwoScript('assets/vendor/mammoth.browser.min.js');
  const r = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() });
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;
  const css = `<style>body{font:15px/1.6 Georgia,'Times New Roman',serif;color:#1d2433;margin:28px auto;max-width:780px;padding:0 24px}h1,h2,h3{font-family:Arial,sans-serif;line-height:1.25}table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #c9d3cc;padding:6px 10px;vertical-align:top}img{max-width:100%}p{margin:0 0 10px}</style>`;
  const doc = `<!doctype html><meta charset="utf-8">${csp}${css}<body>${r.value || '<p style="color:#6b7a70">This document has no text to show.</p>'}</body>`;
  const warn = (r.messages || []).length ? `<p class="small muted" style="margin-top:6px">Some formatting could not be shown. Download the file to see all of it.</p>` : '';
  return `<iframe class="vwr-frame" sandbox="" referrerpolicy="no-referrer" title="Document" srcdoc="${esc(doc)}"></iframe>${warn}`;
}

/* Excel: a table for every sheet, the first 300 rows and 26 columns of each. */
async function vwoXlsx(blob) {
  await vwoScript('assets/vendor/fflate.umd.js');
  const z = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()), { filter: f => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(f.name) });
  if (!z['xl/workbook.xml']) throw new Error('This is not a readable Excel file.');
  const shared = z['xl/sharedStrings.xml'] ? [...vwoXml(vwoText(z['xl/sharedStrings.xml'])).getElementsByTagName('si')].map(si => [...si.getElementsByTagName('t')].map(t => t.textContent).join('')) : [];
  const rels = {}; if (z['xl/_rels/workbook.xml.rels']) for (const r of vwoXml(vwoText(z['xl/_rels/workbook.xml.rels'])).getElementsByTagName('Relationship')) rels[r.getAttribute('Id')] = r.getAttribute('Target');
  const sheets = [...vwoXml(vwoText(z['xl/workbook.xml'])).getElementsByTagName('sheet')].map((s, i) => { const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'); let t = rels[rid] || `worksheets/sheet${i + 1}.xml`; t = t.replace(/^\/?(xl\/)?/, ''); return { name: s.getAttribute('name') || 'Sheet ' + (i + 1), path: 'xl/' + t }; });
  const out = [];
  for (const sh of sheets) {
    const bytes = z[sh.path]; if (!bytes) continue;
    const rows = []; let maxc = 0;
    for (const row of [...vwoXml(vwoText(bytes)).getElementsByTagName('row')].slice(0, 300)) {
      const cells = [];
      for (const c of row.getElementsByTagName('c')) {
        const i = vwoCol(c.getAttribute('r') || ''); if (i > 25 || i < 0) continue; const t = c.getAttribute('t'); const v = c.getElementsByTagName('v')[0];
        let val = ''; if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map(x => x.textContent).join(''); else if (v) val = t === 's' ? (shared[+v.textContent] ?? '') : t === 'b' ? (v.textContent === '1' ? 'TRUE' : 'FALSE') : v.textContent;
        cells[i] = val; maxc = Math.max(maxc, i + 1);
      }
      rows.push(cells);
    }
    out.push({ name: sh.name, rows, cols: Math.min(26, maxc) });
  }
  if (!out.length) return `<div class="vwr-none">${icon('file')}<b>No sheets to show</b></div>`;
  const tab = (s, i) => `<div class="vwo-sheet" data-sheet="${i}" ${i ? 'hidden' : ''}><div class="vwr-table"><table class="tbl"><thead><tr><th></th>${Array.from({ length: s.cols }, (_, c) => `<th>${vwoColName(c)}</th>`).join('')}</tr></thead><tbody>${s.rows.map((r, n) => `<tr><td class="muted small">${n + 1}</td>${Array.from({ length: s.cols }, (_, c) => `<td>${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${s.rows.length >= 300 ? '<p class="small muted">Showing the first 300 rows. Download the file to see all of it.</p>' : ''}</div>`;
  return `<div class="row wrap vwo-tabs" style="gap:6px;margin-bottom:10px">${out.map((s, i) => `<button type="button" class="btn sm ${i ? '' : 'primary'}" data-act="vwo.sheet" data-i="${i}">${esc(s.name)}</button>`).join('')}</div>${out.map(tab).join('')}<p class="small muted">Dates and formulas are shown as stored in the file.</p>`;
}
ACT['vwo.sheet'] = el => { const root = el.closest('.vwr'); if (!root) return; root.querySelectorAll('.vwo-sheet').forEach(s => { s.hidden = s.dataset.sheet !== el.dataset.i; }); el.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('primary', b === el)); };

/* PowerPoint: the text on each slide. */
async function vwoPptx(blob) {
  await vwoScript('assets/vendor/fflate.umd.js');
  const z = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()), { filter: f => /^ppt\/slides\/slide\d+\.xml$/.test(f.name) });
  const names = Object.keys(z).sort((a, b) => parseInt(a.match(/(\d+)\.xml$/)[1]) - parseInt(b.match(/(\d+)\.xml$/)[1]));
  if (!names.length) throw new Error('This is not a readable PowerPoint file.');
  return `<p class="small muted" style="margin-bottom:10px">The text of each slide. Pictures, charts and layout are not shown: download the file to see the slides as made.</p>` + names.map((n, i) => {
    const paras = [...vwoXml(vwoText(z[n])).getElementsByTagName('a:p')].map(p => [...p.getElementsByTagName('a:t')].map(t => t.textContent).join('')).filter(Boolean);
    return `<section class="card" style="margin-bottom:10px"><div class="ch"><h3>Slide ${i + 1}</h3></div><div class="cb">${paras.length ? paras.map((p, k) => k === 0 ? `<p><b>${esc(p)}</b></p>` : `<p>${esc(p)}</p>`).join('') : '<p class="muted">No text on this slide.</p>'}</div></section>`;
  }).join('');
}
