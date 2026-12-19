'use strict';
/* dashboard: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions.
   Headline figures come from the server's dashboard endpoints (scoped to the viewer); the rest is read from the
   modules' own collections. */

/* GET /dashboards/executive: one object (kept in DB.d.dashExec), or nothing when the role may not see it */
COLL.dashExec = async () => perm('dashboards', 'executive') ? await API.maybe('/dashboards/executive') : null;
const dashX = () => { const x = DB.d.dashExec; return x && x.generated_at ? x : null; };
/* GET /dashboards/me: two-factor status and counts for the signed-in person (kept in DB.d.dashMe) */
COLL.dashMe = async () => perm('dashboards', 'view') ? await API.maybe('/dashboards/me') : null;
/* Today's own attendance entry (GET /hr/attendance/today), in the hr attendance collection's shape */
COLL.myAttendance = async () => {
  if (!perm('attendance', 'clock')) return [];
  const t = await API.maybe('/hr/attendance/today'); const e = t && t.entry; if (!e) return [];
  return [{ id: e.id, userId: SESS.uid, date: day(e.work_date), in: ms(e.clock_in), out: ms(e.clock_out), mode: capWords(e.mode), where: e.note || '', late: Number(e.late_minutes) > 0, missed: false, verified: e.verification || '' }];
};
/* Tri-Pay and messaging traffic for the system dashboard and Admin → Integrations */
COLL.tripayOutbox = async () => perm('integrations', 'view') ? (await API.list('/integrations/outbox')).map(o => ({ id: 'o' + o.id, topic: o.topic, status: o.status, attempts: o.attempts, error: o.last_error || '', ts: ms(o.created_at), sent: ms(o.sent_at) })) : [];
COLL.tripayInbound = async () => perm('integrations', 'view') ? (await API.list('/integrations/inbound')).map(o => ({ id: 'i' + o.id, event: o.event_id, type: o.type, status: o.status, error: o.error || '', ts: ms(o.received_at), done: ms(o.processed_at) })) : [];
COLL.msgOutbox = async () => perm('admin', 'manage_settings') ? (await API.list('/admin/messaging/messages')).map(m => ({ id: m.id, ts: ms(m.created_at), channel: m.channel, to: m.to_address, text: (m.subject ? m.subject + ': ' : '') + (m.body || ''), status: m.status, error: m.last_error || '' })) : [];

const DASH_NEEDS = {
  exec: ['dashExec', 'sales', 'payments', 'targets', 'plots', 'estates', 'clients', 'tickets', 'attendance', 'employees', 'leads', 'approvals', 'projects', 'tasks'],
  system: ['audit', 'msgOutbox', 'tripayInbound'],
  dept: ['tasks', 'attendance', 'reports', 'leaves', 'tickets', 'realtors', 'sales', 'payments', 'kpis', 'kpiVals'],
  me: ['tasks', 'employees', 'sessions', 'kpis', 'kpiVals', 'targets', 'sales', 'attendance', 'myAttendance', 'approvals'],
};
NEEDS.dashboard = (parts) => {
  const tl = DASH_TABS(); const cur = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : tl[0].k;
  return cur === 'exec' ? (me().role === 'superadmin' ? DASH_NEEDS.system : DASH_NEEDS.exec) : DASH_NEEDS[cur] || [];
};

/* Clock in and out (HR attendance); the hr module's attendance list is reloaded too */
function clockIn(v) {
  return apiAct(() => API.post('/hr/attendance/clock-in', { mode: String(v.mode || 'Office').toLowerCase(), note: v.where || undefined }),
    { reload: ['myAttendance', 'attendance'], ok: r => 'Clocked in at ' + fmtTime(ms(r.clock_in) || Date.now()) + (Number(r.late_minutes) > 0 ? ' (' + r.late_minutes + ' min late)' : '') });
}
function clockOut() { return apiAct(() => API.post('/hr/attendance/clock-out', {}), { reload: ['myAttendance', 'attendance'], ok: 'Clocked out. Have a good evening.' }); }
