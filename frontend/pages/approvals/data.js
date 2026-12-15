'use strict';
/* approvals: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions.
   Requests are raised by the server when a module submits something; this screen lists them and records decisions. */

/* API document type -> the screen's approval type (labels and detail panels are keyed by these) */
const APPR_TYPE = { expense_requisition: 'expense', manual_journal: 'journal', leave_request: 'leave' };
const APPR_DOC = Object.fromEntries(Object.entries(APPR_TYPE).map(([k, v]) => [v, k]));
Object.assign(APPROVAL_LABEL, { realtor_source_correction: APPROVAL_LABEL.realtor_source_correction || 'Realtor source correction', offline_payment: 'Offline payment confirmation', timesheet: 'Timesheet', attendance_correction: 'Attendance correction', employee_confirmation: 'Employee confirmation', employee_removal: 'Employee removal', employee_loan: 'Staff loan (HR, Finance, Management)', leave_request_extended: 'Leave request (line manager, then HR)' });
/* the collection each type's record lives in, reloaded after a decision */
const APPR_COLL = { expense: 'expenses', journal: 'journals', leave: 'leaves', realtor_source_correction: 'realtors', offline_payment: 'payments', timesheet: 'timesheets', attendance_correction: 'attendance' };
const VERDICT = { approved: 'approve', rejected: 'reject', returned: 'return' };

function mapApproval(r, inbox) {
  const cur = Number(r.current_step) || 0;
  const steps = (r.steps || []).map((s, i) => ({
    key: s.name, name: s.name, role: s.role || '', line_manager: !!s.line_manager,
    status: i < cur ? 'approved' : i > cur ? 'pending' : r.status === 'pending' ? 'pending' : r.status,
  }));
  return { id: r.id, type: APPR_TYPE[r.doc_type] || (r.doc_type === 'leave_request_extended' ? 'leave' : r.doc_type), docType: r.doc_type, ref: r.doc_id, title: r.title, amount: naira(r.amount_kobo), requester: r.requested_by, requesterName: r.requester_name || '',
    steps, cur, status: r.status, meta: r.payload || {}, ts: ms(r.created_at), decidedAt: ms(r.decided_at), inbox: !!inbox, actions: null };
}
COLL.approvals = async () => {
  if (!perm('approvals', 'view')) return [];
  const [all, inbox] = await Promise.all([API.list('/approvals'), API.list('/approvals/inbox')]);
  const mine = new Set(inbox.map(r => r.id)); const rows = new Map(all.map(r => [r.id, r])); inbox.forEach(r => rows.set(r.id, r));
  return [...rows.values()].map(r => mapApproval(r, mine.has(r.id)));
};
/* Chains (admin): one row per document type, with one tier per amount band */
COLL.rules = async () => {
  const rows = (await API.list('/approvals/chains')).filter(c => c.active).sort((a, b) => Number(a.min_amount_kobo) - Number(b.min_amount_kobo));
  const out = {};
  rows.forEach(c => { const t = APPR_TYPE[c.doc_type] || c.doc_type; (out[t] = out[t] || { id: t, type: t, docType: c.doc_type, tiers: [] }).tiers.push({ id: c.id, min: naira(c.min_amount_kobo), max: c.max_amount_kobo == null ? null : naira(c.max_amount_kobo), steps: c.steps.map(s => s.line_manager ? 'manager' : s.role), raw: c.steps }); });
  return Object.values(out);
};
COLL.delegations = async () => !perm('approvals', 'view') ? [] : (await API.list('/approvals/delegations')).map(d => ({ id: d.id, from: d.delegator_id, to: d.delegate_id, start: day(d.from_date), until: day(d.to_date) }));

NEEDS.approvals = () => ['approvals'];

/* Detail (who decided each step), fetched when a request is opened */
async function loadApprovalDetail(id) {
  const d = await API.get('/approvals/' + id); const a = DB.get('approvals', id); if (!a) return null;
  a.actions = d.actions || [];
  a.actions.forEach(x => { const s = a.steps[x.step]; if (s) Object.assign(s, { status: { approve: 'approved', reject: 'rejected', return: 'returned' }[x.decision] || x.decision, by: x.actor_id, byName: x.actor_name, for: x.acted_for || '', at: ms(x.at), note: x.comment || '' }); });
  const c = APPR_COLL[a.type]; if (c && COLL[c]) await DB.ensure([c]);
  return a;
}

/* ---- engine (engine/approvals.js): the server owns the chain; these keep the screens working ---- */
function chainFor(type, amount) { const rule = DB.q('rules').find(r => r.type === type); if (!rule) return []; const tier = rule.tiers.find(t => t.max == null || amount < t.max) || rule.tiers[rule.tiers.length - 1]; return tier.steps.slice(); }
/* Modules submit approvals on the server; nothing is started in the browser. */
function startApproval({ type, ref, title, amount = 0, requester, meta = {} }) { return { id: null, type, ref, title, amount, requester: requester || SESS.uid, steps: [], cur: 0, status: 'pending', meta, ts: Date.now() }; }
function baseActors(step, a) {
  if (!step) return []; const holders = role => DB.d.users.filter(u => !u.off && (u.roles || []).includes(role)).map(u => u.id);
  const mgr = step.line_manager ? userById(a.requester)?.manager : null;
  return uniq((mgr ? [mgr] : step.role ? holders(step.role) : []).filter(Boolean));
}
/* Who can act now: the server's inbox decides for the signed-in person; others are shown from their roles. */
function stepActors(a, step = a.steps[a.cur]) {
  if (!step || a.status !== 'pending') return []; const ids = new Set(baseActors(step, a));
  ids.delete(a.requester); if (a.inbox) ids.add(SESS.uid); else ids.delete(SESS.uid);
  return [...ids];
}
function notifyStep() { }
function finishApproval() { }
function decide(id, verdict, note = '') {
  const a = DB.get('approvals', id); if (!a || !canDecide(a)) return Promise.reject(new Error('You cannot decide this request. You may be the requester, or it is waiting on someone else.'));
  return API.post('/approvals/' + id + '/' + (VERDICT[verdict] || verdict), note ? { comment: note } : {});
}
/* Records a decision, then refreshes the list, the affected module's records and the shell badge. */
function decideAct(id, verdict, note, ok) {
  const a = DB.get('approvals', id); const c = a && APPR_COLL[a.type];
  return apiAct(() => decide(id, verdict, note), { reload: ['approvals'].concat(c ? [c] : []), ok }).then(async r => { if (r) { refreshCounters(true); try { await loadApprovalDetail(id); render(); } catch (e) { console.warn(e); } } return r; });
}
