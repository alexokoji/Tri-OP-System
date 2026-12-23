'use strict';
/* ----- calendar, gantt ----- */
function workCalendar() {
  const ts = liveTasks().filter(t => t.due); const meetings = DB.q('appointments').filter(a => apptLive(a) && (a.host === SESS.uid || a.attendees.includes(SESS.uid))).map(a => ({ d: a.date, t: a.time + ' Meeting: ' + a.who, act: 'appt.open', id: a.id, cls: '', time: a.time, title: 'Meeting: ' + a.who, sub: a.purpose || a.title || '' }));   // meetings I am seeing people for, listed first so a busy day still shows them
  const ev = meetings.concat(ts.map(t => ({ d: t.due, t: t.title, act: 'task.open', id: t.id, cls: t.status === 'done' ? '' : t.due < today() ? 'w' : 'i', title: t.title, sub: [t.status === 'done' ? 'Done' : t.due < today() ? 'Overdue' : 'Task', userName(t.assignee), DB.get('projects', t.project)?.name].filter(Boolean).join(' · ') })));
  const open = ts.filter(t => t.status !== 'done'); const late = open.filter(t => t.due < today()).sort(by(t => t.due)); const next = open.filter(t => t.due >= today()).sort(by(t => t.due)).slice(0, 6);
  const row = t => lrow({ act: 'task.open', data: `data-id="${t.id}"`, ic: t.due < today() ? 'warn' : 'clipboard', tone: t.due < today() ? 'dark' : '', title: esc(t.title), sub: esc(userName(t.assignee)) + ' · ' + esc(DB.get('projects', t.project)?.name || 'No project'), time: fmtDate(t.due).slice(0, 6), right: spill(t.priority) });
  const side = `<div class="stack">${late.length ? card('Overdue', late.slice(0, 5).map(row).join(''), { ic: 'warn' }) : ''}${card('Coming up', next.length ? next.map(row).join('') : wkEmpty('calendar', 'Nothing coming up', 'Tasks with a due date will show here.'), { ic: 'clock' })}</div>`;
  return `<div class="grid g21 wk-cal" style="align-items:start">${card('Due dates', calendarHtml('taskcal', ev, { add: { act: 'task.new', label: 'Add a task' } }), { ic: 'calendar', acts: `<span class="wk-legend"><i class="i"></i>Upcoming<i class="w"></i>Overdue<i></i>Done</span>` })}${side}</div>`;
}
