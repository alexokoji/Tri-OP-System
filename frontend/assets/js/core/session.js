'use strict';
/* ---------- session, roles, permissions ----------
   The signed-in person comes from the backend (/me and /directory). Permissions are the backend's
   module -> action -> scope grants; can() and modAccess() translate them for the screens. */
const SESS = { uid: null, co: null, tfa: false, perms: {}, roles: [], groupWide: false };
function loadSession() { }
function saveSession() { }
const me = () => DB.get('users', SESS.uid);
const userById = id => DB.get('users', id);
const userName = id => { const u = userById(id); return u ? u.name : (id === 'system' || !id ? (id ? 'System' : '—') : '—'); };
const company = () => DB.get('companies', CO) || { id: CO, name: 'Triconna Real Estate', short: 'TRE' };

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
/* Backend role -> the screen role used for role-specific layouts (labels come from the backend). */
const ROLE_OF = { super_admin: 'superadmin', group_executive: 'groupexec', company_executive: 'companyexec', operations_director: 'companyexec', auditor: 'auditor', finance_officer: 'finance', hr_officer: 'hr', head_of_department: 'hod', sales_manager: 'hod', customer_experience_lead: 'hod', project_manager: 'hod' };
const ROLE_RANK = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'head_of_department', 'finance_officer', 'hr_officer', 'customer_experience_lead', 'sales_manager', 'project_manager', 'auditor'];
function screenRole(keys) { const k = ROLE_RANK.find(r => (keys || []).includes(r)); return k ? ROLE_OF[k] : 'staff'; }
const perm = (m, a) => !!(SESS.perms[m] && SESS.perms[m][a]);
const permScope = (m, a) => (SESS.perms[m] || {})[a] || null;
const anyPerm = (m, acts) => acts.some(a => perm(m, a));
/* prototype permission names -> backend grants */
const PERM_MAP = {
  'read.all': () => perm('dashboards', 'executive') && !perm('admin', 'manage_users'), 'approve.any': () => isExec(), 'approve.team': () => perm('approvals', 'view'),
  'audit.view': () => perm('audit', 'view'), 'export': () => Object.values(SESS.perms).some(x => x.export), 'multi.co': () => SESS.groupWide,
  'admin.users': () => perm('admin', 'manage_users'), 'admin.config': () => perm('admin', 'manage_settings'), 'data.admin': () => perm('admin', 'manage_settings'), 'integrations': () => perm('integrations', 'view'),
  'inv.write': () => anyPerm('inventory', ['create', 'edit']), 'inv.reserve': () => perm('inventory', 'reserve'), 'inv.docs': () => perm('inventory', 'edit'),
  'crm.write': () => anyPerm('crm', ['create', 'edit']),
  'fin.confirm': () => perm('finance', 'confirm'), 'fin.confirm2': () => perm('finance', 'confirm'), 'fin.invoice': () => perm('finance', 'create'), 'fin.expense.post': () => perm('requisitions', 'pay'), 'fin.commission.pay': () => perm('finance', 'confirm'),
  'acc.journal': () => perm('accounting', 'create'), 'acc.close': () => perm('accounting', 'close'), 'period.reopen': () => perm('accounting', 'reopen'),
  'rlt.write': () => anyPerm('realtors', ['create', 'edit']), 'rlt.campaign': () => perm('realtors', 'campaigns'),
  'hr.write': () => perm('hr', 'edit'), 'hr.sensitive': () => perm('hr', 'view_sensitive'), 'announce.post': () => perm('hr', 'announce'), 'approve.hr': () => perm('hr', 'manage_leave'),
  'cx.write': () => perm('cx', 'edit'), 'task.manage': () => perm('tasks', 'assign'), 'perf.manage': () => anyPerm('performance', ['manage', 'set_targets']),
  'learn.manage': () => perm('learning', 'manage'), 'rpt.review': () => perm('reports', 'review'), 'chat.announce': () => perm('chat', 'announce'),
};
function userPerms(u) { u = u || me(); if (!u || u.id !== SESS.uid) return u && u.flags || []; return Object.keys(PERM_MAP).filter(p => PERM_MAP[p]()).concat(u.flags || []); }
const can = p => { const u = me(); return !!u && (PERM_MAP[p] ? PERM_MAP[p]() : (u.flags || []).includes(p)); };
const canAny = (...p) => p.some(can);
/* module access: returns 'write' | 'read' | 'self' | false */
const MOD_PERMS = {
  dashboard: ['dashboards'], mywork: ['tasks'], inventory: ['inventory'], crm: ['crm'], realtors: ['realtors'], marketing: ['marketing'], cx: ['cx'], finance: ['finance', 'requisitions'], accounting: ['accounting'],
  hr: ['hr', 'leave', 'attendance'], performance: ['performance'], learning: ['learning'], work: ['tasks', 'projects', 'time'], reports: ['reports'], chat: ['chat'], library: ['library'], workspace: ['workspace'], mail: ['mail'], forms: ['forms'], admin: ['admin', 'audit', 'integrations']
};
function modAccess(m) {
  const u = me(); if (!u) return false;
  if (m === 'dashboard' || m === 'mywork') return 'write';
  const mods = MOD_PERMS[m]; if (!mods) return false;
  const grants = mods.map(x => SESS.perms[x]).filter(Boolean); if (!grants.length) return false;
  if (m === 'admin') return 'write';
  const acts = grants.flatMap(g => Object.keys(g)); const scopes = grants.flatMap(g => Object.values(g));
  if (m === 'hr') return perm('hr', 'edit') ? 'write' : (perm('hr', 'view_sensitive') || ['company', 'department', 'team'].includes(permScope('hr', 'view'))) ? 'read' : 'self';
  if (u.role === 'auditor') return 'read';
  if (acts.some(a => !['view', 'export', 'results', 'report'].includes(a))) return 'write';
  return scopes.some(s => s !== 'own') ? 'read' : 'self';
}
const readOnlyUser = () => me()?.role === 'auditor';
const isExec = () => ['groupexec', 'companyexec'].includes(me()?.role);
