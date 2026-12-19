'use strict';
/* Admin console and platform services (M-PLT): users, roles, org, approval rules, settings, templates, lookups, integrations, data administration, audit log */

const PERM_DOC = { 'admin.users': 'Manage users, roles and departments', 'admin.config': 'Change configuration, numbering and templates', 'data.admin': 'Bulk import, export, merge and restore records', 'audit.view': 'View and export the audit log', integrations: 'Manage integrations', export: 'Export lists and reports', 'read.all': 'Read every record in the company', 'approve.any': 'Approve high-value and final-stage items', 'approve.team': 'Approve the team’s requests', 'approve.hr': 'Approve HR items', 'chat.announce': 'Post company-wide announcements', 'period.reopen': 'Reopen a closed accounting period', 'multi.co': 'Switch between companies', 'task.manage': 'Manage everyone’s tasks', 'perf.manage': 'Manage KPIs and appraisals', 'learn.manage': 'Run Learning and Development', 'hr.sensitive': 'See salary, ID and disciplinary records', 'hr.write': 'Edit HR records', 'announce.post': 'Post HR announcements', 'rpt.review': 'Review departmental reports', 'fin.confirm': 'Confirm client payments', 'fin.confirm2': 'Act as second confirming officer', 'fin.invoice': 'Raise invoices', 'fin.expense.post': 'Disburse expenses', 'fin.commission.pay': 'Pay commissions', 'acc.journal': 'Post journals', 'acc.close': 'Close accounting periods' };
const MOD_DOC = { dashboard: 'Dashboard', mywork: 'My work', admin: 'Admin console', chat: 'Tri-Connect', learning: 'Learning', inventory: 'Property inventory', crm: 'Sales and CRM', realtors: 'Realtors', cx: 'Customer experience', finance: 'Tri-Pay', accounting: 'Accounting', suppliers: 'Suppliers', hr: 'HR', performance: 'Performance', work: 'Tasks and projects', reports: 'Department reports' };
function applyRoleOverrides() { (DB.d.roles || []).forEach(r => { if (ROLES[r.id]) { if (r.mods) ROLES[r.id].mods = r.mods; if (r.perms) ROLES[r.id].perms = r.perms; } }); }
const admFull = () => can('admin.users') || can('admin.config');
const ADM_TABS = () => admFull() ? [{ k: 'users', l: 'Users' }, { k: 'roles', l: 'Roles & Permissions' }, { k: 'org', l: 'Departments & Companies' }, { k: 'rules', l: 'Approval Rules' }, { k: 'settings', l: 'Settings & Numbering' }, { k: 'hrpolicy', l: 'HR Policies' }, { k: 'templates', l: 'Document Templates' }, { k: 'lookups', l: 'Lookup Lists' }, { k: 'integrations', l: 'Integrations' }, { k: 'data', l: 'Data Administration' }, { k: 'chat', l: 'Chat Administration' }, { k: 'audit', l: 'Audit Log' }] : [{ k: 'audit', l: 'Audit Log' }, { k: 'integrations', l: 'Integrations' }];

/* ---------- page furniture shared by the admin tabs (Figma pattern: sage cards, white pill rows, round icons) ---------- */
const ADM_TAB_IC = { users: 'users', roles: 'key', org: 'building', rules: 'shield', settings: 'settings', hrpolicy: 'users', templates: 'file', lookups: 'list', integrations: 'link', data: 'layers', chat: 'chat', audit: 'receipt' };
const ADM_GROUP = { users: 'Access', roles: 'Access', org: 'Organisation', rules: 'Organisation', settings: 'Organisation', hrpolicy: 'Organisation', templates: 'Content', lookups: 'Content', integrations: 'Connections', data: 'Connections', chat: 'Connections', audit: 'Records' };
function admTabs(tl, cur) { return `<nav class="tabs adm-tabs" aria-label="Sections">${tl.map(t => `<a href="#/admin/${t.k}" data-g="${ADM_GROUP[t.k] || ''}" class="${t.k === cur ? 'on' : ''}">${icon(ADM_TAB_IC[t.k] || 'grid')}<span>${esc(t.l)}</span></a>`).join('')}</nav>`; }
/* a short note: round icon and one paragraph, on a sage pill */
const admNote = (ic, text, tone = '') => `<div class="adm-note ${tone}"><span class="ci">${icon(ic)}</span><p>${text}</p></div>`;
const admKpis = (...tiles) => `<div class="adm-kpis">${tiles.join('')}</div>`;
/* the dark call-to-action tile: a sentence, a line of detail and one white pill button */
const admDark = ({ ic = 'bell', title, sub = '', btn = '' }) => `<div class="tile dark adm-dark"><div class="th"><span class="ci">${icon(ic)}</span></div><h3 class="adm-dmsg">${title}</h3>${sub ? `<p class="small">${sub}</p>` : ''}${btn}</div>`;
/* small chip inside a tile or card */
const admMChip = t => `<span class="adm-mchip">${t}</span>`;
/* action card (Figma "Add user" / "Audit log" cards): round icon, title, one line */
const admQl = ({ ic, title, sub = '', act, data = '', dark = false }) => `<button type="button" class="ql adm-ql ${dark ? 'dark' : ''}" data-act="${act}" ${data}><span class="ci">${icon(ic)}</span><span class="qt"><b>${title}</b>${sub ? `<span class="d">${sub}</span>` : ''}</span><span class="ar">${icon('arrowur', 'sm')}</span></button>`;
/* the floating "n unsaved changes" bar used by the role editor and the settings form */
const admBar = (id, discard, save, n = 0) => `<div class="adm-unsaved ${n ? 'show' : ''}" id="${id}" role="status"><b>${n} unsaved change${n === 1 ? '' : 's'}</b><button type="button" class="btn sm" data-act="${discard}">Discard</button><button type="button" class="btn sm save" data-act="${save}">Save changes</button></div>`;

let ADM_UF = 'all';      // chosen chip on the Users tab
let ADM_ROLE_EDIT = null; // {id, sel:Set, orig:Set} while a role is open in the editor

/* Settings form: counts the fields that differ from what was loaded and shows the floating bar. */
function admSetDirty() {
  const root = document.getElementById('setform'), bar = document.getElementById('adm-setbar'); if (!root || !bar) return;
  let n = 0;
  root.querySelectorAll('input,select,textarea').forEach(el => {
    if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked !== el.defaultChecked) n++; }
    else if (el.tagName === 'SELECT') { const d = [...el.options].findIndex(o => o.defaultSelected); if (el.selectedIndex !== (d < 0 ? 0 : d)) n++; }
    else if (el.value !== el.defaultValue) n++;
  });
  bar.querySelector('b').textContent = n + ' unsaved change' + (n === 1 ? '' : 's'); bar.classList.toggle('show', n > 0);
}
['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
  const t = e.target; if (!t || !t.closest) return;
  if (t.closest('#setform')) admSetDirty();
  if (t.matches('[data-adm-q]')) { const q = t.value.trim().toLowerCase(); document.querySelectorAll(t.dataset.admQ + ' [data-s]').forEach(el => { el.hidden = !!q && !el.dataset.s.includes(q); }); }
}));
ACT['adm.setdiscard'] = () => render();

const ADM_INFO = {
  users: 'Create people, give them roles, switch accounts off', roles: 'See and change what each job title can do', org: 'Departments, their heads and the companies',
  rules: 'Who approves what, by amount', settings: 'Business rules, document numbering and scheduled reports', hrpolicy: 'Leave types, probation, and what each employment status may use', templates: 'Letters, receipts and invoices, and the register of issued documents',
  lookups: 'The choices shown in drop-down lists', integrations: 'Tri-Pay, email, SMS, WhatsApp and API tokens', data: 'Imports, merging clients, recycle bin, snapshots and integrity checks',
  chat: 'Channels, retention and people who have left', audit: 'The tamper-proof record of who did what'
};
const ADM_TITLE = { users: 'Users', roles: 'Roles & Permissions', org: 'Departments & Companies', rules: 'Approval Rules', settings: 'Settings & Numbering', hrpolicy: 'HR Policies', templates: 'Document Templates', lookups: 'Lookup Lists', integrations: 'Integrations', data: 'Data Administration', chat: 'Chat Administration', audit: 'Audit Log' };
/* The Admin console is a menu of its own: one card for each thing that can be managed. */
function admMenu(tl) {
  const arrow = '<svg class="harr" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const cards = tl.map(t => `<a class="hcard" href="#/admin/${t.k}"><span class="htop"><span class="hic">${icon(ADM_TAB_IC[t.k] || 'grid')}</span>${arrow}</span><b>${esc(ADM_TITLE[t.k] || t.l)}</b><small>${esc(ADM_INFO[t.k] || '')}</small></a>`).join('');
  return `<div class="pg-adm pg-adm-menu">` + pageHead({ title: 'Admin Console', sub: esc(me().roleLabel) + ' · configuration is changed here, without code changes' }) + `<div class="hgrid">${cards}</div></div>`;
}

PAGES.admin = (parts, q) => {
  const tl = ADM_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : tl[0].k; let body = '';
  if (tab !== 'roles') ADM_ROLE_EDIT = null;
  if (tab === 'users') body = admUsers(); else if (tab === 'roles') body = admRoles(); else if (tab === 'org') body = admOrg(); else if (tab === 'rules') body = admRules(); else if (tab === 'settings') body = admSettings(); else if (tab === 'hrpolicy') body = admHrPolicy(); else if (tab === 'templates') body = admTemplates(); else if (tab === 'lookups') body = admLookups(); else if (tab === 'integrations') body = admIntegrations(); else if (tab === 'data') body = admData(); else if (tab === 'chat') body = admChat(); else if (tab === 'audit') body = admAudit();
  const dark = (act, ic, l) => `<button class="btn dark" data-act="${act}">${icon(ic, 'sm')} ${l}</button>`;
  const acts = tab === 'users' ? (can('admin.users') ? dark('user.new', 'plus', 'New user') : '')
    : tab === 'roles' ? (ADM_ROLE_EDIT ? `<button class="btn dark" data-act="adm.rolesback">${icon('chevl', 'sm')} All roles</button>` : (perm('admin', 'manage_roles') ? dark('role.new', 'plus', 'Create role') : ''))
    : tab === 'org' ? (can('admin.users') ? `<button class="btn" data-act="co.new">${icon('plus', 'sm')} Add company</button>${dark('dept.new', 'plus', 'Add department')}` : '')
    : tab === 'settings' ? (can('admin.config') ? dark('set.save', 'check', 'Save settings') : '')
    : tab === 'integrations' ? (can('integrations') ? dark('api.token', 'plus', 'Create API token') : '')
    : '';
  return `<div class="pg-adm pg-adm-${tab}">` + pageHead({ title: 'Admin Console', sub: esc((ADM_TITLE[tab] || tab) + ' · ' + (ADM_INFO[tab] || '')), acts }) + admTabs(tl, tab) + body + '</div>';
};
