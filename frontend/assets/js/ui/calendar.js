'use strict';
/* ---------- calendar ---------- */
const CAL = {};
function calState(key) { if (!CAL[key]) { const d = new Date(); CAL[key] = { y: d.getFullYear(), m: d.getMonth() }; } return CAL[key]; }
ACT['cal.nav'] = el => { const s = calState(el.dataset.k); s.m += +el.dataset.d; if (s.m < 0) { s.m = 11; s.y--; } if (s.m > 11) { s.m = 0; s.y++; } render(); };
ACT['cal.today'] = el => { delete CAL[el.dataset.k]; render(); };
const CAL_EV = {};   /* what each calendar showed last, so a click on a day can list everything on it */
function calendarHtml(key, events, { onEvent, add } = {}) {
  CAL_EV[key] = { events, add };
  const s = calState(key); const first = new Date(s.y, s.m, 1); const start = (first.getDay() + 6) % 7; const days = new Date(s.y, s.m + 1, 0).getDate(); const t = today();
  const label = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); let cells = '';
  for (let i = 0; i < Math.ceil((start + days) / 7) * 7; i++) {
    const dn = i - start + 1; const inM = dn >= 1 && dn <= days; const d = new Date(s.y, s.m, dn); const iso = isoDate(d); const ev = events.filter(e => e.d === iso);
    cells += `<div class="d ${inM ? '' : 'o'} ${iso === t ? 't' : ''} clk" data-act="cal.day" data-k="${key}" data-iso="${iso}" tabindex="0" role="button" aria-label="${esc(fmtDate(iso))}: ${ev.length} item${ev.length === 1 ? '' : 's'}"><div class="muted">${d.getDate()}</div>${ev.slice(0, 3).map(e => `<span class="e ${e.cls || ''}" ${e.act ? `data-act="${e.act}" data-id="${esc(e.id || '')}"` : ''} title="${esc(e.t)}">${esc(e.t)}</span>`).join('')}${ev.length > 3 ? `<span class="small muted">+${ev.length - 3} more</span>` : ''}</div>`;
  }
  return `<div class="row" style="margin-bottom:10px"><button class="btn sm" data-act="cal.nav" data-k="${key}" data-d="-1" aria-label="Previous month">${icon('chevl', 'sm')}</button><b style="font-weight:500;min-width:140px;text-align:center">${label}</b><button class="btn sm" data-act="cal.nav" data-k="${key}" data-d="1" aria-label="Next month">${icon('chevr', 'sm')}</button><button class="btn sm" data-act="cal.today" data-k="${key}">Today</button></div><div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => `<div class="h">${x}</div>`).join('')}${cells}</div>`;
}

/* A click on a day lists everything on it, like Google Calendar: what, when, who, with a way into each item (where the person can edit it) and a way to add something on that day. */
const calHm = e => e.time || (/^\d{1,2}:\d{2}/.test(e.t || '') ? e.t.match(/^\d{1,2}:\d{2}/)[0].padStart(5, '0') : '');
ACT['cal.day'] = el => {
  const k = el.dataset.k, iso = el.dataset.iso, c = CAL_EV[k]; if (!c) return;
  const ev = c.events.filter(e => e.d === iso).sort((a, b) => (calHm(a) || '99').localeCompare(calHm(b) || '99') || String(a.t).localeCompare(String(b.t)));
  const dow = new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' });
  const body = ev.length ? `<div class="cal-day">${ev.map(e => `<div class="cal-it ${e.cls || ''}" ${e.act ? `data-act="${e.act}" data-id="${esc(e.id || '')}" role="button" tabindex="0"` : ''}><i></i><div class="cal-tx"><b>${esc(e.title || String(e.t).replace(/^\d{1,2}:\d{2}\s*/, ''))}</b>${e.sub ? `<span class="muted small">${esc(e.sub)}</span>` : ''}</div><span class="cal-tm muted small">${esc(calHm(e) || 'All day')}</span>${e.act ? `<span class="cal-go">${icon('chevr', 'sm')}</span>` : ''}</div>`).join('')}</div>`
    : `<div class="empty">Nothing on this day.</div>`;
  const addBtn = c.add && (c.add.can === undefined || c.add.can) ? `<button class="btn primary" data-act="${c.add.act}" data-date="${iso}" data-due="${iso}">${icon('plus', 'sm')} ${esc(c.add.label || 'Add')}</button>` : '';
  openModal({ title: `${esc(dow)}, ${esc(fmtDate(iso))}`, live: false, body, foot: `<button class="btn" data-act="ov.close">Close</button>${addBtn}` });
};
document.addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.matches && ev.target.matches('.cal-it[data-act], .d.clk')) { ev.preventDefault(); ev.target.click(); } });
