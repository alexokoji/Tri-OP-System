'use strict';
/* ---------- notifications ----------
   The backend raises notifications and sends email and SMS itself; the screens only read them. */
function notify() { }
function notifyRole() { }
function sendExternal() { }
/* Where a notification's record opens. Modules may add entries. */
const LINKS = {
  lead_id: id => '#/crm/leads?l=' + id, sale_id: id => '#/crm/sales?s=' + id, plot_id: id => '#/inventory/plots?p=' + id, task_id: id => '#/work/tasks?t=' + id,
  issue_id: id => '#/work/issues?i=' + id, project_id: id => '#/work/project/' + id, ticket_id: id => '#/cx/tickets?t=' + id, realtor_id: id => '#/realtors/pipeline?r=' + id,
  employee_id: id => '#/hr/directory?e=' + id, loan_id: id => '#/hr/loans?l=' + id, leave_request_id: () => '#/hr/leave', attendance_id: () => '#/hr/attendance', requisition_id: id => '#/finance/expenses?x=' + id,
  payment_id: () => '#/finance/confirm', channel_id: id => '#/chat/' + id, submission_id: () => '#/reports/submissions', template_id: () => '#/reports/submissions',
  programme_id: () => '#/learning/programmes', session_id: () => '#/learning/calendar', assignment_id: () => '#/learning/assignments', attempt_id: () => '#/learning/assessments',
  alert_id: () => '#/performance/alerts', approval_id: () => '#/approvals', appointment_id: id => '#/cx/appointments?a=' + id,
};
const LINK_ORDER = ['appointment_id', 'issue_id', 'task_id', 'message_id', 'channel_id', 'payment_id', 'sale_id', 'lead_id', 'plot_id', 'ticket_id', 'realtor_id', 'employee_id', 'loan_id', 'leave_request_id', 'attendance_id', 'requisition_id', 'submission_id', 'template_id', 'attempt_id', 'assignment_id', 'session_id', 'programme_id', 'alert_id', 'project_id', 'approval_id'];
function linkFor(l) {
  if (!l) return ''; if (typeof l === 'string') return l.startsWith('#') ? l : '#/' + l.replace(/^\//, '');
  if (l.entity_type && l.entity_id && LINKS[l.entity_type + '_id']) return LINKS[l.entity_type + '_id'](l.entity_id);
  const k = LINK_ORDER.find(x => l[x] && LINKS[x]); return k ? LINKS[k](l[k]) : '';
}
COLL.notifications = async () => (await API.list('/notifications')).map(n => ({
  id: n.id, user: SESS.uid, type: n.type, title: n.title, body: n.body || '', link: linkFor(n.link),
  read: !!n.read_at, critical: !!n.critical, ts: ms(n.created_at)
}));
COLL.outbox = async () => [];
const unreadCount = () => SHELLC.unread;
