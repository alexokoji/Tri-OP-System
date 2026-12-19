'use strict';
/* Executive dashboard (follows the Figma MD Overview) and the System dashboard (follows the Super Admin Dashboard) */
function dashExec() {
  /* headline figures from GET /dashboards/executive when the role may see it; otherwise from the loaded records */
  const X = dashX(); const P = dashPeriod(); const m = monthKey(today());
  const msA = P.months.flatMap(k => Stat.sales(k)), msB = P.prev.flatMap(k => Stat.sales(k)), live = X && P.k === 'month';
  const sv = live ? naira(X.sales_this_month.value_kobo) : sum(msA, s => s.total), nSales = live ? X.sales_this_month.n : msA.length, svPrev = sum(msB, s => s.total), nPrev = msB.length;
  const tgts = DB.q('targets').filter(t => t.userId === 'team' && P.months.includes(t.month)); const tgt = tgts.length ? { value: sum(tgts, t => t.value || 0), count: sum(tgts, t => t.count || 0) } : null;
  const col = live ? naira(X.collections_this_month.total_kobo) : sum(P.months, k => Stat.collected(k)), colPrev = sum(P.prev, k => Stat.collected(k)), due = Math.max(sum(P.months, k => Stat.due(k)), 1);
  const range = [3, 6, 12].includes(+UI.dashRange) ? +UI.dashRange : 6; const keys = Stat.months(range); const fut = [1, 2].map(i => monthKey(addMonths(today(), i))); const all = keys.concat(fut);
  const dueA = all.map((k, i) => i < range ? Stat.due(k) : 0), colA = all.map((k, i) => i < range ? Stat.collected(k) : 0);
  const pc = X ? Object.fromEntries(PLOT_STATUSES.map(s => [s, Number(X.inventory.by_status[PLOT_STATUS_OUT[s] || s] || 0)])) : Stat.plots(), age = Stat.aging(), att = Stat.attendanceToday(); const openT = DB.q('tickets').filter(t => !['Resolved', 'Closed'].includes(t.status));
  const tOpen = X ? X.tickets.open : openT.length, tBreached = X ? X.tickets.breached : openT.filter(t => t.breached).length;
  const funnel = s => X ? Number(X.pipeline.by_stage[s.toLowerCase()] || 0) : DB.q('leads').filter(l => l.stage === s).length;
  const outstanding = Stat.receivables(), overdue = sum(age);
  const pendAppr = DB.q('approvals').filter(a => a.status === 'pending').sort((a, b) => (canDecide(b) - canDecide(a)) || (b.ts || 0) - (a.ts || 0));
  const projs = DB.q('projects').filter(p => !p.template && !['Completed', 'Cancelled'].includes(p.status)).sort(by(p => p.due || '9'));
  const pays = Stat.pendingPay().slice().sort(by(p => p.ts || 0, -1));
  const srcCount = {}; DB.q('leads').forEach(l => { const s = l.source || 'Other'; srcCount[s] = (srcCount[s] || 0) + 1; });
  const sources = Object.entries(srcCount).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([l, v]) => ({ l, v }));
  const tones = ['', 'dark', 'sage'];

  const dv = { vs: P.vs }, apN = approvalCount();
  const tiles = `<div class="gt4">${tile({ ic: 'coins', title: 'Sales ' + P.short, value: moneyShort(sv), unit: tgt && tgt.value ? '/ ' + moneyShort(tgt.value) : '', delta: deltaLine(sv, svPrev, dv), sub: nSales + ' sale' + (nSales === 1 ? '' : 's') + ' closed' + (tgt && tgt.value ? ' · ' + pct(sv, tgt.value) + '% of target' : ''), href: '#/crm/sales' })}
    ${tile({ ic: 'wallet', title: 'Collected ' + P.short, value: moneyShort(col), delta: deltaLine(col, colPrev, dv), sub: pct(col, due) + '% of ' + moneyShort(due) + ' due', href: '#/finance/collections' })}
    ${tile({ cls: 'lime', ic: 'estate', title: 'Properties sold', value: nSales, unit: tgt && tgt.count ? '/ ' + tgt.count + ' target' : P.short, delta: deltaLine(nSales, nPrev, dv), sub: pc.available + ' plots still available', href: '#/inventory/estates' })}
    ${dSumTile({ ic: 'sparkle', title: 'Summary', text: `Collections are ${pct(col, due)}% of what is due${apN ? '. ' + apN + ' approval' + (apN > 1 ? 's' : '') + ' waiting.' : '.'}`, rows: [['Collected', moneyShort(col)], ['Outstanding', moneyShort(outstanding)]], href: '#/finance/collections' })}</div>`;

  const chart = card('Statistics', `<div class="row wrap" style="margin-bottom:10px;gap:10px"><div class="legend"><span><i style="background:#9DB2A4"></i>Due</span><span><i style="background:var(--lawn)"></i>Collected</span></div><span class="sp"></span>${dMchip('Dashed points are upcoming months', 'dash')}</div>${pillBars({ labels: all.map(k => monthLabel(k).split(' ')[0]), a: dueA, b: colA, fmt: moneyShort, cur: range - 1, hl: range - 1, ghost: [range, range + 1] })}`, { ic: 'trend', acts: seg([{ k: 3, l: '3 months' }, { k: 6, l: '6 months' }, { k: 12, l: '12 months' }], range, { act: 'dash.range' }) });

  const apprRows = pendAppr.slice(0, 5).map((a, i) => lrow({ av: userName(a.requester), title: esc(a.title), sub: esc(APPROVAL_LABEL[a.type] || a.type) + ' · from ' + esc(userName(a.requester)) + ' · ' + ago(a.ts), right: a.amount ? moneyShort(a.amount) : (canDecide(a) ? spill('Your turn', 'warn') : ''), href: '#/approvals' })).join('');
  const projRows = projs.slice(0, 5).map((p, i) => lrow({ lead: dLc(p.name), tone: tones[i % 3], title: esc(p.name), sub: esc(userName(p.owner)) + ' · ' + (p.nTasks ? Math.round(p.nDone / p.nTasks * 100) + '% complete' : 'No tasks yet'), right: spill(p.status), href: '#/work/projects' })).join('');
  const payRows = pays.slice(0, 5).map((p, i) => lrow({ lead: dLc(p.clientName), tone: tones[i % 3], title: esc(p.clientName || p.saleNo), sub: esc(p.saleNo || '') + ' · ' + esc(p.method) + ' · ' + fmtDate(p.date), right: `${moneyShort(p.amount)}<small>${esc(capWords(p.status))}</small>`, href: '#/finance/confirm' })).join('');

  const trendKeys = Stat.months(6), salesTrend = trendKeys.map(k => sum(Stat.sales(k), x => x.total)), colTrend = trendKeys.map(k => Stat.collected(k));
  const trend = `<div class="grid g2">${card('Sales over six months', areaChart(salesTrend, { labels: trendKeys.map(k => monthLabel(k).replace(/ \d{4}$/, '')), fmt: moneyShort }), { ic: 'trend' })}${card('Collections over six months', areaChart(colTrend, { labels: trendKeys.map(k => monthLabel(k).replace(/ \d{4}$/, '')), fmt: moneyShort, color: '#F27718' }), { ic: 'coins' })}</div>`;
  /* department performance table and recent activity feed */
  const taskAll = DB.q('tasks');
  const deptRows = DB.q('depts').map(d => d.name).map(name => {
    const team = coUsers().filter(u => u.dept === name); if (!team.length) return null; const ids = team.map(u => u.id);
    const tk = taskAll.filter(t => ids.includes(t.assignee)), done = tk.filter(t => t.status === 'done').length, open = tk.length - done, over = tk.filter(t => t.status !== 'done' && t.due && t.due < today()).length;
    return { name, n: team.length, rev: sum(msA.filter(x => ids.includes(x.officer)), x => x.total), tk: tk.length, done, open, over };
  }).filter(Boolean).sort((a, b) => b.rev - a.rev || b.n - a.n).slice(0, 7);
  const dStatus = r => !r.tk ? spill('No tasks', 'mute') : !r.over ? spill('On track', 'ok') : r.over / Math.max(r.open, 1) <= .25 ? spill('At risk', 'warn') : spill('Overdue', 'bad');
  const deptTbl = deptRows.length ? `<div class="dtbl-wrap"><table class="dtbl"><thead><tr><th>Department</th><th class="r">Sales</th><th>Tasks done</th><th>Status</th></tr></thead><tbody>${deptRows.map(r => `<tr><td><b>${esc(r.name)}</b><small class="sub">${r.n} ${r.n === 1 ? 'person' : 'people'}</small></td><td class="r">${r.rev ? moneyShort(r.rev) : '<span class="muted">—</span>'}</td><td>${r.tk ? `<span class="mbar"><i style="width:${Math.round(r.done / r.tk * 100)}%"></i></span><small>${r.done}/${r.tk}</small>` : '<span class="muted">—</span>'}</td><td>${dStatus(r)}</td></tr>`).join('')}</tbody></table></div>` : dEmpty('Departments appear here once people are assigned to them.', 'building');
  const feed = [], latest = (list, n = 3) => list.filter(x => (x.created || x.confirmedAt || x.ts)).sort((a, b) => (b.created || b.confirmedAt || b.ts) - (a.created || a.confirmedAt || a.ts)).slice(0, n);
  latest(DB.q('sales')).forEach(x => x.created && feed.push({ ts: x.created, ic: 'coins', title: esc(userName(x.officer) || 'A team member') + ' closed sale ' + esc(x.no), sub: esc(x.clientName || '') + ' · ' + moneyShort(x.total) }));
  latest(DB.q('payments').filter(x => x.status === 'confirmed')).forEach(x => x.confirmedAt && feed.push({ ts: x.confirmedAt, ic: 'check', tone: 'sage', title: 'Payment confirmed: ' + moneyShort(x.amount), sub: esc(x.clientName || x.saleNo || '') + ' · ' + esc(x.method || '') }));
  latest(DB.q('approvals')).forEach(x => x.ts && feed.push({ ts: x.ts, ic: 'shield', tone: 'dark', title: esc(userName(x.requester)) + ' asked for approval', sub: esc(x.title || '') + ' · ' + esc(x.status || '') }));
  latest(DB.q('leads')).forEach(x => x.created && feed.push({ ts: x.created, ic: 'users', title: 'New lead: ' + esc(x.name), sub: esc(x.source || 'Other') + (x.interest ? ' · ' + esc(x.interest) : '') }));
  const feedRows = feed.sort((a, b) => b.ts - a.ts).slice(0, 7).map(f => lrow({ ic: f.ic, tone: f.tone || '', title: f.title, sub: f.sub, time: ago(f.ts) })).join('');

  const main = `<div class="stack">${tiles}${chart}
    <div class="grid g2 dx-pair">${card('Department performance', deptTbl, { ic: 'building', acts: P.k === 'month' ? '' : dMchip(P.label, 'dash') })}
    ${card('Recent activity', feedRows || dEmpty('Sales, payments and approvals show up here as they happen.', 'clock'), { ic: 'clock' })}</div>
    <div class="grid g2 dx-pair">${card('Approvals queue', apprRows || dEmpty('Nothing is waiting for a decision.', 'shield'), { ic: 'shield', acts: (pendAppr.length ? dMchip(pendAppr.length + ' waiting', 'lime') : dMchip('All clear', 'dash')) + '<a class="btn sm" href="#/approvals">Review all</a>' })}
    ${card('Plot allocation', donutChart(PLOT_STATUSES.map((s, k) => ({ l: PLOT_LABEL[s], v: pc[s] })), { center: String(PLOT_STATUSES.reduce((n, s) => n + (pc[s] || 0), 0)), sub: 'plots', size: 180 }), { ic: 'estate', acts: '<a class="btn sm" href="#/inventory/estates">Open</a>' })}</div>
    ${trend}${dashFilterCard()}
    <div class="grid g2">${card('Active projects', projRows || dEmpty('No projects are running right now.', 'clipboard'), { ic: 'clipboard', acts: '<a class="btn sm" href="#/work/projects">Open portfolio</a>' })}
    ${card('Pending payments', payRows || dEmpty('Every payment has been confirmed.', 'check'), { ic: 'coins', acts: (pays.length ? dMchip(pays.length + ' to confirm', 'lime') : '') + '<a class="btn sm" href="#/finance/confirm">See all</a>' })}</div>
    <div class="grid g3">${card('Receivables aging', dHrows(['0–30 days', '31–60 days', '61–90 days', '90+ days'].map((l, i) => ({ l, v: age[i], warn: i > 1 })), { fmt: moneyShort }), { ic: 'scale', acts: '<a class="btn sm" href="#/finance/collections">Open</a>' })}
    ${card('Sales funnel', dHrows(['New', 'Contacted', 'Inspection', 'Negotiation', 'Reserved', 'Won'].map(s => ({ l: s, v: funnel(s) }))), { ic: 'target', acts: '<a class="btn sm" href="#/crm/pipeline">Open CRM</a>' })}
    ${card('Lead sources', sources.length ? dHrows(sources, { tone: 'lime' }) : dEmpty('Leads will be grouped by where they came from.', 'share'), { ic: 'share', acts: '<a class="btn sm" href="#/crm/leads">Details</a>' })}</div></div>`;

  const side = `<div class="stack"><div class="acards2">${dAcard({ sq: true, ic: 'shield', title: 'Approvals', href: '#/approvals', chip: approvalCount() ? dMchip(approvalCount() + ' waiting', 'lime') : dMchip('All clear', 'dash') })}${dAcard({ sq: true, ic: 'chat', title: 'Tri-Connect', href: '#/chat', chip: chatUnread() ? dMchip(chatUnread() + ' unread', 'lime') : dMchip('Caught up', 'dash') })}</div>
    ${dAcard({ ic: 'coins', title: 'Receivables', desc: moneyShort(outstanding) + ' outstanding · ' + moneyShort(overdue) + ' overdue', href: '#/finance/collections', cls: 'dark' })}
    ${dAcard({ ic: 'estate', title: 'Property inventory', desc: pc.available + ' plots available · ' + pc.reserved + ' reserved', href: '#/inventory/estates' })}
    ${dAcard({ ic: 'headset', title: 'Open tickets', desc: tOpen + ' open · ' + tBreached + ' breached SLA', href: '#/cx/tickets' })}
    ${dAcard({ ic: 'users', title: 'Headcount', desc: att.in + ' of ' + att.total + ' clocked in today · ' + att.late + ' late', href: '#/hr/attendance' })}
    ${dAcard({ ic: 'cap', title: 'Learning', desc: 'Maximizing Chronos', href: '#/learning' })}</div>`;
  return `<div class="pg-dash pg-dash-exec"><div class="dx">${main}${side}</div></div>`;
}
/* The "This month" picker: which months the headline figures cover, and which equal span they are compared with. */
const DASH_PERIODS = [['month', 'This month'], ['last', 'Last month'], ['quarter', 'This quarter'], ['year', 'This year']];
function dashPeriod() {
  const k = DASH_PERIODS.some(p => p[0] === UI.dashPeriod) ? UI.dashPeriod : 'month'; const mo = +today().slice(5, 7);
  const span = (n, end, shift) => ({ months: Array.from({ length: n }, (_, i) => monthKey(addMonths(today(), end - (n - 1 - i)))), prev: Array.from({ length: n }, (_, i) => monthKey(addMonths(today(), end - (n - 1 - i) - shift))) });
  const o = { month: { ...span(1, 0, 1), short: 'this month', vs: 'vs last month' }, last: { ...span(1, -1, 1), short: 'last month', vs: 'vs the month before' },
    quarter: { ...span(((mo - 1) % 3) + 1, 0, 3), short: 'this quarter', vs: 'vs last quarter' }, year: { ...span(mo >= 7 ? mo - 6 : mo + 6, 0, 12), short: 'this year', vs: 'vs last year' } }[k];
  return { k, label: DASH_PERIODS.find(p => p[0] === k)[1], ...o };
}
const dashPeriodPicker = () => `<label class="chip dper">${icon('calendar', 'sm')}<select data-on="dash.period" aria-label="Period">${opts(DASH_PERIODS, dashPeriod().k)}</select></label>`;
ACT['dash.period'] = el => { UI.dashPeriod = el.value; render(); };
ACT['dash.range'] = el => { UI.dashRange = el.dataset.k || el.value; render(); };

/* "document.issued" -> "Document issued" */
const dHuman = s => { const t = String(s || '').replace(/[._]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
function dashSystem() {
  const users = DB.d.users.filter(u => u.co.includes(CO)); const wh = DB.q('tripayInbound'); const ob = DB.q('msgOutbox'); const au = DB.q('audit');
  const act = users.filter(u => !u.off); const noRole = users.filter(u => !(u.roles || []).length).length;
  const byRole = {}; users.forEach(u => (u.roles || []).forEach(r => { const k = ROLE_NAMES[r] || capWords(r); (byRole[k] = byRole[k] || { n: 0, on: 0 }).n++; if (!u.off) byRole[k].on++; }));
  const roleList = Object.entries(byRole).sort((a, b) => b[1].n - a[1].n).slice(0, 10);
  const bad = x => /fail|error|dead|bounce/i.test(String(x.status || ''));
  const failed = ob.filter(bad).length + wh.filter(bad).length;
  const tones = ['', 'dark', 'sage'];
  const when = ts => { const d = new Date(ts); return d.toDateString() === new Date().toDateString() ? fmtTime(ts) : ago(ts); };

  const tiles = `<div class="gt3">${tile({ ic: 'users', title: 'Active users', value: act.length, unit: '/ ' + users.length, pc: users.length ? pct(act.length, users.length) : null, caps: { v: act.length, max: users.length || 1 }, sub: users.length - act.length ? (users.length - act.length) + ' account' + (users.length - act.length > 1 ? 's are' : ' is') + ' switched off' : 'Every account is active', href: '#/admin/users' })}
    ${tile({ cls: 'lime', ic: 'key', title: 'Roles and access', value: roleList.length, unit: 'roles in use', sub: noRole ? dMchip(noRole + ' user' + (noRole > 1 ? 's have' : ' has') + ' no role') : dMchip('Every user has a role'), href: '#/admin/roles' })}
    ${dSumTile({ ic: 'warn', title: failed ? 'Needs your review' : 'All clear', big: failed, unit: failed === 1 ? 'alert' : 'alerts', text: failed ? 'Failed webhooks and messages that were not delivered.' : 'No failed webhooks or undelivered messages.', btn: { href: '#/admin/integrations', label: failed ? 'Review alerts' : 'Open integrations' } })}</div>`;

  const chart = card('Users by role', `<div class="row wrap" style="margin-bottom:10px;gap:10px"><div class="legend"><span><i style="background:var(--ever)"></i>People with each role</span></div><span class="sp"></span>${dMchip(act.length + ' of ' + users.length + ' active', 'dash')}</div>${roleList.length ? donutChart(roleList.map(r => ({ l: r[0], v: r[1].n })), { center: String(users.length), sub: 'users', size: 190 }) : dEmpty('Roles appear here once people are added.', 'users')}`, { ic: 'users', acts: '<a class="btn sm" href="#/admin/roles">Roles</a>' });

  const side = `<div class="stack"><div class="acards2">${dAcard({ sq: true, ic: 'user', title: 'Add user', href: '#/admin/users' })}${dAcard({ sq: true, ic: 'key', title: 'Create role', href: '#/admin/roles' })}</div>
    ${dAcard({ ic: 'shield', title: 'Approval chains', desc: 'Set who approves budgets, purchases and documents.', href: '#/admin/rules' })}
    ${dAcard({ ic: 'list', title: 'Audit log', desc: au.length + ' entries logged', href: '#/admin/audit' })}
    ${dAcard({ ic: 'link', title: 'Tri-Pay webhooks', desc: wh.length + ' received · signed and retried on failure', href: '#/admin/integrations' })}
    ${dAcard({ ic: 'mail', title: 'Outbox (email/SMS)', desc: ob.length + ' messages sent or queued', href: '#/admin/integrations' })}
    ${dAcard({ ic: 'layers', title: 'Data administration', desc: 'Backups, exports and retention.', href: '#/admin/data', cls: 'dark' })}</div>`;

  const events = au.slice(-6).reverse().map((a, i) => lrow({ ...(a.name === 'System' ? { ic: 'bolt' } : { lead: dLc(a.name) }), tone: tones[i % 3], title: esc(dHuman(a.action) + (a.entity ? ' · ' + dHuman(a.entity) : '')), sub: esc(a.name) + (a.detail ? ' · ' + esc(a.detail) : ''), time: when(a.ts), href: '#/admin/audit' })).join('');

  /* integration health: Tri-Pay from its inbound events, each message channel from the outbox */
  const rows = []; const last = a => a.length ? Math.max(...a.map(x => x.ts || 0)) : 0;
  rows.push({ n: 'Tri-Pay webhooks', ic: 'link', ts: last(wh), bad: wh.filter(bad).length, has: wh.length, none: 'Nothing received yet' });
  const ch = {}; ob.forEach(o => (ch[o.channel] = ch[o.channel] || []).push(o));
  const CH = { email: ['Email (SMTP)', 'mail'], sms: ['SMS gateway', 'phone'], whatsapp: ['WhatsApp Business', 'chat'] };
  Object.entries(ch).forEach(([k, a]) => rows.push({ n: (CH[k] || [capWords(k)])[0], ic: (CH[k] || [0, 'send'])[1], ts: last(a), bad: a.slice(-5).filter(bad).length, has: a.length, none: '' }));
  if (!Object.keys(ch).length) rows.push({ n: 'Email and SMS', ic: 'mail', ts: 0, bad: 0, has: 0, none: 'No messages sent yet' });
  const integ = rows.map((r, i) => lrow({ ic: r.ic, tone: tones[i % 3], title: esc(r.n), sub: r.ts ? 'Last activity ' + (when(r.ts)) : esc(r.none || 'Last sync never'), right: !r.has ? '<span class="pill mute nodot">Not connected</span>' : r.bad ? spill('Delayed', 'warn') : spill('Connected', 'ok'), href: '#/admin/integrations' })).join('');

  const msgSt = insCount(ob, o => capWords(o.status)), roleSt = insCount(users, u => (u.off ? 'Switched off' : 'Active'));
  const sysIns = insRow2([insCard('Messages by status', 'mail', insDonut(msgSt, ob.length, 'messages')), insCard('Users by status', 'users', insDonut(roleSt, users.length, 'users'))]);
  return `<div class="pg-dash pg-dash-sys"><div class="dx"><div class="stack">${tiles}${chart}${sysIns}</div>${side}</div>
    <div class="grid g2" style="margin-top:16px;align-items:start">${card('Recent audit events', events || dEmpty('Nothing has been logged yet.', 'list'), { ic: 'list', acts: '<a class="btn sm" href="#/admin/audit">View all</a>' })}${card('Integration health', integ, { ic: 'link', acts: '<a class="btn sm" href="#/admin/integrations">Manage</a>' })}</div></div>`;
}
