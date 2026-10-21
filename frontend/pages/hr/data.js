'use strict';
/* hr: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const HR_STATUS = { active: 'Active', exiting: 'Exiting', exited: 'Exited' };
const VAULT_TYPE = { contract: 'Employment contract', id: 'National ID', guarantor_form: 'Guarantor form', certificate: 'Certificate', offer_letter: 'Offer letter', other: 'Other' };
const VAULT_TYPE_OUT = Object.fromEntries(Object.entries(VAULT_TYPE).map(([k, v]) => [v, k]));
const LEAVE_KEY = {};          // screen leave type ('Annual') -> API key ('annual'); filled from /hr/leave/types
const EMPX = {};               // employee id -> detail fields loaded when the record is opened (contact, emergency, salary, ID, disciplinary)

/* Employees: the records the person may see, plus everyone else from the org chart (name, role, department, reporting line), as the prototype's directory showed. */
COLL.employees = async () => {
  const [rows, chart] = await Promise.all([API.all('/hr/employees'), API.maybe('/hr/org-chart')]);
  const nodes = []; const walk = (n, parent) => { nodes.push({ ...n, parent }); (n.reports || []).forEach(r => walk(r, n)); }; ((chart && chart.roots) || []).forEach(r => walk(r, null));
  const uidOf = Object.fromEntries(nodes.map(n => [n.id, n.user_id || ''])); rows.forEach(e => { uidOf[e.id] = e.user_id || ''; });
  const out = rows.map(e => ({
    id: e.id, no: e.employee_no, userId: e.user_id || '', name: e.full_name, title: e.job_title || '', dept: e.department || '', deptId: e.department_id || '',
    manager: (e.line_manager_id && uidOf[e.line_manager_id]) || '', managerEmp: e.line_manager_id || '', grade: e.grade || '', start: day(e.start_date), end: day(e.end_date),
    status: HR_STATUS[e.status] || capWords(e.status), phone: e.phone || '', email: e.personal_email || userById(e.user_id)?.email || '',
    leaveAllow: Number(e.annual_entitlement ?? 0), leaveTaken: Number(e.annual_used || 0), checklist: e.checklist || null, emergency: null, disciplinary: null,
  }));
  const seen = new Set(out.map(e => e.id));
  nodes.filter(n => !seen.has(n.id)).forEach(n => out.push({ id: n.id, userId: n.user_id || '', name: n.name, title: n.title || '', dept: n.department || '', manager: n.parent ? n.parent.user_id || '' : '', managerEmp: n.parent ? n.parent.id : '', grade: '', start: '', status: 'Active', phone: '', email: userById(n.user_id)?.email || '', leaveAllow: 0, leaveTaken: 0, limited: true }));
  out.forEach(e => Object.assign(e, EMPX[e.id] || {}));
  return out;
};
/* Detail for the employee drawer; sensitive fields only for HR and executives (each view is audited by the server). */
async function loadEmployeeDetail(id) {
  const x = {}; const d = await API.maybe('/hr/employees/' + id);
  if (d) { const ec = d.emergency_contact || {}; Object.assign(x, { phone: d.phone || '', emergency: { name: ec.name || '', rel: ec.relationship || '', phone: ec.phone || '' } }); if (d.personal_email) x.email = d.personal_email; }
  if (hrSens() && d) {
    const [s, disc] = await Promise.all([API.maybe('/hr/employees/' + id + '/sensitive'), API.list('/hr/employees/' + id + '/disciplinary')]);
    if (s) Object.assign(x, { salary: naira(s.salary_kobo), nin: s.id_number || '', bank: s.bank_name || '', account: s.account_number || '' });
    x.disciplinary = disc.map(r => ({ date: day(r.occurred_on), note: r.summary, by: r.issued_by, kind: r.kind }));
  }
  EMPX[id] = x; const e = DB.get('employees', id); if (e) Object.assign(e, x); return e;
}
/* Edits in the employee drawer save to the API: record fields by PATCH, salary and ID to the protected store, annual allowance as a leave adjustment. */
AUTOPRE.employees = (id, patch, rec) => {
  const ch = k => patch[k] !== undefined && String(patch[k] ?? '') !== String(rec[k] ?? '');
  const body = {}; const map = { name: 'full_name', title: 'job_title', grade: 'grade', start: 'start_date', phone: 'phone' };
  for (const k in map) if (ch(k) && (patch[k] !== '' || k === 'phone' || k === 'grade')) body[map[k]] = patch[k];
  if (ch('dept')) body.department_id = DB.q('depts').find(d => d.name === patch.dept)?.id || null;
  if (ch('manager')) body.line_manager_id = patch.manager ? (empOf(patch.manager)?.id || null) : null;
  if (ch('email') && /\S+@\S+\.\S+/.test(patch.email)) body.personal_email = patch.email;
  const sens = {}; if (ch('salary')) sens.salary_kobo = kobo(patch.salary); if (ch('nin')) Object.assign(sens, { id_type: 'NIN', id_number: String(patch.nin) });
  const leaveDelta = ch('leaveAllow') ? Number(patch.leaveAllow) - Number(rec.leaveAllow || 0) : 0;
  if (ch('status')) toast('Status changes when an exit is recorded through offboarding.', 'warn');
  Object.keys(patch).forEach(k => delete patch[k]);
  if (!Object.keys(body).length && !Object.keys(sens).length && !leaveDelta) return;
  apiAct(async () => {
    if (Object.keys(body).length) await API.patch('/hr/employees/' + id, body);
    if (Object.keys(sens).length) await API.put('/hr/employees/' + id + '/sensitive', sens);
    if (leaveDelta) await API.post('/hr/leave/adjustments', { employee_id: id, leave_type: 'annual', year: Number(today().slice(0, 4)), days: leaveDelta, reason: 'Annual allowance changed on the employee record' });
    await loadEmployeeDetail(id);
  }, { reload: ['employees'], ok: 'Saved' });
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
  ackCount: a.ack_count, audience: a.audience, readAt: ms(a.read_at), ackAt: ms(a.acknowledged_at),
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

COLL.exitslips = async () => [];     // exit access control (HR-08) is not built on the server yet

/* Payroll inputs per month, from the server (base salary, attendance, unpaid leave, allowances, deductions). */
const PAYIN = {};
function loadPayroll(month, force) {
  if (PAYIN[month] && !force) return PAYIN[month].p;
  const p = API.get('/hr/payroll/inputs', { month }).then(r => { PAYIN[month].rows = r.rows; }).catch(e => { PAYIN[month].rows = []; PAYIN[month].err = e.message; });
  PAYIN[month] = { p, rows: null }; return p;
}
/* Downloads a file the API serves to signed-in people. */
async function hrDownload(path, name, query) {
  const r = await apiRequest('GET', path, { raw: true, query }); const b = await r.blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

NEEDS.hr = (parts) => {
  const tab = parts[0] || 'directory'; const base = ['employees', 'leaves'];
  const more = { directory: ['vault', 'attempts', 'certs', 'appraisals', 'assessments'], leave: ['approvals', 'holidays'], attendance: ['attendance', 'approvals'], vault: ['vault'],
    announcements: ['announcements', 'acks'], exit: ['exitslips'] }[tab] || [];
  return base.concat(more);
};
