'use strict';
/* ================= Departmental reporting ================= */
const RPT_TYPES = ['Weekly', 'Monthly', 'Annual'];
const RPT_FIGS = {
  Sales: (a, b) => [['Sales closed', Stat.sales(monthKey(b)).length], ['Sales value (₦)', sum(DB.q('sales').filter(s => s.date >= a && s.date <= b && !['revoked', 'expired'].includes(s.status)), s => s.total)], ['New leads', DB.q('leads').filter(l => isoDate(l.created) >= a && isoDate(l.created) <= b).length], ['Inspections held', DB.q('inspections').filter(i => i.date >= a && i.date <= b && i.status === 'Completed').length]],
  Finance: (a, b) => [['Payments confirmed (₦)', sum(DB.q('payments').filter(p => p.status === 'confirmed' && p.date >= a && p.date <= b), p => p.amount)], ['Overdue receivables (₦)', sum(overdueItems(), o => o.out)], ['Expenses approved (₦)', sum(DB.q('expenses').filter(e => ['approved', 'paid'].includes(e.status) && e.date >= a && e.date <= b), e => e.amount)]],
  Operations: (a, b) => [['Plots documented', DB.q('plots').filter(p => p.status === 'documented').length], ['Plots awaiting documents', DB.q('plots').filter(p => p.status === 'paid').length], ['Site inspections', DB.q('inspections').filter(i => i.date >= a && i.date <= b).length]],
  'Customer Experience': (a, b) => [['Tickets opened', DB.q('tickets').filter(t => isoDate(t.created) >= a && isoDate(t.created) <= b).length], ['Tickets resolved', DB.q('tickets').filter(t => t.resolvedAt && isoDate(t.resolvedAt) >= a && isoDate(t.resolvedAt) <= b).length], ['Open SLA breaches', DB.q('tickets').filter(t => t.breached && !t.resolvedAt).length]],
  'Realtors Development': (a, b) => [['Realtors registered', DB.q('realtors').filter(r => isoDate(r.created) >= a && isoDate(r.created) <= b).length], ['Inducted', DB.q('realtors').filter(r => r.inductedAt && isoDate(r.inductedAt) >= a && isoDate(r.inductedAt) <= b).length], ['Active pipeline', DB.q('realtors').filter(r => !['Inactive', 'Exited'].includes(r.stage)).length]],
  HR: (a, b) => [['Headcount', DB.q('employees').filter(e => e.status === 'Active').length], ['Leave days taken', sum(DB.q('leaves').filter(l => l.status === 'approved' && l.from >= a && l.from <= b), l => l.days)], ['Late clock-ins', DB.q('attendance').filter(x => x.date >= a && x.date <= b && x.late).length]],
  Marketing: (a, b) => [['Leads generated', DB.q('leads').filter(l => isoDate(l.created) >= a && isoDate(l.created) <= b).length], ['Campaign spend (₦)', sum(DB.q('campaigns'), c => c.spend)]]
};
const rptRange = r => { const a = r.period; return r.type === 'Weekly' ? [a, addDays(a, 6)] : r.type === 'Monthly' ? [a, addDays(addMonths(a, 1), -1)] : [a, addDays(addMonths(a, 12), -1)]; };
const rptDeadline = (type, period) => type === 'Weekly' ? addDays(period, 8) : type === 'Monthly' ? addDays(addMonths(period, 1), 4) : addDays(addMonths(period, 12), 30);
const RPT_TABS = () => [{ k: 'submissions', l: 'Submissions' }, { k: 'review', l: 'To review', n: DB.q('reports').filter(r => r.status === 'Submitted' && canReview(r)).length || '' }, { k: 'digest', l: 'Executive digest' }];
const canReview = r => r.by !== SESS.uid && (can('approve.any') || (can('rpt.review') && (me().role === 'hr' || deptHead(r.dept) === SESS.uid || (userById(r.by)?.manager === SESS.uid))));
PAGES.reports = (parts, q) => {
  const tab = parts[0] || 'submissions'; if (tab === 'form') return reportForm(parts[1]);
  let body = ''; if (tab === 'submissions') body = rptSubmissions(); else if (tab === 'review') body = rptReview(); else if (tab === 'digest') body = rptDigest();
  const late = DB.q('reports').filter(r => r.submittedAt && isoDate(r.submittedAt) > r.deadline).length;
  return pageHead({ title: `Departmental${pi('file', true)}reports`, sub: `On-time submission rate ${pct(DB.q('reports').filter(r => r.submittedAt).length - late, DB.q('reports').filter(r => r.submittedAt).length)}% (target 90%)`, acts: `<button class="btn primary" data-act="rpt.new">${icon('plus', 'sm')} Start a report</button>` }) + tabs('reports', RPT_TABS(), tab) + body;
};
