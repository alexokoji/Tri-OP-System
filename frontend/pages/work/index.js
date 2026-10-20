'use strict';
/* Tasks, productivity and operations (M-OPS) - replaces Zoho Projects */

const TASK_ST = [['todo', 'To do'], ['doing', 'In progress'], ['review', 'In review'], ['done', 'Done']];
const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const stLabel = s => (TASK_ST.find(x => x[0] === s) || [s, s])[1];
const WORK_TABS = [{ k: 'tasks', l: 'Tasks' }, { k: 'board', l: 'Board' }, { k: 'calendar', l: 'Calendar' }, { k: 'gantt', l: 'Timeline' }, { k: 'projects', l: 'Projects' }, { k: 'issues', l: 'Issues' }, { k: 'facility', l: 'Facility requests' }, { k: 'timesheets', l: 'Timesheets' }, { k: 'workload', l: 'Workload' }, { k: 'reports', l: 'Reports' }];
function visibleTasks() { const u = SESS.uid; if (can('task.manage') || can('read.all')) return DB.q('tasks'); const myPrj = DB.q('projects').filter(p => (p.team || []).includes(u) || p.owner === u).map(p => p.id); return DB.q('tasks').filter(t => t.assignee === u || (t.followers || []).includes(u) || t.cby === u || myPrj.includes(t.project)); }
const taskRow = t => ({ ...t, projectName: DB.get('projects', t.project)?.name || '—', assigneeName: userName(t.assignee), overdue: t.status !== 'done' && t.due && t.due < today() });

PAGES.work = (parts, q) => {
  const tab = parts[0] || 'tasks'; if (tab === 'project') return projectPage(parts[1]);
  const open = visibleTasks().filter(t => t.status !== 'done'); const over = open.filter(t => t.due && t.due < today());
  let body = ''; if (tab === 'tasks') body = workList(); else if (tab === 'board') body = workBoard(); else if (tab === 'calendar') body = workCalendar(); else if (tab === 'gantt') body = workGantt(); else if (tab === 'projects') body = workProjects(); else if (tab === 'issues') body = workIssues(); else if (tab === 'facility') body = workFacility(); else if (tab === 'timesheets') body = workTimesheets(); else if (tab === 'workload') body = workLoad(); else if (tab === 'reports') body = workReports();
  openFromQuery('t', id => openTask(id)); openFromQuery('i', id => openIssue(id)); openFromQuery('f', id => openFacility(id));
  return pageHead({ title: `Tasks${pi('clipboard', true)}and projects`, sub: `${open.length} open · ${over.length} overdue · ${DB.q('projects').filter(p => !p.template && p.status === 'Active').length} active projects`, acts: `<button class="btn primary" data-act="task.new">${icon('plus', 'sm')} New task</button>` }) + tabs('work', WORK_TABS, tab) + body;
};
