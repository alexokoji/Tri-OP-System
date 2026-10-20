'use strict';
/* ----- org chart (HR-04) ----- */
function hrOrg() {
  const emps = DB.q('employees').filter(e => e.status !== 'Exited'); const byUser = Object.fromEntries(emps.map(e => [e.userId, e])); const kids = uid => emps.filter(e => e.manager === uid); const roots = emps.filter(e => !e.manager || !byUser[e.manager]);
  const node = e => `<li><div class="onode" data-act="emp.open" data-id="${e.id}"><b>${esc(e.name)}</b><span>${esc(e.title)}</span></div>${kids(e.userId).length ? `<ul>${kids(e.userId).map(node).join('')}</ul>` : ''}</li>`;
  return card('Organisation', `<div class="org"><ul>${roots.map(node).join('')}</ul></div>`, { ic: 'users' }) + `<p class="small muted" style="margin-top:8px">Generated from reporting lines. Change a line manager on the employee record and the chart updates.</p>`;
}
ACT['emp.open'] = el => openEmployee(el.dataset.id);
