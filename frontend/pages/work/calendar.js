'use strict';
/* ----- calendar, gantt ----- */
function workCalendar() { const ts = visibleTasks().filter(t => t.due); const ev = ts.map(t => ({ d: t.due, t: t.title, act: 'task.open', id: t.id, cls: t.status === 'done' ? '' : t.due < today() ? 'w' : 'i' })); return card('Due dates', calendarHtml('taskcal', ev), { ic: 'calendar' }); }
