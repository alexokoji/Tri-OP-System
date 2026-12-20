'use strict';
/* hr: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const HR_STATUS = { active: 'Active', exiting: 'Exiting', exited: 'Exited' };
const EMP_STATUS = { probationary: 'Probationary', confirmed: 'Confirmed', intern: 'Intern' };
const EMP_STATUS_TONE = { probationary: 'warn', confirmed: 'ok', intern: 'info' };
const VAULT_TYPE = { contract: 'Employment contract', id: 'National ID', guarantor_form: 'Guarantor form', certificate: 'Certificate', offer_letter: 'Offer letter', other: 'Other' };
const VAULT_TYPE_OUT = Object.fromEntries(Object.entries(VAULT_TYPE).map(([k, v]) => [v, k]));
const LEAVE_KEY = {};          // screen leave type ('Annual') -> API key ('annual'); filled from /hr/leave/types
const EMP_PROF_KEYS = ['title', 'marital_status', 'nationality', 'state_of_origin', 'lga', 'home_town', 'religion', 'alternate_phone', 'about'];
const EMP_KIN_KEYS = ['name', 'relationship', 'phone', 'email', 'address'];
const EMP_MED_KEYS = ['blood_group', 'genotype', 'allergies', 'conditions', 'medications', 'disability', 'hmo_provider', 'hmo_number', 'doctor_name', 'doctor_phone', 'last_checkup', 'notes'];
const EMPX = {};
const empRec = id => DB.get('employees', id) || DB.get('empRemoved', id);   // removed staff are kept in their own list but open like anyone else               // employee id -> detail fields loaded when the record is opened (contact, emergency, salary, ID, disciplinary)

/* Employees: the records the person may see, plus everyone else from the org chart (name, role, department, reporting line), as the prototype's directory showed. */
COLL.employees = async () => {
  const [rows, chart] = await Promise.all([API.all('/hr/employees'), API.maybe('/hr/org-chart')]);
  const nodes = []; const walk = (n, parent) => { nodes.push({ ...n, parent }); (n.reports || []).forEach(r => walk(r, n)); }; ((chart && chart.roots) || []).forEach(r => walk(r, null));
  const uidOf = Object.fromEntries(nodes.map(n => [n.id, n.user_id || ''])); rows.forEach(e => { uidOf[e.id] = e.user_id || ''; });
  const out = rows.map(e => ({
    id: e.id, no: e.employee_no, userId: e.user_id || '', name: e.full_name, title: e.job_title || '', dept: e.department || '', deptId: e.department_id || '',
    manager: (e.line_manager_id && uidOf[e.line_manager_id]) || '', managerEmp: e.line_manager_id || '', grade: e.grade || '', start: day(e.start_date), end: day(e.end_date),
    status: HR_STATUS[e.status] || capWords(e.status), empStatus: e.employment_status || 'confirmed', probEnd: day(e.probation_end), probMonths: e.probation_months || '', confirmedOn: day(e.confirmed_on), phone: e.phone || '', email: e.personal_email || userById(e.user_id)?.email || '',
    leaveAllow: Number(e.annual_entitlement ?? 0), leaveTaken: Number(e.annual_used || 0), checklist: e.checklist || null, emergency: null, disciplinary: null, photo: e.photo_file_id || '', removalRequest: e.removal_request_id || '',
  }));
  const seen = new Set(out.map(e => e.id));
  nodes.filter(n => !seen.has(n.id)).forEach(n => out.push({ id: n.id, userId: n.user_id || '', name: n.name, title: n.title || '', dept: n.department || '', manager: n.parent ? n.parent.user_id || '' : '', managerEmp: n.parent ? n.parent.id : '', grade: '', start: '', status: 'Active', phone: '', email: userById(n.user_id)?.email || '', leaveAllow: 0, leaveTaken: 0, limited: true }));
  out.forEach(e => Object.assign(e, EMPX[e.id] || {}));
  return out;
};
/* Staff removed through approval: archived, never deleted. HR can still open every record. */
COLL.empRemoved = async () => {
  if (!hrW()) return [];
  const rows = await API.all('/hr/employees', { removed: 'only' });
  return rows.map(e => ({ id: e.id, no: e.employee_no, userId: e.user_id || '', name: e.full_name, title: e.job_title || '', dept: e.department || '', deptId: e.department_id || '', manager: '', grade: e.grade || '', start: day(e.start_date), end: day(e.end_date),
    status: 'Removed', phone: e.phone || '', email: e.personal_email || '', leaveAllow: 0, leaveTaken: 0, checklist: null, photo: e.photo_file_id || '', removed: true, removedAt: ms(e.removed_at), removalReason: e.removal_reason || '', ...(EMPX[e.id] || {}) }));
};
/* Logins with no employee record yet (added by an administrator or any other route): HR attaches a record to each. */
COLL.hrUnlinked = async () => hrW() ? (await API.list('/hr/unlinked-users')).map(u => ({ id: u.id, name: u.full_name, email: u.email, phone: u.phone || '', deptId: u.department_id || '', dept: u.department || '', roles: u.roles || [], created: ms(u.created_at) })) : [];
/* Detail for the employee drawer; sensitive fields only for HR and executives (each view is audited by the server). */
async function loadEmployeeDetail(id) {
  const x = {}; const d = await API.maybe('/hr/employees/' + id);
  if (d) {
    const ec = d.emergency_contact || {}; const pr = d.profile || {}; const nk = pr.next_of_kin || {};
    Object.assign(x, { phone: d.phone || '', emergency: { name: ec.name || '', rel: ec.relationship || '', phone: ec.phone || '' }, ec_name: ec.name || '', ec_rel: ec.relationship || '', ec_phone: ec.phone || '',
      dob: day(d.date_of_birth), gender: d.gender || '', address: d.address || '', empType: d.employment_type || 'full_time', workLoc: d.work_location || '', no: d.employee_no || '', prof: pr, photo: pr.photo_file_id || '', loaded: true, reports: d.direct_reports || [] });
    EMP_PROF_KEYS.forEach(k => { x['p_' + k] = pr[k] || ''; }); EMP_KIN_KEYS.forEach(k => { x['k_' + k] = nk[k] || ''; });
    if (d.personal_email) x.email = d.personal_email;
  }
  if (d) {                                                                // each leave type's balance for this person, and their probation record (HR)
    const [lb, pr] = await Promise.all([API.maybe('/hr/leave/balance', { employee_id: id }), perm('hr', 'edit') ? API.maybe('/hr/employees/' + id + '/probation') : null]);
    x.leaveBal = lb ? lb.balances : null; x.prob = pr;
  }
  if (hrSens() && d) {
    const [s, disc] = await Promise.all([API.maybe('/hr/employees/' + id + '/sensitive'), API.list('/hr/employees/' + id + '/disciplinary')]);
    if (s) { Object.assign(x, { salary: naira(s.salary_kobo), nin: s.id_number || '', bank: s.bank_name || '', account: s.account_number || '', accountName: s.account_name || '', medical: s.medical || {}, sensLoaded: true }); EMP_MED_KEYS.forEach(k => { x['m_' + k] = (s.medical || {})[k] || ''; }); }
    x.disciplinary = disc.map(r => ({ date: day(r.occurred_on), note: r.summary, by: r.issued_by, kind: r.kind }));
  }
  const uid = (empRec(id) || {}).userId;
  if (uid && perm('learning', 'view')) {                                  // HR-09: training history, assessment scores and certificates from Learning and Development
    const [prof, att] = await Promise.all([API.maybe('/learning/people/' + uid), perm('learning', 'results') ? API.list('/learning/attempts', { user_id: uid }) : []]);
    if (prof) x.training = {
      programmes: (prof.programmes || []).map(p => ({ id: p.programme_id, title: p.title, quarter: p.quarter, score: p.score, passed: p.passed })),
      attempts: att.filter(a => a.status === 'graded').map(a => ({ id: a.id, title: a.assessment, score: a.percent, passed: a.passed, ts: ms(a.submitted_at) })),
      certs: (prof.certificates || []).map(c => ({ id: c.id, title: c.programme, quarter: c.quarter, code: c.number, ts: ms(c.issued_at) })),
      sessions: (prof.sessions_attended || []).map(s => ({ title: s.title, ts: ms(s.starts_at), attendance: s.attendance })),
    };
  }
  EMPX[id] = x; const e = empRec(id); if (e) Object.assign(e, x); return e;
}
/* Edits in the employee drawer save to the API: record fields by PATCH, salary and ID to the protected store, annual allowance as a leave adjustment. */
AUTOPRE.employees = (id, patch, rec) => {
  const ch = k => patch[k] !== undefined && String(patch[k] ?? '') !== String(rec[k] ?? '');
  const body = {}; const map = { name: 'full_name', title: 'job_title', grade: 'grade', start: 'start_date', phone: 'phone', dob: 'date_of_birth', gender: 'gender', address: 'address', empType: 'employment_type', workLoc: 'work_location' };
  for (const k in map) if (ch(k) && (patch[k] !== '' || ['phone', 'grade', 'address', 'workLoc', 'gender'].includes(k))) body[map[k]] = patch[k];
  const prof = {}, kin = {}, med = {};
  EMP_PROF_KEYS.forEach(k => { if (ch('p_' + k)) prof[k] = String(patch['p_' + k] ?? ''); }); EMP_KIN_KEYS.forEach(k => { if (ch('k_' + k)) kin[k] = String(patch['k_' + k] ?? ''); }); EMP_MED_KEYS.forEach(k => { if (ch('m_' + k)) med[k] = String(patch['m_' + k] ?? ''); });
  if (['ec_name', 'ec_rel', 'ec_phone'].some(ch)) body.emergency_contact = { name: patch.ec_name ?? rec.ec_name ?? '', relationship: patch.ec_rel ?? rec.ec_rel ?? '', phone: patch.ec_phone ?? rec.ec_phone ?? '' };
  if (ch('dept')) body.department_id = DB.q('depts').find(d => d.name === patch.dept)?.id || null;
  if (ch('manager')) body.line_manager_id = patch.manager ? (empOf(patch.manager)?.id || null) : null;
  if (ch('email') && /\S+@\S+\.\S+/.test(patch.email)) body.personal_email = patch.email;
  const sens = {}; if (ch('salary')) sens.salary_kobo = kobo(patch.salary); if (ch('nin')) Object.assign(sens, { id_type: 'NIN', id_number: String(patch.nin) });
  const leaveDelta = ch('leaveAllow') ? Number(patch.leaveAllow) - Number(rec.leaveAllow || 0) : 0;
  if (ch('status')) toast('Status changes when an exit is recorded through offboarding.', 'warn');
  Object.keys(patch).forEach(k => delete patch[k]);
  if (Object.keys(med).length) sens.medical = { ...(rec.medical || {}), ...med };
  if (Object.keys(kin).length) prof.next_of_kin = kin;
  if (!Object.keys(body).length && !Object.keys(sens).length && !leaveDelta && !Object.keys(prof).length) return;
  apiAct(async () => {
    if (Object.keys(body).length) await API.patch('/hr/employees/' + id, body);
    if (Object.keys(prof).length) await API.put('/hr/employees/' + id + '/profile', prof);
    if (Object.keys(sens).length) await API.put('/hr/employees/' + id + '/sensitive', sens);
    if (leaveDelta) await API.post('/hr/leave/adjustments', { employee_id: id, leave_type: 'annual', year: Number(today().slice(0, 4)), days: leaveDelta, reason: 'Annual allowance changed on the employee record' });
    await loadEmployeeDetail(id);
  }, { reload: ['employees'], ok: 'Saved', render: !!(Object.keys(body).length || leaveDelta) });   // typing in other fields must not be redrawn under the user
};

COLL.leaves = async () => {
  const types = await API.list('/hr/leave/types');
  if (types.length) { const names = types.map(t => t.name.replace(/ leave$/i, '')); types.forEach((t, i) => { LEAVE_KEY[names[i]] = t.key; }); LEAVE_TYPES.splice(0, LEAVE_TYPES.length, ...names); }
  return (await API.list('/hr/leave/requests')).map(r => ({
    id: r.id, userId: r.user_id || '', empId: r.employee_id, type: String(r.leave_type || '').replace(/ leave$/i, ''), typeKey: r.leave_type_key, from: day(r.start_date), to: day(r.end_date),
    days: Number(r.days), half: r.half_day, reason: r.reason || '', status: r.status, apprId: r.approval_request_id || '', created: ms(r.created_at),
  }));
};
COLL.holidays = async () => { const y = Number(today().slice(0, 4)); const [a, b] = await Promise.all([API.list('/hr/holidays', { year: y }), API.list('/hr/holidays', { year: y + 1 })]); return a.concat(b).map(h => ({ id: h.id, date: day(h.holiday_date), name: h.name })); };
/* Leave types with their policy (everyone sees the active ones; HR and administrators also see the ones switched off). */
COLL.leaveTypes = async () => (await API.list('/hr/leave/types', canManageLeave() ? { all: 'true' } : {})).map(t => ({
  id: t.id, key: t.key, name: t.name, desc: t.description || '', days: t.days_per_year == null ? null : Number(t.days_per_year), nextDays: t.days_next_year == null ? null : Number(t.days_next_year), paid: !!t.paid, basis: t.day_basis,
  statuses: t.eligible_statuses || [], minService: t.min_service_months || 0, notice: t.min_notice_days || 0, maxReq: t.max_days_per_request, approval: t.approval_mode, carry: t.carry_forward, carryLimit: t.carry_limit, carryMonths: t.carry_expires_months, active: !!t.active, sortOrder: t.sort_order,
}));
/* The signed-in person's balance for every leave type, with whether they qualify and why not. */
COLL.myLeave = async () => { const r = await API.maybe('/hr/leave/balance'); return r ? r.balances.map(b => ({ id: b.key, key: b.key, name: b.name, eligible: b.eligible, reason: b.eligible_reason || '', entitlement: b.entitlement, used: b.used, pending: b.pending, remaining: b.remaining, carried: b.carried_in - b.carried_expired, carryExpires: b.carry_expires_on || '', basis: b.day_basis, notice: b.min_notice_days, maxReq: b.max_days_per_request })) : []; };
/* What each employment status may use, and the probation period. */
COLL.hrpolicy = async () => { const p = await API.maybe('/hr/policy'); return p ? [{ id: 'policy', ...p }] : []; };
/* Staff on probation and interns (HR). */
COLL.probation = async () => !perm('hr', 'edit') ? [] : (await API.list('/hr/probation')).map(x => ({
  id: x.id, name: x.full_name, title: x.job_title || '', dept: x.department || '', start: day(x.start_date), probEnd: day(x.probation_end), status: x.employment_status, stage: x.stage, daysLeft: x.days_left, manager: x.line_manager || '', review: x.latest_review || null,
}));
/* Leave requests go to the server, which counts working days, checks the balance and sends it to the line manager. */
function requestLeave(v) { return API.post('/hr/leave/requests', { leave_type: LEAVE_KEY[v.type] || String(v.type).toLowerCase(), start_date: v.from, end_date: v.to, reason: v.reason || undefined }); }
function leaveDays(from, to) { const hol = new Set(DB.q('holidays').map(h => h.date)); let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) { const w = new Date(d + 'T00:00:00').getDay(); if (w !== 0 && w !== 6 && !hol.has(d)) n++; } return Math.max(n, 1); }

/* Attendance for the last six months (the months the screens offer). */
COLL.attendance = async () => {
  const from = addMonths(today().slice(0, 7) + '-01', -5);
  return (await API.list('/hr/attendance', { from })).map(a => ({
    id: a.id, userId: a.user_id, empId: a.employee_id, date: day(a.work_date), in: ms(a.clock_in), out: ms(a.clock_out), mode: capWords(a.mode), where: a.note || '',
    late: a.late_minutes > 0, lateMin: a.late_minutes, missed: (a.flags || []).includes('missed_clock_out'), corrected: (a.flags || []).includes('corrected'), verified: a.verification,
  }));
};

COLL.announcements = async () => (await API.list('/hr/announcements')).map(a => ({
  id: a.id, title: a.title, body: a.body, by: a.published_by_id || '', byName: a.published_by, ts: ms(a.published_at), ack: !!a.requires_ack,
  ackCount: a.ack_count, audience: a.audience, priv: !!a.is_private, to: a.recipient_names || [], readAt: ms(a.read_at), ackAt: ms(a.acknowledged_at),
}));
/* The signed-in person's own acknowledgements (others' are in the read receipts). */
COLL.acks = async () => { await DB.ensure(['announcements']); return DB.q('announcements').filter(a => a.ackAt).map(a => ({ id: 'ack_' + a.id, annId: a.id, userId: SESS.uid, ts: a.ackAt })); };

/* Document vault: HR sees every document; anyone else sees their own. */
COLL.vault = async () => {
  const rows = perm('hr', 'documents') ? await API.list('/hr/documents') : me()?.employeeId ? await API.list('/hr/employees/' + me().employeeId + '/documents') : [];
  const own = me()?.employeeId;
  return rows.map(d => ({
    id: d.id, empId: d.employee_id || own, type: VAULT_TYPE[d.doc_type] || capWords(d.doc_type), name: d.title, expiry: day(d.expires_on), restricted: ['contract', 'id'].includes(d.doc_type),
    file: d.download_url && d.download_url.startsWith('/files/') ? d.download_url : '', fname: d.file_name || d.title, added: day(d.created_at),
  }));
};

/* ----- Exit access control (HR-08) ----- */
const EXIT_ST = { in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };
const CARDS_IN = { issued: 'Issued', returned: 'Returned', not_applicable: 'Not applicable', lost: 'Lost' };
const CARDS_OUT = { Issued: 'issued', Returned: 'returned', 'Not applicable': 'not_applicable' };
const EXITX = {};              // slip id -> detail loaded when the slip is opened (cards, checklist progress, who cleared)
const exitMgr = () => perm('exit_access', 'manage'), exitRevoke = () => perm('exit_access', 'revoke_access');
COLL.exitslips = async () => !perm('exit_access', 'view') ? [] : (await API.list('/hr/exit-slips')).map(s => ({
  id: s.id, no: s.slip_no, empId: s.employee_id, empName: s.employee_name, dept: s.department || '', lastDay: day(s.last_day), cards: CARDS_IN[s.cards] || capWords(s.cards), access: s.access === 'revoked' ? 'Revoked' : 'Active',
  status: EXIT_ST[s.status] || capWords(s.status), clearance: s.clearance_done || [], reason: s.reason || '', created: ms(s.created_at), completedAt: ms(s.completed_at), openExc: s.open_exceptions || 0,
}));
COLL.exitexceptions = async () => !perm('exit_access', 'view') ? [] : (await API.list('/hr/exit-exceptions')).map(x => ({
  id: x.id, empName: x.who, reason: x.reason, date: day(x.occurred_on), status: x.status === 'open' ? 'Open' : 'Closed', slipNo: x.slip_no || '', auto: x.auto, note: x.closing_note || '', closedAt: ms(x.closed_at), by: x.logged_by_name || '',
}));
async function loadExitDetail(id) { EXITX[id] = await API.get('/hr/exit-slips/' + id); return EXITX[id]; }
/* Runs a change to one slip, then reloads its detail and the lists so an open drawer shows the result. */
function exitAct(id, fn, ok) {
  return apiAct(async () => { try { await fn(); } finally { await loadExitDetail(id).catch(() => null); } return true; }, { reload: ['exitslips', 'exitexceptions', 'employees', 'tasks'], ok })
    .then(r => { refreshOverlays(); return r; });
}

/* ----- Biometric device imports (HR-06) ----- */
COLL.bioimports = async () => !perm('hr', 'edit') ? [] : (await API.list('/hr/attendance/imports')).map(i => ({
  id: i.id, file: i.file_name, mode: capWords(i.mode), rows: i.rows_total, punches: i.punches_new, dup: i.duplicates, created: i.days_created, updated: i.days_updated, unchanged: i.days_unchanged, errors: i.error_count, ts: ms(i.created_at), by: i.imported_by_name || '',
}));

/* Payroll inputs per month, from the server (base salary, attendance, unpaid leave, allowances, deductions). */
const PAYIN = {};
function loadPayroll(month, force) {
  if (PAYIN[month] && !force) return PAYIN[month].p;
  const p = API.get('/hr/payroll/inputs', { month }).then(r => { PAYIN[month].rows = r.rows; PAYIN[month].d = r; }).catch(e => { PAYIN[month].rows = []; PAYIN[month].err = e.message; });
  PAYIN[month] = { p, rows: null }; return p;
}
/* Downloads a file the API serves to signed-in people. */
async function hrDownload(path, name, query) {
  const r = await apiRequest('GET', path, { raw: true, query }); const b = await r.blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* One employee's full profile page: loaded as its own collection, reloaded when another person is opened or after a change. */
let EMPD_ID = '';
COLL.empdetail = async () => { const id = (ROUTE.parts[2] || EMPD_ID); EMPD_ID = id; if (id) { await DB.ensure(['employees', 'empRemoved']); const rec = empRec(id); if (rec && !rec.limited) await loadEmployeeDetail(id); } return []; };
NEEDS.hr = (parts) => {
  const tab = parts[0] || 'directory'; const base = ['employees', 'leaves'];
  if (tab === 'employee') { if (EMPD_ID !== parts[1]) DB.invalidate('empdetail'); return base.concat(['empRemoved', 'empdetail', 'vault', 'appraisals']); }
  const more = { directory: ['vault', 'appraisals', 'empRemoved', 'hrUnlinked'], leave: ['approvals', 'holidays', 'myLeave', 'hrpolicy'].concat(canManageLeave() ? ['leaveTypes'] : []), probation: ['probation', 'hrpolicy'], loans: ['loans', 'loanElig', 'loanSettings'], attendance: ['attendance', 'approvals', 'bioimports'], vault: ['vault'],
    announcements: ['announcements', 'acks'], exit: ['exitslips', 'exitexceptions'] }[tab] || [];
  return base.concat(more);
};
