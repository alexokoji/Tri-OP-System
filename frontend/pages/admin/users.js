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
    tile({ ic: 'users', title: 'Active users', delta: monthDelta(all, u => u.created), value: active, unit: '/ ' + all.length, pc: all.length ? Math.round(active / all.length * 100) : 0, caps: { v: active, max: all.length || 1 }, sub: `${all.length - active} disabled · ${all.filter(u => u.totp).length} with 2FA on` }),
    tile({ cls: 'lime', ic: 'key', title: 'Roles and access', value: roles.length, unit: 'roles', sub: admMChip(`${noRole} ${noRole === 1 ? 'user has' : 'users have'} no role`) + admMChip(`${idle} ${idle === 1 ? 'role has' : 'roles have'} no users`) }),
    admDark({ ic: 'bell', title: attn ? `${attn} ${attn === 1 ? 'account needs' : 'accounts need'} your review` : 'Every account is in order', sub: attn ? 'No role, or two-factor required but not switched on.' : 'Everyone has a role and the required two-factor sign-in.', btn: attn ? `<button class="btn" data-act="adm.uf" data-k="attn">Show them</button>` : '' }));
  const chips = `<div class="adm-segrow">${seg(UF_CHIPS.map(([k, l]) => ({ k, l, n: all.filter(UF_TEST[k]).length })), uf, { act: 'adm.uf' })}</div>`;
  const tbl = table({ id: 'users', title: 'Users', rows, ph: 'Search name, email or role', sort: { k: 'name', dir: 1 }, filters: [{ k: 'role', l: 'Role', o: roleOpts(), get: u => u.roleKey }, { k: 'dept', l: 'Department', o: uniq(DB.q('adminUsers').map(u => u.dept).filter(Boolean)), get: u => u.dept }], bulk: admIsRoot() ? [{ l: 'Delete selected…', f: ids => admPurge(ids) }] : undefined, onRow: u => editUser(u.id), empty: 'No users match this view.', cols: [
    { k: 'name', l: 'Person', r: u => `<div class="row">${avatar(u.name, '')}<div class="cellmain"><b>${esc(u.name)}${u.isRoot ? ' <span class="pill ok nodot">Main admin</span>' : ''}</b><span>${esc(u.email)}</span></div></div>`, x: u => u.name },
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
  const isSelf = id === SESS.uid;
  /* The main administrator's account can never be deleted, and its password is changed only by that person. Only the main administrator deletes others for good, with everything they created. */
  const del = u.isRoot ? '' : admIsRoot() ? `<button class="btn danger" type="button" data-act="user.purge" data-id="${esc(id)}">${icon('trash', 'sm')} Delete user and everything they created</button>` : `<button class="btn danger" type="button" data-act="user.delete" data-id="${esc(id)}">${icon('trash', 'sm')} Delete user</button>`;
  const actions = isSelf ? '' : `${u.isRoot ? '' : `<button class="btn" type="button" data-act="user.password" data-id="${esc(id)}">${icon('key', 'sm')} Set password</button>`}${del}`;
  openForm({ title: 'Edit user', fields: userFields(true), vals: { name: u.name, email: u.email, phone: u.phone, role: u.roleKey, dept: u.deptId, manager: u.manager, flags: u.roles.filter(k => k !== u.roleKey), expires: u.expires, off: u.off }, wide: true, extra: actions, onSubmit: v => {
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
ACT['user.password'] = el => {
  const id = el.dataset.id, u = DB.get('adminUsers', id); if (!u) return;
  openForm({ title: 'Set password for ' + u.name, fields: [{ n: 'password', l: 'New password', t: 'password', req: true }, { n: 'confirm', l: 'Confirm new password', t: 'password', req: true }], onSubmit: v => {
    if (v.password !== v.confirm) { toast('The passwords do not match.', 'bad'); return false; }
    apiAct(() => API.patch('/admin/users/' + id + '/password', { password: v.password }), { ok: 'Password updated; refresh sessions have been revoked.' });
  } });
};
ACT['user.delete'] = el => {
  const id = el.dataset.id, u = DB.get('adminUsers', id); if (!u) return;
  confirmDlg(`Permanently delete <b>${esc(u.name)}</b> (${esc(u.email)})? Retained records will not be deleted; accounts referenced by those records cannot be removed.`, () => {
    closeAllOverlays();
    apiAct(() => API.del('/admin/users/' + id), { reload: ['adminUsers', 'users'], ok: 'User deleted' });
  }, { title: 'Delete user', yes: 'Delete permanently', danger: true });
};

/* ----- deleting users for good, with everything they created (the main administrator only) ----- */
const admIsRoot = () => !!(DB.q('adminUsers').find(u => u.id === SESS.uid) || {}).isRoot;
const ADM_PURGE = { ids: [], phrase: '' };
ACT['user.purge'] = el => admPurge([el.dataset.id]);
async function admPurge(ids) {
  ids = ids.filter(id => id !== SESS.uid && !(DB.get('adminUsers', id) || {}).isRoot);
  if (!ids.length) return toast('Choose at least one person to delete. The main administrator and your own account cannot be deleted.', 'warn');
  let p; try { p = await API.post('/admin/users/purge/preview', { user_ids: ids }); } catch (e) { return toast(e.message || 'Could not check what would be deleted', 'bad'); }
  if (!p.users.length) return toast((p.skipped[0] && p.skipped[0].reason) || 'There is nothing to delete', 'warn');
  const n = p.users.length; const phrase = 'DELETE ' + n + (n === 1 ? ' USER' : ' USERS');
  ADM_PURGE.ids = p.users.map(u => u.id); ADM_PURGE.phrase = phrase;
  const areas = p.deleted.areas.map(a => `<tr><td><b>${esc(a.area)}</b></td><td class="num">${a.total.toLocaleString()}</td><td class="small muted">${esc(a.tables.slice(0, 4).map(t => t.count + ' ' + t.label).join(' · '))}</td></tr>`).join('');
  openModal({ title: 'Delete ' + (n === 1 ? p.users[0].name : n + ' people') + ' for good', live: false, wide: true,
    body: `<div style="margin-bottom:12px;padding:12px 14px;border-radius:12px;background:#FDECEC;color:#8A1C1C;line-height:1.45"><b>This cannot be undone.</b> The ${n === 1 ? 'account' : n + ' accounts'} and everything ${n === 1 ? 'this person' : 'these people'} created or own will be deleted from every module: their records, and whatever hangs off those records (a client's sales and payments, a project's tasks, an employee file). Take a backup first if you are not sure.</div>`
      + `<div class="sec"><h4>Deleting</h4><p class="small">${p.users.map(u => esc(u.name)).join(', ')}</p></div>`
      + (p.deleted.areas.length ? `<div class="sec"><h4>Records that will be deleted: ${p.deleted.total.toLocaleString()}</h4><table class="tbl"><thead><tr><th>Area</th><th class="num">Records</th><th>What</th></tr></thead><tbody>${areas}</tbody></table></div>` : '<p class="small muted">They have not created anything else.</p>')
      + (p.unlinked ? `<p class="small" style="margin-top:8px">${p.unlinked.toLocaleString()} other records only mention them (assigned to, approved by, line manager). They are kept and un-assigned.</p>` : '')
      + `<p class="small" style="margin-top:8px"><b>Kept:</b> ${p.kept.ledger_entries.toLocaleString()} accounting ledger ${p.kept.ledger_entries === 1 ? 'entry' : 'entries'} and ${p.kept.audit_entries.toLocaleString()} audit-log ${p.kept.audit_entries === 1 ? 'entry' : 'entries'} made by them. The books and the audit trail cannot be deleted.</p>`
      + (p.skipped.length ? `<div style="margin-top:8px;padding:10px 14px;border-radius:12px;background:#FFF4DD;color:#7A4B00">Not deleted: ${p.skipped.map(s => esc(s.name) + ' (' + esc(s.reason) + ')').join('; ')}</div>` : '')
      + `<div class="fld" style="margin-top:14px"><label for="purge-confirm">To confirm, type <b>${esc(phrase)}</b></label><input id="purge-confirm" autocomplete="off" placeholder="${esc(phrase)}"></div>`,
    foot: '<button class="btn" data-act="ov.close">Cancel</button><button class="btn danger" id="purge-go" data-act="user.purge.go" disabled>Delete everything</button>' });
}
document.addEventListener('input', e => { if (e.target && e.target.id === 'purge-confirm') { const b = $('#purge-go'); if (b) b.disabled = e.target.value.trim() !== ADM_PURGE.phrase; } });
ACT['user.purge.go'] = el => {
  const typed = ($('#purge-confirm') || {}).value || ''; if (typed.trim() !== ADM_PURGE.phrase) return toast('Type ' + ADM_PURGE.phrase + ' to confirm.', 'warn');
  el.disabled = true;
  apiAct(() => API.post('/admin/users/purge', { user_ids: ADM_PURGE.ids, confirm: typed.trim() }), { ok: r => r.deleted_users.length + (r.deleted_users.length === 1 ? ' user' : ' users') + ' and ' + r.records_deleted.toLocaleString() + ' records deleted', render: false })
    .then(async r => { if (!r) { el.disabled = false; return; } closeAllOverlays(); if (TBL.users) TBL.users.sel.clear(); DB.invalidate(Object.keys(COLL)); directory(true); await refresh(); });
};
