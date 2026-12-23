'use strict';
/* Tasks, productivity and operations (M-OPS) - replaces Zoho Projects */

const TASK_ST = [['todo', 'To do'], ['doing', 'In progress'], ['review', 'In review'], ['done', 'Done']];
const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const stLabel = s => (TASK_ST.find(x => x[0] === s) || [s, s])[1];
const WORK_TABS = [{ k: 'tasks', l: 'Tasks' }, { k: 'calendar', l: 'Calendar' }, { k: 'projects', l: 'Projects' }, { k: 'issues', l: 'Issues' }, { k: 'facility', l: 'Facility Requests' }, { k: 'timesheets', l: 'Timesheets' }, { k: 'workload', l: 'Workload' }, { k: 'reports', l: 'Reports' }];
const WORK_TAB_IC = { tasks: 'check', board: 'kanban', calendar: 'calendar', gantt: 'gantt', projects: 'layers', issues: 'flag', facility: 'building', timesheets: 'clock', workload: 'users', reports: 'trend' };
/* Section tabs with a small icon (same pills as tabs()) */
const workTabs = cur => `<nav class="tabs wk-tabs" aria-label="Sections">${withForms(WORK_TABS).map(t => `<a href="#/work/${t.k}" class="${t.k === cur ? 'on' : ''}">${icon(WORK_TAB_IC[t.k] || 'grid')}${esc(t.l)}</a>`).join('')}</nav>`;
/* The same tasks three ways: a list (the default), a Kanban board or a Gantt timeline. */
const wkViews = cur => `<div class="wk-views" aria-label="View">${seg([{ k: 'tasks', l: 'List' }, { k: 'board', l: 'Kanban' }, { k: 'gantt', l: 'Gantt' }], cur, { base: 'work' })}</div>`;
/* Little pieces shared by the work pages */
const wkTone = s => s === 'done' ? 'ok' : s === 'doing' ? 'warn' : s === 'review' ? 'info' : '';
const wkStIc = { todo: 'list', doing: 'bolt', review: 'eye', done: 'check' };
const wkDue = (d, late) => d ? `<span class="wk-due ${late ? 'late' : ''}">${icon('calendar')}${fmtDate(d).slice(0, 6)}</span>` : '';
/* dark pill with a lime fill: how far along something is */
const wkPill = (v, max, warn) => `<div class="wk-pbar ${warn ? 'warn' : ''}" role="img" aria-label="${pct(v, max)} percent"><i style="width:${max ? Math.max(8, Math.min(100, pct(v, max))) : 0}%"></i></div>`;
const wkNote = (ic, text) => `<div class="wk-note">${icon(ic)}<span>${text}</span></div>`;
const wkEmpty = (ic, title, line) => `<div class="wk-empty"><span class="ci">${icon(ic)}</span><b>${esc(title)}</b>${line ? `<span>${esc(line)}</span>` : ''}</div>`;
function visibleTasks() { return DB.q('tasks'); }
const liveTasks = () => visibleTasks().filter(t => !t.archived);   // finished tasks leave the working views after a week (or when archived) and live in the Archive   // the server returns only the tasks this person may see
const taskRow = t => ({ ...t, projectName: DB.get('projects', t.project)?.name || '—', assigneeName: userName(t.assignee), overdue: t.status !== 'done' && t.due && t.due < today(), doneCls: t.status === 'done' ? 'wk-done' : '' });

PAGES.work = (parts, q) => {
  const tab = parts[0] || 'tasks'; if (tab === 'project') return projectPage(parts[1]);
  const open = visibleTasks().filter(t => t.status !== 'done'); const over = open.filter(t => t.due && t.due < today());
  let body = ''; if (tab === 'tasks') body = workList(); else if (tab === 'board') body = workBoard(); else if (tab === 'calendar') body = workCalendar(); else if (tab === 'gantt') body = workGantt(); else if (tab === 'projects') body = workProjects(); else if (tab === 'issues') body = workIssues(); else if (tab === 'facility') body = workFacility(); else if (tab === 'timesheets') body = workTimesheets(); else if (tab === 'workload') body = workLoad(); else if (tab === 'reports') body = workReports();
  openFromQuery('t', id => openTask(id)); openFromQuery('i', id => openIssue(id)); openFromQuery('f', id => openFacility(id));
  return `<div class="pg-work pg-work-${tab}">` + pageHead({ title: `Tasks${pi('clipboard', true)}and projects`, sub: `${open.length} open · ${over.length} overdue · ${DB.q('projects').filter(p => !p.template && p.status === 'Active').length} active projects`, acts: `<button class="btn primary" data-act="task.new">${icon('plus', 'sm')} New task</button>` }) + workTabs(tab === 'board' || tab === 'gantt' ? 'tasks' : tab) + insStrip('work', tab) + (['tasks', 'board', 'gantt'].includes(tab) ? wkViews(tab) : '') + body + '</div>';
};
