'use strict';
/* ----- workload (OPS-08) and reports (OPS-09) ----- */
function workLoad() {
  const rows = DB.q('workload').filter(r => userById(r.id)?.role !== 'auditor').map(r => ({ ...r })).sort(by(r => r.est, -1));   // per person this week, from the server (capacity net of leave and holidays)
  return `<div class="alert info" style="margin-bottom:14px">${icon('users', 'sm')}<span>Tasks and hours per person this week (capacity 40 h). Open a task and change the assignee to rebalance.</span></div><div class="grid g2" style="align-items:start">${card('Estimated hours due this week', hbars(rows.slice(0, 12).map(r => ({ l: r.name, v: r.est, warn: r.over })), v => v + ' h'), { ic: 'users' })}${table({ id: 'workload', title: 'Workload', rows: () => rows, ps: 10, cols: [{ k: 'name', l: 'Person', r: r => userChip(r.id), x: r => r.name }, { k: 'dept', l: 'Dept' }, { k: 'open', l: 'Open', num: true }, { k: 'week', l: 'Due this week', num: true }, { k: 'est', l: 'Est. hours', num: true, r: r => r.over ? `<span style="color:var(--harvest)">${r.est}</span>` : r.est }, { k: 'lg', l: 'Logged', num: true, r: r => Math.round(r.lg * 10) / 10 }] })}</div>`;
}
