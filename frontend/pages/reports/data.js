'use strict';
/* reports: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions.
   Reports are raised by the server from templates each period; the form's sections come from the report's template. */

const RPT_ST_IN = { due: 'Draft', draft: 'Draft', submitted: 'Submitted', accepted: 'Accepted', returned: 'Returned' };
const FU_ST = { done: 'done', in_progress: 'in progress', blocked: 'blocked', not_started: 'not started' };
const RPT_D = {}, RPT_LOADING = {}, RPT_ERR = {};   // report detail by id (the form), loads in flight, load errors

function mapReport(r) {
  return {
    id: r.id, ref: r.ref, title: r.title, template: r.template && typeof r.template === 'object' ? r.template.name : r.template, dept: r.department || '—', deptId: r.department_id || '',
    type: r.cadence === 'adhoc' ? 'Ad hoc' : capWords(r.cadence), period: day(r.period_start) || r.period_key, periodEnd: day(r.period_end), periodKey: r.period_key, deadline: day(r.due_at),
    by: r.submitter_id, byName: r.submitter, status: RPT_ST_IN[r.status] || capWords(r.status), apiStatus: r.status, submittedAt: ms(r.submitted_at), lateFlag: !!r.late, overdue: !!r.overdue,
    reviewer: r.reviewer_id || '', canRev: false, sections: null, reviewNote: '', reviewedBy: '',
  };
}
COLL.reports = async () => {
  const [reg, mine, rev] = await Promise.all([perm('reports', 'view') ? API.maybe('/reports/register') : null, perm('reports', 'submit') ? API.list('/reports/mine') : [], perm('reports', 'review') ? API.list('/reports/to-review') : []]);
  const all = new Map(); [...((reg && reg.data) || []), ...mine].forEach(r => all.set(r.id, mapReport(r)));
  rev.forEach(r => { const m = all.get(r.id) || mapReport(r); m.canRev = true; all.set(r.id, m); });
  return [...all.values()];
};
/* The executive weekly digest for the week on screen (RPT-04), with the company's digest settings. */
const rptMonday = d => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return isoDate(x); };
const rptDigestWeek = () => UI.digestWeek || rptMonday(addDays(today(), -7));
COLL.rptDigest = async () => {
  if (!perm('digest', 'view')) return [];
  const week = rptDigestWeek(); const [d, set] = await Promise.all([API.maybe('/reports/digest', { week }), API.maybe('/reports/digest/settings')]);
  return d ? [{ id: 'cur', ...d, settings: set, loadedFor: week }] : [];
};
NEEDS.reports = parts => ['reports'].concat((parts[0] || 'submissions') === 'digest' ? ['rptDigest'] : []);

/* The report as a form: template sections, answers so far, the system's figures, reviews. */
async function loadReportDetail(id) {
  const d = await API.get('/reports/submissions/' + id);
  const last = (d.reviews || []).slice(-1)[0];
  const r = mapReport({ ...d, department: d.submitter && d.submitter.department, submitter: d.submitter && d.submitter.full_name, cadence: d.template ? d.template.cadence : 'adhoc', template: d.template });
  Object.assign(r, { sectionsDef: d.sections || [], content: JSON.parse(JSON.stringify(d.content || {})), system: d.system_figures || {}, editable: !!d.editable, canRev: !!d.can_review, reviewNote: last ? last.comment || '' : '', reviewedByName: last ? last.reviewer : '', suggested: d.suggested_followups || [] });
  RPT_D[id] = r; delete RPT_ERR[id]; return r;
}
function dropReportDetail(id) { delete RPT_D[id]; delete RPT_LOADING[id]; delete RPT_ERR[id]; }

/* Follow-up items are written one per line: "Item (in progress) — comment". */
const fuText = items => (items || []).map(f => f.item + ' (' + (FU_ST[f.status] || 'in progress') + ')' + (f.comment ? ' — ' + f.comment : '')).join('\n');
function fuParse(text) {
  return String(text || '').split('\n').map(x => x.trim()).filter(Boolean).map(line => {
    const m = /^(.*?)\s*\((done|in progress|blocked|not started)\)\s*(?:[—–-]\s*(.*))?$/i.exec(line);
    if (!m) return { item: line, status: 'in_progress', comment: '' };
    return { item: m[1], status: Object.keys(FU_ST).find(k => FU_ST[k] === m[2].toLowerCase()), comment: m[3] || '' };
  });
}
/* A report's figure rows across its figures sections. */
const rptFigRows = r => r.sectionsDef.filter(s => s.type === 'figures').flatMap(s => s.rows.map(row => ({ sec: s.key, row, money: row.unit === 'kobo' })));
const rptFigShow = (f, v) => v == null || v === '' ? '' : f.money ? naira(v) : v;
/* The API's validation problems, readable. */
const rptIssues = fn => async () => { try { return await fn(); } catch (e) { if (e.body && Array.isArray(e.body.issues) && e.body.issues.length) e.message = e.body.issues.map(i => i.message).join('; '); throw e; } };
