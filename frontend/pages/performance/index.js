'use strict';
/* ================= Performance ================= */
const PRF_TABS = () => { const t = [{ k: 'scorecards', l: 'Scorecards' }]; if (can('perf.manage')) t.push({ k: 'kpis', l: 'KPI library' }); t.push({ k: 'appraisals', l: 'Appraisals' }); if (can('perf.manage') || can('approve.team')) t.push({ k: 'alerts', l: 'Alerts' }); return t; };
const kpisFor = u => DB.q('kpis').filter(k => k.role === 'All staff' || k.role === u.title);
const kpiTarget = (k, m) => (k.targets && k.targets[m] != null) ? k.targets[m] : k.target;
function kpiEval(k, uid, m) { const a = kpiActual(k, uid, m); const t = kpiTarget(k, m); return { k, a, t, s: kpiStatus({ ...k, target: t }, a) }; }
const fmtKpi = (k, v) => v == null ? '—' : k.unit === '₦' ? moneyShort(v) : (Math.round(v * 10) / 10) + (k.unit === '%' ? '%' : k.unit === '/5' ? ' / 5' : '');
PAGES.performance = (parts, q) => {
  const tl = PRF_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : 'scorecards';
  let body = ''; if (tab === 'scorecards') body = prfScorecards(); else if (tab === 'kpis') body = prfKpis(); else if (tab === 'appraisals') body = prfAppraisals(); else if (tab === 'alerts') body = prfAlerts();
  return pageHead({ title: `Performance${pi('trophy', true)}scorecards`, sub: 'KPIs per role, pulled automatically from module data where possible' }) + tabs('performance', tl, tab) + body;
};
