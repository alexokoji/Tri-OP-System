'use strict';
/* work: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const TASK_ST_IN = { open: 'todo', in_progress: 'doing', blocked: 'doing', in_review: 'review', done: 'done' };   // API status -> screen status
const TASK_ST_OUT = { todo: 'open', doing: 'in_progress', review: 'in_review', done: 'done' };
const PRI_IN = { low: 'Low', normal: 'Medium', high: 'High', urgent: 'Urgent' };
const PRI_OUT = { Low: 'low', Medium: 'normal', High: 'high', Urgent: 'urgent' };
const PRJ_ST_IN = { planning: 'Planned', active: 'Active', on_hold: 'On hold', completed: 'Completed', cancelled: 'Cancelled' };
const PRJ_ST_OUT = { Planned: 'planning', Active: 'active', 'On hold': 'on_hold', Completed: 'completed', Cancelled: 'cancelled' };
const ISS_ST_IN = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Resolved' };
const ISS_ST_OUT = { Open: 'open', 'In progress': 'in_progress', Resolved: 'resolved' };
const ESTATE_DEV = 'estate_development';          // projects.linked_type for estate development projects (site costs and photos)
const dueAt = d => d ? d + 'T16:00:00.000Z' : undefined;   // a due date is 17:00 Lagos time on that day
const toHours = m => Math.round((Number(m) || 0) / 6) / 10;
let WORK_TIMER = null;                               // the signed-in person's running timer: { taskId, start }

function mapTask(t) {
  return {
    id: t.id, title: t.title, desc: '', project: t.project_id || '', milestone: t.milestone_id || '', parent: t.parent_task_id || '', assignee: t.assignee_id || '',
    status: TASK_ST_IN[t.status] || 'todo', blocked: t.status === 'blocked', priority: PRI_IN[t.priority] || 'Medium', due: day(t.due_at), start: day(t.start_date),
    est: t.estimated_minutes != null ? toHours(t.estimated_minutes) : '', followers: t.follower_ids || [], deps: t.depends_on_ids || [],
    link: t.linked_type ? { type: t.linked_type, id: t.linked_id } : null, recur: t.recur_freq ? { freq: t.recur_freq, next: day(t.recur_next), rule: t.recurring_rule_id } : null,
    auto: t.recurring_rule_id ? 'schedule' : (!t.created_by ? 'system' : ''), checklistKind: /^\[Onboarding\]/.test(t.title) ? 'onboarding' : /^\[Offboarding\]/.test(t.title) ? 'offboarding' : '',
    cby: t.created_by || '', created: ms(t.created_at), doneAt: ms(t.completed_at), nSub: t.subtasks || 0, nCheck: t.checklist_total || 0, esc: t.escalation_level || 0,
  };
}
/* Cancelled tasks are left out: the screens treat every task that is not done as open. */
COLL.tasks = async () => (await API.all('/tasks', { status: 'open,in_progress,in_review,blocked,done', include_subtasks: 'true' })).map(mapTask);

COLL.projects = async () => {
  if (!perm('projects', 'view')) return [];
  const [ps, tpls] = await Promise.all([API.list('/projects'), API.list('/project-templates')]);
  return ps.map(p => ({
    id: p.id, code: p.code, name: p.name, desc: p.description || '', owner: p.owner_id, dept: p.department || '', deptId: p.department_id || '', status: PRJ_ST_IN[p.status] || capWords(p.status),
    start: day(p.start_date), due: day(p.due_date), team: p.member_ids || [], template: false, kind: p.linked_type === ESTATE_DEV || (!p.linked_type && p.budget_kobo != null) ? 'estate-dev' : '', estate: p.linked_type === ESTATE_DEV ? p.linked_id || '' : '',
    budget: naira(p.budget_kobo), nTasks: p.tasks, nDone: p.done, nOver: p.overdue, cby: p.created_by || '', created: ms(p.created_at),
  })).concat(tpls.map(t => {
    const s = t.structure || {}; const tasks = s.tasks || [];
    return { id: t.id, name: t.name, desc: t.description || '', template: true, owner: '', dept: '', status: 'Planned', kind: '', team: [],
      span: Math.max(7, ...tasks.map(x => (x.offset_days || 0) + (x.duration_days || 1))), milestones: (s.milestones || []).map(m => ({ n: m.name, off: m.offset_days || 0 })),
      blueprint: tasks.map(x => ({ title: x.title, off: (x.offset_days || 0) + (x.duration_days || 1) - 1 })), created: ms(t.created_at) };
  }));
};

COLL.issues = async () => (perm('projects', 'view') ? await API.list('/issues') : []).map(i => ({ id: i.id, title: i.title, desc: i.description || '', projectId: i.project_id, severity: capWords(i.severity), owner: i.owner_id || '', status: ISS_ST_IN[i.status] || capWords(i.status), resolution: i.resolution || '', created: ms(i.created_at), by: i.reported_by || '' }));

COLL.timelogs = async () => {
  const [rows, timer] = await Promise.all([perm('time', 'view') ? API.list('/time/entries') : [], perm('time', 'log') ? API.maybe('/time/timer') : null]);
  WORK_TIMER = timer ? { taskId: timer.task_id, start: ms(timer.running_since), id: timer.id } : null;
  return rows.map(e => ({ id: e.id, taskId: e.task_id || '', projectId: e.project_id || '', userId: e.user_id, date: day(e.work_date), hours: toHours(e.minutes), note: e.note || '' }));
};
COLL.timesheets = async () => (perm('time', 'log') ? await API.list('/time/timesheets') : []).map(x => ({ id: x.id, userId: x.user_id, week: day(x.week_start), hours: toHours(x.total_minutes), status: x.status, approvalId: x.approval_request_id, canDecide: !!x.can_decide }));
COLL.savedviews = async () => (await API.list('/tasks/views')).map(v => ({ id: v.id, name: v.name, filters: v.filters, shared: v.shared, mine: v.mine }));
/* ----- Facility requests (OPS-15) ----- */
const FAC_PRI_IN = { low: 'Low', normal: 'Medium', high: 'High', urgent: 'Urgent' }, FAC_PRI_OUT = { Low: 'low', Medium: 'normal', High: 'high', Urgent: 'urgent' };
const FAC_ST_IN = { new: 'New', assigned: 'Assigned', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' }, FAC_ST_OUT = { New: 'new', Assigned: 'assigned', 'In progress': 'in_progress' };
const FACX = {};          // request id -> detail loaded when it is opened (notes thread, linked tasks)
COLL.facilityreqs = async () => (!perm('facility', 'view') ? [] : await API.list('/facility-requests')).map(f => ({
  id: f.id, no: f.request_no, property: f.property, clientId: f.client_id || '', clientName: f.client_name || '', type: f.category, priority: FAC_PRI_IN[f.priority] || 'Medium', desc: f.description, status: FAC_ST_IN[f.status] || capWords(f.status),
  assignee: f.assignee_id || '', created: ms(f.created_at), cby: f.created_by || '', cost: naira(f.cost_kobo), due: day(f.due_date), nTasks: f.tasks || 0, nOpen: f.open_tasks || 0, estate: f.estate_name || '', doneNote: f.completion_note || '', doneAt: ms(f.completed_at),
}));
COLL.devestates = async () => (await API.list('/estates')).map(e => ({ id: e.id, name: e.name, code: e.code }));
async function loadFacDetail(id) { FACX[id] = await API.get('/facility-requests/' + id); return FACX[id]; }
/* Runs a change to one request, then reloads its detail and the list so the open drawer shows the result. */
function facAct(id, fn, ok) {
  return apiAct(async () => { try { return await fn(); } finally { await loadFacDetail(id).catch(() => null); } }, { reload: ['facilityreqs'], ok }).then(r => { refreshOverlays(); return r; });
}

/* Workload (OPS-08) for the current week, from the server's capacity calculation. */
COLL.workload = async () => {
  const ws = weekStart(today()); const r = perm('time', 'view') && await API.maybe('/ops/workload', { from: ws, to: addDays(ws, 6) });
  return (r ? r.people : []).map(x => ({ id: x.user_id, name: x.name, dept: x.department || '', open: x.open_tasks, week: x.due_in_period, est: toHours(x.estimated_minutes_due), lg: toHours(x.logged_minutes), cap: toHours(x.capacity_minutes), over: x.load === 'overloaded' }));
};

/* A project page's milestones, members and discussion: a small per-project collection, merged into the project when drawn. */
const PHOTO_URLS = {};   // site photo id -> object URL (images need the sign-in, so they are fetched, not linked)
async function sitePhotoUrl(ph) {
  if (PHOTO_URLS[ph.id]) return PHOTO_URLS[ph.id];
  try { const r = await apiRequest('GET', ph.download_url, { raw: true }); return (PHOTO_URLS[ph.id] = URL.createObjectURL(await r.blob())); } catch (e) { return ''; }
}
async function loadSite(id) {
  const v = await API.maybe('/projects/' + id + '/site-works'); if (!v) return null;
  await Promise.all(v.photos.map(async ph => { ph.url = await sitePhotoUrl(ph); }));
  return v;
}
const prjDetail = id => { const k = 'prjx:' + id; COLL[k] = COLL[k] || (async () => {
  const [d, disc] = await Promise.all([API.get('/projects/' + id), API.list('/projects/' + id + '/discussion')]);
  const site = (d.linked_type === ESTATE_DEV || (!d.linked_type && d.budget_kobo != null)) ? await loadSite(id) : null;
  return [{ site, milestones: d.milestones.map(m => ({ id: m.id, n: m.name, d: day(m.due_date), done: m.status === 'done' })), team: d.members.map(m => m.id), logged: toHours(d.logged_minutes),
    comments: disc.flatMap(c => [c, ...(c.replies || [])]).map(c => ({ id: c.id, by: c.author_id, ts: ms(c.created_at), text: c.body })) }];
}); return k; };
const projectFull = id => { const p = DB.get('projects', id); return p ? { ...p, ...(DB.q('prjx:' + id)[0] || {}) } : null; };

NEEDS.work = (parts) => {
  const tab = parts[0] || 'tasks';
  const base = ['tasks', 'projects'];
  if (tab === 'project') return [...base, 'issues', 'timelogs', 'devestates', prjDetail(parts[1])];
  if (tab === 'issues') return [...base, 'issues'];
  if (tab === 'projects') return [...base, 'devestates'];
  if (tab === 'facility') return [...base, 'facilityreqs', ...(perm('crm', 'view') ? ['clients'] : [])];
  if (tab === 'timesheets') return [...base, 'timelogs', 'timesheets'];
  if (tab === 'workload') return [...base, 'workload'];
  if (tab === 'reports') return [...base, 'timelogs'];
  return base;
};

/* ----- task detail (drawer) ----- */
const TASK_DETAIL = {};
const ACTIVITY_TXT = {
  created: 'Created task', updated: 'Updated task', commented: 'Commented', created_by_schedule: 'Created by schedule', imported_from_zoho: 'Imported from Zoho Projects',
  checklist_added: d => 'Added checklist item: ' + (d.text || ''), checklist_ticked: d => 'Ticked: ' + (d.text || ''), checklist_unticked: d => 'Unticked: ' + (d.text || ''),
  attachment_added: d => 'Attached ' + (d.file_name || 'a file'), dependency_added: d => 'Now depends on ' + (d.depends_on || 'a task'), dependency_removed: 'Removed a dependency',
  time_logged: d => 'Logged ' + toHours(d.minutes) + ' h' + (d.timer ? ' (timer)' : ''), escalated: d => 'Escalated as overdue (level ' + d.level + ')',
};
function activityText(a) {
  const d = a.detail || {};
  if (a.action.startsWith('status_')) { const s = d.status || {}; return 'Status ' + stLabel(TASK_ST_IN[s.from] || s.from) + ' → ' + stLabel(TASK_ST_IN[s.to] || s.to || a.action.slice(7)); }
  const f = ACTIVITY_TXT[a.action]; return typeof f === 'function' ? f(d) : f || capWords(a.action);
}
async function loadTaskDetail(id) {
  const d = await API.get('/tasks/' + id);
  TASK_DETAIL[id] = {
    desc: d.description || '', followers: d.followers.map(f => f.id), deps: d.blocked_by.map(b => b.id), logged: toHours(d.logged_minutes),
    subtasks: d.subtasks.map(s => ({ id: s.id, t: s.title, done: s.status === 'done' })), checklist: d.checklist.map(c => ({ id: c.id, t: c.text, done: c.done })),
    comments: d.comments.map(c => ({ by: c.author_id, ts: ms(c.created_at), text: c.body })), files: d.attachments.map(a => ({ id: a.id, name: a.file_name, url: a.download_url })),
    history: d.activity.map(a => ({ ts: ms(a.at), by: a.actor_id || 'system', what: activityText(a) })),
  };
  return TASK_DETAIL[id];
}
const taskFull = id => { const t = DB.get('tasks', id); return t ? { ...t, ...(TASK_DETAIL[id] || {}) } : null; };
/* Runs a change to one task, then reloads its detail and the task list so an open drawer shows the result. */
function taskAct(id, fn, o = {}) {
  return apiAct(async () => { const r = await fn(); await loadTaskDetail(id).catch(() => null); return r ?? true; }, { reload: ['tasks', ...(o.reload || [])], ok: o.ok })
    .then(async r => { if (r !== undefined && o.reload) { await DB.ensure(o.reload); refreshOverlays(); } return r; });   // collections the page itself does not need, such as time logs for the drawer
}

/* Form values (screen fields) -> API task body. */
function taskBody(v) {
  const b = { title: v.title, description: v.desc || undefined, project_id: v.project || undefined, assignee_id: v.assignee || undefined, start_date: v.start || undefined, due_at: dueAt(v.due), priority: PRI_OUT[v.priority] || 'normal' };
  if (v.est !== '' && v.est != null) b.estimated_minutes = Math.round(Number(v.est) * 60);
  return b;
}
function createTask(v, extra = {}) { return API.post('/tasks', { ...taskBody(v), ...extra }); }

/* The drawer's autosaving form: each change is sent to the API. Followers are added and removed one by one. */
AUTOPRE.tasks = (id, patch, rec) => {
  const t = taskFull(id) || rec; const b = {}; const diff = (k, api, f = x => x) => { if (patch[k] !== undefined && String(patch[k] ?? '') !== String(t[k] ?? '')) b[api] = f(patch[k]); };
  diff('title', 'title'); diff('desc', 'description'); diff('priority', 'priority', x => PRI_OUT[x]); diff('assignee', 'assignee_id'); diff('start', 'start_date'); diff('due', 'due_at', dueAt);
  diff('est', 'estimated_minutes', x => Math.round(Number(x || 0) * 60)); diff('project', 'project_id', x => x || null);
  if ('start_date' in b && !b.start_date) b.start_date = null; if ('due_at' in b && !b.due_at) b.due_at = null;     // a cleared date is sent as null
  const fol = patch.followers || t.followers || []; const add = fol.filter(x => !(t.followers || []).includes(x)), rem = (t.followers || []).filter(x => !fol.includes(x));
  const st = patch.status && patch.status !== t.status ? patch.status : null;
  if (!Object.keys(b).length && !add.length && !rem.length && !st) return;
  if (st && st === 'done' && (t.deps || []).some(d => DB.get('tasks', d) && DB.get('tasks', d).status !== 'done')) { toast('Finish the tasks this one depends on first.', 'warn'); delete patch.status; }
  taskAct(id, async () => {
    if (Object.keys(b).length) await API.patch('/tasks/' + id, b);
    for (const u of add) await API.post('/tasks/' + id + '/followers', { user_id: u });
    for (const u of rem) await API.del('/tasks/' + id + '/followers/' + u);
    if (st && patch.status) await API.patch('/tasks/' + id, { status: TASK_ST_OUT[st] });
  });
};

/* Downloads an attachment with the signed-in person's token. */
ACT['task.file'] = async el => {
  try { const r = await apiRequest('GET', el.dataset.url, { raw: true }); const blob = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = el.dataset.name || 'file'; document.body.appendChild(a); a.click(); a.remove(); }
  catch (e) { toast(e.message || 'Could not download the file', 'bad'); }
};
/* Form file fields hold a data URL; the API takes an upload. */
async function uploadDataUrl(url, name) { const blob = await (await fetch(url)).blob(); return API.upload(new File([blob], name || 'file', { type: blob.type })); }
const deptIdOf = name => DB.q('depts').find(d => d.name === name)?.id;
