'use strict';
/* ----- directory & records (HR-01) ----- */
const EMP_TONE = { Active: 'ok', 'On leave': 'info', Exiting: 'warn', Exited: 'mute' };
function hrDirectory() {
  const all = DB.q('employees'); const t = today(); const act = all.filter(e => e.status === 'Active').length;
  const away = DB.q('leaves').filter(l => l.status === 'approved' && l.from <= t && l.to >= t).length;
  const lists = all.filter(e => e.checklist && (e.checklist.onboarding_total || e.checklist.offboarding_total)).length;
  const cnt = s => all.filter(e => e.status === s).length; const sts = uniq(all.map(e => e.status)); const cur = UI.empStatus || '';
  const rows = () => all.filter(e => !UI.empStatus || e.status === UI.empStatus).map(e => ({ ...e, mgr: userName(e.manager) }));
  return pplKpis([
    tile({ cls: 'lime', ic: 'users', title: 'Active staff', value: act, unit: all.length > act ? '/ ' + all.length + ' on record' : 'on record', caps: { v: act, max: all.length || 1 } }),
    tile({ cls: '', ic: 'calendar', title: 'Away today', value: away, sub: away ? 'On approved leave' : 'Everyone is in' }),
    tile({ cls: 'dark', ic: 'clipboard', title: 'Checklists open', value: lists, sub: 'Onboarding and offboarding in progress', href: '#/hr/onboarding' }),
  ]) + `<div class="pp-bar">${pplChips('emps', '', [['', 'All', all.length]].concat(sts.map(s => [s, s, cnt(s)])), cur, 'empStatus')}</div>`
    + table({ id: 'emps', title: 'Staff directory', rows, ph: 'Search staff', sort: { k: 'name', dir: 1 }, onRow: e => openEmployee(e.id), filters: [{ k: 'dept', l: 'Department', o: DB.q('depts').map(d => d.name), get: e => e.dept }], empty: 'No staff match. Try another filter.', cols: [{ k: 'name', l: 'Employee', r: e => pplWho(e.name, e.title), x: e => e.name }, { k: 'dept', l: 'Department' }, { k: 'mgr', l: 'Line manager', r: e => e.mgr && e.mgr !== '—' ? esc(e.mgr) : '<span class="pill mute">No manager</span>', x: e => e.mgr }, { k: 'grade', l: 'Grade', r: e => e.grade ? `<span class="tag">${esc(e.grade)}</span>` : '—', x: e => e.grade }, { k: 'start', l: 'Started', r: e => fmtDate(e.start), sv: e => e.start }, { k: 'status', l: 'Status', r: e => spill(e.status, EMP_TONE[e.status] ?? ''), x: e => e.status }] });
}
async function openEmployee(id) {
  const rec = DB.get('employees', id); if (rec && !rec.limited) await loadEmployeeDetail(id);
  openDrawer(() => {
    const e = DB.get('employees', id); if (!e) return null; const w = hrW(); const sens = hrSens(); const u = userById(e.userId); const apps = DB.q('appraisals').filter(a => a.userId === e.userId); const vault = DB.q('vault').filter(v => v.empId === id);
    const fields = [{ n: 'name', l: 'Full name' }, { n: 'title', l: 'Role' }, { n: 'dept', l: 'Department', t: 'select', o: DB.q('depts').map(d => d.name), blank: false, half: true }, { n: 'grade', l: 'Grade', half: true }, { n: 'manager', l: 'Line manager', t: 'select', o: coUsers().map(x => [x.id, x.name]), blank: 'None' }, { n: 'start', l: 'Employment start', t: 'date', half: true }, { n: 'status', l: 'Status', t: 'select', blank: false, o: ['Active', 'On leave', 'Exited'], half: true }, { n: 'phone', l: 'Phone', t: 'tel', half: true }, { n: 'email', l: 'Email', t: 'email', half: true }];
    const rec = w ? autoForm('employees', id, fields, e) : pplKv([['Department', esc(e.dept)], ['Line manager', esc(userName(e.manager))], ['Grade', esc(e.grade)], ['Started', fmtDate(e.start)], ['Phone', esc(e.phone)], ['Email', esc(e.email)]]);
    const docs = vault.length ? vault.filter(v => !v.restricted || sens || e.userId === SESS.uid).map(v => lrow({ ic: 'file', title: esc(v.name), sub: esc(v.type || ''), right: v.expiry ? spill('Expires ' + fmtDate(v.expiry), v.expiry <= addDays(today(), 30) ? 'warn' : 'mute') : '' })).join('') || pplEmpty('None visible to you.', 'lock') : pplEmpty('No documents yet.', 'file');
    const disc = (e.disciplinary || []).map(d => lrow({ ic: 'flag', tone: 'sage', title: esc(d.note), sub: fmtDate(d.date) })).join('') || pplEmpty('None on file.', 'check');
    return { title: esc(e.name), body: `<div class="pp-hero">${pplLead(e.name, 'lg')}<div><b>${esc(e.title)}</b><div class="chips">${spill(e.dept || 'No department', 'mute')}${spill(e.status, EMP_TONE[e.status] ?? '')}${e.grade ? `<span class="tag">${esc(e.grade)}</span>` : ''}</div></div></div>
    ${pplSec('Employee record', rec, 'user')}
    ${pplSec('Emergency contact', sens || e.userId === SESS.uid ? pplKv([['Name', esc(e.emergency?.name)], ['Relationship', esc(e.emergency?.rel)], ['Phone', esc(e.emergency?.phone)]]) : pplEmpty('Visible to HR and the employee.', 'lock'), 'phone')}
    ${pplSec('Restricted records', sens ? (w ? autoForm('employees', id + '|s', [{ n: 'salary', l: 'Monthly salary (₦)', t: 'money', half: true }, { n: 'nin', l: 'National ID number', half: true }, { n: 'leaveAllow', l: 'Annual leave days', t: 'number', half: true }], e) : pplKv([['Salary', money(e.salary)], ['National ID', esc(e.nin)]])) + `<div class="pp-sub-h">Disciplinary record</div>${disc}${w ? `<div class="pp-actions" style="margin-top:10px"><button class="btn sm" data-act="emp.disc" data-id="${id}">${icon('plus', 'sm')} Add note</button></div>` : ''}` : pplEmpty('Salary, ID and disciplinary records are visible only to HR and executives.', 'lock'), 'shield')}
    ${pplSec('Documents', docs, 'file')}
    ${pplSec('Training history', trainingHtml(e), 'cap')}
    ${pplSec('Appraisals', apps.map(a => lrow({ ic: 'trophy', title: esc(a.cycle), right: spill(a.status) })).join('') || pplEmpty('No appraisals yet.', 'trophy'), 'trophy')}`, foot: w ? `<button class="btn" data-act="hr.offboard" data-id="${id}">${icon('logout', 'sm')} Start offboarding</button>` : '<button class="btn" data-act="ov.close">Close</button>' };
  }, { wide: true });
}
ACT['emp.disc'] = el => askText('Disciplinary note', 'Note', n => { const id = el.dataset.id; apiAct(async () => { await API.post('/hr/employees/' + id + '/disciplinary', { kind: 'other', occurred_on: today(), summary: n }); await loadEmployeeDetail(id); }, { reload: ['employees'], ok: 'Note added' }); });
const SYS_ROLE = { staff: 'staff', hod: 'head_of_department', finance: 'finance_officer', hr: 'hr_officer' };
ACT['emp.new'] = () => openForm({ title: 'Add employee', fields: [{ n: 'name', l: 'Full name', req: true }, { n: 'email', l: 'Work email', t: 'email', req: true, half: true }, { n: 'phone', l: 'Phone', t: 'tel', half: true }, { n: 'dept', l: 'Department', t: 'select', req: true, o: DB.q('depts').map(d => d.name), half: true }, { n: 'title', l: 'Role', req: true, half: true }, { n: 'manager', l: 'Line manager', t: 'select', o: coUsers().map(x => [x.id, x.name]), half: true }, { n: 'grade', l: 'Grade', half: true }, { n: 'start', l: 'Start date', t: 'date', req: true, v: today() }, { n: 'salary', l: 'Monthly salary (₦)', t: 'money' }, { n: 'role', l: 'System role', t: 'select', blank: false, o: [['staff', 'Staff'], ['hod', 'Head of Department'], ['finance', 'Finance Officer'], ['hr', 'HR Officer']], v: 'staff' }], vals: { role: 'staff', start: today() }, onSubmit: v => {
  const deptId = DB.q('depts').find(d => d.name === v.dept)?.id; const mgr = v.manager ? empOf(v.manager)?.id : undefined; let login = null;
  apiAct(async () => {
    // Only administrators may create logins; otherwise the record is created and an administrator links the login later.
    if (perm('admin', 'manage_users')) { login = await API.post('/admin/users', { email: v.email, full_name: v.name, phone: v.phone || undefined, role_keys: [SYS_ROLE[v.role] || 'staff'], department_id: deptId }); directory(true); }
    const e = await API.post('/hr/employees', { full_name: v.name, personal_email: login ? undefined : v.email, phone: v.phone || undefined, department_id: deptId || null, job_title: v.title, line_manager_id: mgr || null, grade: v.grade || 'G3', start_date: v.start, user_id: login ? login.id : undefined });
    if (v.salary && hrSens()) await API.put('/hr/employees/' + e.id + '/sensitive', { salary_kobo: kobo(v.salary) });
    await startChecklist(e, 'onboarding');
  }, { reload: ['employees', 'tasks', 'users'], ok: () => v.name + ' added with an onboarding checklist' + (login ? '' : '. An administrator creates the login.') });
} });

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
