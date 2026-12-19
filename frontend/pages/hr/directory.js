'use strict';
/* ----- directory & records (HR-01) ----- */
const EMP_TONE = { Active: 'ok', 'On leave': 'info', Exiting: 'warn', Exited: 'mute', Removed: 'bad' };
function hrDirectory() {
  const all = DB.q('employees'); const t = today(); const act = all.filter(e => e.status === 'Active').length;
  const monthEnd0 = addDays(monthKey(today()) + '-01', -1); const away = DB.q('leaves').filter(l => l.status === 'approved' && l.from <= t && l.to >= t).length;
  const lists = all.filter(e => e.checklist && (e.checklist.onboarding_total || e.checklist.offboarding_total)).length;
  const cnt = s => all.filter(e => e.status === s).length; const sts = uniq(all.map(e => e.status)); const cur = UI.empStatus || '';
  const gone = DB.q('empRemoved'); const goneN = gone.length;
  const rows = () => (UI.empStatus === 'Removed' ? gone : all.filter(e => !UI.empStatus || e.status === UI.empStatus)).map(e => ({ ...e, mgr: userName(e.manager) }));
  return hrUnlinkedCard() + pplKpis([
    tile({ cls: 'lime', ic: 'users', title: 'Active staff', value: act, unit: all.length > act ? '/ ' + all.length + ' on record' : 'on record', caps: { v: act, max: all.length || 1 }, delta: deltaLine(act, all.filter(e => e.status === 'Active' && !(e.start && e.start > monthEnd0)).length) }),
    tile({ cls: '', ic: 'calendar', title: 'Away today', value: away, sub: away ? 'On approved leave' : 'Everyone is in' }),
    tile({ cls: 'dark', ic: 'clipboard', title: 'Checklists open', value: lists, sub: 'Onboarding and offboarding in progress', href: '#/hr/onboarding' }),
  ]) + `<div class="pp-bar">${pplChips('emps', '', [['', 'All', all.length]].concat(sts.map(s => [s, s, cnt(s)])).concat(goneN ? [['Removed', 'Removed Staff', goneN]] : []), cur, 'empStatus')}</div>`
    + table({ id: 'emps', title: 'Staff directory', rows, ph: 'Search staff', sort: { k: 'name', dir: 1 }, onRow: e => openEmployee(e.id), filters: [{ k: 'dept', l: 'Department', o: DB.q('depts').map(d => d.name), get: e => e.dept }, { k: 'empStatus', l: 'Employment', o: Object.entries(EMP_STATUS), get: e => e.empStatus }], empty: 'No staff match. Try another filter.', cols: [{ k: 'name', l: 'Employee', r: e => pplWho(e.name, e.title, e.photo ? photoAvatar(e.name, e.photo, 'pp-photo') : undefined), x: e => e.name }, { k: 'dept', l: 'Department' }, { k: 'mgr', l: 'Line manager', r: e => e.mgr && e.mgr !== '—' ? esc(e.mgr) : '<span class="pill mute">No manager</span>', x: e => e.mgr }, { k: 'grade', l: 'Grade', r: e => e.grade ? `<span class="tag">${esc(e.grade)}</span>` : '—', x: e => e.grade }, { k: 'start', l: 'Started', r: e => fmtDate(e.start), sv: e => e.start }, { k: 'empStatus', l: 'Employment', r: e => e.empStatus ? spill(EMP_STATUS[e.empStatus] || e.empStatus, EMP_STATUS_TONE[e.empStatus] || '') : '—', x: e => EMP_STATUS[e.empStatus] || '' }, { k: 'status', l: 'Status', r: e => spill(e.status, EMP_TONE[e.status] ?? ''), x: e => e.status }] });
}
/* Logins added by an administrator (or any other route) that have no employee record yet. HR creates the record, or attaches one that already exists. */
function hrUnlinkedCard() {
  const list = DB.q('hrUnlinked'); if (!list.length || !hrW()) return '';
  const rows = list.map(u => lrow({ lead: initials(u.name), tone: pplTone(u.name), title: esc(u.name), sub: esc([u.email, u.dept, (u.roles || []).join(', ')].filter(Boolean).join(' · ')),
    right: `<button class="btn sm primary" data-act="emp.attach" data-uid="${u.id}">${icon('plus', 'sm')} Create Record</button><button class="btn sm" data-act="emp.link" data-uid="${u.id}">${icon('link', 'sm')} Link Existing Record</button>` })).join('');
  return card('Awaiting Employee Record <span class="pill warn nodot" style="margin-left:6px">' + list.length + '</span>', `<p class="small muted" style="margin-bottom:10px">These people have a Tri-OP login but no employee record yet. Create a record for each, or attach one that already exists, so their biodata, certificates and leave are kept in HR.</p>${rows}`, { ic: 'users' }) + '<div style="height:16px"></div>';
}
ACT['emp.attach'] = el => { const u = DB.get('hrUnlinked', el.dataset.uid); if (u) empForm(u); };
ACT['emp.link'] = el => {
  const u = DB.get('hrUnlinked', el.dataset.uid); if (!u) return;
  const free = DB.q('employees').filter(e => !e.userId && e.status !== 'Exited').sort(by(e => e.name));
  if (!free.length) return toast('Every employee record already has a login. Use Create Record instead.', 'warn');
  openForm({ title: 'Link ' + u.name + ' to an existing record', fields: [{ n: 'emp', l: 'Employee record without a login', t: 'select', req: true, o: free.map(e => [e.id, e.name + (e.title ? ' · ' + e.title : '')]) }], submit: 'Link',
    onSubmit: v => { apiAct(() => API.patch('/hr/employees/' + v.emp, { user_id: u.id }), { reload: ['employees', 'hrUnlinked', 'users'], ok: u.name + ' is now linked to that employee record' }); } });
};
ACT['emp.remove'] = el => {
  const e = empRec(el.dataset.id); if (!e) return;
  openForm({ title: 'Remove ' + e.name, fields: [{ n: 'html', t: 'html', html: '<p class="small muted">This sends a removal request for approval (Operations Director, then Executive). Nothing changes until it is approved. When it is, the login is switched off and the person leaves the directory, but their record is kept and HR can still open it.</p>' }, { n: 'reason', l: 'Reason for removal', t: 'textarea', req: true }], submit: 'Send for approval',
    onSubmit: v => { apiAct(() => API.post('/hr/employees/' + e.id + '/removal', { reason: v.reason }), { reload: ['employees', 'empRemoved'], ok: 'Removal sent for approval' }); } });
};
/* A person's record is a full page (see profile.js). */
function openEmployee(id) { location.hash = '#/hr/employee/' + id; }
ACT['emp.disc'] = el => askText('Disciplinary note', 'Note', n => { const id = el.dataset.id; apiAct(async () => { await API.post('/hr/employees/' + id + '/disciplinary', { kind: 'other', occurred_on: today(), summary: n }); await loadEmployeeDetail(id); }, { reload: ['employees'], ok: 'Note added' }); });
const SYS_ROLE = { staff: 'staff', hod: 'head_of_department', finance: 'finance_officer', hr: 'hr_officer' };
ACT['emp.new'] = () => empForm();
function empForm(user) {
  const sens = hrSens();
  const fields = [
    { t: 'sep', l: 'Basic information' },
    { n: 'name', l: 'Full name', req: true }, { n: 'gender', l: 'Gender', t: 'select', o: ['Male', 'Female', 'Other'], half: true, blank: 'Not stated' }, { n: 'dob', l: 'Date of birth', t: 'date', half: true },
    { n: 'marital_status', l: 'Marital status', t: 'select', o: EP_MARITAL, half: true, blank: 'Not stated' }, { n: 'nationality', l: 'Nationality', half: true, ph: 'Nigerian' },
    { n: 'state_of_origin', l: 'State of origin', half: true }, { n: 'address', l: 'Residential address', half: true },
    { n: 'email', l: user ? 'Login email' : 'Work email', t: 'email', req: true, half: true, ro: !!user }, { n: 'phone', l: 'Phone', t: 'tel', half: true }, { n: 'alt_phone', l: 'Alternative phone', t: 'tel' },
    { t: 'sep', l: 'Job' },
    { n: 'dept', l: 'Department', t: 'select', req: true, o: DB.q('depts').map(d => d.name), half: true }, { n: 'title', l: 'Role', req: true, half: true },
    { n: 'manager', l: 'Line manager', t: 'select', o: coUsers().map(x => [x.id, x.name]), half: true }, { n: 'grade', l: 'Grade', half: true },
    { n: 'emp_type', l: 'Employment type', t: 'select', o: EP_TYPES, blank: false, half: true }, { n: 'work_loc', l: 'Work location', half: true, ph: 'Head office, site, remote' },
    { n: 'start', l: 'Resumption date', t: 'date', req: true, half: true, hint: 'Probation is counted from here.' }, { n: 'emp_status', l: 'Employment status', t: 'select', blank: false, half: true, o: [['probationary', 'Probationary (new staff)'], ['intern', 'Intern'], ['confirmed', 'Confirmed (already past probation)']], hint: 'New staff start on probation for ' + ((DB.q('hrpolicy')[0] || {}).probation_months || 6) + ' months.' }, ...(user ? [] : [{ n: 'role', l: 'System role', t: 'select', blank: false, o: [['staff', 'Staff'], ['hod', 'Head of Department'], ['finance', 'Finance Officer'], ['hr', 'HR Officer']], half: true }]),
    { t: 'sep', l: 'Next of kin' },
    { n: 'k_name', l: 'Full name', half: true }, { n: 'k_rel', l: 'Relationship', half: true }, { n: 'k_phone', l: 'Phone', t: 'tel', half: true }, { n: 'k_address', l: 'Address', half: true },
    { t: 'sep', l: 'Emergency contact (leave blank to use the next of kin)' },
    { n: 'e_name', l: 'Name', half: true }, { n: 'e_rel', l: 'Relationship', half: true }, { n: 'e_phone', l: 'Phone', t: 'tel' },
  ];
  if (sens) fields.push({ t: 'sep', l: 'Private details (HR and executives only)' }, { n: 'salary', l: 'Monthly salary (₦)', t: 'money', half: true }, { n: 'nin', l: 'National ID number (NIN)', half: true },
    { n: 'blood', l: 'Blood group', t: 'select', o: EP_BLOOD, half: true, blank: 'Not recorded' }, { n: 'geno', l: 'Genotype', t: 'select', o: EP_GENO, half: true, blank: 'Not recorded' }, { n: 'allergies', l: 'Allergies', half: true }, { n: 'conditions', l: 'Known medical conditions', half: true });
  openForm({ title: user ? 'Employee record for ' + user.name : 'Add employee', wide: true, fields, vals: { role: 'staff', start: today(), emp_type: 'full_time', emp_status: 'probationary', ...(user ? { name: user.name, email: user.email, phone: user.phone, dept: user.dept } : {}) }, onSubmit: v => {
    const deptId = DB.q('depts').find(d => d.name === v.dept)?.id; const mgr = v.manager ? empOf(v.manager)?.id : undefined; let login = null;
    const kin = { name: v.k_name, relationship: v.k_rel, phone: v.k_phone, address: v.k_address };
    const prof = {}; [['marital_status', v.marital_status], ['nationality', v.nationality], ['state_of_origin', v.state_of_origin], ['alternate_phone', v.alt_phone]].forEach(([k, x]) => { if (x) prof[k] = x; });
    if (Object.values(kin).some(Boolean)) prof.next_of_kin = Object.fromEntries(Object.entries(kin).filter(([, x]) => x));
    const ec = v.e_name || v.e_phone ? { name: v.e_name, relationship: v.e_rel, phone: v.e_phone } : (v.k_name || v.k_phone ? { name: v.k_name, relationship: v.k_rel, phone: v.k_phone } : null);
    apiAct(async () => {
      // Only administrators may create logins; otherwise the record is created and an administrator links the login later.
      if (!user && perm('admin', 'manage_users')) { login = await API.post('/admin/users', { email: v.email, full_name: v.name, phone: v.phone || undefined, role_keys: [SYS_ROLE[v.role] || 'staff'], department_id: deptId }); directory(true); }
      const e = await API.post('/hr/employees', { full_name: v.name, personal_email: login || user ? undefined : v.email, phone: v.phone || undefined, gender: v.gender || undefined, date_of_birth: v.dob || undefined, address: v.address || undefined, employment_type: v.emp_type || undefined, employment_status: v.emp_type === 'intern' && v.emp_status === 'probationary' ? 'intern' : v.emp_status || undefined, work_location: v.work_loc || undefined, department_id: deptId || null, job_title: v.title, line_manager_id: mgr || null, grade: v.grade || 'G3', start_date: v.start, user_id: user ? user.id : login ? login.id : undefined, emergency_contact: ec || undefined, profile: Object.keys(prof).length ? prof : undefined });
      if (sens) {
        const s = {}; if (v.salary) s.salary_kobo = kobo(v.salary); if (v.nin) Object.assign(s, { id_type: 'NIN', id_number: v.nin });
        const med = {}; [['blood_group', v.blood], ['genotype', v.geno], ['allergies', v.allergies], ['conditions', v.conditions]].forEach(([k, x]) => { if (x) med[k] = x; }); if (Object.keys(med).length) s.medical = med;
        if (Object.keys(s).length) await API.put('/hr/employees/' + e.id + '/sensitive', s);
      }
      await startChecklist(e, 'onboarding');
      return e;
    }, { reload: ['employees', 'tasks', 'users', 'hrUnlinked'], ok: () => v.name + ' added with an onboarding checklist' + (login || user ? '' : '. An administrator creates the login.') }).then(e => { if (e && e.id) location.hash = '#/hr/employee/' + e.id; });
  } });
}

/* HR-09: the person's programmes with their scores, assessment results and certificates, read from Learning and Development when the record is opened. */
function trainingHtml(e) {
  const t = e.training; if (!t) return pplEmpty('Training records are visible to HR, managers of the person, and the person.', 'lock');
  const q = x => typeof lndQ === 'function' ? lndQ(x) : x;
  if (!t.programmes.length && !t.attempts.length && !t.certs.length && !t.sessions.length) return pplEmpty('No training recorded yet.', 'cap');
  const sub = h => `<div class="pp-sub-h">${h}</div>`;
  return (t.programmes.length ? sub('Programmes') + t.programmes.map(p => lrow({ ic: 'cap', title: esc(p.title), sub: esc(q(p.quarter)), right: p.score == null ? '<span class="small muted">No score yet</span>' : `${Math.round(p.score)}% ${spill(p.passed ? 'Passing' : 'Below pass mark', p.passed ? 'ok' : 'warn')}` })).join('') : '')
    + (t.attempts.length ? sub('Assessment scores') + t.attempts.slice(0, 6).map(a => lrow({ ic: 'clipboard', tone: 'sage', title: esc(a.title), sub: fmtDate(isoDate(a.ts)), right: a.score == null ? '—' : Math.round(a.score) + '%' })).join('') : '')
    + (t.certs.length ? sub('Certificates') + t.certs.map(c => lrow({ ic: 'trophy', tone: 'dark', title: esc(c.title), sub: esc(q(c.quarter)) + ' · ' + esc(c.code), time: fmtDate(isoDate(c.ts)) })).join('') : '')
    + (t.sessions.length ? sub('Sessions attended') + t.sessions.slice(0, 5).map(s => lrow({ ic: 'calendar', tone: 'sage', title: esc(s.title), time: fmtDate(isoDate(s.ts)) })).join('') : '');
}
