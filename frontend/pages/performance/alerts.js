'use strict';
/* alerts (PRF-04): raised by the server and sent to the line manager */
function prfAlerts() {
  const rows = DB.q('perfAlerts'); const under = rows.filter(r => r.kind === 'Underperformance').length;
  const list = rows.map(r => lrow({ lead: initials(r.name), tone: r.kind === 'Underperformance' ? 'dark' : '', title: esc(r.name), sub: esc(r.text), right: spill(r.kind, r.kind === 'Underperformance' ? 'bad' : 'warn') + `<span class="small muted" style="margin-left:8px">${r.mgr && r.mgr !== '—' ? 'Sent to ' + esc(r.mgr) : 'Not sent yet'}</span>` })).join('');
  return pplKpis([
    tile({ cls: 'lime', ic: 'bell', title: 'Alerts', delta: monthDelta(rows, r => r.created, { lower: true }), value: rows.length, sub: rows.length ? 'Raised this period' : 'Everyone is on track' }),
    tile({ cls: '', ic: 'trend', title: 'Underperformance', value: under, sub: 'Behind target' }),
    tile({ cls: 'dark', ic: 'clock', title: 'Missed deadlines', value: rows.length - under, sub: 'Overdue tasks' }),
  ]) + pplNote('bell', 'Underperformance and missed deadlines are sent to the line manager automatically (once per month per item). You can also send them now.')
    + card('Performance alerts', list || pplEmpty('No alerts. Everyone is on track.', 'check'), { ic: 'bell', acts: `<button class="btn sm primary" data-act="alerts.send">${icon('send', 'sm')} Send to line managers</button>` });
}
ACT['alerts.send'] = () => apiAct(() => API.post('/performance/alerts/run', { force: true }), { reload: ['perfAlerts'], ok: r => r && r.raised ? r.raised + ' alerts sent to line managers' : 'Nothing new to send' });
