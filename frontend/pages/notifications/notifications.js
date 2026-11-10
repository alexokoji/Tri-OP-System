'use strict';
/* ---------- notifications, profile, quick create ---------- */
/* an icon that fits the kind of notification */
const NOTIF_ICONS = [[/learn|course|assessment|training|programme/, 'cap'], [/approv|decision|sign-?off/, 'shield'], [/payment|receipt|invoice|commission|refund|requisition|budget|finance/, 'coins'], [/task|project|milestone|issue/, 'clipboard'], [/ticket|support|sla|complaint/, 'headset'], [/lead|sale|crm|client|reservation/, 'target'], [/leave|attendance|holiday|calendar|session/, 'calendar'], [/chat|message|mention|comment/, 'chat'], [/plot|estate|inspection|title|inventory/, 'estate'], [/security|password|sign-?in|login|2fa|lock/, 'lock'], [/report/, 'file']];
const notifIcon = n => n.critical ? 'warn' : (NOTIF_ICONS.find(([re]) => re.test(String(n.type || '') + ' ' + String(n.title || '').toLowerCase())) || [0, 'bell'])[1];
const notifRow = n => lrow({ ic: notifIcon(n), tone: n.critical ? 'dark' : n.read ? 'sage' : '', title: esc(n.title), sub: esc(n.body), time: ago(n.ts), right: n.read ? '' : '<span class="ndot" aria-label="Unread"></span>', href: n.link || '#/notifications', act: 'nread', data: `data-id="${n.id}"`, cls: 'notif ' + (n.read ? '' : 'unread') });
const myNotifs = () => DB.q('notifications').filter(n => n.user === SESS.uid).sort(by(n => n.ts, -1));
ACT['bell'] = async () => { await DB.ensure(['notifications'], true); SHELLC.unread = DB.q('notifications').filter(n => !n.read).length; openDrawer(() => { const list = myNotifs().slice(0, 40); return { title: 'Notifications', body: list.length ? `<div class="pg-dash">${list.map(notifRow).join('')}</div>` : emptyState('You are all caught up.', 'bell'), foot: `<a class="btn" href="#/notifications" data-act="ov.close">Open all</a><button class="btn primary" data-act="nreadall">${icon('check', 'sm')} Mark all as read</button>` }; }); };
ACT['nread'] = el => { DB.set('notifications', el.dataset.id, { read: true }); API.post('/notifications/' + el.dataset.id + '/read').then(() => refreshCounters(true)).catch(() => { }); closeAllOverlays(); };
ACT['nreadall'] = () => apiAct(async () => { await API.post('/notifications/read-all'); DB.q('notifications').forEach(n => DB.set('notifications', n.id, { read: true })); SHELLC.unread = 0; refreshOverlays(); }, { render: false });
/* the full page: filter, group by day, same rows as the drawer */
NEEDS.notifications = () => ['notifications'];
const NOTIF_FILTERS = [['all', 'All'], ['unread', 'Unread'], ['critical', 'Critical']];
PAGES.notifications = () => {
  const all = myNotifs(); const f = NOTIF_FILTERS.some(x => x[0] === UI.notifF) ? UI.notifF : 'all';
  const unread = all.filter(n => !n.read).length, crit = all.filter(n => n.critical).length;
  const list = all.filter(n => f === 'all' || (f === 'unread' && !n.read) || (f === 'critical' && n.critical));
  const dayOf = ts => { const d = new Date(ts), t = new Date(); const k = new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate()); return k <= 0 ? 'Today' : k <= 864e5 ? 'Yesterday' : 'Earlier'; };
  const groups = []; list.forEach(n => { const g = dayOf(n.ts); let x = groups.find(y => y.g === g); if (!x) groups.push(x = { g, rows: [] }); x.rows.push(n); });
  const body = groups.length ? groups.map(g => card(g.g, g.rows.map(notifRow).join(''), { ic: g.g === 'Earlier' ? 'clock' : 'bell', acts: dMchip(g.rows.length, 'dash') })).join('') : card('', emptyState(f === 'unread' ? 'You have read everything. Nothing new.' : f === 'critical' ? 'No critical alerts right now.' : 'You are all caught up. New alerts will appear here.', 'bell'));
  return pageHead({ title: 'Notifications', sub: unread ? `${unread} unread of ${all.length}` : `${all.length} in total, all read`, acts: `<button class="btn primary" data-act="notif.readall" ${unread ? '' : 'disabled'}>${icon('check', 'sm')} Mark all as read</button>` }) +
    `<div class="pg-dash pg-dash-notif"><div class="row wrap" style="margin-bottom:16px">${seg(NOTIF_FILTERS.map(([k, l]) => ({ k, l, n: k === 'all' ? all.length : k === 'unread' ? unread : crit })), f, { act: 'notif.f' })}</div><div class="stack">${body}</div></div>`;
};
ACT['notif.f'] = el => { UI.notifF = el.dataset.k; render(); };
ACT['notif.readall'] = () => apiAct(async () => { await API.post('/notifications/read-all'); DB.q('notifications').forEach(n => DB.set('notifications', n.id, { read: true })); SHELLC.unread = 0; }, { ok: 'All notifications marked as read' });
ACT['more'] = () => openModal({ title: 'Menu', body: `<div class="stack" style="gap:8px">${THEME.row()}${NAV.filter(n => n.k && allowed(n.k)).map(n => lrow({ ic: n.ic, title: n.l, href: '#/' + n.k, act: 'ov.close' })).join('')}${lrow({ ic: 'user', title: 'Profile', href: '#/profile', act: 'ov.close' })}</div>`, live: false });
ACT['nav.toggle'] = () => { UI.open = !UI.open; localStorage.setItem(LS_UI, JSON.stringify(UI)); $('.rail').classList.toggle('open', UI.open); };
ACT['profile'] = () => { closeAllOverlays(); go('profile'); };
ACT['quick'] = () => {
  const items = [['New task', 'clipboard', () => ACT['task.new']?.()], ['Request leave', 'calendar', () => ACT['leave.new']?.()], ['Raise expense requisition', 'wallet', () => ACT['exp.new']?.(), 'fin.expense.any'], ['New lead', 'target', () => ACT['lead.new']?.(), 'crm.write'], ['Log ticket', 'headset', () => ACT['tk.new']?.(), 'cx.write'], ['Record payment', 'coins', () => ACT['pay.new']?.(), 'fin.confirm'], ['New invoice', 'receipt', () => ACT['inv.new']?.(), 'fin.invoice'], ['Register realtor (walk-in)', 'share', () => ACT['rlt.new']?.(), 'rlt.write']].filter(i => !i[3] || i[3] === 'fin.expense.any' || can(i[3]));
  QUICK = items; openModal({ title: 'Quick create', body: `<div class="stack" style="gap:8px">${items.map((it, i) => `<button type="button" class="lrow btnrow clk" data-act="quick.go" data-i="${i}"><span class="lead">${icon(it[1])}</span><span class="lm"><b>${it[0]}</b></span></button>`).join('')}</div>`, live: false });
};
let QUICK = []; ACT['quick.go'] = el => { const f = QUICK[+el.dataset.i][2]; closeOverlay(); f(); };
