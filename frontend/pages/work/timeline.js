'use strict';
/* ----- timeline (Gantt): drawn from the server's schedule, with the critical path ----- */
const GANTT = {};                 // project id -> { stamp, data, loading } ; the stamp is the version of the task list the schedule was built from
function ganttFor(pid) {
  const stamp = DB.at.tasks || 0; const g = GANTT[pid];
  if (g && (g.stamp === stamp || g.loading)) return g.data;
  GANTT[pid] = { ...(g || {}), loading: true };
  API.get('/projects/' + pid + '/gantt').then(d => { GANTT[pid] = { stamp, data: d }; }).catch(() => { GANTT[pid] = { stamp, data: g ? g.data : null, failed: true }; })
    .finally(() => { if (ROUTE.parts[0] === 'work' && ROUTE.parts[1] === 'gantt') render(); });
  return g ? g.data : undefined;
}
function workGantt() {
  const prj = UI.ganttProject || ''; const projects = DB.q('projects').filter(p => !p.template && (!prj || p.id === prj));
  const withTasks = projects.filter(p => DB.q('tasks').some(t => t.project === p.id)).slice(0, 12);
  const sets = withTasks.map(p => ({ p, g: ganttFor(p.id) }));
  const loading = sets.some(x => x.g === undefined);
  const bars = sets.flatMap(({ p, g }) => (g ? g.tasks.filter(t => t.start && t.end).map(t => ({ ...t, project: p })) : []));
  const picker = `<div class="row" style="margin-bottom:12px"><label class="chip"><select data-on="work.gproj" aria-label="Project">${opts(DB.q('projects').filter(p => !p.template).map(p => [p.id, p.name]), prj, 'All projects')}</select></label><span class="sp"></span><span class="small muted">Bars run from start to due date. <span style="color:#c0392b">Red outline</span> = on the critical path, orange = overdue.</span></div>`;
  if (loading && !bars.length) return picker + emptyState('Loading the timeline…', 'gantt');
  if (!bars.length) return picker + emptyState('No dated tasks to show. Give tasks a start or due date to see them here.', 'gantt');
  const min = bars.reduce((m, t) => t.start < m ? t.start : m, bars[0].start), max = bars.reduce((m, t) => t.end > m ? t.end : m, bars[0].end);
  const from = addDays(min, -2), total = Math.max(daysBetween(from, addDays(max, 3)), 14); const pos = d => Math.max(0, daysBetween(from, d) / total * 100); const ticks = []; for (let i = 0; i <= total; i += Math.ceil(total / 10)) ticks.push(i);
  const nameOf = new Map(sets.flatMap(({ g }) => (g ? g.tasks : []).map(t => [t.id, t.title])));
  const depsOf = new Map(sets.flatMap(({ g }) => (g ? g.dependencies : [])).reduce((m, d) => (m.set(d.task_id, [...(m.get(d.task_id) || []), d.depends_on_id]), m), new Map()));
  const bar = t => {
    const late = t.status !== 'done' && t.end < today(); const cls = t.status === 'done' ? 'done' : late ? 'late' : ''; const after = depsOf.get(t.id) || [];
    const tip = `${t.title}: ${fmtDate(t.start)} to ${fmtDate(t.end)}${t.critical ? '. On the critical path: any delay moves the finish date' : t.cycle ? '. Caught in a dependency loop' : '. Can slip ' + t.slack_days + ' day' + (t.slack_days === 1 ? '' : 's') + ' without moving the finish date'}${t.conflict ? '. Planned to start before something it depends on finishes' : ''}`;
    return `<div class="gr" style="grid-template-columns:230px 1fr"><div class="gl" title="${esc(tip)}">${t.critical ? '<b style="color:#c0392b" aria-label="Critical">●</b> ' : ''}${esc(t.title)}${after.length ? ` <span class="muted" title="${esc(after.map(a => nameOf.get(a) || '').join(', '))}">· after ${after.length}</span>` : ''}${t.conflict ? ' ' + spill('Clash', 'warn') : ''}</div><div class="gb">${today() >= from ? `<span class="today" style="left:${pos(today())}%"></span>` : ''}<i class="${cls}" title="${esc(tip)}" style="left:${pos(t.start)}%;width:${Math.max(2.5, pos(addDays(t.end, 1)) - pos(t.start))}%;cursor:pointer;${t.critical ? 'box-shadow:0 0 0 2px #c0392b;' : ''}" data-act="task.open" data-id="${t.id}">${esc((t.assignee_name || '').split(' ')[0])}</i></div></div>`;
  };
  const group = ({ p, g }) => {
    if (!g) return '';
    const dated = g.tasks.filter(t => t.start && t.end), undated = g.tasks.filter(t => !(t.start && t.end));
    const crit = g.tasks.filter(t => t.critical).length;
    return `<div class="gr gh" style="grid-template-columns:230px 1fr;background:var(--tea)"><div class="gl"><b style="font-weight:500">${esc(p.name)}</b></div><div class="gb small muted" style="padding-left:8px">${g.project_days} day${g.project_days === 1 ? '' : 's'} on the longest chain · ${crit} task${crit === 1 ? '' : 's'} on the critical path${g.conflicts.length ? ` · ${g.conflicts.length} clash${g.conflicts.length === 1 ? '' : 'es'}` : ''}${g.milestones.length ? ' · milestones: ' + g.milestones.filter(m => m.due_date).map(m => esc(m.name) + ' ' + fmtDate(day(m.due_date)).slice(0, 6)).join(', ') : ''}</div></div>${dated.map(bar).join('')}${undated.length ? `<div class="gr" style="grid-template-columns:230px 1fr"><div class="gl small muted">No dates yet</div><div class="gb small muted" style="padding-left:8px">${undated.map(t => `<a href="#" data-act="task.open" data-id="${t.id}">${esc(t.title)}</a>`).join(' · ')}</div></div>` : ''}`;
  };
  return picker + `<div class="gantt"><div style="min-width:760px"><div class="gr gh" style="grid-template-columns:230px 1fr"><div class="gl">Task</div><div class="gb">${ticks.map(i => `<span style="left:${i / total * 100}%">${fmtDate(addDays(from, i)).slice(0, 6)}</span>`).join('')}</div></div>${sets.map(group).join('')}</div></div>${loading ? '<div class="small muted" style="margin-top:6px">Updating…</div>' : ''}`;
}
ACT['work.gproj'] = el => { UI.ganttProject = el.value; render(); };
