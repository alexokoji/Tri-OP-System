'use strict';
/* ---------- scheduled jobs ---------- */
const Jobs = {
  run() {
    if (!SESS.uid) return; const co0 = CO; let n = 0;
    try { DB.d.companies.forEach(c => { CO = c.id; n += Jobs.company(); }); } finally { CO = co0; }
    if (n) { DB.dirty(); if (typeof renderBadge === 'function') renderBadge(); }
  },
  company() {
    let n = 0; const t = today(), now = Date.now(), st = k => DB.setting(k);
    /* INV-03 reservation expiry */
    DB.q('plots').filter(p => p.status === 'reserved' && p.reservedUntil && p.reservedUntil < t).forEach(p => {
      const s = p.saleId && DB.get('sales', p.saleId); if (s && s.status === 'pending' && s.plotIds.includes(p.id)) { DB.set('sales', s.id, { status: 'expired' }, { quiet: true }); s.plotIds.forEach(id => { const q = DB.get('plots', id); if (q.status === 'reserved') setPlotStatus(q, 'available', 'Reservation expired without deposit', { reservedUntil: '', reservedFor: '', saleId: '', clientId: '' }); }); DB.q('journals').filter(j => j.ref === s.id && j.source === 'sale').forEach(j => DB.set('journals', j.id, { status: 'reversed' }, { quiet: true })); notify(s.officer, 'Reservation expired: ' + plotLabel(p), 'No deposit confirmed within ' + st('reservationDays') + ' days. The plot is available again.', '#/inventory/plots'); n++; }
      else if (!s) { setPlotStatus(p, 'available', 'Reservation expired', { reservedUntil: '', reservedFor: '' }); n++; }
    });
    /* CRM-06 stale leads */
    const officers = salesOfficers(); DB.q('leads').filter(l => l.stage === 'New' && now - (l.lastTouch || l.created) > st('staleLeadHours') * 3600e3 && officers.length > 1 && !l.reassignedAt).forEach(l => { const idx = officers.findIndex(o => o.id === l.officer); const nx = officers[(idx + 1) % officers.length]; DB.set('leads', l.id, { officer: nx.id, reassignedAt: now, lastTouch: now, reassignCount: (l.reassignCount || 0) + 1 }, { action: 'auto-reassign' }); notify(nx.id, 'Lead reassigned to you: ' + l.name, 'Untouched for ' + st('staleLeadHours') + '+ hours', '#/crm/leads'); n++; });
    /* RLT-06 realtor stalls */
    DB.q('realtors').filter(r => !['Inducted (Associate)', 'Maverick', 'Inactive', 'Exited'].includes(r.stage) && t > addDays(isoDate(r.lastActivity || r.created), st('realtorStallDays')) && !DB.q('tasks').some(x => x.auto === 'rlt-stall' && x.link?.id === r.id && x.status !== 'done')).forEach(r => { const head = deptHead('Realtors Development'); DB.add('tasks', { title: 'Follow up stalled realtor · ' + r.name, desc: 'No activity for ' + st('realtorStallDays') + '+ days at stage "' + r.stage + '".', assignee: head, due: addDays(t, 2), priority: 'Medium', status: 'todo', link: { type: 'realtor', id: r.id }, auto: 'rlt-stall', comments: [], history: [] }, { quiet: true }); n++; });
    /* OPS-06 reminders & escalation */
    DB.q('tasks').filter(x => x.status !== 'done' && x.due).forEach(x => {
      const late = daysBetween(x.due, t);
      if (late === -1 && !x.rem) { notify(x.assignee, 'Due tomorrow: ' + x.title, '', '#/work/tasks'); DB.set('tasks', x.id, { rem: 1 }, { quiet: true }); n++; }
      if (late >= 1 && (x.esc || 0) < 1) { notify(x.assignee, 'Overdue: ' + x.title, 'Due ' + fmtDate(x.due), '#/work/tasks'); DB.set('tasks', x.id, { esc: 1 }, { quiet: true }); n++; }
      if (late >= 3 && (x.esc || 0) < 2) { const m = managerOf(x.assignee); notify(m, 'Escalated: ' + x.title, userName(x.assignee) + ' · ' + late + ' days overdue', '#/work/tasks'); DB.set('tasks', x.id, { esc: 2 }, { quiet: true }); n++; }
      if (late >= 7 && (x.esc || 0) < 3) { const h = deptHead(userById(x.assignee)?.dept); notify(h, 'Escalated to HOD: ' + x.title, userName(x.assignee) + ' · ' + late + ' days overdue', '#/work/tasks'); DB.set('tasks', x.id, { esc: 3 }, { quiet: true }); n++; }
    });
    /* OPS-05 recurring tasks */
    DB.q('tasks').filter(x => x.recur && x.recur.next && x.recur.next <= t).forEach(x => { const f = x.recur.freq; const nxt = f === 'daily' ? addDays(x.recur.next, 1) : f === 'weekly' ? addDays(x.recur.next, 7) : addMonths(x.recur.next, 1); DB.add('tasks', { ...x, id: undefined, created: undefined, title: x.title, status: 'todo', due: x.recur.next, recur: null, doneAt: null, esc: 0, rem: 0, comments: [], history: [{ ts: now, by: 'system', what: 'Created from recurring task' }], checklist: (x.checklist || []).map(c => ({ ...c, done: false })), fromRecur: x.id }, { quiet: true }); DB.set('tasks', x.id, { recur: { ...x.recur, next: nxt } }, { quiet: true }); n++; });
    /* FIN-06 collections follow-up tasks */
    overdueItems().forEach(o => { const key = o.id; const fu = DB.q('collections').some(c => c.key === key && now - c.ts < st('followupHours') * 3600e3); if (!fu && !DB.q('tasks').some(x => x.collKey === key && x.status !== 'done')) { const cl = DB.get('clients', o.sale.clientId); DB.add('tasks', { title: 'Collect ' + money(o.out) + ' · ' + (cl?.name || '') + ' · ' + o.sale.no, desc: o.row.label + ' was due ' + fmtDate(o.row.due) + ' (' + o.days + ' days overdue).', assignee: o.sale.officer, due: addDays(t, 1), priority: o.days > 30 ? 'High' : 'Medium', status: 'todo', link: { type: 'sale', id: o.sale.id }, collKey: key, auto: 'collection', comments: [], history: [] }, { quiet: true }); n++; } if (o.days > 90 && !DB.q('tasks').some(x => x.collKey === key + ':dr' && x.status !== 'done')) { DB.add('tasks', { title: 'Default review · ' + (DB.get('clients', o.sale.clientId)?.name || '') + ' · ' + o.sale.no, desc: 'More than 90 days overdue. Decide: restructure, final notice or revoke.', assignee: usersWithRole('companyexec')[0]?.id || deptHead('Operations'), due: addDays(t, 5), priority: 'Urgent', status: 'todo', link: { type: 'sale', id: o.sale.id }, collKey: key + ':dr', auto: 'collection', comments: [], history: [] }, { quiet: true }); n++; } });
    /* CX-02 SLA */
    DB.q('tickets').filter(x => !['Resolved', 'Closed'].includes(x.status) && !x.breached && x.slaDue < now).forEach(x => { DB.set('tickets', x.id, { breached: true, priority: x.priority === 'Low' ? 'Medium' : x.priority === 'Medium' ? 'High' : 'Urgent', escalated: true }, { action: 'sla-breach' }); notify(deptHead('Customer Experience') || x.owner, 'SLA breached: ' + x.no, x.subject, '#/cx/tickets', true); n++; });
    /* HR-06 missed clock-out */
    DB.q('attendance').filter(a => a.date < t && a.in && !a.out && !a.missed).forEach(a => { DB.set('attendance', a.id, { missed: true }, { quiet: true }); notify(a.userId, 'You did not clock out on ' + fmtDate(a.date), 'Request a correction from your line manager.', '#/hr/attendance'); n++; });
    /* HR-02 document expiry */
    DB.q('vault').filter(v => v.expiry && v.expiry <= addDays(t, 30) && !v.alerted).forEach(v => { usersWithRole('hr').forEach(u => notify(u.id, 'Document expiring: ' + v.name, userName(DB.q('employees').find(e => e.id === v.empId)?.userId) + ' · ' + fmtDate(v.expiry), '#/hr/vault')); DB.set('vault', v.id, { alerted: true }, { quiet: true }); n++; });
    /* LND-02 session reminders */
    DB.q('sessions').filter(s => s.date === addDays(t, 1) && !s.reminded).forEach(s => { (s.invitees || []).forEach(u => notify(u, 'Training tomorrow: ' + s.title, fmtDate(s.date) + ' ' + (s.time || ''), '#/learning/calendar')); DB.set('sessions', s.id, { reminded: true }, { quiet: true }); n++; });
    Jobs.extra.forEach(f => { try { n += f() || 0; } catch (e) { console.error(e); } });
    return n;
  },
  extra: []
};
