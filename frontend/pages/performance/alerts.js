'use strict';
/* alerts (PRF-04): raised by the server and sent to the line manager */
function prfAlerts() {
  const rows = DB.q('perfAlerts');
  return `<div class="alert info" style="margin-bottom:14px">${icon('bell', 'sm')}<span>Underperformance and missed deadlines are sent to the line manager automatically (once per month per item). You can also send them now.</span></div>` + table({ id: 'alerts', title: 'Performance alerts', rows: () => rows, empty: 'No alerts. Everyone is on track.', tools: `<button class="btn sm primary" data-act="alerts.send">Send to line managers</button>`, cols: [{ k: 'name', l: 'Person' }, { k: 'kind', l: 'Alert', r: r => spill(r.kind, r.kind === 'Underperformance' ? 'bad' : 'warn') }, { k: 'text', l: 'Detail' }, { k: 'mgr', l: 'Line manager' }] });
}
ACT['alerts.send'] = () => apiAct(() => API.post('/performance/alerts/run', { force: true }), { reload: ['perfAlerts'], ok: r => r && r.raised ? r.raised + ' alerts sent to line managers' : 'Nothing new to send' });
