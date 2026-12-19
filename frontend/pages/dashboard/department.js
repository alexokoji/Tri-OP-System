'use strict';
/* Department dashboard: the same tiles, cards and list rows as the executive overview */
function dashDept() {
  const u = me(); const dept = isExec() ? (UI.deptView || 'Sales') : u.dept; const team = coUsers().filter(x => x.dept === dept); const ids = team.map(x => x.id);
  const tasks = DB.q('tasks').filter(t => ids.includes(t.assignee)); const open = tasks.filter(t => t.status !== 'done'); const over = open.filter(t => t.due && t.due < today());
  const att = DB.q('attendance').filter(a => a.date === today() && ids.includes(a.userId));
  const reps = DB.q('reports').filter(r => r.dept === dept).sort(by(r => r.period, -1));
  const pendingLeave = DB.q('leaves').filter(l => ids.includes(l.userId) && l.status === 'pending');
  const mk = monthKey(today()); const picker = isExec() ? `<div class="dpick"><label class="chip">${icon('building', 'sm')}<select data-on="dash.dept" aria-label="Department">${opts(DB.q('depts').map(d => d.name), dept)}</select></label>${dMchip(team.length + ' people', 'dash')}</div>` : '';
  let special = '';
  if (dept === 'Sales') { const s = Stat.sales(mk); special = tile({ ic: 'target', title: 'Team sales (month)', value: moneyShort(sum(s, x => x.total)), delta: deltaLine(sum(s, x => x.total), sum(Stat.sales(monthKey(addMonths(today(), -1))), x => x.total)), sub: dMchip(s.length + ' sales'), href: '#/crm/sales' }); }
  else if (dept === 'Finance') special = tile({ ic: 'coins', title: 'Payments awaiting confirmation', value: Stat.pendingPay().length, sub: dMchip(moneyShort(sum(Stat.pendingPay(), p => p.amount)) + ' pending'), href: '#/finance/confirm' });
  else if (dept === 'Customer Experience') special = tile({ ic: 'headset', title: 'Open tickets', value: DB.q('tickets').filter(t => !['Resolved', 'Closed'].includes(t.status)).length, sub: dMchip(DB.q('tickets').filter(t => t.breached).length + ' breached SLA'), href: '#/cx/tickets' });
  else if (dept === 'Realtors Development') special = tile({ ic: 'share', title: 'Realtors in pipeline', value: DB.q('realtors').filter(r => !['Inactive', 'Exited'].includes(r.stage)).length, sub: dMchip(DB.q('realtors').filter(r => r.stage === 'Ready for induction').length + ' ready for induction'), href: '#/realtors/pipeline' });
  else special = tile({ ic: 'users', title: 'Team size', value: team.length, sub: dMchip(esc(dept)) });
  const tones = ['', 'dark', 'sage'];
  const repRows = reps.slice(0, 5).map((r, i) => lrow({ ic: 'file', tone: tones[i % 3], title: esc(r.type), sub: 'Week of ' + fmtDate(r.period), right: spill(r.status), href: '#/reports' })).join('');
  return `<div class="pg-dash pg-dash-dept">${picker}<div class="gt4">${special}${tile({ cls: 'lime', ic: 'clipboard', title: 'Open tasks', value: open.length, unit: '/ ' + tasks.length, caps: { v: tasks.length - open.length, max: tasks.length || 1 }, sub: dMchip(over.length + ' overdue', over.length ? '' : 'tea'), href: '#/work/tasks' })}${tile({ ic: 'clock', title: 'Clocked in today', value: att.length, unit: '/ ' + team.length, caps: { v: att.length, max: team.length || 1 }, sub: dMchip(att.filter(a => a.late).length + ' late'), href: '#/hr/attendance' })}${tile({ cls: 'dark', ic: 'calendar', title: 'Leave requests', value: pendingLeave.length, sub: 'Waiting for approval', href: '#/approvals' })}</div>
  ${insRow2([insCard('Team tasks by status', 'clipboard', insDonut(insCount(tasks, x => capWords(String(x.status).replace('_', ' '))), tasks.length, 'tasks')), insCard('Clock-ins, last 14 days', 'clock', areaChart(Array.from({ length: 14 }, (_, i) => { const d = isoDate(new Date(Date.parse(today()) - (13 - i) * 864e5)); return DB.q('attendance').filter(a => a.date === d && ids.includes(a.userId)).length; }), { labels: ['14 days ago', 'Today'], h: 150 }))])}
  <div class="grid g2" style="margin-top:16px">${card('Team workload', team.length ? dHrows(team.map(x => ({ l: x.name, v: tasks.filter(t => t.assignee === x.id && t.status !== 'done').length, warn: tasks.filter(t => t.assignee === x.id && t.status !== 'done' && t.due < today()).length > 0 }))) : dEmpty('Nobody is in this department yet.', 'users'), { ic: 'users', acts: '<a class="btn sm" href="#/work/workload">Workload</a>' })}
  ${card('Department reports', repRows || dEmpty('No reports have been filed yet.', 'file'), { ic: 'file', acts: '<a class="btn sm" href="#/reports">Reports</a>' })}</div>
  <div style="margin-top:16px">${card('Team scorecard', scorecardMini(team, mk), { ic: 'trophy', acts: '<a class="btn sm" href="#/performance">Performance</a>' })}</div></div>`;
}
ACT['dash.dept'] = el => { UI.deptView = el.value; render(); };
function scorecardMini(team, m) {
  const rows = team.map(u => { const ks = typeof kpisFor === 'function' ? kpisFor(u) : []; const res = ks.map(k => kpiStatus(k, kpiActual(k, u.id, m))); const g = res.filter(r => r.s === 'g').length, a = res.filter(r => r.s === 'a').length, r = res.filter(x => x.s === 'r').length; return lrow({ av: u.name, title: esc(u.name), sub: esc(u.title || '') + ' · ' + ks.length + ' KPIs', right: `<span class="sigs">${g ? `<span class="sig g"></span> ${g}` : ''} ${a ? `<span class="sig a"></span> ${a}` : ''} ${r ? `<span class="sig r"></span> ${r}` : ''}${g + a + r ? '' : '<span class="pill mute nodot">No data yet</span>'}</span>`, href: '#/performance' }); }).join('');
  return rows ? `<div class="drows2">${rows}</div>` : dEmpty('Nobody is in this department yet.', 'users');
}
