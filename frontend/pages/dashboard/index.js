'use strict';
/* Dashboards (M-DSH), My work (OPS-04) and the approvals inbox (PLT-01) */

const Stat = {
  months(n) { const out = []; for (let i = n - 1; i >= 0; i--) out.push(monthKey(addMonths(today(), -i))); return out; },
  sales(m) { return DB.q('sales').filter(s => !['revoked', 'expired'].includes(s.status) && monthKey(s.date) === m); },
  collected(m) { return sum(DB.q('payments').filter(p => p.status === 'confirmed' && monthKey(p.date) === m), p => p.amount); },
  due(m) { return sum(DB.q('sales').filter(s => !['revoked', 'expired'].includes(s.status)), s => sum((s.schedule || []).filter(r => monthKey(r.due) === m), r => r.amount)); },
  receivables() { const x = dashX(); if (x) return naira(sum(Object.values(x.receivables.buckets || {}), b => Number(b.total_kobo))); return sum(DB.q('sales').filter(s => ['active', 'pending'].includes(s.status)), s => saleBalance(s)); },
  aging() { const x = dashX(); if (x) { const b = x.receivables.buckets || {}; return ['0_30', '31_60', '61_90', '90_plus'].map(k => naira(b[k] ? b[k].total_kobo : 0)); } const b = [0, 0, 0, 0]; let od = []; try { od = overdueItems() || []; } catch (e) { console.warn(e); } od.forEach(o => { b[o.days <= 30 ? 0 : o.days <= 60 ? 1 : o.days <= 90 ? 2 : 3] += o.out; }); return b; },
  plots() { const c = {}; PLOT_STATUSES.forEach(s => c[s] = 0); DB.q('plots').forEach(p => { c[p.status] = (c[p.status] || 0) + 1; }); return c; },
  pendingPay() { return DB.q('payments').filter(p => ['pending', 'awaiting second'].includes(p.status)); },
  attendanceToday() { const t = today(); const a = DB.q('attendance').filter(x => x.date === t); return { in: a.length, total: DB.q('employees').filter(e => e.status === 'Active' && e.userId !== 'u_aud').length, late: a.filter(x => x.late).length }; },
  medianReceiptMin() { const a = DB.q('payments').filter(p => p.status === 'confirmed' && p.confirmedAt && p.ts).map(p => (p.confirmedAt - p.ts) / 60000).sort((x, y) => x - y); return a.length ? Math.round(a[Math.floor(a.length / 2)]) : 0; }
};

const DASH_TABS = () => { const r = me().role; const t = []; if (['groupexec', 'companyexec', 'auditor', 'superadmin'].includes(r)) t.push({ k: 'exec', l: r === 'superadmin' ? 'System' : 'Executive' }); if (['hod', 'finance', 'hr'].includes(r) || isExec()) t.push({ k: 'dept', l: 'Department' }); t.push({ k: 'me', l: 'Personal' }); return t; };

PAGES.dashboard = (parts) => {
  const tabsL = DASH_TABS(); const cur = parts[0] && tabsL.find(t => t.k === parts[0]) ? parts[0] : tabsL[0].k; const u = me();
  const hello = `Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${esc(u.name.split(' ')[0])}`; const title = cur === 'exec' ? hello : cur === 'dept' ? `Managing${pi('users')}your team and work` : `Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${esc(u.name.split(' ')[0])}`;
  const acts = (cur === 'exec' && u.role !== 'superadmin' ? dashPeriodPicker() : '') + `<a class="iconbtn" href="#/profile" aria-label="Settings">${icon('settings')}</a>${approvalCount() ? `<a class="btn primary" href="#/approvals">${icon('shield', 'sm')} ${approvalCount()} waiting for you</a>` : (can('fin.confirm') ? `<a class="btn primary" href="#/finance/confirm">${icon('check', 'sm')} Confirm payments</a>` : `<a class="btn primary" href="#/mywork">${icon('check', 'sm')} Open my work</a>`)}`;
  return pageHead({ title, sub: (cur === 'dept' ? esc(company().name) + ' · ' : 'Your organisation at a glance · ') + fiscalYear().label + ' · ' + fmtDate(today()), acts }) + (tabsL.length > 1 ? tabs('dashboard', tabsL, cur) : '') + (cur === 'exec' ? (u.role === 'superadmin' ? dashSystem() : dashExec()) : cur === 'dept' ? dashDept() : dashMe());
};
