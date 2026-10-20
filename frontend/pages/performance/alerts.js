'use strict';
/* alerts (PRF-04) */
function perfAlerts(m = monthKey(today())) {
  const out = []; coUsers().filter(u => u.role !== 'auditor').forEach(u => { kpisFor(u).forEach(k => { const e = kpiEval(k, u.id, m); if (e.s.s === 'r') out.push({ id: u.id + ':' + k.id, u, kind: 'Underperformance', text: k.name + ': ' + fmtKpi(k, e.a) + ' against ' + fmtKpi(k, e.t) }); }); const od = DB.q('tasks').filter(t => t.assignee === u.id && t.status !== 'done' && t.due && t.due < today()); if (od.length >= 2) out.push({ id: u.id + ':overdue', u, kind: 'Missed deadlines', text: od.length + ' overdue tasks' }); }); return out;
}
function prfAlerts() {
  const rows = perfAlerts().map(a => ({ id: a.id, name: a.u.name, kind: a.kind, text: a.text, mgr: userName(managerOf(a.u.id)) }));
  return `<div class="alert info" style="margin-bottom:14px">${icon('bell', 'sm')}<span>Underperformance and missed deadlines are sent to the line manager automatically (once per month per item). You can also send them now.</span></div>` + table({ id: 'alerts', title: 'Performance alerts', rows: () => rows, empty: 'No alerts. Everyone is on track.', tools: `<button class="btn sm primary" data-act="alerts.send">Send to line managers</button>`, cols: [{ k: 'name', l: 'Person' }, { k: 'kind', l: 'Alert', r: r => spill(r.kind, r.kind === 'Underperformance' ? 'bad' : 'warn') }, { k: 'text', l: 'Detail' }, { k: 'mgr', l: 'Line manager' }] });
}
ACT['alerts.send'] = () => { const n = sendPerfAlerts(); toast(n ? n + ' alerts sent to line managers' : 'Nothing new to send', n ? '' : 'warn'); render(); };
function sendPerfAlerts() { const m = monthKey(today()); let n = 0; perfAlerts(m).forEach(a => { const key = 'palert:' + m + ':' + a.id; if (DB.q('outbox').some(o => o.key === key)) return; const mgr = managerOf(a.u.id); if (!mgr) return; notify(mgr, a.kind + ': ' + a.u.name, a.text, '#/performance/alerts'); DB.add('outbox', { channel: 'log', to: mgr, text: key, key, ts: Date.now() }, { quiet: true }); n++; }); return n; }
Jobs.extra.push(() => (new Date().getDate() > 3 ? sendPerfAlerts() : 0));
