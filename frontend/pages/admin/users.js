'use strict';
/* ----- users & roles ----- */
const roleOpts = () => DB.q('roles').map(r => [r.id, r.name]);
function admUsers() {
  const rows = () => DB.q('adminUsers').map(u => ({ ...u, mgr: userName(u.manager), cos: u.roles.some(k => DB.get('roles', k)?.groupWide) ? 'All companies' : (company().short || '') }));
  return table({ id: 'users', title: 'Users', rows, ph: 'Search users', sort: { k: 'name', dir: 1 }, filters: [{ k: 'role', l: 'Role', o: roleOpts(), get: u => u.roleKey }, { k: 'dept', l: 'Department', o: uniq(DB.q('adminUsers').map(u => u.dept).filter(Boolean)), get: u => u.dept }], onRow: u => editUser(u.id), tools: can('admin.users') ? `<button class="btn sm primary" data-act="user.new">${icon('plus', 'sm')} New user</button>` : '', cols: [{ k: 'name', l: 'User', r: u => `<div class="row">${avatar(u.name, 'sm')}<div class="cellmain"><b>${esc(u.name)}</b><span>${esc(u.email)}</span></div></div>`, x: u => u.name }, { k: 'roleLabel', l: 'Role' }, { k: 'dept', l: 'Dept' }, { k: 'mgr', l: 'Manager' }, { k: 'cos', l: 'Companies' }, { k: 'tfa', l: '2FA', r: u => u.totp ? spill('On', 'ok') : u.tfaRequired ? spill('Required', 'warn') : '<span class="muted">Optional</span>', x: u => u.totp ? 'On' : u.tfaRequired ? 'Required' : 'Optional' }, { k: 'off', l: 'Status', r: u => spill(u.off ? 'Disabled' : 'Active', u.off ? 'bad' : 'ok') + (u.expires ? `<br><span class="small muted">Until ${fmtDate(u.expires)}</span>` : ''), x: u => u.off ? 'Disabled' : 'Active' }] });
}
const userFields = (edit) => [{ n: 'name', l: 'Full name', req: true }, { n: 'email', l: 'Email', t: 'email', req: true, half: true, ro: !!edit }, { n: 'phone', l: 'Phone', t: 'tel', half: true }, { n: 'role', l: 'Role', t: 'select', req: true, blank: false, o: roleOpts(), half: true }, { n: 'dept', l: 'Department', t: 'select', o: DB.q('depts').map(d => [d.id, d.name]), blank: 'None', half: true }, { n: 'manager', l: 'Line manager', t: 'select', o: coUsers().map(u => [u.id, u.name]), blank: 'None', half: true }, { n: 'flags', l: 'Special responsibilities (additional roles)', t: 'multi', o: roleOpts() }, { n: 'expires', l: 'Access ends on (for time-limited auditors)', t: 'date' }].concat(edit ? [{ n: 'off', l: 'Disabled (cannot sign in)', t: 'check' }] : []);
const userBody = v => ({ full_name: v.name, phone: v.phone || undefined, role_keys: uniq([v.role].concat(v.flags || []).filter(Boolean)), department_id: v.dept || undefined, line_manager_id: v.manager || undefined, expires_at: v.expires ? v.expires + 'T23:59:59.000Z' : undefined });
ACT['user.new'] = () => openForm({ title: 'New user', fields: userFields(false), vals: { role: 'staff' }, wide: true, onSubmit: v => {
  if (DB.q('adminUsers').some(u => u.email === v.email.toLowerCase())) { toast('That email is already in use.', 'bad'); return false; }
  apiAct(async () => { const r = await API.post('/admin/users', { email: v.email.trim().toLowerCase(), ...userBody(v) }); directory(true); return r; }, { reload: ['adminUsers', 'users', 'depts', 'roles'], ok: 'User created' })
    .then(r => { if (r && r.temporary_password) openModal({ title: 'Temporary password', live: false, body: `<p class="muted" style="margin-bottom:10px">Give this to ${esc(r.full_name)} securely. It is shown once; they should change it after signing in.</p><div class="codebox">${esc(r.temporary_password)}</div>`, foot: '<button class="btn" data-act="ov.close">Done</button>' }); });
} });
function editUser(id) {
  const u = DB.get('adminUsers', id); if (!u || !can('admin.users')) return;
  openForm({ title: 'Edit user', fields: userFields(true), vals: { name: u.name, email: u.email, phone: u.phone, role: u.roleKey, dept: u.deptId, manager: u.manager, flags: u.roles.filter(k => k !== u.roleKey), expires: u.expires, off: u.off }, wide: true, onSubmit: v => {
    const roles = uniq([v.role].concat(v.flags || []).filter(Boolean));
    if (id === SESS.uid && (v.off || roles.slice().sort().join() !== u.roles.slice().sort().join())) { toast('You cannot change your own role or disable yourself.', 'bad'); return false; }
    const b = userBody(v);
    apiAct(async () => {
      const r = await API.patch('/admin/users/' + id, { full_name: b.full_name, phone: v.phone || '', status: v.off ? 'disabled' : 'active', role_keys: b.role_keys, department_id: v.dept || null, line_manager_id: v.manager || null, expires_at: b.expires_at || null });
      if (v.off && !u.off && perm('chat', 'manage')) await API.post('/chat/admin/users/' + id + '/revoke', {}).catch(() => { });
      directory(true); return r;
    }, { reload: ['adminUsers', 'users', 'depts', 'roles'], ok: 'User updated' });
  } });
}
