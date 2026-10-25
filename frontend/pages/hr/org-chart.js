function hrOrg() {
  const emps = DB.q('employees').filter(e => e.status !== 'Exited'); const byId = Object.fromEntries(emps.map(e => [e.id, e])); const kids = id => emps.filter(e => e.managerEmp === id); const roots = emps.filter(e => !e.managerEmp || !byId[e.managerEmp]);
  const node = e => `<li><div class="onode" data-act="emp.open" data-id="${e.id}" role="button" tabindex="0">${pplLead(e.name, 'sm')}<div class="ot"><b>${esc(e.name)}</b><span>${esc(e.title)}</span></div></div>${kids(e.id).length ? `<ul>${kids(e.id).map(node).join('')}</ul>` : ''}</li>`;
  const mgrs = emps.filter(e => kids(e.id).length).length;
  return pplKpis([
    tile({ cls: 'lime', ic: 'users', title: 'People in the chart', value: emps.length }),
    tile({ cls: '', ic: 'user', title: 'People managers', value: mgrs, sub: mgrs ? 'Have at least one direct report' : 'No reporting lines yet' }),
    tile({ cls: 'dark', ic: 'building', title: 'Departments', value: uniq(emps.map(e => e.dept).filter(Boolean)).length }),
  ]) + card('Organisation', emps.length ? `<div class="org"><ul>${roots.map(node).join('')}</ul></div>` : pplEmpty('Nobody is in the chart yet. Add an employee to start.', 'users'), { ic: 'users' }) + `<p class="small muted" style="margin:10px 0 0 8px">Generated from reporting lines. Change a line manager on the employee record and the chart updates.</p>`;
}
ACT['emp.open'] = el => openEmployee(el.dataset.id);
