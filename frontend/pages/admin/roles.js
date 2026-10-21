'use strict';
const SCOPE_LABEL = { own: 'own records', team: 'their team', department: 'their department', company: 'the company' };
function admRoles() {
  const roles = DB.q('adminRoles').length ? DB.q('adminRoles') : DB.q('roles').map(r => ({ ...r, permissions: [] }));
  return `<div class="alert info" style="margin-bottom:14px">${icon('shield', 'sm')}<span>Access is scoped by company, then department, then record. Roles and what they can do are configured here. Changes apply on the next page load for each user. Salary, ID and disciplinary records stay restricted to HR and executives regardless of module access.</span></div><div class="grid g2">${roles.map(r => card(esc(r.name), `<p class="muted" style="margin-bottom:10px">${esc(r.description || '')}</p>${kv([['Holders', r.users != null ? r.users + ' user' + (r.users === 1 ? '' : 's') : '—'], ['Scope', r.groupWide ? 'All companies' : 'One company'], ['Sign-in', r.tfa ? 'Two-factor required' : 'Individual login'], ['Modules', uniq(r.permissions.map(p => MOD_DOC[p.module] || capWords(p.module))).join(', ') || '—'], ['Permissions', r.permissions.length ? r.permissions.map(p => `<span class="tag" title="${esc(capWords(p.action) + ' · ' + (SCOPE_LABEL[p.scope] || p.scope))}">${esc(p.module + '.' + p.action)}</span>`).join(' ') : '—']])}${perm('admin', 'manage_roles') && r.permissions ? `<button class="btn sm" style="margin-top:12px" data-act="role.edit" data-id="${r.id}">Edit</button>` : ''}`, { ic: 'key' })).join('')}</div><div class="card white" style="margin-top:16px"><h3>Realtors (TARP)</h3><p class="muted">External realtors have no Tri-OP login. They use the Tri-Pay realtor app (Section 8.1).</p></div>`;
}
ACT['role.edit'] = el => {
  const r = DB.get('adminRoles', el.dataset.id); if (!r) return; const cat = DB.d.permCatalog || {};
  const o = Object.entries(cat).flatMap(([m, acts]) => acts.map(a => [m + '.' + a, (MOD_DOC[m] || capWords(m)) + ' · ' + capWords(a)]));
  const cur = Object.fromEntries(r.permissions.map(p => [p.module + '.' + p.action, p.scope]));
  openForm({ title: 'Edit role · ' + esc(r.name), wide: true, vals: { perms: Object.keys(cur) }, fields: [{ n: 'perms', l: 'Permissions', t: 'multi', o, hint: 'Permissions keep their current data scope; new ones apply to the whole company.' }], onSubmit: v => {
    const permissions = v.perms.map(k => { const [module, action] = k.split('.'); return { module, action, scope: cur[k] || 'company' }; });
    apiAct(() => API.put('/admin/roles/' + r.id + '/permissions', { permissions }), { reload: ['adminRoles'], ok: 'Role updated' });
  } });
};
