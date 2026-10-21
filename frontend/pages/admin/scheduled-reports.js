'use strict';
/* Scheduled reports (DSH-05). The server has no report schedules yet: the card stays, its actions explain. */
function schedulesCard() {
  return card('Scheduled reports by email', notYetNote('Scheduled report emails') + table({ id: 'sched', title: 'Scheduled reports', rows: () => DB.q('schedules'), export: false, empty: 'No schedules yet.', tools: can('admin.config') ? `<button class="btn sm primary" data-act="sched.new">${icon('plus', 'sm')} New schedule</button>` : '', cols: [{ k: 'name', l: 'Report' }, { k: 'time', l: 'Sent daily at', r: s => esc(s.time) + ' WAT' }, { k: 'recipients', l: 'To', r: s => esc((s.recipients || []).map(userName).join(', ')), x: s => (s.recipients || []).map(userName).join(', ') }, { k: 'active', l: 'Status', r: s => spill(s.active ? 'Active' : 'Paused', s.active ? 'ok' : 'mute'), x: s => s.active ? 'Active' : 'Paused' }, { k: 'a', l: '', r: s => can('admin.config') ? `<button class="btn sm" data-act="sched.now" data-id="${s.id}">Send now</button><button class="btn sm ghost" data-act="sched.toggle" data-id="${s.id}">${s.active ? 'Pause' : 'Resume'}</button>` : '', x: () => '' }] }), { ic: 'mail' });
}
ACT['sched.toggle'] = () => notYet('Scheduled report emails');
ACT['sched.now'] = () => notYet('Scheduled report emails');
ACT['sched.new'] = () => notYet('Scheduled report emails');
