'use strict';
/* One way to see the same records three ways: List (the default), Kanban (columns by status) and Gantt (bars over time).
   A page hands over its records and says how each one looks in a column or as a bar; this draws the switcher and whichever view is chosen. */
const VW = {};   // page id -> { move(itemId, columnKey) } for dragging cards between Kanban columns
const VW_LABEL = { list: 'List', kanban: 'Kanban', gantt: 'Gantt' };
const vwCur = (id, kinds) => { const v = (UI.views || {})[id]; return kinds.includes(v) ? v : 'list'; };
ACT['vw.set'] = el => { UI.views = UI.views || {}; UI.views[el.dataset.id] = el.dataset.k; render(); };

function vwKanban(id, o) {
  const items = o.items || []; VW[id] = { move: o.move || null };
  const card = r => { const c = o.card(r); const late = c.late ? ' late' : '';
    return `<div class="kc wk-kc vw-kc${late}" ${o.move ? 'draggable="true"' : ''} data-vid="${id}" data-vitem="${esc(r.id)}" ${o.open ? o.open(r) : ''}><div class="top">${c.top || ''}${c.flag ? `<span class="sp"></span>${c.flag}` : ''}</div><b>${esc(c.title || '')}</b>${c.sub ? `<div class="small muted">${c.sub}</div>` : ''}${c.body || ''}<div class="meta">${c.meta || ''}${c.due ? `<span class="sp"></span>${c.due}` : ''}</div></div>`; };
  return `<div class="board wk-board vw-board" style="grid-auto-columns:minmax(230px,1fr)">${o.cols.map(([k, l, ic]) => { const col = items.filter(r => o.of(r) === k); return `<div class="col vw-col" data-vid="${id}" data-vcol="${esc(k)}"><div class="chd">${ic ? `<span class="ci">${icon(ic)}</span>` : ''}<b>${esc(l)}</b><span class="n">${col.length}</span></div>${col.map(card).join('') || '<div class="wk-none small muted">Nothing here</div>'}</div>`; }).join('')}</div>`;
}
function vwGantt(id, o) {
  const ps = (o.items || []).map(r => ({ r, s: o.start(r), e: o.end(r) })).filter(x => x.s).map(x => ({ ...x, e: x.e && x.e >= x.s ? x.e : x.s })).sort(by(x => x.s));
  if (!ps.length) return emptyState(o.empty || 'Nothing with dates to show yet.', 'gantt');
  const min = ps.reduce((m, p) => p.s < m ? p.s : m, ps[0].s), max = ps.reduce((m, p) => p.e > m ? p.e : m, ps[0].e);
  const from = addDays(min, -2), total = Math.max(daysBetween(from, addDays(max, 3)), 14); const pos = d => Math.max(0, daysBetween(from, d) / total * 100); const ticks = []; for (let i = 0; i <= total; i += Math.ceil(total / 10)) ticks.push(i);
  const row = ({ r, s, e }) => { const t = o.tone ? o.tone(r) : ''; const l = pos(s), w = Math.max(pos(e) - l, 1.5);
    return `<div class="gr" style="grid-template-columns:230px 1fr"><div class="gl" title="${esc(o.title(r))}">${esc(o.title(r))}${o.sub ? ` <span class="muted">· ${esc(o.sub(r))}</span>` : ''}</div><div class="gb">${today() >= from ? `<span class="today" style="left:${pos(today())}%"></span>` : ''}<i class="${t}" style="left:${l}%;width:${w}%;${o.open ? 'cursor:pointer' : ''}" ${o.open ? o.open(r) : ''} title="${esc(o.title(r))}: ${fmtDate(s)} to ${fmtDate(e)}">${o.label ? esc(o.label(r)) : ''}</i></div></div>`; };
  return `<div class="wk-bar"><span class="sp"></span><span class="wk-legend"><i class="p"></i>${esc(o.legend || 'On the way')}<i class="d"></i>Done<i class="l"></i>Late</span></div><div class="gantt"><div style="min-width:760px"><div class="gr gh" style="grid-template-columns:230px 1fr"><div class="gl">${esc(o.head || 'Item')}</div><div class="gb">${ticks.map(i => `<span style="left:${i / total * 100}%">${fmtDate(addDays(from, i)).slice(0, 6)}</span>`).join('')}</div></div>${ps.map(row).join('')}</div></div>`;
}
/* o: { kinds: ['list','kanban','gantt'], list: html, kanban: {...vwKanban}, gantt: {...vwGantt}, extra: html shown at the right of the switcher } */
function views(id, o) {
  const kinds = o.kinds || ['list', 'kanban', 'gantt']; const cur = vwCur(id, kinds);
  const bar = `<div class="wk-views vw-bar"><div class="seg" role="tablist">${kinds.map(k => `<button type="button" data-act="vw.set" data-id="${id}" data-k="${k}" class="${k === cur ? 'on' : ''}">${VW_LABEL[k]}</button>`).join('')}</div>${o.extra ? `<span class="sp"></span>${o.extra}` : ''}</div>`;
  const body = cur === 'kanban' ? `<div class="pg-work">${typeof o.kanban === 'string' ? o.kanban : vwKanban(id, o.kanban)}</div>` : cur === 'gantt' ? `<div class="pg-work">${vwGantt(id, o.gantt)}</div>` : (typeof o.list === 'function' ? o.list() : o.list);
  return `<div class="vw">${bar}${body}</div>`;
}
document.addEventListener('dragstart', e => { const c = e.target.closest?.('.kc[data-vid]'); if (c) { e.dataTransfer.setData('text/vw', c.dataset.vid + '|' + c.dataset.vitem); e.dataTransfer.effectAllowed = 'move'; c.classList.add('dragging'); } });
document.addEventListener('dragend', e => { e.target.closest?.('.kc')?.classList.remove('dragging'); });
document.addEventListener('dragover', e => { const c = e.target.closest?.('.col[data-vcol]'); if (c && VW[c.dataset.vid]?.move) { e.preventDefault(); c.classList.add('over'); } });
document.addEventListener('dragleave', e => { e.target.closest?.('.col[data-vcol]')?.classList.remove('over'); });
document.addEventListener('drop', e => { const c = e.target.closest?.('.col[data-vcol]'); if (!c) return; const d = e.dataTransfer.getData('text/vw'); if (!d) return; e.preventDefault(); c.classList.remove('over'); const [vid, item] = d.split('|'); if (vid !== c.dataset.vid) return; VW[vid]?.move?.(item, c.dataset.vcol); });
/* A table with the List / Kanban / Gantt switcher in front of it. cfg is { kinds, kanban, gantt, extra }; def is what table() takes. */
const tableV = (cfg, def) => views(def.id, { ...cfg, list: () => table(def) });
const fxTableV = (cfg, def) => views(def.id, { ...cfg, list: () => fxTable(def) });
/* open a record from a card or a bar: a function by name, or a page address */
ACT['vw.call'] = el => { const f = window[el.dataset.fn]; if (typeof f === 'function') f(el.dataset.id); };
ACT['vw.go'] = el => go(el.dataset.to);
const vwOpen = (fn, id) => `data-act="vw.call" data-fn="${fn}" data-id="${esc(id)}"`;
const vwGo = to => `data-act="vw.go" data-to="${esc(to)}"`;
const vwDay = ts => ts ? (typeof ts === 'number' ? isoDate(new Date(ts)) : String(ts).slice(0, 10)) : '';
const vwDue = (d, late) => d ? `<span class="wk-due ${late ? 'late' : ''}">${icon('calendar')}${fmtDate(d).slice(0, 6)}</span>` : '';
