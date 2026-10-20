'use strict';
/* ---------- performance / KPI sources ---------- */
const KPI_SOURCES = {
  'sales.count': { l: 'Sales closed (count)', f: (u, m) => DB.q('sales').filter(s => s.officer === u && monthKey(s.date) === m && s.status !== 'revoked').length },
  'sales.value': { l: 'Sales value (₦)', f: (u, m) => sum(DB.q('sales').filter(s => s.officer === u && monthKey(s.date) === m && s.status !== 'revoked'), s => s.total), money: true },
  'collections': { l: 'Payments confirmed (₦)', f: (u, m) => sum(DB.q('payments').filter(p => p.status === 'confirmed' && monthKey(p.date) === m && (p.confirmations || []).some(c => c.by === u)), p => p.amount), money: true },
  'tasks.ontime': { l: 'Tasks on time (%)', f: (u, m) => { const t = DB.q('tasks').filter(x => x.assignee === u && x.status === 'done' && x.doneAt && monthKey(isoDate(x.doneAt)) === m); return t.length ? pct(t.filter(x => !x.due || isoDate(x.doneAt) <= x.due).length, t.length) : null; } },
  'tasks.done': { l: 'Tasks completed', f: (u, m) => DB.q('tasks').filter(x => x.assignee === u && x.status === 'done' && x.doneAt && monthKey(isoDate(x.doneAt)) === m).length },
  'attendance': { l: 'Punctuality (%)', f: (u, m) => { const a = DB.q('attendance').filter(x => x.userId === u && monthKey(x.date) === m); return a.length ? pct(a.filter(x => !x.late).length, a.length) : null; } },
  'tickets.resolved': { l: 'Tickets resolved', f: (u, m) => DB.q('tickets').filter(t => t.owner === u && t.resolvedAt && monthKey(isoDate(t.resolvedAt)) === m).length },
  'tickets.sla': { l: 'Tickets within SLA (%)', f: (u, m) => { const t = DB.q('tickets').filter(x => x.owner === u && x.resolvedAt && monthKey(isoDate(x.resolvedAt)) === m); return t.length ? pct(t.filter(x => x.resolvedAt <= x.slaDue).length, t.length) : null; } },
  'learn.score': { l: 'Assessment score (%)', f: (u, m) => { const a = DB.q('attempts').filter(x => x.userId === u && x.submitted && monthKey(isoDate(x.submitted)) === m); return a.length ? Math.round(sum(a, x => x.score) / a.length) : null; } },
  'reports.ontime': { l: 'Reports on time (%)', f: (u, m) => { const r = DB.q('reports').filter(x => x.by === u && x.submittedAt && x.period.slice(0, 7) <= m); return r.length ? pct(r.filter(x => isoDate(x.submittedAt) <= x.deadline).length, r.length) : null; } },
  'rlt.recruits': { l: 'Realtors registered', f: (u, m) => DB.q('realtors').filter(r => r.registeredBy === u && monthKey(r.created ? isoDate(r.created) : '') === m).length },
  'manual': { l: 'Manual entry', f: null }
};
function kpiActual(k, userId, month) { if (k.source === 'manual') { const v = DB.q('kpiVals').find(x => x.kpi === k.id && x.userId === userId && x.month === month); return v ? v.value : null; } return KPI_SOURCES[k.source].f(userId, month); }
function kpiStatus(k, actual) { if (actual == null) return { s: 'mute', l: 'No data', r: null }; const r = k.dir === 'low' ? (actual === 0 ? 2 : k.target / actual) : actual / (k.target || 1); return r >= 1 ? { s: 'g', l: 'On track', r } : r >= .7 ? { s: 'a', l: 'At risk', r } : { s: 'r', l: 'Off track', r }; }
