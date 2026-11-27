'use strict';
/* ----- users & roles ----- */
const roleOpts = () => DB.q('roles').map(r => [r.id, r.name]);
const UF_CHIPS = [['all', 'All'], ['attn', 'Needs attention'], ['tfa_on', '2FA on'], ['tfa_off', '2FA off'], ['norole', 'No role'], ['off', 'Disabled'], ['timed', 'Time-limited']];
const UF_TEST = { all: () => true, attn: u => !u.roles.length || (u.tfaRequired && !u.totp && !u.off), tfa_on: u => u.totp, tfa_off: u => !u.totp, norole: u => !u.roles.length, off: u => u.off, timed: u => !!u.expires };
ACT['adm.uf'] = el => { ADM_UF = el.dataset.k; if (TBL.users) TBL.users.page = 0; render(); };
function admUsers() {
  const all = DB.q('adminUsers'); const uf = UF_TEST[ADM_UF] ? ADM_UF : 'all';
  const rname = k => DB.get('roles', k)?.name || capWords(k);
  const active = all.filter(u => !u.off).length, attn = all.filter(UF_TEST.attn).length, noRole = all.filter(UF_TEST.norole).length;
  const roles = DB.q('roles'); const idle = roles.filter(r => !all.some(u => u.roles.includes(r.id) || u.roles.includes(r.key))).length;
  const rows = () => DB.q('adminUsers').filter(UF_TEST[uf]).map(u => ({ ...u, mgr: userName(u.manager), cos: u.roles.some(k => DB.get('roles', k)?.groupWide) ? 'All companies' : (company().short || '') }));
  const kpis = admKpis(
    tile({ ic: 'users', title: 'Active users', value: active, unit: '/ ' + all.length, pc: all.length ? Math.round(active / all.length * 100) : 0, caps: { v: active, max: all.length || 1 }, sub: `${all.length - active} disabled · ${all.filter(u => u.totp).length} with 2FA on` }),
    tile({ cls: 'lime', ic: 'key', title: 'Roles and access', value: roles.length, unit: 'roles', sub: admMChip(`${noRole} ${noRole === 1 ? 'user has' : 'users have'} no role`) + admMChip(`${idle} ${idle === 1 ? 'role has' : 'roles have'} no users`) }),
    admDark({ ic: 'bell', title: attn ? `${attn} ${attn === 1 ? 'account needs' : 'accounts need'} your review` : 'Every account is in order', sub: attn ? 'No role, or two-factor required but not switched on.' : 'Everyone has a role and the required two-factor sign-in.', btn: attn ? `<button class="btn" data-act="adm.uf" data-k="attn">Show them</button>` : '' }));
  const chips = `<div class="adm-segrow">${seg(UF_CHIPS.map(([k, l]) => ({ k, l, n: all.filter(UF_TEST[k]).length })), uf, { act: 'adm.uf' })}</div>`;
  const tbl = table({ id: 'users', title: 'Users', rows, ph: 'Search name, email or role', sort: { k: 'name', dir: 1 }, filters: [{ k: 'role', l: 'Role', o: roleOpts(), get: u => u.roleKey }, { k: 'dept', l: 'Department', o: uniq(DB.q('adminUsers').map(u => u.dept).filter(Boolean)), get: u => u.dept }], onRow: u => editUser(u.id), empty: 'No users match this view.', cols: [
    { k: 'name', l: 'Person', r: u => `<div class="row">${avatar(u.name, '')}<div class="cellmain"><b>${esc(u.name)}</b><span>${esc(u.email)}</span></div></div>`, x: u => u.name },
    { k: 'roleLabel', l: 'Roles', r: u => u.roles.length ? `<div class="rchips">${[u.roleKey].concat(u.roles.filter(k => k !== u.roleKey)).filter(Boolean).map(k => `<span class="rchip">${esc(rname(k))}</span>`).join('')}</div>` : '<span class="pill mute">No role</span>', x: u => u.roleLabel },
    { k: 'cos', l: 'Company & team', r: u => `<div class="cellmain"><b>${esc(u.cos || '—')}</b><span>${esc(u.dept || 'No department')}</span></div>`, sv: u => u.cos + ' ' + u.dept, x: u => u.cos + ' · ' + u.dept },
    { k: 'mgr', l: 'Manager', r: u => u.manager ? `<span class="small">${esc(u.mgr)}</span>` : '<span class="muted">—</span>', x: u => u.mgr },
    { k: 'tfa', l: 'Two-factor', r: u => u.totp ? spill('2FA on', 'ok') : u.tfaRequired ? spill('2FA required', 'warn') : '<span class="pill mute">2FA off</span>', x: u => u.totp ? 'On' : u.tfaRequired ? 'Required' : 'Optional' },
    { k: 'off', l: 'Status', r: u => spill(u.off ? 'Disabled' : 'Active', u.off ? 'bad' : 'ok') + (u.expires ? `<div class="small muted">Until ${fmtDate(u.expires)}</div>` : ''), x: u => u.off ? 'Disabled' : 'Active' }] });
  return kpis + chips + tbl;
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
  openForm({ title: 'Edit user', fields: userFields(true).concat(id === SESS.uid ? [] : [{ n: 'acct', t: 'html', html: `<div class="sec"><h4>Account</h4><p class="small muted" style="margin-bottom:8px">Forgotten password? Reset it and give them the temporary one. Delete removes a person who has no history; anyone with records is disabled instead.</p><div class="row wrap"><button type="button" class="btn" data-act="user.resetpw" data-id="${u.id}">Reset password</button><button type="button" class="btn danger" data-act="user.del" data-id="${u.id}">Delete user</button></div></div>` }]), vals: { name: u.name, email: u.email, phone: u.phone, role: u.roleKey, dept: u.deptId, manager: u.manager, flags: u.roles.filter(k => k !== u.roleKey), expires: u.expires, off: u.off }, wide: true, onSubmit: v => {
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

ACT['user.resetpw'] = el => {
  const u = DB.get('adminUsers', el.dataset.id); if (!u) return;
  confirmDlg(`Reset the password for ${esc(u.name)}? They are signed out everywhere and any lockout is cleared. You will get a temporary password to give them.`, () => {
    apiAct(() => API.post('/admin/users/' + u.id + '/reset-password', {}), { reload: ['adminUsers'] }).then(r => {
      if (r && r.temporary_password) { closeAllOverlays(); openModal({ title: 'Temporary password', live: false, body: `<p class="muted" style="margin-bottom:10px">Give this to ${esc(r.full_name)} securely. It is shown once; they should change it after signing in.</p><div class="codebox">${esc(r.temporary_password)}</div>`, foot: '<button class="btn primary" data-act="ov.close">Done</button>' }); }
    });
  }, { title: 'Reset password', yes: 'Reset password' });
};
ACT['user.del'] = el => {
  const u = DB.get('adminUsers', el.dataset.id); if (!u) return;
  confirmDlg(`Delete ${esc(u.name)}? If they already have records in the system they cannot be removed, so they are disabled and signed out instead.`, () => {
    apiAct(async () => { const r = await API.del('/admin/users/' + u.id); directory(true); return r; }, { reload: ['adminUsers', 'users', 'depts', 'roles'] }).then(r => { if (!r) return; closeAllOverlays(); toast(r.deleted ? 'User deleted' : 'This person has records, so they were disabled and signed out instead.'); });
  }, { title: 'Delete user', yes: 'Delete user' });
};
