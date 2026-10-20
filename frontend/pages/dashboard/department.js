'use strict';
function dashDept() {
  const u = me(); const dept = isExec() ? (UI.deptView || 'Sales') : u.dept; const team = coUsers().filter(x => x.dept === dept); const ids = team.map(x => x.id);
  const tasks = DB.q('tasks').filter(t => ids.includes(t.assignee)); const open = tasks.filter(t => t.status !== 'done'); const over = open.filter(t => t.due && t.due < today());
  const att = DB.q('attendance').filter(a => a.date === today() && ids.includes(a.userId));
  const reps = DB.q('reports').filter(r => r.dept === dept).sort(by(r => r.period, -1));
  const pendingLeave = DB.q('leaves').filter(l => ids.includes(l.userId) && l.status === 'pending');
  const mk = monthKey(today()); const picker = isExec() ? `<label class="chip" style="margin-bottom:16px">${icon('building', 'sm')}<select data-on="dash.dept" aria-label="Department">${opts(DB.q('depts').map(d => d.name), dept)}</select></label>` : '';
  let special = '';
  if (dept === 'Sales') { const s = Stat.sales(mk); special = `${tile({ ic: 'target', title: 'Team sales (month)', value: moneyShort(sum(s, x => x.total)), sub: s.length + ' sales', href: '#/crm/sales' })}`; }
  else if (dept === 'Finance') special = tile({ cls: 'tea', ic: 'coins', title: 'Payments awaiting confirmation', value: Stat.pendingPay().length, sub: moneyShort(sum(Stat.pendingPay(), p => p.amount)) + ' pending', href: '#/finance/confirm' });
  else if (dept === 'Customer Experience') special = tile({ ic: 'headset', title: 'Open tickets', value: DB.q('tickets').filter(t => !['Resolved', 'Closed'].includes(t.status)).length, sub: DB.q('tickets').filter(t => t.breached).length + ' breached SLA', href: '#/cx/tickets' });
  else if (dept === 'Realtors Development') special = tile({ ic: 'share', title: 'Realtors in pipeline', value: DB.q('realtors').filter(r => !['Inactive', 'Exited'].includes(r.stage)).length, sub: DB.q('realtors').filter(r => r.stage === 'Ready for induction').length + ' ready for induction', href: '#/realtors/pipeline' });
  else special = tile({ ic: 'users', title: 'Team size', value: team.length, sub: dept });
  return `${picker}<div class="grid g4">${special}${tile({ cls: 'tea', ic: 'clipboard', title: 'Open tasks', value: open.length, unit: '/ ' + tasks.length, caps: { v: tasks.length - open.length, max: tasks.length || 1 }, sub: over.length + ' overdue', href: '#/work/tasks' })}${tile({ ic: 'clock', title: 'Clocked in today', value: att.length, unit: '/ ' + team.length, caps: { v: att.length, max: team.length || 1 }, sub: att.filter(a => a.late).length + ' late', href: '#/hr/attendance' })}${tile({ cls: 'dark', ic: 'calendar', title: 'Leave requests', value: pendingLeave.length, sub: 'Waiting for approval', href: '#/approvals' })}</div>
  <div class="grid g2" style="margin-top:16px">${card('Team workload', team.length ? hbars(team.map(x => ({ l: x.name, v: tasks.filter(t => t.assignee === x.id && t.status !== 'done').length, warn: tasks.filter(t => t.assignee === x.id && t.status !== 'done' && t.due < today()).length > 0 }))) : emptyState('No team members'), { ic: 'users', acts: '<a class="btn sm" href="#/work/workload">Workload</a>' })}
  ${card('Department reports', reps.length ? `<div class="stack" style="gap:8px">${reps.slice(0, 5).map(r => `<div class="row"><span class="grow">${esc(r.type)} · week of ${fmtDate(r.period)}</span>${spill(r.status)}</div>`).join('')}</div>` : emptyState('No reports yet'), { ic: 'file', acts: '<a class="btn sm" href="#/reports">Reports</a>' })}</div>
  <div style="margin-top:16px">${card('Team scorecard', scorecardMini(team, mk), { ic: 'trophy', acts: '<a class="btn sm" href="#/performance">Performance</a>' })}</div>`;
}
ACT['dash.dept'] = el => { UI.deptView = el.value; render(); };
function scorecardMini(team, m) {
  const rows = team.map(u => { const ks = typeof kpisFor === 'function' ? kpisFor(u) : []; const res = ks.map(k => kpiStatus(k, kpiActual(k, u.id, m))); const g = res.filter(r => r.s === 'g').length, a = res.filter(r => r.s === 'a').length, r = res.filter(x => x.s === 'r').length; return `<tr><td>${userChip(u.id)}</td><td>${g ? `<span class="sig g"></span> ${g}` : ''} ${a ? `<span class="sig a"></span> ${a}` : ''} ${r ? `<span class="sig r"></span> ${r}` : ''}</td><td class="muted">${ks.length} KPIs</td></tr>`; }).join('');
  return rows ? `<table class="tbl"><thead><tr><th>Person</th><th>Traffic lights</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : emptyState('No team members');
}
