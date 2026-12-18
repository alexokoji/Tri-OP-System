'use strict';
/* Executive dashboard (follows the Figma MD Overview) and the System dashboard (follows the Super Admin Dashboard) */
function dashExec() {
  /* headline figures from GET /dashboards/executive when the role may see it; otherwise from the loaded records */
  const X = dashX(); const m = monthKey(today()); const ms = Stat.sales(m); const sv = X ? naira(X.sales_this_month.value_kobo) : sum(ms, s => s.total); const nSales = X ? X.sales_this_month.n : ms.length; const tgt = DB.q('targets').find(t => t.userId === 'team' && t.month === m); const col = X ? naira(X.collections_this_month.total_kobo) : Stat.collected(m), due = Math.max(Stat.due(m), 1);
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

  const tiles = `<div class="gt3">${tile({ ic: 'coins', title: 'Sales this month', value: moneyShort(sv), unit: tgt ? '/ ' + moneyShort(tgt.value) : '', pc: tgt ? pct(sv, tgt.value) : null, caps: { v: sv, max: tgt ? tgt.value : sv || 1 }, sub: dMchip(nSales + ' sales closed') + (tgt ? ' ' + dMchip(pct(sv, tgt.value) + '% of target', 'lime') : ''), href: '#/crm/sales' })}
    ${tile({ cls: 'lime', ic: 'estate', title: 'Properties sold', value: nSales, unit: tgt && tgt.count ? '/ ' + tgt.count + ' target' : 'this month', caps: { v: nSales, max: tgt && tgt.count ? tgt.count : nSales || 1 }, sub: pc.available + ' plots still available', href: '#/inventory/estates' })}
    ${dSumTile({ ic: 'sparkle', title: 'Summary', text: `Collections are ${pct(col, due)}% of what is due this month${approvalCount() ? ' and ' + approvalCount() + ' approval' + (approvalCount() > 1 ? 's are' : ' is') + ' waiting for you' : ''}.`, rows: [['Collected', moneyShort(col)], ['Outstanding', moneyShort(outstanding)]], btn: { href: '#/finance/collections', label: 'Open collections' } })}</div>`;

  const chart = card('Statistics', `<div class="row wrap" style="margin-bottom:10px;gap:10px"><div class="legend"><span><i style="background:var(--fill-2);box-shadow:inset 0 0 0 1px var(--line-strong)"></i>Due</span><span><i style="background:var(--lawn)"></i>Collected</span></div><span class="sp"></span>${dMchip('Dashed bars are upcoming months', 'dash')}</div>${pillBars({ labels: all.map(k => monthLabel(k).split(' ')[0]), a: dueA, b: colA, fmt: moneyShort, cur: range - 1, hl: range - 1, ghost: [range, range + 1] })}`, { ic: 'trend', acts: seg([{ k: 3, l: '3 months' }, { k: 6, l: '6 months' }, { k: 12, l: '12 months' }], range, { act: 'dash.range' }) });

  const apprRows = pendAppr.slice(0, 5).map((a, i) => lrow({ av: userName(a.requester), title: esc(a.title), sub: esc(APPROVAL_LABEL[a.type] || a.type) + ' · from ' + esc(userName(a.requester)) + ' · ' + ago(a.ts), right: a.amount ? moneyShort(a.amount) : (canDecide(a) ? spill('Your turn', 'warn') : ''), href: '#/approvals' })).join('');
  const projRows = projs.slice(0, 5).map((p, i) => lrow({ lead: dLc(p.name), tone: tones[i % 3], title: esc(p.name), sub: esc(userName(p.owner)) + ' · ' + (p.nTasks ? Math.round(p.nDone / p.nTasks * 100) + '% complete' : 'No tasks yet'), right: spill(p.status), href: '#/work/projects' })).join('');
  const payRows = pays.slice(0, 5).map((p, i) => lrow({ lead: dLc(p.clientName), tone: tones[i % 3], title: esc(p.clientName || p.saleNo), sub: esc(p.saleNo || '') + ' · ' + esc(p.method) + ' · ' + fmtDate(p.date), right: `${moneyShort(p.amount)}<small>${esc(capWords(p.status))}</small>`, href: '#/finance/confirm' })).join('');

  const trendKeys = Stat.months(6), salesTrend = trendKeys.map(k => sum(Stat.sales(k), x => x.total)), colTrend = trendKeys.map(k => Stat.collected(k));
  const trend = `<div class="grid g2">${card('Sales over six months', areaChart(salesTrend, { labels: trendKeys.map(k => monthLabel(k).replace(/ \d{4}$/, '')), fmt: moneyShort }), { ic: 'trend' })}${card('Collections over six months', areaChart(colTrend, { labels: trendKeys.map(k => monthLabel(k).replace(/ \d{4}$/, '')), fmt: moneyShort, color: '#F27718' }), { ic: 'coins' })}</div>`;
  const main = `<div class="stack">${tiles}${chart}${trend}${dashFilterCard()}
    <div class="grid g2">${card('Pending approvals', apprRows || dEmpty('Nothing is waiting for a decision.', 'shield'), { ic: 'shield', acts: (pendAppr.length ? dMchip(pendAppr.length + ' waiting', 'lime') : dMchip('All clear', 'dash')) + '<a class="btn sm" href="#/approvals">Review all</a>' })}
    ${card('Active projects', projRows || dEmpty('No projects are running right now.', 'clipboard'), { ic: 'clipboard', acts: '<a class="btn sm" href="#/work/projects">Open portfolio</a>' })}</div>
    <div class="grid g2">${card('Pending payments', payRows || dEmpty('Every payment has been confirmed.', 'check'), { ic: 'coins', acts: (pays.length ? dMchip(pays.length + ' to confirm', 'lime') : '') + '<a class="btn sm" href="#/finance/confirm">See all</a>' })}
    ${card('Receivables aging', dHrows(['0–30 days', '31–60 days', '61–90 days', '90+ days'].map((l, i) => ({ l, v: age[i], warn: i > 1 })), { fmt: moneyShort }), { ic: 'scale', acts: '<a class="btn sm" href="#/finance/collections">Open</a>' })}</div>
    <div class="grid g2">${card('Sales funnel', dHrows(['New', 'Contacted', 'Inspection', 'Negotiation', 'Reserved', 'Won'].map(s => ({ l: s, v: funnel(s) }))), { ic: 'target', acts: '<a class="btn sm" href="#/crm/pipeline">Open CRM</a>' })}
    ${card('Lead sources', sources.length ? dHrows(sources, { tone: 'lime' }) : dEmpty('Leads will be grouped by where they came from.', 'share'), { ic: 'share', acts: '<a class="btn sm" href="#/crm/leads">Details</a>' })}</div>
    ${card('Inventory', donutChart(PLOT_STATUSES.map((s, k) => ({ l: PLOT_LABEL[s], v: pc[s] })), { center: String(PLOT_STATUSES.reduce((n, s) => n + (pc[s] || 0), 0)), sub: 'plots' }), { ic: 'estate', acts: '<a class="btn sm" href="#/inventory/estates">Open</a>' })}</div>`;

  const side = `<div class="stack"><div class="acards2">${dAcard({ sq: true, ic: 'shield', title: 'Approvals', href: '#/approvals', chip: approvalCount() ? dMchip(approvalCount() + ' waiting', 'lime') : dMchip('All clear', 'dash') })}${dAcard({ sq: true, ic: 'chat', title: 'Tri-Connect', href: '#/chat', chip: chatUnread() ? dMchip(chatUnread() + ' unread', 'lime') : dMchip('Caught up', 'dash') })}</div>
    ${dAcard({ ic: 'coins', title: 'Receivables', desc: moneyShort(outstanding) + ' outstanding · ' + moneyShort(overdue) + ' overdue', href: '#/finance/collections', cls: 'dark' })}
    ${dAcard({ ic: 'estate', title: 'Property inventory', desc: pc.available + ' plots available · ' + pc.reserved + ' reserved', href: '#/inventory/estates' })}
    ${dAcard({ ic: 'headset', title: 'Open tickets', desc: tOpen + ' open · ' + tBreached + ' breached SLA', href: '#/cx/tickets' })}
    ${dAcard({ ic: 'users', title: 'Headcount', desc: att.in + ' of ' + att.total + ' clocked in today · ' + att.late + ' late', href: '#/hr/attendance' })}
    ${dAcard({ ic: 'cap', title: 'Learning', desc: 'Maximizing Chronos', href: '#/learning' })}</div>`;
  return `<div class="pg-dash pg-dash-exec"><div class="dx">${main}${side}</div></div>`;
}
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

  const chart = card('Users by role', `<div class="row wrap" style="margin-bottom:10px;gap:10px"><div class="legend"><span><i style="background:var(--ever)"></i>People with the role</span><span><i style="background:var(--lawn)"></i>Active</span></div><span class="sp"></span>${dMchip(act.length + ' of ' + users.length + ' active', 'dash')}</div>${roleList.length ? pillBars({ labels: roleList.map(r => r[0]), a: roleList.map(r => r[1].n), b: roleList.map(r => r[1].on), fmt: v => Math.round(v), max: Math.ceil(Math.max(...roleList.map(r => r[1].n), 1) / 5) * 5 }) : dEmpty('Roles appear here once people are added.', 'users')}`, { ic: 'users', acts: '<a class="btn sm" href="#/admin/roles">Roles</a>' });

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
