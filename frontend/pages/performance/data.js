'use strict';
/* performance: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions.
   Scorecards are calculated by the server: kpiVals holds the scorecard lines it returned (actual, target and status per KPI). */

const KPI_UNIT_IN = { count: '', percent: '%', kobo: '₦', score: '/5', minutes: 'min', hours: 'h' };
const KPI_UNIT_OUT = { '': 'count', '%': 'percent', '₦': 'kobo', '/5': 'score', min: 'minutes', h: 'hours' };
const kpiIn = (unit, v) => v == null ? null : unit === 'kobo' ? naira(v) : Number(v);      // API value -> screen value
const kpiOut = (unit, v) => unit === '₦' || unit === 'kobo' ? kobo(v) : Number(v);         // screen value -> API value
const KPI_ST = { green: { s: 'g', l: 'On track' }, amber: { s: 'a', l: 'At risk' }, red: { s: 'r', l: 'Off track' }, early: { s: 'mute', l: 'Too early to judge' }, no_target: { s: 'mute', l: 'No target' }, no_data: { s: 'mute', l: 'No data' } };
let PRF_PROVIDERS = {};   // data source key -> label (people who run the library)
let PRF_KEYS = [];        // every KPI key, active or not
const PRF = { cards: {}, overview: null };
const prfKey = (u, m) => u + '|' + m;
const kpiRoleLabel = r => r === '*' ? 'All staff' : (DB.get('roles', r)?.name || capWords(r));
const kpiSrcLabel = k => (k.source === 'manual' ? 'Manual entry' : (PRF_PROVIDERS[k.source] || k.description || capWords(k.source))).replace(' (₦, in kobo)', ' (₦)');

COLL.kpis = async () => {
  const [lib, prov] = await Promise.all([API.list('/performance/library'), perm('performance', 'manage') ? API.list('/performance/providers') : []]);
  prov.forEach(p => { PRF_PROVIDERS[p.key] = p.label; }); PRF_KEYS = lib.map(k => k.key);
  return lib.filter(k => k.active).map(k => {
    const as = (k.assignments || []).map(a => ({ role: a.role_key, weight: a.weight, target: kpiIn(k.unit, a.default_target) }));
    return { id: k.id, key: k.key, name: k.name, description: k.description || '', source: k.provider || 'manual', unit: KPI_UNIT_IN[k.unit] ?? '', apiUnit: k.unit, dir: k.direction === 'lower_better' ? 'low' : 'high',
      assignments: as, role: as.length ? as.map(a => kpiRoleLabel(a.role)).join(', ') : '—', target: as.length ? as[0].target : null, targets: {} };
  });
};

/* The signed-in person's scorecard this month, plus the one chosen on the scorecards tab (and everyone in scope at a glance there). */
COLL.kpiVals = async () => {
  const m0 = monthKey(today()); const want = [[SESS.uid, m0]]; const onPage = ROUTE.parts[0] === 'performance';
  const sel = [UI.prfUser || SESS.uid, UI.prfMonth || m0]; if (onPage && prfKey(...sel) !== prfKey(...want[0])) want.push(sel);
  if (onPage) { const pv = [sel[0], monthKey(addMonths(sel[1] + '-01', -1))]; if (!want.some(w => prfKey(...w) === prfKey(...pv))) want.push(pv); }   // last month's card, for the lines under the figures
  const [ov, ...cards] = await Promise.all([onPage ? API.maybe('/performance/overview', { period: sel[1] }) : null, ...want.map(([u, m]) => API.maybe('/performance/scorecard', { user_id: u, period: m }))]);
  PRF.overview = ov; PRF.cards = {}; const rows = [];
  cards.forEach((c, i) => { if (!c) return; const [u, m] = want[i]; PRF.cards[prfKey(u, m)] = c;
    c.items.forEach(it => rows.push({ id: it.kpi_id + ':' + u + ':' + m, kpi: it.kpi_id, key: it.key, name: it.name, userId: u, month: m, unit: KPI_UNIT_IN[it.unit] ?? '', apiUnit: it.unit, manual: it.manual, weight: it.weight,
      value: kpiIn(it.unit, it.actual), target: kpiIn(it.unit, it.target), expected: kpiIn(it.unit, it.expected), pct: it.achievement_pct, status: it.status })); });
  return rows;
};

/* Underperformance and missed-deadline alerts raised by the server (screen-only collection). */
COLL.perfAlerts = async () => (await API.list('/performance/alerts')).map(a => {
  const d = a.detail || {};
  const text = a.kind === 'missed_deadlines' ? d.overdue_tasks + ' overdue tasks' : a.kpi ? a.kpi + ': ' + (d.achievement_pct != null ? d.achievement_pct + '% of where they should be by now' : 'behind target') : 'Overall score ' + d.overall_score + '% of target';
  return { id: a.id, userId: a.user_id, name: a.person, kind: a.kind === 'missed_deadlines' ? 'Missed deadlines' : 'Underperformance', text, mgr: a.notified || '—', period: a.period, created: ms(a.created_at), ackAt: ms(a.acknowledged_at) };
});

/* Sales targets per officer and month, in the shape the dashboards and CRM screens use ({ userId, month, count, value }; userId 'team' is the whole team). */
COLL.targets = async () => {
  const months = [0, 1, 2, 3, 4, 5].map(i => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); return isoDate(d).slice(0, 7); });
  const lists = await Promise.all(months.map(m => API.list('/performance/targets', { period: m })));
  const out = [];
  lists.forEach((rows, i) => { const m = months[i]; const by = {}; let deptValue = 0, deptCount = 0;
    rows.filter(r => ['sales_value', 'sales_count'].includes(r.kpi_key)).forEach(r => {
      if (!r.user_id) { if (r.kpi_key === 'sales_value') deptValue += naira(r.target_value); else deptCount += Number(r.target_value); return; }
      const t = by[r.user_id] = by[r.user_id] || { id: 'tgt_' + r.user_id + '_' + m, userId: r.user_id, month: m, count: 0, value: 0 };
      if (r.kpi_key === 'sales_value') t.value = naira(r.target_value); else t.count = Number(r.target_value);
    });
    const us = Object.values(by); out.push(...us);
    if (us.length || deptValue || deptCount) out.push({ id: 'tgt_team_' + m, userId: 'team', month: m, value: deptValue || sum(us, t => t.value), count: deptCount || sum(us, t => t.count) });
  });
  return out;
};

/* Appraisals (PRF-03): one row per person per cycle, as the server shows them to this person (the manager's rating stays hidden from the person until calibration). */
const APR_ST_IN = { pending: 'Pending', self_submitted: 'Self-review submitted', manager_done: 'Manager review done', calibrated: 'Calibrated' };
COLL.appraisals = async () => (await API.list('/performance/appraisals')).map(a => ({
  id: a.id, userId: a.user_id, cycleId: a.cycle_id, cycle: a.cycle, cycleOpen: a.cycle_status === 'open', status: APR_ST_IN[a.status] || capWords(a.status), apiStatus: a.status, mgrId: a.manager_id || '',
  mgrName: a.manager || '', rating: a.manager_rating, selfRating: a.self_rating, final: a.final_rating, overdue: !!a.overdue, periodStart: day(a.period_start), periodEnd: day(a.period_end),
  selfDue: day(a.self_due), managerDue: day(a.manager_due), calibrationDue: day(a.calibration_due), name: a.person, dept: a.department || '',
}));
COLL.apprCycles = async () => (await API.list('/performance/appraisal-cycles')).map(c => ({
  id: c.id, name: c.name, description: c.description || '', start: day(c.period_start), end: day(c.period_end), selfDue: day(c.self_due), managerDue: day(c.manager_due), calibrationDue: day(c.calibration_due),
  open: c.status === 'open', n: c.participants, pending: c.pending, selfSubmitted: c.self_submitted, managerDone: c.manager_done, calibrated: c.calibrated,
}));
const APRX = {};   // appraisal details fetched when a drawer opens

NEEDS.performance = (parts) => { const t = parts[0] || 'scorecards'; return ['kpis', ...(t === 'scorecards' ? ['kpiVals'] : t === 'alerts' ? ['perfAlerts'] : t === 'appraisals' ? ['appraisals', 'apprCycles'] : [])]; };

/* Engine overrides: actuals and traffic lights come from the server's scorecards. */
function kpiActual(k, userId, month) { const v = DB.q('kpiVals').find(x => x.kpi === k.id && x.userId === userId && x.month === month); return v ? v.value : null; }
function kpiStatus(k, actual, row) {
  row = row || DB.q('kpiVals').find(x => x.kpi === k.id && actual != null && x.value === actual);
  if (row) return { ...(KPI_ST[row.status] || KPI_ST.no_data), r: row.pct == null ? null : row.pct / 100 };
  return { s: 'mute', l: 'No data', r: null };
}
