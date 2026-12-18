'use strict';
/* Learning and development (M-LND) - replaces CIDA training records and CAVE exams */

const LND_TABS = () => withForms(LND_TABS_BASE());
const LND_TABS_BASE = () => { const t = [{ k: 'mine', l: 'My Learning' }, { k: 'programmes', l: 'Programmes' }, { k: 'calendar', l: 'Training Calendar' }, { k: 'assignments', l: 'Assignments' }, { k: 'assessments', l: 'Assessments' }, { k: 'reading', l: 'Reading List' }]; if (can('learn.manage') || can('read.all') || perm('learning', 'results')) t.push({ k: 'reports', l: 'Reports' }, { k: 'certs', l: 'Certificates' }); return t; };
const lndW = () => can('learn.manage');
/* Whether a person is in a programme's cohort (the API's audience: everyone, departments, roles or named people). */
const inTarget = (p, uid) => { const u = userById(uid); const a = p.audience || { type: 'all' }; if (!u) return false; return a.type === 'all' || (a.type === 'departments' && a.ids.includes(u.deptId)) || (a.type === 'roles' && (u.roles || []).some(r => a.keys.includes(r))) || (a.type === 'users' && a.ids.includes(uid)); };

PAGES.learning = (parts, q) => {
  const tl = LND_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : 'mine'; let body = '';
  if (tab === 'mine') body = lndMine(); else if (tab === 'programmes') body = lndProgrammes(); else if (tab === 'calendar') body = lndCalendar(); else if (tab === 'assignments') body = lndAssignments(); else if (tab === 'assessments') body = lndAssessments(); else if (tab === 'reading') body = lndReading(); else if (tab === 'reports') body = lndReports(); else if (tab === 'certs') body = lndCerts();
  const p = DB.q('programmes').filter(x => x.status !== 'draft').sort(by(x => x.start, -1))[0];
  return pplPage('pg-lnd pg-lnd-' + tab, pageHead({ title: `Learning${pi('cap', true)}and development`, sub: p ? `${esc(p.quarter)} theme: ${esc(p.name)} · ${esc(p.theme)}` : 'Training programmes, calendar, assignments and assessments', acts: lndW() ? `<button class="btn primary" data-act="prg.new">${icon('plus', 'sm')} New programme</button>` : '' }) + seg(tl, tab, { base: 'learning' }) + insStrip('learning', tab) + body);
};
