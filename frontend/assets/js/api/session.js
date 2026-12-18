'use strict';
/* ---------- signing in, the directory and the signed-in person ---------- */

/* One /directory call fills users, depts, companies and roles. */
let DIR = null;
function directory(force) { if (!DIR || force) DIR = API.get('/directory').catch(e => { DIR = null; throw e; }); return DIR; }
const ROLE_NAMES = {};
function mapUser(x, companies) {
  const label = (x.roles || []).map(k => ROLE_NAMES[k] || capWords(k)).join(', ') || 'Staff';
  return {
    id: x.id, name: x.full_name, email: x.email, phone: x.phone || '', role: screenRole(x.roles), roles: x.roles || [], roleLabel: label,
    dept: x.department || '', deptId: x.department_id, title: x.job_title || label, manager: x.line_manager_id || '', employeeId: x.employee_id || null, photo: x.photo_file_id || '', location: x.work_location || '', joined: day(x.start_date),
    co: companies, off: x.status !== 'active', status: x.status, expires: day(x.expires_at), prefs: {}, flags: [], chatRead: {}, mute: []
  };
}
COLL.users = async () => {
  const d = await directory(); d.roles.forEach(r => { ROLE_NAMES[r.key] = r.name; });
  const all = d.companies.map(c => c.id);
  return d.users.map(x => mapUser(x, x.id === SESS.uid ? all : [d.company_id]));
};
COLL.depts = async () => (await directory()).departments.map(x => ({ id: x.id, name: x.name, head: x.head_user_id || '', parent: x.parent_id || '' }));
COLL.companies = async () => (await directory()).companies.map(c => ({ id: c.id, name: c.name, short: c.code, code: c.code }));
COLL.roles = async () => (await directory()).roles.map(r => ({ id: r.key, key: r.key, name: r.name, label: r.name, description: r.description, tfa: r.requires_mfa, groupWide: r.group_wide }));

/* Loads the signed-in person; false when there is no valid session. */
async function startSession() {
  if (!AUTH.access && !AUTH.refresh) return false;
  let m;
  try { m = await API.get('/me'); } catch (e) { if (e.status === 401) { clearAuth(); return false; } throw e; }
  SESS.uid = m.id; SESS.co = m.company_id; CO = m.company_id; SESS.perms = m.permissions || {}; SESS.roles = m.roles || []; SESS.groupWide = !!m.group_wide;
  SESS.homeCo = m.home_company_id;
  DB.clear(); directory(true);
  try { const ui = await API.get('/ui/settings'); SESS.ui = ui.prefs || {}; SESS.banners = ui.banners || {}; } catch (e) { SESS.ui = null; SESS.banners = {}; }
  await DB.ensure(['users', 'depts', 'companies', 'roles']);
  if (!me()) DB.d.users.push(mapUser({ id: m.id, full_name: m.name, email: m.email, roles: m.roles, status: 'active' }, DB.q('companies').map(c => c.id)));
  return true;
}
function endSession() { SESS.uid = null; SESS.ui = null; SESS.banners = {}; SESS.perms = {}; SESS.roles = []; DB.clear(); DIR = null; }

/* Called by the API client when the session cannot be renewed. */
function onSignedOut(msg) {
  if (!SESS.uid) return;
  endSession(); closeAllOverlays(); if (msg) toast(msg, 'warn'); location.hash = '#/login'; render();
}

async function signIn(tokens) {
  AUTH.access = tokens.access_token; AUTH.refresh = tokens.refresh_token; saveAuth();
  if (await startSession()) { const want = SESS.after; SESS.after = null; location.hash = want || '#/dashboard'; render(); }
}

async function switchCompany(id) {
  const t = await API.post('/auth/switch-company', { company_id: id });
  AUTH.access = t.access_token; AUTH.refresh = t.refresh_token; saveAuth();
  await startSession(); render();
}

/* Shell counters (approvals waiting, unread chat, unread notifications), refreshed in the background. */
const SHELLC = { approvals: 0, chat: 0, unread: 0, at: 0 };
async function refreshCounters(force) {
  if (!SESS.uid || (!force && Date.now() - SHELLC.at < 30000)) return;
  SHELLC.at = Date.now();
  const [ap, ch, nt] = await Promise.all([
    perm('approvals', 'view') ? API.list('/approvals/inbox').catch(() => []) : [],
    perm('chat', 'view') ? API.list('/chat/channels').catch(() => []) : [],
    API.list('/notifications').catch(() => []),
  ]);
  const next = { approvals: ap.length, chat: ch.reduce((n, c) => n + (c.muted ? 0 : Number(c.unread_count ?? c.unread ?? 0)), 0), unread: nt.filter(n => !n.read_at).length };
  const changed = next.approvals !== SHELLC.approvals || next.chat !== SHELLC.chat || next.unread !== SHELLC.unread;
  Object.assign(SHELLC, next);
  if (changed && !OV.stack.length && !(document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) render();
}
