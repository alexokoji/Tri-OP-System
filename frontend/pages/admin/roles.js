'use strict';
const SCOPE_LABEL = { own: 'own records', team: 'their team', department: 'their department', company: 'the company' };
/* The role editor shows these actions as columns; every other action of a module sits in its "More" cell. */
const PERM_COLS = ['view', 'create', 'edit', 'delete', 'assign', 'export', 'manage'];
const permLabel = (k) => { const [m, a] = k.split('.'); return (MOD_DOC[m] || capWords(m)) + ' · ' + capWords(a); };

function admRoles() {
  if (ADM_ROLE_EDIT) return admRoleEditor();
  const roles = DB.q('adminRoles').length ? DB.q('adminRoles') : DB.q('roles').map(r => ({ ...r, permissions: [] }));
  const grants = roles.reduce((n, r) => n + (r.permissions || []).length, 0), held = roles.reduce((n, r) => n + (r.users || 0), 0), tfa = roles.filter(r => r.tfa).length;
  const kpis = admKpis(
    tile({ cls: 'lime', ic: 'key', title: 'Roles', value: roles.length, unit: 'roles', sub: `${roles.filter(r => r.groupWide).length} work across all companies` }),
    tile({ ic: 'users', title: 'Role holders', value: held, unit: 'assignments', sub: `${grants} permission grants across all roles` }),
    admDark({ ic: 'lock', title: `${tfa} ${tfa === 1 ? 'role needs' : 'roles need'} two-factor sign-in`, sub: 'Salary, ID and disciplinary records stay with HR and executives whatever the role.' }));
  const cards = roles.map(r => {
    const perms = r.permissions || []; const mods = {}; perms.forEach(p => { (mods[p.module] = mods[p.module] || []).push(p); });
    const mchips = Object.entries(mods).map(([m, ps]) => `<span class="rchip" title="${esc(ps.map(p => capWords(p.action) + ' · ' + (SCOPE_LABEL[p.scope] || p.scope)).join('\n'))}">${esc(MOD_DOC[m] || capWords(m))}<em>${ps.length}</em></span>`).join('');
    const body = `${r.description ? `<p class="adm-desc">${esc(r.description)}</p>` : ''}
      <div class="adm-facts"><div><b>${r.users != null ? r.users : '—'}</b><span>${r.users === 1 ? 'holder' : 'holders'}</span></div><div><b>${Object.keys(mods).length}</b><span>modules</span></div><div><b>${perms.length}</b><span>permissions</span></div></div>
      <div class="adm-chips">${spill(r.groupWide ? 'All companies' : 'One company', 'mute')}${spill(r.tfa ? 'Two-factor required' : 'Individual login', r.tfa ? 'warn' : 'mute')}</div>
      <div class="adm-sub">Modules</div><div class="rchips">${mchips || '<span class="muted small">No permissions granted</span>'}</div>`;
    return card(esc(r.name), body, { ic: 'key', acts: perm('admin', 'manage_roles') && r.permissions ? `<button class="btn sm" data-act="role.edit" data-id="${r.id}">${icon('edit', 'sm')} Edit</button>` : '' });
  }).join('');
  return kpis + admNote('shield', 'Access is scoped by company, then department, then record. Roles and what they can do are configured here. Changes apply on the next page load for each user.') + `<div class="grid g2 adm-roles" style="align-items:start">${cards}</div>` + admNote('users', '<b>Realtors (TARP)</b> have no Tri-OP login. External realtors use the Tri-Pay realtor app (Section 8.1).');
}

/* ---- role editor: module by action grid, dark dot = allowed, dashed circle = not allowed ---- */
function admRoleEditor() {
  const e = ADM_ROLE_EDIT, r = DB.get('adminRoles', e.id); if (!r) { ADM_ROLE_EDIT = null; return admRoles(); }
  const cat = DB.d.permCatalog || {}; const cur = Object.fromEntries(r.permissions.map(p => [p.module + '.' + p.action, p.scope]));
  const dot = (k, on) => `<button type="button" class="pdot ${on ? 'on' : ''}" data-act="adm.ptog" data-k="${k}" aria-pressed="${on}" title="${esc(permLabel(k))}${cur[k] ? ' · ' + (SCOPE_LABEL[cur[k]] || cur[k]) : ''}" aria-label="${esc(permLabel(k))}"><i></i></button>`;
  const rows = Object.entries(cat).map(([m, acts]) => {
    const extra = acts.filter(a => !PERM_COLS.includes(a));
    return `<div class="prow"><span class="pm">${esc(MOD_DOC[m] || capWords(m))}</span>${PERM_COLS.map(a => acts.includes(a) ? dot(m + '.' + a, e.sel.has(m + '.' + a)) : '<span class="pdot na"></span>').join('')}<span class="pmore">${extra.map(a => { const k = m + '.' + a; return `<button type="button" class="ochip ${e.sel.has(k) ? 'on' : ''}" data-act="adm.ptog" data-k="${k}" aria-pressed="${e.sel.has(k)}" title="${esc(permLabel(k))}"><i></i>${esc(capWords(a))}</button>`; }).join('')}</span></div>`;
  }).join('');
  const n = admRoleChanges();
  return `<section class="card pgrid"><div class="ch"><span class="ci">${icon('key')}</span><h3>Permissions by module</h3><span class="rolepill">${esc(r.name)}</span></div>
    <p class="small muted adm-pnote">Press a circle to allow or remove an action. Each permission keeps its current data scope; new ones apply to the whole company.</p>
    <div class="pscroll"><div class="phead"><span></span>${PERM_COLS.map(a => `<span>${esc(capWords(a))}</span>`).join('')}<span class="pmore">More actions</span></div>${rows}</div></section>${admBar('adm-rolebar', 'adm.pdiscard', 'adm.psave', n)}`;
}
const admRoleChanges = () => { const e = ADM_ROLE_EDIT; if (!e) return 0; let n = 0; e.sel.forEach(k => { if (!e.orig.has(k)) n++; }); e.orig.forEach(k => { if (!e.sel.has(k)) n++; }); return n; };
ACT['role.edit'] = el => {
  const r = DB.get('adminRoles', el.dataset.id); if (!r) return;
  const cur = r.permissions.map(p => p.module + '.' + p.action);
  ADM_ROLE_EDIT = { id: r.id, sel: new Set(cur), orig: new Set(cur) }; render();
};
ACT['adm.ptog'] = el => {
  const e = ADM_ROLE_EDIT; if (!e) return; const k = el.dataset.k;
  const on = !e.sel.has(k); on ? e.sel.add(k) : e.sel.delete(k);
  document.querySelectorAll(`[data-act="adm.ptog"][data-k="${k}"]`).forEach(b => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  const n = admRoleChanges(), bar = document.getElementById('adm-rolebar');
  if (bar) { bar.querySelector('b').textContent = n + ' unsaved change' + (n === 1 ? '' : 's'); bar.classList.toggle('show', n > 0); }
};
ACT['adm.pdiscard'] = () => { const e = ADM_ROLE_EDIT; if (!e) return; e.sel = new Set(e.orig); render(); };
ACT['adm.rolesback'] = () => { if (admRoleChanges()) confirmDlg('Leave without saving? Your changes to this role will be lost.', () => { ADM_ROLE_EDIT = null; render(); }, { yes: 'Leave', danger: true }); else { ADM_ROLE_EDIT = null; render(); } };
ACT['adm.psave'] = () => {
  const e = ADM_ROLE_EDIT; if (!e) return; const r = DB.get('adminRoles', e.id); if (!r) return;
  const cur = Object.fromEntries(r.permissions.map(p => [p.module + '.' + p.action, p.scope]));
  const permissions = [...e.sel].map(k => { const [module, action] = k.split('.'); return { module, action, scope: cur[k] || 'company' }; });
  apiAct(async () => { const x = await API.put('/admin/roles/' + r.id + '/permissions', { permissions }); ADM_ROLE_EDIT = null; return x; }, { reload: ['adminRoles'], ok: 'Role updated' });
};
