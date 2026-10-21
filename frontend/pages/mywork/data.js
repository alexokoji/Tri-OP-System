'use strict';
/* mywork: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

/* Personal to-dos are the server's personal tasks: made by and for the person, with no project, link or due date.
   Ticked ones stay listed for a day. */
const isTodo = x => x.assignee === SESS.uid && x.cby === SESS.uid && !x.project && !x.link && !x.due && !x.parent;
const myTodos = () => DB.q('tasks').filter(x => isTodo(x) && (x.status !== 'done' || (x.doneAt || 0) > Date.now() - 864e5)).sort(by(x => x.created)).map(x => ({ id: x.id, t: x.title, done: x.status === 'done' }));
NEEDS.mywork = () => ['tasks', 'projects', 'approvals', ...(perm('finance', 'confirm') ? ['payments'] : [])];
