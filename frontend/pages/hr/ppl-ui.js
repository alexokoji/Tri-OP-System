'use strict';
/* People area (HR, Performance, Learning, Chat): small helpers shared by these pages only.
   Everything here only builds markup in the Figma visual language; the styling is in assets/css/figma-people.css. */

/* A round lead with the person's initials; the colour cycles between lime, dark and sage like the Figma lists. */
const pplTone = n => ['', 'dark', 'sage'][[...String(n || '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 3];
const pplLead = (name, size = '') => `<span class="pp-lead ${pplTone(name)} ${size}" title="${esc(name)}">${esc(initials(name))}</span>`;
const pplIcon = (ic, tone = '') => `<span class="pp-lead ${tone}">${icon(ic)}</span>`;
/* Name and a second line, with the round lead: the person cell of every table. */
const pplWho = (name, sub = '', lead) => `<div class="pp-who">${lead || pplLead(name)}<div class="cellmain"><b>${esc(name)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div></div>`;
/* Wraps a whole page in its own scope class. */
const pplPage = (cls, html) => `<div class="pg-people ${cls}">${html}</div>`;
/* Row of big-number tiles that adapts to how many there are. */
const pplKpis = (tiles, cls = '') => `<div class="pp-kpis ${cls}" style="--n:${tiles.length}">${tiles.join('')}</div>`;
/* Pills in a row: dark pills for what is done, dashed outline for what is still open (the Figma pill meter). */
function pplPips(done, total, { max = 12, label = '' } = {}) {
  total = Math.max(0, Math.round(total)); done = Math.max(0, Math.min(total, Math.round(done)));
  if (!total) return `<span class="pill mute">None</span>`;
  const n = Math.min(total, max), on = total > max ? Math.round(done / total * n) : done;
  return `<span class="pp-pips" title="${done} of ${total}">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? 'on' : ''}" style="--k:${i}"></i>`).join('')}${label ? `<em>${esc(label)}</em>` : ''}</span>`;
}
/* One pill split into coloured parts: [{v, c}] where c is on | late | leave | off | warn | bad; empty part is dashed. */
function pplSplit(parts, total) {
  total = total || sum(parts, p => p.v);
  if (!total) return `<div class="pp-split empty"></div>`;
  return `<div class="pp-split">${parts.filter(p => p.v > 0).map((p, i) => `<i class="${p.c}" style="flex:${p.v};--k:${i}" title="${esc(p.l || '')} ${p.v}"></i>`).join('')}</div>`;
}
const pplLegend = items => `<div class="pp-legend">${items.map(([c, l, v]) => `<span><i class="${c}"></i>${esc(l)}${v != null ? ` <b>${v}</b>` : ''}</span>`).join('')}</div>`;
/* Label / value pairs as white pill rows. */
const pplKv = rows => `<div class="pp-kv">${rows.filter(Boolean).map(([k, v]) => `<div><span>${esc(k)}</span><b>${v ?? '—'}</b></div>`).join('')}</div>`;
/* A boxed section (sage) used inside drawers and long cards. */
const pplSec = (title, body, ic) => `<section class="pp-sec"><h4>${ic ? `<span class="ci">${icon(ic)}</span>` : ''}${title}</h4>${body}</section>`;
/* A message or help line with an icon (replaces the plain info alert). */
const pplNote = (ic, text) => `<div class="pp-note">${pplIcon(ic)}<p>${text}</p></div>`;
/* Chips (filter chips with a count). They either set a filter of a table (key) or a value in UI (ui), then redraw the table body. */
function pplChips(tableId, key, items, cur, ui) {
  return `<div class="pp-chips" role="group" aria-label="Filter">${items.map(([v, l, n]) => `<button type="button" class="${String(cur || '') === String(v) ? 'on' : ''}" data-act="ppl.chip" data-t="${tableId}" ${ui ? `data-ui="${ui}"` : `data-k="${key}"`} data-v="${esc(v)}">${esc(l)}${n != null ? ` <b>${n}</b>` : ''}</button>`).join('')}</div>`;
}
ACT['ppl.chip'] = el => {
  const st = TBL[el.dataset.t]; if (!st) return;
  if (el.dataset.ui) UI[el.dataset.ui] = el.dataset.v; else st.f[el.dataset.k] = el.dataset.v;
  st.page = 0; retable(el.dataset.t);
  el.closest('.pp-chips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el));
};
const pplWeekend = () => { const d = new Date(today() + 'T12:00:00').getDay(); return d === 0 || d === 6; };
/* Friendly empty state: an icon and one line. */
const pplEmpty = (msg, ic = 'inbox') => `<div class="pp-empty">${icon(ic)}<div>${esc(msg)}</div></div>`;
/* Five stars as drawn icons (the rating itself stays a number next to it). */
const pplStars = (r, max = 5) => r ? `<span class="pp-star" title="${r} of ${max}">${Array.from({ length: max }, (_, i) => `<span class="${i < Math.round(r) ? '' : 'x'}">${icon('star')}</span>`).join('')}</span>` : '';
