'use strict';
/* Sales area widgets (CRM, inventory, realtors, customer experience): the Figma patterns used on more than one page.
   Styling lives in assets/css/figma-sales.css under .pg-sales. */

/* Wraps a whole page so the area's CSS can reach it. */
const sgPage = (name, html) => `<div class="pg-sales pg-sales-${name}">${html}</div>`;
/* A row of KPI tiles (3 or 4). Each item is the argument of tile(). */
/* how many records were created between a and b days ago (for the week-on-week delta lines) */
const wkN = (list, a, b) => list.filter(l => { const age = Date.now() - (l.created || 0); return age >= a * 864e5 && age < b * 864e5; }).length;
const sgTiles = list => `<div class="grid g${list.length === 3 ? 3 : 4} sg-tiles">${list.map(tile).join('')}</div>`;
/* Horizontal bar rows: label, bar, count. items: [{l, v, sub?, warn?}] */
function sgRows(items, { fmt = v => v, max, empty = 'Nothing to show yet.', ic = 'inbox' } = {}) {
  if (!items.length) return emptyState(empty, ic);
  const m = max || Math.max(...items.map(i => i.v), 1);
  return `<div class="sg-rows">${items.map(i => `<div class="sg-r ${i.v ? '' : 'zero'} ${i.warn ? 'warn' : ''}"><span class="l">${esc(i.l)}${i.sub ? `<small>${esc(i.sub)}</small>` : ''}</span><span class="bar"><i style="width:${Math.max(i.v ? 4 : 0, Math.min(100, i.v / m * 100))}%"></i></span><b class="v">${fmt(i.v)}</b></div>`).join('')}</div>`;
}
/* Segmented filter for a table: sets one of the table's filters (the table keeps its own state). items: [[value, label, count?]] */
function sgFilter(tid, key, items, all = 'All') {
  const cur = (TBL[tid] && TBL[tid].f[key]) || '';
  const list = [['', all, null]].concat(items);
  return `<div class="seg sg-seg" role="tablist">${list.map(([v, l, n]) => `<button type="button" data-act="sg.tf" data-t="${tid}" data-f="${key}" data-v="${esc(v)}" class="${String(v) === cur ? 'on' : ''}">${esc(l)}${n != null ? `<span class="n">${n}</span>` : ''}</button>`).join('')}</div>`;
}
ACT['sg.tf'] = el => { const st = TBL[el.dataset.t]; if (!st) return; st.f[el.dataset.f] = el.dataset.v; st.page = 0; render(); };
/* A page-level info banner in the Figma style (round icon, text, optional action on the right). */
const sgBanner = (ic, html, act = '') => `<div class="sg-banner"><span class="ci">${icon(ic)}</span><div class="bt">${html}</div>${act}</div>`;
/* A toolbar row above a table or board: filters on the left, the segmented control or a hint on the right. */
const sgBar = (left, right = '') => `<div class="sg-bar">${left}<span class="sp"></span>${right}</div>`;
/* A stacked status bar (dark, lime, dashed) for "how many of these are in each state". parts: [{v, cls, l}] */
function sgStack(parts, total) {
  const t = total || sum(parts, p => p.v) || 1;
  return `<div class="sg-stack" role="img" aria-label="${esc(parts.map(p => p.l + ' ' + p.v).join(', '))}">${parts.filter(p => p.v > 0).map(p => `<i class="${p.cls}" style="flex:${p.v / t}" title="${esc(p.l)}: ${p.v}"></i>`).join('') || '<i class="none" style="flex:1"></i>'}</div>`;
}
const sgLegend = parts => `<div class="sg-leg">${parts.map(p => `<span><i class="${p.cls}"></i>${esc(p.l)} <b>${p.v}</b></span>`).join('')}</div>`;
/* Short number for a tile when the money is large. */
const sgN = n => Number(n || 0).toLocaleString('en-GB');

/* Drawer list rows sit on the white drawer, so they take the sage tint (class sg-d). */
const sgIntRow = i => lrow({ ic: { Call: 'phone', Visit: 'pin', Email: 'mail', WhatsApp: 'chat', SMS: 'chat', Inspection: 'inspect' }[i.type] || 'edit', tone: 'dark', cls: 'sg-d', title: esc(i.type) + (typeof callInfo === 'function' && callInfo(i) ? ' (' + esc(callInfo(i)) + ')' : '') + ' · ' + esc(i.note), sub: fmtDT(i.ts) + ' · ' + esc(userName(i.by)) });
const sgDrawerEmpty = (msg, ic = 'inbox') => `<div class="sg-none sg-d-none">${icon(ic)}<span>${esc(msg)}</span></div>`;
