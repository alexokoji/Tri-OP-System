'use strict';
/* ================= Performance ================= */
const PRF_TABS = () => withForms(PRF_TABS_BASE());
const PRF_TABS_BASE = () => { const t = [{ k: 'scorecards', l: 'Scorecards' }]; if (can('perf.manage')) t.push({ k: 'kpis', l: 'KPI Library' }); t.push({ k: 'appraisals', l: 'Appraisals' }); if (can('perf.manage') || can('approve.team')) t.push({ k: 'alerts', l: 'Alerts' }); return t; };
const kpisFor = u => { const rs = new Set([...(u.roles || []), '*']); const m = monthKey(today()); return DB.q('kpis').filter(k => k.assignments.some(a => rs.has(a.role))).map(k => { const v = DB.q('kpiVals').find(x => x.kpi === k.id && x.userId === u.id && x.month === m); const as = k.assignments.filter(a => rs.has(a.role)); return { ...k, target: v ? v.target : (as.find(a => a.role !== '*') || as[0]).target }; }); };
const kpiTarget = (k, m) => (k.targets && k.targets[m] != null) ? k.targets[m] : k.target;
function kpiEval(k, uid, m) { const row = DB.q('kpiVals').find(x => x.kpi === k.id && x.userId === uid && x.month === m); const a = row ? row.value : null; return { k, a, t: row ? row.target : kpiTarget(k, m), s: row ? kpiStatus(k, a, row) : kpiStatus(k, null) }; }
const fmtKpi = (k, v) => v == null ? '—' : k.unit === '₦' ? moneyShort(v) : (Math.round(v * 10) / 10) + (k.unit === '%' ? '%' : k.unit === '/5' ? ' / 5' : k.unit === 'min' ? ' min' : k.unit === 'h' ? ' h' : '');
PAGES.performance = (parts, q) => {
  const tl = PRF_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : 'scorecards';
  let body = ''; if (tab === 'scorecards') body = prfScorecards(); else if (tab === 'kpis') body = prfKpis(); else if (tab === 'appraisals') body = prfAppraisals(); else if (tab === 'alerts') body = prfAlerts();
  return pplPage('pg-prf pg-prf-' + tab, pageHead({ title: `Performance${pi('trophy', true)}scorecards`, sub: 'KPIs per role, pulled automatically from module data where possible' }) + seg(tl, tab, { base: 'performance' }) + insStrip('performance', tab) + body);
};
