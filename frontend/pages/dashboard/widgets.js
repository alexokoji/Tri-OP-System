'use strict';
/* Dashboard widgets in the Figma style: action cards, summary tiles, horizontal pill rows, small chips.
   Used by the dashboards, My work, Notifications and Search (their look lives in assets/css/figma-dash.css). */

/* a small status chip on a sage or white surface. tone: '', lime, tea, dash (outline), dark, warn */
const dMchip = (text, tone = '') => `<span class="dMchip ${tone}">${text}</span>`;

/* action card: round icon, title, one line of help. sq = tall small card with the icon on top */
function dAcard({ ic, title, desc = '', href, act, data = '', cls = '', chip = '', sq = false }) {
  const inner = `<span class="ci">${icon(ic)}</span><span class="am"><b>${title}</b>${desc ? `<span class="d">${desc}</span>` : ''}${chip ? `<span class="ach">${chip}</span>` : ''}</span><span class="ar">${icon('arrowur', 'sm')}</span>`;
  return href ? `<a class="dAcard ${sq ? 'sq' : ''} ${cls}" href="${href}">${inner}</a>` : `<button type="button" class="dAcard ${sq ? 'sq' : ''} ${cls}" data-act="${act}" ${data}>${inner}</button>`;
}

/* dark summary tile with a sentence, rows of label / value and one white button */
function dSumTile({ ic = 'sparkle', title, text = '', rows = [], btn, big, unit = '' }) {
  return `<div class="tile dark sumtile"><div class="th"><span class="ci">${icon(ic)}</span><span>${esc(title)}</span></div>${big != null ? `<div class="big">${big}${unit ? `<small>${unit}</small>` : ''}</div>` : ''}${text ?`<p class="stext">${text}</p>` : ''}${rows.length ? `<div class="srows">${rows.map(([l, v]) => `<div><span>${l}</span><b>${v}</b></div>`).join('')}</div>` : ''}${btn ? `<a class="btn wht" href="${btn.href}">${btn.label} ${icon('chevr', 'sm')}</a>` : ''}</div>`;
}

/* horizontal rows: label, pill bar, count. tone: '' (dark bars) or 'lime'. Items may carry warn and href. */
function dHrows(items, { tone = '', fmt = v => v, cols = 1, max } = {}) {
  const m = max || Math.max(...items.map(i => i.v), 1);
  return `<div class="dHrows ${tone} ${cols > 1 ? 'cols' + cols : ''}">${items.map((i, k) => { const w = Math.max(i.v / m * 100, 0); const tag = i.href ? 'a' : 'div'; return `<${tag} class="dhr ${i.warn ? 'warn' : ''}" ${i.href ? `href="${i.href}"` : ''} title="${esc(i.l)}: ${fmt(i.v)}"><span class="lb">${esc(i.l)}</span><span class="tr"><i style="width:${i.v ? Math.max(w, 6) : 0}%;--k:${k}"></i></span><b class="ct">${fmt(i.v)}</b></${tag}>`; }).join('')}</div>`;
}

/* the same two-line empty state everywhere: an icon, a line of guidance, and optionally a button */
const dEmpty = (msg, ic = 'inbox', btn = '') => `<div class="empty">${icon(ic)}<div>${esc(msg)}</div>${btn}</div>`;

/* one bar row written by hand: label, bar (v of max), text at the right. Wrap rows in <div class="dHrows">. */
const dBarRow = (l, v, max, text, { warn = false, k = 0, href } = {}) => `<${href ? 'a' : 'div'} class="dhr ${warn ? 'warn' : ''}" ${href ? `href="${href}"` : ''}><span class="lb">${esc(l)}</span><span class="tr"><i style="width:${v > 0 ? Math.min(100, Math.max(6, v / (max || 1) * 100)) : 0}%;--k:${k}"></i></span><b class="ct">${text}</b></${href ? 'a' : 'div'}>`;

/* initials for list rows whose lead is a name or a code */
const dLc = s => String(s || '').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '·';
