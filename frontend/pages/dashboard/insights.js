'use strict';
/* Charts for the module pages. Each module's first page gets a row of three chart cards, drawn from records the page has already loaded.
   Cards in the row are the same height; their text wraps inside the card and never changes its size. */

const insMs = ms => (ms ? monthKey(isoDate(ms)) : '');
const insMon = k => monthLabel(k).replace(/ \d{4}$/, '');
const insCount = (rows, key) => { const c = {}; rows.forEach(r => { const k = key(r) || 'Other'; c[k] = (c[k] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([l, v]) => ({ l, v })); };
const insTop = (items, n) => { if (items.length <= n) return items; const top = items.slice(0, n - 1); return top.concat([{ l: 'Other', v: items.slice(n - 1).reduce((s, i) => s + i.v, 0) }]); };
const insCard = (title, ic, body, acts = '') => card(title, `<div class="ins-body">${body}</div>`, { ic, acts, cls: 'ins-card' });
const insRow2 = cards => `<div class="grid g2 ins">${cards.join('')}</div>`;
const insRow = cards => `<div class="grid g3 ins">${cards.join('')}</div>`;
const insDonut = (items, center, sub) => items.some(i => i.v) ? donutChart(items, { center: String(center), sub, size: 132 }) : dEmpty('Nothing to show yet.', 'trend');
const insBars = (items, opts) => items.length && items.some(i => i.v) ? dHrows(items, opts) : dEmpty('Nothing to show yet.', 'trend');
const insTrend = (keys, vals, opts = {}) => areaChart(vals, { labels: keys.map(insMon), h: 150, ...opts });
const insTotal = items => items.reduce((n, i) => n + i.v, 0);

const INS = {
  inventory(tab) {
    if (tab !== 'estates') return '';
    const pc = Stat.plots(), keys = Stat.months(6);
    const st = PLOT_STATUSES.map(s => ({ l: PLOT_LABEL[s], v: pc[s] || 0 }));
    const byEstate = DB.q('estates').map(e => { const ps = DB.q('plots').filter(p => p.estate === e.id); const sold = ps.filter(p => !['available', 'reserved'].includes(p.status)).length; return { l: e.name, v: ps.length ? Math.round(sold / ps.length * 100) : 0 }; }).sort((a, b) => b.v - a.v).slice(0, 6);
    return insRow([
      insCard('Plots by status', 'estate', insDonut(st, insTotal(st), 'plots')),
      insCard('Share sold by estate', 'chart', insBars(byEstate, { fmt: v => v + '%', tone: 'lime', max: 100 })),
      insCard('Sales value, six months', 'trend', insTrend(keys, keys.map(k => sum(Stat.sales(k), s => s.total)), { fmt: moneyShort }))]);
  },
  crm(tab) {
    if (tab !== 'pipeline') return '';
    const leads = DB.q('leads'), keys = Stat.months(6);
    const stages = LEAD_STAGES().map(s => ({ l: s, v: leads.filter(l => l.stage === s).length }));
    return insRow([
      insCard('Leads by stage', 'target', insDonut(stages.filter(s => s.v), insTotal(stages), 'leads')),
      insCard('Where leads come from', 'share', insBars(insTop(insCount(leads, l => l.source), 6), { tone: 'lime' })),
      insCard('New leads, six months', 'trend', insTrend(keys, keys.map(k => leads.filter(l => insMs(l.created) === k).length), { color: '#F27718' }))]);
  },
  finance(tab) {
    if (tab !== 'confirm') return '';
    const keys = Stat.months(6), pays = DB.q('payments').filter(p => p.status === 'confirmed');
    const meth = insTop(insCount(pays, p => p.method), 5), age = Stat.aging();
    return insRow([
      insCard('Collections, six months', 'coins', insTrend(keys, keys.map(k => Stat.collected(k)), { fmt: moneyShort })),
      insCard('How clients pay', 'wallet', insDonut(meth, pays.length, 'payments')),
      insCard('Receivables aging', 'scale', insBars(['0–30 days', '31–60 days', '61–90 days', '90+ days'].map((l, i) => ({ l, v: age[i], warn: i > 1 })), { fmt: moneyShort }))]);
  },
  accounting(tab) {
    if (tab !== 'accounts' && tab !== defaultAccTab()) return '';
    const js = DB.q('journals').filter(j => j.status === 'posted'), keys = Stat.months(6);
    const types = insCount(DB.q('accounts'), a => capWords(a.type));
    const src = insTop(insCount(js, j => capWords(String(j.source || 'manual').replace(/[-_]/g, ' '))), 5);
    return insRow([
      insCard('Accounts by type', 'list', insDonut(types, DB.q('accounts').length, 'accounts')),
      insCard('Where entries come from', 'layers', insBars(src, { tone: 'lime' })),
      insCard('Journals posted, six months', 'trend', insTrend(keys, keys.map(k => js.filter(j => monthKey(j.date) === k).length), { color: '#003D20' }))]);
  },
  hr(tab) {
    if (tab !== 'directory') return '';
    const act = DB.q('employees').filter(e => e.status === 'Active'), dn = Object.fromEntries(DB.q('depts').map(d => [d.id, d.name]));
    const dept = insTop(insCount(act, e => dn[e.deptId] || e.dept), 6), t = today(), days = Array.from({ length: 14 }, (_, i) => isoDate(new Date(Date.parse(t) - (13 - i) * 864e5)));
    const status = insCount(act, e => capWords(e.empStatus || 'confirmed'));
    return insRow([
      insCard('Staff by department', 'users', insDonut(dept, act.length, 'staff')),
      insCard('Employment status', 'badge', insBars(status, { tone: 'lime' })),
      insCard('Clock-ins, last 14 days', 'clock', areaChart(days.map(d => DB.q('attendance').filter(a => a.date === d).length), { labels: [fmtDate(days[0]).replace(/ \d{4}$/, ''), 'Today'], h: 150 }))]);
  },
  performance(tab) {
    if (tab !== 'scorecards') return '';
    const m = monthKey(today()); let g = 0, a = 0, r = 0; const byDept = {};
    coUsers().forEach(u => { const ks = typeof kpisFor === 'function' ? kpisFor(u) : []; ks.forEach(k => { const s = kpiStatus(k, kpiActual(k, u.id, m)).s; if (s === 'g') g++; else if (s === 'a') a++; else if (s === 'r') r++; if (s === 'g' || s === 'a' || s === 'r') { const d = byDept[u.dept || 'Other'] = byDept[u.dept || 'Other'] || { n: 0, g: 0 }; d.n++; if (s === 'g') d.g++; } }); });
    const bars = Object.entries(byDept).map(([l, d]) => ({ l, v: Math.round(d.g / d.n * 100) })).sort((x, y) => y.v - x.v).slice(0, 6);
    const kpiN = DB.q('kpis').length;
    return insRow([
      insCard('KPI status this month', 'trophy', insDonut([{ l: 'On track', v: g, c: '#008C38' }, { l: 'At risk', v: a, c: '#F27718' }, { l: 'Off track', v: r, c: '#D64545' }], g + a + r, 'KPIs')),
      insCard('On track by department', 'chart', insBars(bars, { fmt: v => v + '%', tone: 'lime', max: 100 })),
      insCard('KPIs in the library', 'list', `<div class="ins-big"><b>${kpiN}</b><span>${kpiN === 1 ? 'KPI is' : 'KPIs are'} set up for roles and departments.</span></div>`)]);
  },
  learning(tab) {
    if (tab !== 'mine') return '';
    const as = DB.q('assignments'), ev = DB.q('events'), sub = sum(as, x => x.submittedCount || 0), total = sum(as, x => x.cohort || 0);
    return insRow([
      insCard('Assignments handed in', 'clipboard', insDonut([{ l: 'Handed in', v: sub, c: '#008C38' }, { l: 'Still to hand in', v: Math.max(total - sub, 0), c: '#CBFFB5' }], total ? Math.round(sub / total * 100) + '%' : '0%', 'of cohort')),
      insCard('Programme content', 'cap', insBars(DB.q('programmes').map(p => ({ l: p.name, v: (p.nSessions || 0) + (p.nAssignments || 0) + (p.nAssessments || 0) })), { tone: 'lime' })),
      insCard('Session attendance', 'users', insBars(ev.slice(0, 6).map(e => ({ l: e.title, v: e.attended || 0 })), {}))]);
  },
  work(tab) {
    if (tab !== 'tasks' && tab !== 'board') return '';
    const ts = visibleTasks(), t = today(), open = ts.filter(x => x.status !== 'done');
    const st = insCount(ts, x => capWords(String(x.status).replace('_', ' ')));
    const wk = Array.from({ length: 6 }, (_, i) => { const a = Date.parse(t) + i * 7 * 864e5, b = a + 7 * 864e5; return open.filter(x => x.due && Date.parse(x.due) >= a && Date.parse(x.due) < b).length; });
    return insRow([
      insCard('Tasks by status', 'clipboard', insDonut(st, ts.length, 'tasks')),
      insCard('Open tasks by priority', 'flag', insBars(insCount(open, x => x.priority), { tone: 'lime' })),
      insCard('Due in the next six weeks', 'calendar', areaChart(wk, { labels: ['This week', '', '', '', '', '+5 wks'], h: 150, color: '#F27718' }))]);
  },
  cx(tab) {
    if (tab !== 'clients' && tab !== 'tickets') return '';
    const ts = DB.q('tickets'), keys = Stat.months(6);
    return insRow([
      insCard('Tickets by status', 'headset', insDonut(insCount(ts, x => x.status), ts.length, 'tickets')),
      insCard('By category', 'list', insBars(insCount(ts, x => x.category), { tone: 'lime' })),
      insCard('New tickets, six months', 'trend', insTrend(keys, keys.map(k => ts.filter(x => insMs(x.created) === k).length), { color: '#F27718' }))]);
  },
  realtors(tab) {
    if (tab !== 'pipeline') return '';
    const rs = DB.q('realtors'), keys = Stat.months(6);
    return insRow([
      insCard('Realtors by stage', 'share', insDonut(insTop(insCount(rs, r => r.stage), 6), rs.length, 'realtors')),
      insCard('Where they heard of us', 'chart', insBars(insTop(insCount(rs, r => r.source), 6), { tone: 'lime' })),
      insCard('New realtors, six months', 'trend', insTrend(keys, keys.map(k => rs.filter(r => insMs(r.created) === k).length)))]);
  },
  reports(tab) {
    if (tab !== 'submissions') return '';
    const rs = DB.q('reports'), sent = rs.filter(r => r.submittedAt), late = sent.filter(r => r.lateFlag).length, od = rs.filter(r => !r.submittedAt && r.overdue).length;
    return insRow([
      insCard('On time or late', 'clock', insDonut([{ l: 'On time', v: sent.length - late, c: '#008C38' }, { l: 'Late', v: late, c: '#F27718' }, { l: 'Overdue', v: od, c: '#D64545' }], sent.length, 'handed in')),
      insCard('Reports by department', 'building', insBars(insTop(insCount(rs, r => r.dept), 6), { tone: 'lime' })),
      insCard('Reports by status', 'file', insBars(insCount(rs, r => r.status), {}))]);
  },
  library(tab) {
    const all = DB.q('library');
    return insRow([
      insCard('Documents by category', 'file', insDonut(insTop(insCount(all, d => d.category), 6), all.length, 'documents')),
      insCard('Who shares documents', 'users', insBars(insTop(insCount(all, d => d.ownerName), 6), { tone: 'lime' })),
      insCard('Who can open them', 'share', insBars(insCount(all, d => capWords(d.access)), {}))]);
  },
};
/* The row for a module's page; empty on pages that have no chart row. */
function insStrip(mod, tab) { try { const f = INS[mod]; return f ? (f(tab) || '') : ''; } catch (e) { console.warn('insights', mod, e); return ''; } }

/* The records each chart row reads, on top of what the page already loads. */
const INS_NEEDS = { inventory: ['sales', 'plots', 'estates'], crm: ['sales', 'leads'], finance: ['sales', 'payments'], accounting: ['journals', 'accounts'], hr: ['employees', 'depts', 'attendance'], performance: ['kpis', 'kpiVals'], learning: ['assignments', 'events', 'programmes'], work: ['tasks'], cx: ['tickets'], realtors: ['realtors'], reports: ['reports'], library: ['library'] };
function insNeeds(mod, parts) { return INS[mod] && INS_NEEDS[mod] ? INS_NEEDS[mod] : []; }
