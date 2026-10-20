'use strict';
/* Learning and development (M-LND) - replaces CIDA training records and CAVE exams */

const LND_TABS = () => { const t = [{ k: 'mine', l: 'My learning' }, { k: 'programmes', l: 'Programmes' }, { k: 'calendar', l: 'Training calendar' }, { k: 'assignments', l: 'Assignments' }, { k: 'assessments', l: 'Assessments' }, { k: 'reading', l: 'Reading list' }]; if (can('learn.manage') || can('read.all')) t.push({ k: 'reports', l: 'Reports' }, { k: 'certs', l: 'Certificates' }); return t; };
const lndW = () => can('learn.manage');
const inTarget = (p, uid) => { const u = userById(uid); return p.targets?.all || (p.targets?.depts || []).includes(u?.dept) || (p.targets?.people || []).includes(uid); };

PAGES.learning = (parts, q) => {
  const tl = LND_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : 'mine'; let body = '';
  if (tab === 'mine') body = lndMine(); else if (tab === 'programmes') body = lndProgrammes(); else if (tab === 'calendar') body = lndCalendar(); else if (tab === 'assignments') body = lndAssignments(); else if (tab === 'assessments') body = lndAssessments(); else if (tab === 'reading') body = lndReading(); else if (tab === 'reports') body = lndReports(); else if (tab === 'certs') body = lndCerts();
  const p = DB.q('programmes').sort(by(x => x.start, -1))[0];
  return pageHead({ title: `Learning${pi('cap', true)}and development`, sub: p ? `${esc(p.quarter)} theme: ${esc(p.name)} · ${esc(p.theme)}` : 'Training programmes, calendar, assignments and assessments', acts: lndW() ? `<button class="btn primary" data-act="prg.new">${icon('plus', 'sm')} New programme</button>` : '' }) + tabs('learning', tl, tab) + body;
};
