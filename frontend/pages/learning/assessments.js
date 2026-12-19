'use strict';
/* ----- assessments (LND-04, LND-05) ----- */
function lndAssessments() {
  const rows = () => DB.q('assessments').map(a => { const done = a.myAttempts.filter(t => t.status === 'graded').sort(by(t => t.score ?? -1, -1)); return { ...a, prog: DB.get('programmes', a.programmeId)?.name || a.prog || '', n: a.bankSize, taken: a.taken ?? DB.q('attempts').filter(x => x.assessmentId === a.id).length, my: done[0], waiting: a.myAttempts.find(t => t.status === 'submitted') }; });
  const q = DB.q('lndQueue').length;
  const act = a => { const out = [];
    if (lndW() && a.status === 'draft') out.push(spill('Draft', 'warn'), `<button class="btn sm primary" data-act="asm.publish" data-id="${a.id}">Publish</button>`);
    if (a.inProgress) out.push(`<button class="btn sm primary" data-act="asm.take" data-id="${a.id}">Resume test</button>`);
    else { if (a.my) out.push(`<a href="#" data-act="asm.result" data-id="${a.my.id}">${spill('Scored ' + a.my.score + '%', a.my.passed ? 'ok' : 'bad')}</a>`); else if (a.waiting) out.push(`<a href="#" data-act="asm.result" data-id="${a.waiting.id}">${spill('Waiting for marking', 'warn')}</a>`);
      if (a.open && a.attemptsLeft > 0) out.push(`<button class="btn sm ${a.myAttempts.length ? '' : 'primary'}" data-act="asm.take" data-id="${a.id}">${a.myAttempts.length ? 'Try again' : 'Start test'}</button>`);
      else if (!a.myAttempts.length && a.status === 'closed') out.push(spill('Closed', 'bad')); }
    if (a.paper && (lndW() || perm('learning', 'grade'))) out.push(`<button class="btn sm primary" data-act="asm.scores" data-id="${a.id}">${a.status === 'closed' ? 'View scores' : 'Enter scores'}</button>`);
    if (lndW() && a.status === 'published') out.push(`<button class="btn sm" data-act="asm.close" data-id="${a.id}">Close</button>`);
    return `<div class="pp-actions">${out.join('')}</div>`; };
  const r0 = rows(); const live = r0.filter(a => a.status === 'published' || a.open); const mine = r0.filter(a => a.my);
  return pplKpis([
    tile({ cls: 'lime', ic: 'clipboard', title: 'Assessments', delta: monthDelta(r0, a => a.opens), value: r0.length, sub: live.length + ' open for taking' }),
    tile({ cls: '', ic: 'check', title: 'My average', value: mine.length ? Math.round(sum(mine, a => a.my.score) / mine.length) + '%' : '—', sub: mine.length + ' taken and marked' }),
    tile({ cls: 'dark', ic: 'edit', title: 'Waiting for marking', value: q, sub: perm('learning', 'grade') ? 'Short answers to mark' : 'Short answers a marker will grade' }),
  ]) + table({ id: 'asm', title: 'Assessments', rows, ph: 'Search assessments', empty: 'No assessments yet.', tools: (perm('learning', 'grade') ? `<button class="btn sm" data-act="asm.queue">Mark short answers${q ? ' (' + q + ')' : ''}</button>` : '') + (lndW() ? `<button class="btn sm" data-act="asm.paper">Enter paper exam scores</button><button class="btn sm" data-act="asm.import">${icon('upload', 'sm')} Import past results</button><button class="btn sm primary" data-act="asm.new">${icon('plus', 'sm')} New test</button>` : ''), cols: [{ k: 'title', l: 'Assessment', r: a => `<div class="pp-who">${pplIcon(a.paper ? 'file' : 'clipboard', a.status === 'draft' ? 'sage' : '')}<div class="cellmain"><b>${esc(a.title)}</b><span>${esc(a.prog)} · ${esc(a.kind || 'Online')}${a.closes ? ' · closes ' + fmtDate(a.closes) : ''}</span></div></div>`, x: a => a.title }, { k: 'n', l: 'Question bank', num: true, r: a => a.paper ? 'Paper · out of ' + a.maxScore : a.n + ' (draw ' + (a.count || a.n) + ')' }, { k: 'minutes', l: 'Time', num: true, r: a => a.paper ? '—' : a.minutes + ' min' }, { k: 'pass', l: 'Pass mark', num: true, r: a => a.pass + '%' }, { k: 'taken', l: 'Taken', num: true }, { k: 'a', l: '', r: act, x: () => '' }] });
}
/* The bank is written one question per line; it becomes a question bank on the server, and the test draws from it. */
function parseBank(text) {
  return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [q, o, a] = l.split('|').map(x => x.trim());
    if (o && o.startsWith('=')) { const acc = o.slice(1).split(';').map(x => x.trim()).filter(Boolean); return { kind: 'short', prompt: q, points: 1, ...(acc.length ? { explanation: 'Accepted answers: ' + acc.join('; ') } : {}) }; }
    const opts = (o || '').split(';').map(x => x.trim()).filter(Boolean); const keys = opts.map((_, i) => String.fromCharCode(97 + i)); const right = uniq(String(a ?? '0').split(',').map(x => keys[+x.trim()]).filter(Boolean));
    return { kind: right.length > 1 ? 'multi' : 'mcq', prompt: q, options: opts.map((t, i) => ({ key: keys[i], text: t })), correct: right.length ? right : [keys[0]], points: 1 };
  }).filter(x => x.prompt && x.prompt.length >= 3 && (x.kind === 'short' || x.options.length > 1));
}
ACT['asm.new'] = el => openForm({ title: 'New online test', wide: true, fields: [{ n: 'programmeId', l: 'Programme', t: 'select', req: true, o: DB.q('programmes').filter(p => p.status !== 'closed').map(p => [p.id, p.name]) }, { n: 'title', l: 'Title', req: true }, { n: 'minutes', l: 'Time limit (minutes)', t: 'number', req: true, min: 1, half: true }, { n: 'pass', l: 'Pass mark %', t: 'number', req: true, min: 1, max: 100, half: true }, { n: 'count', l: 'Questions drawn at random per attempt', t: 'number', min: 1 }, { n: 'bank', l: 'Question bank', t: 'textarea', req: true, hint: 'One question per line. Multiple choice: Question | option A; option B; option C | index of the correct option (0 = first; list several like 0,2 when more than one is right). Short answer: Question | = model answer (a marker grades these)' }], vals: { programmeId: el?.dataset?.p, minutes: 10, pass: 60, bank: 'What time is resumption? | 7:30; 8:30; 9:30 | 1\nWhere do clients pay? | = Tri-Pay' }, onSubmit: v => {
  const bank = parseBank(v.bank); if (!bank.length) { toast('Add at least one valid question.', 'bad'); return false; }
  const count = Math.min(v.count || bank.length, bank.length);
  apiAct(async () => { const b = await API.post('/learning/banks', { title: v.title.length >= 3 ? v.title : v.title + ' questions' }); await API.post('/learning/banks/' + b.id + '/questions', { questions: bank }); const a = await API.post('/learning/programmes/' + v.programmeId + '/assessments', { bank_id: b.id, title: v.title, question_count: count, duration_minutes: +v.minutes, pass_mark: +v.pass }); await API.post('/learning/assessments/' + a.id + '/publish'); return a; }, { reload: ['assessments', 'programmes'], ok: 'Test created with ' + bank.length + ' questions and opened to the programme' });
} });
ACT['asm.publish'] = el => apiAct(() => API.post('/learning/assessments/' + el.dataset.id + '/publish'), { reload: ['assessments'], ok: 'Test published' });
ACT['asm.close'] = el => confirmDlg('Close this test? Nobody can start it after this.', () => apiAct(() => API.post('/learning/assessments/' + el.dataset.id + '/close'), { reload: ['assessments', 'lndResults'], ok: 'Test closed' }), { yes: 'Close test' });

/* Taking a test: the server draws the questions and keeps the clock; answers are saved as the person goes. */
let EXAM = null;
ACT['asm.take'] = async el => {
  if (EXAM) return; const a = DB.get('assessments', el.dataset.id); let t;
  try { t = await API.post('/learning/assessments/' + a.id + '/start'); } catch (e) { return toast(e.message, 'bad'); }
  if (t.status !== 'in_progress') return showAttempt(t);
  EXAM = { a, t, qs: t.questions, end: Date.now() + t.seconds_remaining * 1000, ans: t.answers || {} };
  openModal({ title: esc(a.title), xl: true, noscrim: true, live: false, body: examBody(), foot: `<span class="grow small muted">Time left: <b id="examclock" style="font-weight:500">${a.minutes}:00</b> <span id="examsaved"></span></span><button class="btn primary" data-act="exam.submit">Submit test</button>`, onClose: () => { if (EXAM && !EXAM.busy) { clearInterval(EXAM.timer); clearTimeout(EXAM.save); EXAM = null; toast('Your answers are saved. Resume the test before the time runs out.', 'warn'); refresh(); } } });
  EXAM.timer = setInterval(() => { const left = EXAM ? EXAM.end - Date.now() : 0; const c = $('#examclock'); if (!c || !EXAM) { clearInterval(EXAM?.timer); return; } c.textContent = Math.max(0, Math.floor(left / 60000)) + ':' + String(Math.max(0, Math.floor(left / 1000) % 60)).padStart(2, '0'); if (left <= 0) ACT['exam.submit'](null, true); }, 500);
};
const examBody = () => `<p class="muted" style="margin-bottom:14px">Questions are drawn at random from the bank. ${EXAM.qs.some(q => q.kind === 'multi') ? 'Tick every right answer where there are boxes. ' : ''}Your answers are saved as you go, and the test submits automatically when time runs out.</p>${EXAM.qs.map((q, n) => { const v = EXAM.ans[q.id]; return `<div class="pp-q"><b>${n + 1}. ${esc(q.prompt)}</b>${q.kind === 'short' ? `<div class="fld" style="margin-top:8px"><input data-q="${q.id}" data-on="exam.ans" placeholder="Your answer" autocomplete="off" value="${esc(v || '')}"></div>` : `<div class="stack" style="gap:6px;margin-top:10px">${q.options.map(o => `<label class="pp-opt"><input type="${q.kind === 'multi' ? 'checkbox' : 'radio'}" name="q${q.id}" data-q="${q.id}" data-on="exam.ans" value="${esc(o.key)}" ${(Array.isArray(v) ? v.includes(o.key) : v === o.key) ? 'checked' : ''}> ${esc(o.text)}</label>`).join('')}</div>`}</div>`; }).join('')}`;
function examAnswers() {
  const out = {}; EXAM.qs.forEach(q => { if (q.kind === 'short') { const v = ($(`input[data-q="${q.id}"]`)?.value || '').trim(); if (v) out[q.id] = v; } else if (q.kind === 'multi') { const v = $$(`input[name="q${q.id}"]:checked`).map(x => x.value); if (v.length) out[q.id] = v; } else { const c = $(`input[name="q${q.id}"]:checked`); if (c) out[q.id] = c.value; } });
  return out;
}
ACT['exam.ans'] = () => { if (!EXAM) return; clearTimeout(EXAM.save); EXAM.save = setTimeout(() => { if (!EXAM || EXAM.busy) return; const ans = examAnswers(); if (!Object.keys(ans).length) return; API.put('/learning/attempts/' + EXAM.t.id + '/answers', { answers: ans }).then(r => { const s = $('#examsaved'); if (s) s.textContent = '· saved'; if (EXAM) EXAM.end = Date.now() + r.seconds_remaining * 1000; }).catch(e => console.warn(e)); }, 600); };
ACT['exam.submit'] = async (el, auto) => {
  if (!EXAM || EXAM.busy) return; EXAM.busy = true; clearInterval(EXAM.timer); clearTimeout(EXAM.save); const ans = examAnswers(); const id = EXAM.t.id;
  const t = await apiAct(() => API.post('/learning/attempts/' + id + '/submit', { answers: ans }), { reload: ['assessments', 'attempts', 'lndMe', 'lndQueue', 'lndResults'], render: false });
  if (!t) { EXAM.busy = false; return; }
  EXAM = null; closeAllOverlays(); showAttempt(t, auto === true); refresh();
};
/* The result as the server reveals it: the score and a review, a note that short answers wait for a marker, or the results rule's message. */
function showAttempt(t, auto) {
  const timed = auto || t.timed_out ? ' · submitted automatically at time limit' : '';
  let body;
  if (t.percent != null) { const right = (t.review || []).filter(r => r.awarded >= r.points).length; const total = (t.review || []).length;
    body = `<div class="stat pp-score ${t.passed ? 'pass' : ''}"><b style="font-size:40px">${t.percent}%</b><span>${right} of ${total} correct · ${t.passed ? 'Passed' : 'Below the pass mark of ' + t.pass_mark + '%'}${timed}</span></div>${(t.review || []).map((r, n) => `<div class="pp-q"><div class="row"><b class="grow" style="font-weight:500">${n + 1}. ${esc(r.prompt)}</b>${spill(r.awarded + '/' + r.points, r.awarded >= r.points ? 'ok' : r.awarded > 0 ? 'warn' : 'bad')}</div><div class="small" style="margin-top:6px">Your answer: ${esc(r.kind === 'short' ? (r.your_answer || '—') : [].concat(r.your_answer || []).map(k => r.options?.find(o => o.key === k)?.text || k).join(', ') || '—')}</div>${r.kind !== 'short' && r.correct ? `<div class="small muted">Right answer: ${esc(r.correct.map(k => r.options?.find(o => o.key === k)?.text || k).join(', '))}</div>` : ''}${r.explanation ? `<div class="small muted">${esc(r.explanation)}</div>` : ''}</div>`).join('')}`; }
  else body = `<div class="stat" style="text-align:center;padding:12px"><b style="font-size:28px">${t.status === 'submitted' ? 'Submitted' : 'Done'}</b><span>${esc(t.message || '')}${t.partial_score != null ? ' · ' + t.partial_score + ' points so far' : ''}${timed}</span></div>`;
  openModal({ title: 'Result', live: false, wide: true, body, foot: '<button class="btn primary" data-act="ov.close">Done</button>' });
}
ACT['asm.result'] = el => API.get('/learning/attempts/' + el.dataset.id).then(t => showAttempt(t)).catch(e => toast(e.message, 'bad'));

/* Marking short answers: the queue of submitted attempts with answers a person must mark. */
ACT['asm.queue'] = () => openDrawer(() => { const q = DB.q('lndQueue'); return { title: 'Mark short answers', body: q.length ? q.map(t => `<div class="tilebtn" style="margin-bottom:8px;cursor:default;align-items:flex-start"><span class="grow"><b style="font-weight:500">${esc(t.person)}</b> <span class="small muted">${esc(t.assessment)} · attempt ${t.attempt_no} · ${ago(ms(t.submitted_at))}</span>${t.to_mark.map(m => `<div class="small" style="margin-top:6px"><b style="font-weight:500">${esc(m.prompt)}</b> <span class="muted">(${m.points} points)</span><div style="white-space:pre-wrap">${esc(m.answer || '—')}</div></div>`).join('')}</span>${t.user_id === SESS.uid ? '' : `<button class="btn sm primary" data-act="asm.mark" data-id="${t.id}">Mark</button>`}</div>`).join('') : emptyState('Nothing waiting to be marked.', 'check'), foot: '<button class="btn" data-act="ov.close">Close</button>' }; }, { wide: true });
ACT['asm.mark'] = el => { const t = DB.q('lndQueue').find(x => x.id === el.dataset.id); if (!t) return; openForm({ title: 'Mark · ' + esc(t.person), fields: t.to_mark.map((m, i) => ({ n: 'm' + i, l: m.prompt + ' (out of ' + m.points + ')', t: 'number', req: true, min: 0, max: m.points, hint: 'Answer: ' + (m.answer || '—') })), onSubmit: v => { const marks = Object.fromEntries(t.to_mark.map((m, i) => [m.question_id, +v['m' + i]])); apiAct(() => API.put('/learning/attempts/' + t.id + '/grade', { marks }), { reload: ['lndQueue', 'attempts', 'assessments', 'lndResults'], ok: r => r.status === 'graded' ? 'Marked: ' + r.percent + '% (' + (r.passed ? 'passed' : 'not passed') + '). ' + t.person + ' has been told.' : 'Marks saved' }); } }); };
/* Appended to the learning assessments screen: paper exam scores (LND-04) and importing past records (LND-10). */
/* Paper exams (LND-04): the learning team enters each person's mark for an exam sat on paper, such as the quarterly CAVE exam. */
ACT['asm.paper'] = () => {
  const progs = DB.q('programmes').filter(p => p.status !== 'closed');
  openForm({ title: 'Enter paper exam scores', fields: [
    { n: 'programmeId', l: 'Programme', t: 'select', req: true, reform: true, o: progs.map(p => [p.id, p.name + ' · ' + p.quarter]) },
    { n: 'exam', l: 'Exam', t: 'select', req: true, blank: false, reform: true, o: v => [['new', 'A new paper exam']].concat(DB.q('assessments').filter(a => a.paper && a.programmeId === v.programmeId && a.status !== 'closed').map(a => [a.id, a.title + ' (out of ' + a.maxScore + ')'])) },
    { n: 'title', l: 'Exam title', req: true, show: v => v.exam === 'new', ph: 'e.g. CAVE exam Q4' },
    { n: 'max', l: 'Total marks', t: 'number', req: true, min: 1, half: true, show: v => v.exam === 'new' }, { n: 'pass', l: 'Pass mark %', t: 'number', min: 1, max: 100, half: true, show: v => v.exam === 'new' },
    { n: 'held', l: 'Date sat', t: 'date', show: v => v.exam === 'new' },
  ], vals: { exam: 'new', max: 100, pass: 50, held: today() }, submit: 'Next: enter the marks', onSubmit: v => {
    if (v.exam !== 'new') { lndPaperEntry(v.exam); return; }
    apiAct(() => API.post('/learning/programmes/' + v.programmeId + '/paper-exams', { title: v.title, max_score: +v.max, pass_mark: v.pass ? +v.pass : undefined, held_on: v.held || undefined }), { reload: ['assessments'], ok: 'Paper exam created', render: false }).then(a => { if (a) lndPaperEntry(a.id); });
  } });
};
ACT['asm.scores'] = el => lndPaperEntry(el.dataset.id);
async function lndPaperEntry(id) {
  let d; try { d = await API.get('/learning/assessments/' + id + '/paper-scores'); } catch (e) { return toast(e.message, 'bad'); }
  await DB.ensure(['programmes', 'assessments']);
  const a = DB.get('assessments', id); const prog = DB.get('programmes', a ? a.programmeId : ''); const have = Object.fromEntries(d.data.map(x => [x.user_id, x]));
  const people = coUsers().filter(u => u.id !== SESS.uid && (have[u.id] || !prog || inTarget(prog, u.id)) && u.role !== 'auditor');
  const closed = (a && a.status === 'closed') || (prog && prog.status === 'closed');
  openForm({ title: esc(d.assessment.title) + ' · marks out of ' + d.assessment.max_score, wide: true, submit: closed ? 'Close' : 'Save marks',
    fields: people.map(u => ({ n: 's_' + u.id, l: u.name, t: 'number', min: 0, max: d.assessment.max_score, half: true, ...(have[u.id] && have[u.id].entered_by ? { hint: 'Entered by ' + have[u.id].entered_by } : {}) })).concat([{ n: 'sat', l: 'Date sat', t: 'date' }]),
    vals: { ...Object.fromEntries(d.data.map(x => ['s_' + x.user_id, x.score])), sat: day(d.assessment.held_on) || today() },
    onSubmit: v => {
      if (closed) return;
      const scores = people.filter(u => v['s_' + u.id] !== '' && v['s_' + u.id] != null && (!have[u.id] || +v['s_' + u.id] !== have[u.id].score)).map(u => ({ user_id: u.id, score: +v['s_' + u.id] }));
      if (!scores.length) { toast('Nothing new to save. Fill in a mark for at least one person.', 'warn'); return false; }
      apiAct(() => API.put('/learning/assessments/' + id + '/paper-scores', { scores, sat_on: v.sat || undefined }), { reload: ['assessments', 'attempts', 'lndResults', 'lndMe'], ok: r => r.entered + ' entered, ' + r.corrected + ' corrected. People have been told their result.' });
    } });
}

/* Importing past CAVE results and training records from a CSV file (LND-10): check first, then import. */
let LNDIMP = null;
ACT['asm.import'] = () => {
  LNDIMP = { kind: 'results', text: '', name: '', ok: false };
  openModal({ title: 'Import past results', wide: true, live: false, body: `<p class="muted" style="margin-bottom:12px">Bring in past CAVE exam results or training records from a CSV file. The file is checked first and nothing is saved until you import. A person and exam already recorded are skipped, so running it twice does no harm.</p><div class="fld"><label>What are you importing?</label><select id="imp-kind" data-on="imp.kind"><option value="results">Past CAVE exam results</option><option value="training">Past training records</option></select></div><div class="fld" style="margin-top:10px"><label>CSV file</label><input type="file" id="imp-file" accept=".csv,text/csv,text/plain" data-on="imp.file"></div><p class="small" style="margin:8px 0"><a href="#" data-act="imp.tpl">Download a sample file</a> for the columns to use. <span id="imp-cols" class="muted"></span></p><div id="imp-report"></div>`,
    foot: `<button class="btn" data-act="ov.close">Close</button><button class="btn" data-act="imp.check">Check the file</button><button class="btn primary" id="imp-go" data-act="imp.go" disabled>Import</button>` });
  impCols();
};
const impCols = () => { const el = $('#imp-cols'); if (el) el.textContent = LNDIMP.kind === 'results' ? 'Columns: Email (or Employee number or Name), Exam, Quarter, Score, Max score, Date.' : 'Columns: Email (or Employee number or Name), Training, Quarter, Completed on, Score, Hours, Provider.'; };
ACT['imp.kind'] = el => { LNDIMP.kind = el.value; LNDIMP.ok = false; impCols(); const g = $('#imp-go'); if (g) g.disabled = true; const r = $('#imp-report'); if (r) r.innerHTML = ''; };
ACT['imp.file'] = el => { const f = el.files && el.files[0]; LNDIMP.ok = false; const g = $('#imp-go'); if (g) g.disabled = true; if (!f) return; LNDIMP.name = f.name; const rd = new FileReader(); rd.onload = () => { LNDIMP.text = String(rd.result || ''); ACT['imp.check'](); }; rd.readAsText(f); };
ACT['imp.tpl'] = async () => { try { const t = await API.get('/learning/import/template', { kind: LNDIMP.kind }); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t.content], { type: 'text/csv' })); a.download = t.filename; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { toast(e.message, 'bad'); } };
const impReport = r => `<div class="alert ${r.errors.length ? '' : 'ok'}" style="margin-top:8px">${icon(r.errors.length ? 'warn' : 'check', 'sm')}<span>${r.dry_run ? 'Checked' : 'Imported'} ${r.rows} rows: <b>${r.dry_run ? r.would_import : r.imported}</b> ${r.dry_run ? 'can be imported' : 'imported'}, ${r.duplicates} already recorded, ${r.errors.length} with problems.${r.created && (r.created.programmes || r.created.exams) ? ` ${r.dry_run ? 'Will create' : 'Created'} ${r.created.programmes} programme(s) and ${r.created.exams} exam(s).` : ''}${(r.unknown_columns || []).length ? ' Columns not used: ' + r.unknown_columns.map(esc).join(', ') + '.' : ''}</span></div>${r.errors.length ? `<div style="margin-top:8px;max-height:160px;overflow:auto"><table class="tbl"><tbody>${r.errors.slice(0, 50).map(e => `<tr><td>Row ${e.row}</td><td>${esc(e.message)}</td></tr>`).join('')}</tbody></table></div>` : ''}${r.preview.length ? `<div style="margin-top:8px;max-height:200px;overflow:auto"><table class="tbl"><tbody>${r.preview.slice(0, 40).map(p => `<tr><td>${esc(p.person)}</td><td>${esc(p.title)}</td><td>${esc(p.quarter || '')}</td><td>${esc(p.result)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
ACT['imp.check'] = async () => {
  if (!LNDIMP.text) return toast('Choose a CSV file first.', 'warn');
  try { const r = await API.post('/learning/import', { kind: LNDIMP.kind, csv: LNDIMP.text, dry_run: true, filename: LNDIMP.name }); $('#imp-report').innerHTML = impReport(r); LNDIMP.ok = r.would_import > 0; const g = $('#imp-go'); if (g) g.disabled = !LNDIMP.ok; if (!r.would_import) toast(r.errors.length ? 'Nothing can be imported yet. Fix the rows listed.' : 'Everything in this file is already recorded.', 'warn'); }
  catch (e) { toast(e.message, 'bad'); }
};
ACT['imp.go'] = async () => {
  if (!LNDIMP.ok) return;
  try { const r = await API.post('/learning/import', { kind: LNDIMP.kind, csv: LNDIMP.text, dry_run: false, filename: LNDIMP.name }); $('#imp-report').innerHTML = impReport(r); LNDIMP.ok = false; const g = $('#imp-go'); if (g) g.disabled = true; toast(r.imported + ' records imported'); DB.invalidate(['programmes', 'assessments', 'attempts', 'lndResults', 'lndMe']); }
  catch (e) { toast(e.message, 'bad'); }
};
