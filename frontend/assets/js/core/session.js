'use strict';
/* ---------- session, roles, permissions ---------- */
const SESS = { uid: null, co: null, tfa: false };
function loadSession() { try { Object.assign(SESS, JSON.parse(localStorage.getItem(LS_SESS) || '{}')); } catch (e) { } if (SESS.co) CO = SESS.co; }
function saveSession() { localStorage.setItem(LS_SESS, JSON.stringify(SESS)); }
const me = () => DB.get('users', SESS.uid);
const userById = id => DB.get('users', id);
const userName = id => { const u = userById(id); return u ? u.name : (id === 'system' ? 'System' : (id || '—')); };
const company = () => DB.get('companies', CO);

const ROLES = {
  superadmin: { label: 'Super Admin', scope: 'All companies', tfa: true, mods: ['dashboard', 'admin', 'chat', 'learning', 'mywork', 'hr:self'], perms: ['admin.users', 'admin.config', 'data.admin', 'audit.view', 'integrations', 'export'], note: 'Configuration, users, roles, integrations, backups. No business approvals.' },
  groupexec: { label: 'Group Executive', scope: 'All companies', tfa: true, mods: 'all', perms: ['read.all', 'approve.any', 'audit.view', 'chat.announce', 'period.reopen', 'multi.co', 'task.manage', 'perf.manage', 'learn.manage', 'hr.sensitive', 'export', 'rpt.review', 'fin.confirm2'], note: 'Read everything; approve high-value items; executive dashboards.' },
  companyexec: { label: 'Company Executive', scope: 'One company', tfa: true, mods: 'all', perms: ['read.all', 'approve.any', 'audit.view', 'chat.announce', 'period.reopen', 'task.manage', 'perf.manage', 'learn.manage', 'hr.sensitive', 'export', 'rpt.review', 'fin.confirm2'], note: 'Read everything in the company; final approvals.' },
  hod: { label: 'Head of Department', scope: 'Own department', mods: ['dashboard', 'mywork', 'work', 'reports', 'performance', 'chat', 'learning', 'hr:self', 'hr:team'], perms: ['approve.team', 'task.manage', 'rpt.review', 'perf.manage', 'export'], note: 'Department dashboard; approve the team’s requests; review reports.' },
  finance: { label: 'Finance Officer', scope: 'Finance records', tfa: true, mods: ['dashboard', 'mywork', 'finance', 'accounting', 'crm:read', 'inventory:read', 'work', 'reports', 'chat', 'learning', 'hr:self'], perms: ['fin.confirm', 'fin.invoice', 'fin.expense.post', 'acc.journal', 'acc.close', 'fin.commission.pay', 'export'], note: 'Raise invoices, confirm payments, issue receipts, post expenses.' },
  hr: { label: 'HR Officer', scope: 'HR records', tfa: true, mods: ['dashboard', 'mywork', 'hr', 'work', 'reports', 'performance', 'chat', 'learning'], perms: ['hr.write', 'hr.sensitive', 'announce.post', 'approve.hr', 'export', 'perf.manage', 'learn.manage', 'rpt.review'], note: 'Staff records, leave, onboarding, documents, exit log.' },
  staff: { label: 'Staff', scope: 'Own records and assigned work', mods: ['dashboard', 'mywork', 'work', 'reports', 'chat', 'learning', 'hr:self', 'performance:self'], perms: [], note: 'Personal dashboard, tasks, requests, report submission.' },
  auditor: { label: 'Auditor (read-only)', scope: 'Granted scope, time-limited', mods: 'all', perms: ['read.all', 'audit.view', 'export'], readonly: true, note: 'Read records and audit log; export.' }
};
const DEPT_MODS = {
  'Sales': ['crm', 'inventory', 'realtors:read'], 'Marketing': ['crm:read', 'realtors:camp'], 'Operations': ['inventory', 'cx', 'crm:read', 'realtors:read'],
  'Finance': ['finance', 'accounting'], 'HR': ['hr'], 'Realtors Development': ['realtors', 'crm:read'], 'Customer Experience': ['cx', 'crm', 'inventory:read'], 'Management': []
};
const DEPT_PERMS = {
  'Sales': ['crm.write', 'inv.reserve'], 'Operations': ['inv.write', 'inv.docs', 'cx.write', 'crm.write', 'inv.reserve'], 'Customer Experience': ['cx.write', 'crm.write'],
  'Realtors Development': ['rlt.write', 'rlt.campaign'], 'Marketing': ['rlt.campaign']
};
function userPerms(u) { u = u || me(); if (!u) return []; const r = ROLES[u.role] || ROLES.staff; return uniq([...(r.perms || []), ...(r.readonly ? [] : (DEPT_PERMS[u.dept] || [])), ...(u.flags || [])]); }
const can = p => { const u = me(); return !!u && userPerms(u).includes(p); };
const canAny = (...p) => p.some(can);
/* module access: returns 'write' | 'read' | 'self' | false */
function modAccess(m) {
  const u = me(); if (!u) return false; const r = ROLES[u.role]; const list = r.mods === 'all' ? null : [...r.mods, ...(DEPT_MODS[u.dept] || [])];
  if (r.mods === 'all') return r.readonly || ['groupexec', 'companyexec'].includes(u.role) ? 'read' : 'write';
  const hit = list.filter(x => x === m || x.startsWith(m + ':'));
  if (!hit.length) return false;
  if (hit.includes(m)) return 'write';
  if (hit.some(x => x === m + ':read')) return 'read';
  return 'self';
}
const readOnlyUser = () => !!(ROLES[me()?.role]?.readonly);
const isExec = () => ['groupexec', 'companyexec'].includes(me()?.role);
