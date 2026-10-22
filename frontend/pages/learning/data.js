'use strict';
/* learning: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

/* Quarters are '2026-Q4' in the API and 'Q4 2026' on screen; a programme's dates are its quarter's. */
const lndQ = q => { const m = /^(\d{4})-Q([1-4])$/.exec(q || ''); return m ? 'Q' + m[2] + ' ' + m[1] : (q || ''); };
const lndQIn = s => { s = String(s || '').trim(); let m = /^Q([1-4])\s*[-/ ]?\s*(\d{4})$/i.exec(s); if (m) return m[2] + '-Q' + m[1]; m = /^(\d{4})\s*-?\s*Q([1-4])$/i.exec(s); return m ? m[1] + '-Q' + m[2] : s; };
const lndQDates = q => { const m = /^(\d{4})-Q([1-4])$/.exec(q || ''); if (!m) return { start: '', end: '' }; const y = +m[1], n = +m[2]; return { start: isoDate(new Date(y, (n - 1) * 3, 1)), end: isoDate(new Date(y, n * 3, 0)) }; };
const lndTime = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
/* Details fetched when a drawer opens (kept apart from the cached rows, which are replaced on every reload). */
const LNDX = { ses: {}, asg: {} };

COLL.programmes = async () => {
  if (!perm('learning', 'view')) return []; /* IT may configure learning but not read it */
  const rows = await API.list('/learning/programmes'); const mats = await Promise.all(rows.map(p => API.list('/learning/programmes/' + p.id + '/materials')));
  return rows.map((p, i) => { const a = p.audience || { type: 'all' }; const w = p.weights || {}; const d = lndQDates(p.quarter); return {
    id: p.id, name: p.title, quarter: lndQ(p.quarter), apiQuarter: p.quarter, theme: p.theme || '', start: d.start, end: d.end, status: p.status, passMark: p.pass_mark,
    objectives: (p.description || '').split('\n').map(x => x.trim()).filter(Boolean), audience: a,
    materials: mats[i].map(m => ({ id: m.id, t: m.title, u: m.url, k: m.kind === 'link' ? 'link' : 'doc', required: m.required, done: m.completed })),
    targets: { all: a.type === 'all', depts: a.type === 'departments' ? a.ids.map(x => DB.get('depts', x)?.name).filter(Boolean) : a.type === 'roles' ? a.keys.map(capWords) : [], people: a.type === 'users' ? a.ids : [] },
    weights: { attendance: w.attendance ?? 0, assignments: w.assignments ?? 0, tests: w.assessments ?? 0, reading: w.reading ?? 0 }, lead: p.owner_id || '', leadName: p.owner || '',
    nSessions: p.sessions, nAssignments: p.assignments, nAssessments: p.assessments, created: ms(p.created_at),
  }; });
};
COLL.sessions = async () => !perm('learning', 'view') ? [] : (await API.list('/learning/sessions', { scope: perm('learning', 'manage') ? 'all' : undefined })).filter(s => s.status !== 'cancelled').map(s => {
  const mine = s.rsvp != null;      // the person is invited; the API does not list the other invitees here
  return { id: s.id, programmeId: s.programme_id, prog: s.programme, title: s.title, description: s.description || '', date: isoDate(s.starts_at), time: lndTime(s.starts_at), endTime: lndTime(s.ends_at), startsAt: ms(s.starts_at),
    venue: s.location || s.meeting_link || '', link: s.meeting_link || '', status: s.status, facilitator: s.facilitator || '', mandatory: s.mandatory, type: 'Training',
    mine, rsvp: s.rsvp, myAttendance: s.attendance, invited: s.invited, attended: s.attended, invitees: mine ? [SESS.uid] : [], attendance: mine && ['present', 'late'].includes(s.attendance) ? { [SESS.uid]: true } : {} };
});
COLL.assignments = async () => { if (!perm('learning', 'view')) return []; const rows = await API.list('/learning/assignments'); await DB.ensure(['programmes']); return rows.map(a => { const p = DB.get('programmes', a.programme_id); return {
  id: a.id, programmeId: a.programme_id, prog: a.programme, title: a.title, kind: '', due: isoDate(a.due_at), dueAt: ms(a.due_at), max: a.max_score, instructions: a.instructions || '', weight: a.weight, allowLate: a.allow_late,
  assignees: !p || inTarget(p, SESS.uid) ? [SESS.uid] : [], cohort: a.cohort ?? null, submittedCount: a.submitted_count ?? null, toGrade: a.to_grade ?? null, overdue: a.overdue,
  mySub: a.submission_id ? { id: a.submission_id, status: a.submission_status, ts: ms(a.submitted_at), late: a.late, grade: a.submission_status === 'graded' ? a.score : null, feedback: a.feedback || '' } : null,
}; }); };
/* The person's own submissions (a marker sees everyone's in the assignment drawer). */
COLL.submissions = async () => { await DB.ensure(['assignments']); return DB.q('assignments').filter(a => a.mySub).map(a => ({ id: a.mySub.id, asgId: a.id, userId: SESS.uid, text: '', link: '', file: '', ts: a.mySub.ts, grade: a.mySub.grade, feedback: a.mySub.feedback, late: a.mySub.late, status: a.mySub.status })); };
COLL.assessments = async () => !perm('learning', 'view') ? [] : (await API.list('/learning/assessments')).map(a => ({
  id: a.id, programmeId: a.programme_id, prog: a.programme, title: a.title, instructions: a.instructions || '', kind: a.kind === 'paper' ? 'Paper exam' : 'Online', minutes: a.duration_minutes, pass: a.pass_mark, count: a.question_count, bank: [], bankSize: a.bank_questions ?? a.question_count,
  status: a.status, paper: a.kind === 'paper', maxScore: a.max_score, heldOn: day(a.held_on), open: a.open, opens: day(a.opens_at), closes: day(a.closes_at), maxAttempts: a.max_attempts, attemptsLeft: a.attempts_left, inProgress: a.in_progress_attempt_id, taken: a.taken ?? null,
  myAttempts: (a.my_attempts || []).map(t => ({ id: t.id, no: t.attempt_no, status: t.status, passed: t.passed, score: t.percent, submitted: ms(t.submitted_at) })), created: null,
}));
/* Marked attempts: everyone the person may see results for, plus their own. Attempts waiting for a marker are left out (they have no score yet). */
COLL.attempts = async () => {
  const all = perm('learning', 'results') ? await API.list('/learning/attempts') : []; await DB.ensure(['assessments']);
  const rows = all.filter(t => t.status === 'graded').map(t => ({ id: t.id, assessmentId: t.assessment_id, userId: t.user_id, score: t.percent, passed: t.passed, submitted: ms(t.submitted_at), no: t.attempt_no, timedOut: t.timed_out }));
  DB.q('assessments').forEach(a => a.myAttempts.filter(t => t.status === 'graded' && !rows.some(r => r.id === t.id)).forEach(t => rows.push({ id: t.id, assessmentId: a.id, userId: SESS.uid, score: t.score, passed: t.passed, submitted: t.submitted, no: t.no })));
  return rows;
};
COLL.certs = async () => !perm('learning', 'view') ? [] : (await API.list('/learning/certificates', { scope: perm('learning', 'results') ? 'all' : undefined })).map(c => ({
  id: c.id, userId: c.user_id, person: c.person || '', programmeId: c.programme_id, title: c.programme + ' · ' + lndQ(c.quarter), programme: c.programme, quarter: lndQ(c.quarter), code: c.number, score: c.score == null ? null : Number(c.score), ts: ms(c.issued_at),
}));
/* Required reading from the person's programmes (the API keeps a done mark, not a percentage). */
COLL.readings = async () => {
  if (!perm('learning', 'view')) return [];
  const [mats, books] = await Promise.all([API.list('/learning/reading-list'), API.list('/learning/reading-assignments')]);
  return mats.map(r => ({ id: r.id, kind: 'material', userId: SESS.uid, book: r.title, programme: r.programme, programmeId: r.programme_id, url: r.url, target: '', progress: r.completed ? 100 : 0, done: r.completed, summary: '', checkins: [] }))
    .concat(books.map(b => ({ id: b.id, kind: 'book', userId: b.user_id, person: b.person, book: b.book, author: b.author || '', programme: '', programmeId: b.programme_id || '', url: b.url || '', target: day(b.target_date), progress: b.progress, done: b.status === 'completed', status: b.status, overdue: !!b.overdue, summary: b.summary || '', nCheckins: b.checkins, completedAt: ms(b.completed_at), assignedBy: b.assigned_by_name || '' })));
};
/* The API's own continuous assessment: the person's (lndMe) and, for those who may see results, each programme's cohort (lndResults). */
COLL.lndMe = async () => { if (!perm('learning', 'view')) return []; const m = await API.maybe('/learning/me'); return m ? [{ id: SESS.uid, ...m }] : []; };
COLL.lndResults = async () => { if (!perm('learning', 'results')) return []; await DB.ensure(['programmes']); return (await Promise.all(DB.q('programmes').filter(p => p.status !== 'draft').map(p => API.maybe('/learning/programmes/' + p.id + '/results')))).filter(Boolean).map(r => ({ id: r.programme.id, ...r })); };
COLL.lndQueue = async () => perm('learning', 'grade') ? API.list('/learning/grading-queue') : [];

/* Learning data is refreshed each time a person comes back to the page from another one (it would otherwise keep what was loaded on the first visit).
   LND_ARRIVED stops the reload from repeating while the page is drawn again after loading. */
const LND_COLLS = ['programmes', 'sessions', 'assignments', 'submissions', 'assessments', 'attempts', 'certs', 'readings', 'lndMe', 'lndResults', 'lndQueue', 'events'];
let LND_ARRIVED = false;
NEEDS.learning = parts => {
  if (typeof lastRoute === 'string' && lastRoute.split('/')[0] === 'learning') LND_ARRIVED = false;
  else if (!LND_ARRIVED) { LND_ARRIVED = true; DB.invalidate(LND_COLLS); }
  const t = parts[0] || 'mine';
  const by = { mine: ['sessions', 'assignments', 'submissions', 'assessments', 'attempts', 'certs', 'lndMe'], programmes: ['sessions'], calendar: ['sessions', 'events'], assignments: ['assignments', 'submissions'],
    assessments: ['assessments', 'attempts', 'lndQueue'], reading: ['readings'], reports: ['lndResults', 'assignments'], certs: ['certs'] };
  return ['programmes'].concat(by[t] || by.mine);
};

/* Files kept by the API are fetched with the person's sign-in, so they open through this rather than a plain link. */
async function lndOpenFile(ref, name) {
  const id = String(ref || '').replace(/^file:/, '');
  try { const r = await apiRequest('GET', '/files/' + id + '/download', { raw: true }); const b = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name || 'file'; document.body.appendChild(a); a.click(); a.remove(); }
  catch (e) { toast(e.message || 'Could not open the file', 'bad'); }
}
ACT['lnd.file'] = el => lndOpenFile(el.dataset.ref, el.dataset.name);
/* A material or submitted link: web links open in a new tab, uploaded files download. */
const lndLink = (u, label, cls = 'tag', ic = '') => String(u || '').startsWith('file:') ? `<a class="${cls}" href="#" data-act="lnd.file" data-ref="${esc(u)}" data-name="${esc(label)}">${ic}${esc(label)}</a>` : `<a class="${cls}" href="${esc(u)}" target="_blank" rel="noopener">${ic}${esc(label)}</a>`;
