'use strict';
/* ---------- calendar ---------- */
const CAL = {};
function calState(key) { if (!CAL[key]) { const d = new Date(); CAL[key] = { y: d.getFullYear(), m: d.getMonth() }; } return CAL[key]; }
ACT['cal.nav'] = el => { const s = calState(el.dataset.k); s.m += +el.dataset.d; if (s.m < 0) { s.m = 11; s.y--; } if (s.m > 11) { s.m = 0; s.y++; } render(); };
ACT['cal.today'] = el => { delete CAL[el.dataset.k]; render(); };
function calendarHtml(key, events, { onEvent } = {}) {
  const s = calState(key); const first = new Date(s.y, s.m, 1); const start = (first.getDay() + 6) % 7; const days = new Date(s.y, s.m + 1, 0).getDate(); const t = today();
  const label = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); let cells = '';
  for (let i = 0; i < Math.ceil((start + days) / 7) * 7; i++) {
    const dn = i - start + 1; const inM = dn >= 1 && dn <= days; const d = new Date(s.y, s.m, dn); const iso = isoDate(d); const ev = events.filter(e => e.d === iso);
    cells += `<div class="d ${inM ? '' : 'o'} ${iso === t ? 't' : ''}"><div class="muted">${d.getDate()}</div>${ev.slice(0, 3).map(e => `<span class="e ${e.cls || ''}" ${e.act ? `data-act="${e.act}" data-id="${esc(e.id || '')}"` : ''} title="${esc(e.t)}">${esc(e.t)}</span>`).join('')}${ev.length > 3 ? `<span class="small muted">+${ev.length - 3} more</span>` : ''}</div>`;
  }
  return `<div class="row" style="margin-bottom:10px"><button class="btn sm" data-act="cal.nav" data-k="${key}" data-d="-1" aria-label="Previous month">${icon('chevl', 'sm')}</button><b style="font-weight:500;min-width:140px;text-align:center">${label}</b><button class="btn sm" data-act="cal.nav" data-k="${key}" data-d="1" aria-label="Next month">${icon('chevr', 'sm')}</button><button class="btn sm" data-act="cal.today" data-k="${key}">Today</button></div><div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => `<div class="h">${x}</div>`).join('')}${cells}</div>`;
}
