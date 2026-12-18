'use strict';
/* personal dashboard */
function myAttendanceToday() { return DB.q('myAttendance')[0] || DB.q('attendance').find(a => a.userId === SESS.uid && a.date === today()); }
/* Also drawn on the HR attendance page, so it only uses the shared card styles. */
function clockCard() {
  const a = myAttendanceToday(); const lt = DB.setting('lateTime');
  let body;
  if (!a) body = `<p class="muted" style="margin-bottom:14px">Resumption is ${lt}. Tap to clock in on web or phone.</p><button class="btn primary" data-act="clock.in">${icon('clock', 'sm')} Clock in</button>`;
  else if (!a.out) body = `<div class="stat" style="margin-bottom:14px"><b>${fmtTime(a.in)}</b><span>Clocked in · ${esc(a.mode)} ${a.late ? '· late' : ''}</span></div><button class="btn dark" data-act="clock.out">${icon('clock', 'sm')} Clock out</button>`;
  else body = `<div class="stat"><b>${fmtTime(a.in)} – ${fmtTime(a.out)}</b><span>${Math.round((a.out - a.in) / 36e5 * 10) / 10} hours · ${esc(a.mode)}</span></div>`;
  return card('Attendance', body, { ic: 'clock', acts: a ? spill(a.out ? 'Done' : a.late ? 'Late' : 'On time', a.late ? 'warn' : 'ok') : '<span class="pill mute nodot">Not clocked in</span>' });
}
ACT['clock.in'] = () => openForm({ title: 'Clock in', submit: 'Clock in', fields: [{ n: 'mode', l: 'Work mode', t: 'select', req: true, blank: false, o: ['Office', 'Remote', 'Field'], v: 'Office' }, { n: 'ok', l: 'I am at the office or on the office network', t: 'check', show: v => (v.mode || 'Office') === 'Office', hint: 'Office clock-ins are confirmed by location or the office network.' }, { n: 'where', l: 'Where are you working from?', show: v => v.mode && v.mode !== 'Office', ph: 'e.g. Home, Velcrest site' }], vals: { mode: 'Office' }, onSubmit: v => { if (v.mode === 'Office' && !v.ok) { toast('Confirm you are at the office, or choose Remote or Field.', 'warn'); return false; } clockIn(v); } });
ACT['clock.out'] = () => clockOut();

function dashMe() {
  const u = me(); const t = today(); const mine = DB.q('tasks').filter(x => x.assignee === u.id && x.status !== 'done'); const over = mine.filter(x => x.due && x.due < t), todayT = mine.filter(x => x.due === t);
  const e = empOf(u.id); const m = monthKey(t); const ks = kpisFor(u); const nextSess = DB.q('sessions').filter(s => s.date >= t && (s.invitees || []).includes(u.id)).sort(by(s => s.date))[0];
  const appr = DB.q('approvals').filter(canDecide); const myTg = DB.q('targets').find(x => x.userId === u.id && x.month === m); const mySales = Stat.sales(m).filter(s => s.officer === u.id);
  const kpiTxt = k => { const a = kpiActual(k, u.id, m); return [a, a == null ? '—' : (k.unit === '₦' ? moneyShort(a) : Math.round(a * 10) / 10 + (k.unit === '%' ? '%' : '')) + ' / ' + (k.unit === '₦' ? moneyShort(k.target) : k.target)]; };
  const targets = myTg ? `<div class="dHrows">${dBarRow('Sales closed', mySales.length, myTg.count, mySales.length + ' / ' + myTg.count, { k: 0 })}${dBarRow('Sales value', sum(mySales, s => s.total), myTg.value, moneyShort(sum(mySales, s => s.total)) + ' / ' + moneyShort(myTg.value), { k: 1 })}</div>`
    : ks.length ? `<div class="dHrows">${ks.slice(0, 4).map((k, i) => { const [a, txt] = kpiTxt(k); const s = kpiStatus(k, a); return dBarRow(k.name, a || 0, k.target, `<span class="sig ${s.s === 'mute' ? '' : s.s}"></span> ${txt}`, { warn: s.s === 'a', k: i }); }).join('')}</div>`
      : dEmpty('No targets are set for your role yet.', 'target');
  const dueRows = mine.sort(by(x => x.due || '9')).slice(0, 5).map(x => lrow({ ic: x.due && x.due < t ? 'warn' : 'clipboard', tone: x.due && x.due < t ? 'dark' : '', title: esc(x.title), sub: x.due ? (x.due < t ? 'Overdue · ' : '') + fmtDate(x.due) : 'No date', right: spill(x.priority), href: '#/work/tasks?t=' + x.id })).join('');
  const left = e && e.leaveAllow != null ? e.leaveAllow - (e.leaveTaken || 0) : null;
  const leave = left != null ? `<div class="stat"><b>${left} days</b><span>of ${e.leaveAllow} annual days remaining</span></div><div class="caps dcaps" style="margin:14px 0">${Array.from({ length: 10 }, (_, i) => `<i class="${i < Math.round(left / (e.leaveAllow || 1) * 10) ? '' : 'off'}"></i>`).join('')}</div><button class="btn sm" data-act="leave.new">${icon('calendar', 'sm')} Request leave</button>` : dEmpty('No employee record yet.', 'users');
  const learn = nextSess ? `${lrow({ ic: 'cap', title: esc(nextSess.title), sub: fmtDate(nextSess.date) + ' · ' + esc(nextSess.time || '') + ' · ' + esc(nextSess.venue || ''), href: '#/learning' })}` : dEmpty('No upcoming sessions. Browse the courses when you are ready.', 'cap');
  return `<div class="pg-dash pg-dash-me"><div class="gt3">${clockCard()}${tile({ cls: 'lime', ic: 'clipboard', title: 'My tasks', value: mine.length, unit: 'open', caps: { v: DB.q('tasks').filter(x => x.assignee === u.id && x.status === 'done').length, max: DB.q('tasks').filter(x => x.assignee === u.id).length || 1 }, sub: dMchip(over.length + ' overdue') + dMchip(todayT.length + ' due today'), href: '#/mywork' })}${dSumTile({ ic: 'shield', title: 'Approvals', big: appr.length, unit: appr.length === 1 ? 'waiting for you' : 'waiting for you', text: appr.length ? 'Requests that need your decision.' : 'Nothing is waiting on you right now.', btn: { href: '#/approvals', label: 'Open approvals' } })}</div>
  ${insRow2([insCard('My tasks by status', 'clipboard', insDonut(insCount(DB.q('tasks').filter(x => x.assignee === u.id), x => capWords(String(x.status).replace('_', ' '))), DB.q('tasks').filter(x => x.assignee === u.id).length, 'tasks')), insCard('My open tasks by priority', 'flag', insBars(insCount(mine, x => x.priority), { tone: 'lime' }))])}
  <div class="grid g2" style="margin-top:16px">${card('My targets this month', targets, { ic: 'target', acts: '<a class="btn sm" href="#/performance">Scorecard</a>' })}
  ${card('Due soon', dueRows || dEmpty('You are clear. Nice.', 'check'), { ic: 'clipboard', acts: '<a class="btn sm" href="#/mywork">My work</a>' })}
  ${card('Leave balance', leave, { ic: 'calendar' })}
  ${card('Learning', learn, { ic: 'cap', acts: '<a class="btn sm" href="#/learning">My learning</a>' })}</div></div>`;
}
