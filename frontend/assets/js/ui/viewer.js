'use strict';
/* ---------- document viewer ----------
   Opens a file the API serves to signed-in people (a chat attachment, an HR document, an expense quote, a task file...) in a window on the page,
   so it can be read without downloading it first. PDFs and pictures show as they are, text and CSV files as text and a table, audio and video play.
   Word, Excel and PowerPoint files cannot be shown by a browser: the viewer says so and offers the download. Nothing leaves the browser: the file is
   fetched with the person's own sign-in and shown from memory. */
const VIEW = { url: '', name: '', blob: null };
const VIEW_EXT = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', txt: 'text/plain', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', md: 'text/markdown', log: 'text/plain', xml: 'text/xml', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
function viewKind(ct, name) {
  const ext = (String(name || '').split('.').pop() || '').toLowerCase(); const t = (ct && ct !== 'application/octet-stream' ? ct : VIEW_EXT[ext] || ct || '').toLowerCase();
  if (ext === 'docx') return ['docx', t]; if (ext === 'xlsx') return ['xlsx', t]; if (ext === 'pptx') return ['pptx', t];
  if (t === 'application/pdf') return ['pdf', t];
  if (/^image\//.test(t)) return ['image', t];
  if (t === 'text/csv' || t === 'text/tab-separated-values') return ['table', t];
  if (/^text\//.test(t) || t === 'application/json' || t === 'application/xml') return ['text', t];
  if (/^audio\//.test(t)) return ['audio', t];
  if (/^video\//.test(t)) return ['video', t];
  return ['other', t];
}
function csvRows(text, sep) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length && rows.length < 301; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === sep) { row.push(cur); cur = ''; } else if (ch === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); } return rows;
}
async function viewFile(path, name, type) {
  if (!path) return toast('There is no file to open.', 'warn');
  if (!/^\/(files|zoho)\//.test(String(path))) return window.open(path, '_blank', 'noopener');      // a link to somewhere else (Drive, for example)
  let blob, ct = type || '';
  try {
    const r = await apiRequest('GET', path, { raw: true, query: { inline: '1' } });
    ct = (r.headers.get('content-type') || ct || '').split(';')[0]; blob = await r.blob();
  } catch (e) { return toast(e.message || 'Could not open the file', 'bad'); }
  const [kind, mime] = viewKind(ct, name);
  if (VIEW.url) { try { URL.revokeObjectURL(VIEW.url); } catch (e) { } }
  VIEW.blob = ['pdf', 'image', 'audio', 'video'].includes(kind) && mime ? new Blob([blob], { type: mime }) : blob; VIEW.url = URL.createObjectURL(VIEW.blob); VIEW.name = name || 'file';
  const size = blob.size < 1024 * 1024 ? Math.max(1, Math.round(blob.size / 1024)) + ' KB' : (blob.size / 1048576).toFixed(1) + ' MB';
  let body;
  if (kind === 'pdf') body = `<iframe class="vwr-frame" src="${VIEW.url}" title="${esc(name)}"></iframe>`;
  else if (kind === 'image') body = `<img class="vwr-img" src="${VIEW.url}" alt="${esc(name)}">`;
  else if (kind === 'docx' || kind === 'xlsx' || kind === 'pptx') {
    if (blob.size > 25 * 1024 * 1024) body = `<div class="vwr-none">${icon('file')}<b>${esc(name)}</b><p>This file is too large to preview. Download it to open it.</p></div>`;
    else { try { body = await (kind === 'docx' ? vwoDocx : kind === 'xlsx' ? vwoXlsx : vwoPptx)(blob); } catch (e) { body = `<div class="vwr-none">${icon('file')}<b>${esc(name)}</b><p>${esc(e.message || 'This file could not be previewed.')} Download it to open it in the program that made it.</p></div>`; } }
  }
  else if (kind === 'audio') body = `<audio class="vwr-media" controls src="${VIEW.url}"></audio>`;
  else if (kind === 'video') body = `<video class="vwr-media" controls src="${VIEW.url}"></video>`;
  else if (kind === 'text' || kind === 'table') {
    const text = await blob.slice(0, 600000).text();
    if (kind === 'table') { const rows = csvRows(text, mime === 'text/tab-separated-values' ? '\t' : ','); const cols = Math.min(24, Math.max(0, ...rows.map(r => r.length))); body = rows.length ? `<div class="vwr-table"><table class="tbl"><tbody>${rows.map((r, i) => `<tr>${Array.from({ length: cols }, (_, k) => i === 0 ? `<th>${esc(r[k] || '')}</th>` : `<td>${esc(r[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${rows.length > 300 ? '<p class="small muted">Showing the first 300 rows. Download the file to see all of it.</p>' : ''}` : '<p class="muted">The file is empty.</p>'; }
    else body = `<pre class="vwr-text">${esc(text)}</pre>${blob.size > 600000 ? '<p class="small muted">Showing the start of the file. Download it to read all of it.</p>' : ''}`;
  } else body = `<div class="vwr-none">${icon('file')}<b>${esc(name)}</b><p>A preview is not available for this kind of file (${esc((String(name).split('.').pop() || 'file').toUpperCase())}). Download it to open it in the program that made it.</p></div>`;
  openModal({ title: esc(name || 'Document'), xl: true, live: false, body: `<div class="vwr">${body}</div><div class="small muted vwr-meta">${esc(size)}</div>`,
    foot: `<button class="btn" data-act="vwr.full">${icon('arrowur', 'sm')} Full screen</button><button class="btn" data-act="file.save">${icon('download', 'sm')} Download</button>${['pdf', 'image'].includes(kind) ? `<button class="btn" data-act="file.tab">${icon('arrowur', 'sm')} Open in New Tab</button>` : ''}<button class="btn primary" data-act="ov.close">Close</button>` });
}
ACT['file.view'] = el => viewFile(el.dataset.url, el.dataset.name, el.dataset.type);
ACT['file.save'] = () => { if (!VIEW.url) return; const a = document.createElement('a'); a.href = VIEW.url; a.download = VIEW.name; document.body.appendChild(a); a.click(); a.remove(); };
ACT['file.tab'] = () => { if (VIEW.url) window.open(VIEW.url, '_blank', 'noopener'); };

/* Full screen: the window fills the whole screen (and the browser's own full screen is used where it exists), so a document can be read properly. The same button leaves it. */
ACT['vwr.full'] = el => {
  const m = el.closest('.modal'); if (!m) return; const on = m.classList.toggle('maxi');
  el.innerHTML = on ? `${icon('x', 'sm')} Exit full screen` : `${icon('arrowur', 'sm')} Full screen`;
  if (on) { const r = m.requestFullscreen || m.webkitRequestFullscreen; if (r) { try { Promise.resolve(r.call(m)).catch(() => { }); } catch (e) { } } }
  else if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => { });
};
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.querySelectorAll('.modal.maxi').forEach(m => { m.classList.remove('maxi'); const b = m.querySelector('[data-act="vwr.full"]'); if (b) b.innerHTML = `${icon('arrowur', 'sm')} Full screen`; }); });
