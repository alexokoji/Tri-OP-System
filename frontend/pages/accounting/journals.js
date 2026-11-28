'use strict';
/* ---------- journals ---------- */
function journalTable(j) { return `<table class="tbl"><thead><tr><th>Account</th><th>Estate · Department</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>${j.lines.map(l => `<tr><td>${esc(acctLabel(l.acct))}</td><td>${esc([l.estName, l.dept].filter(Boolean).join(' · '))}${l.note ? `<div class="small muted">${esc(l.note)}</div>` : ''}</td><td class="num">${l.dr ? money(l.dr) : ''}</td><td class="num">${l.cr ? money(l.cr) : ''}</td></tr>`).join('')}<tr><th colspan="2">Total</th><th class="num">${money(sum(j.lines, l => l.dr))}</th><th class="num">${money(sum(j.lines, l => l.cr))}</th></tr></tbody></table>`; }
function accJournals() {
  const rows = () => DB.q('journals').map(j => ({ ...j, byName: userName(j.by) }));
  const all = DB.q('journals'); const posted = all.filter(j => j.status === 'posted'); const wait = all.filter(j => j.status === 'pending'); const mk = monthKey(today()); const thisM = posted.filter(j => monthKey(j.date) === mk);
  const tiles = `<div class="grid g4 fx-tiles">${tile({ cls: 'lime', ic: 'clock', title: 'Awaiting approval', value: wait.length, sub: wait.length ? moneyShort(sum(wait, j => j.total)) + ' waiting for a second officer' : 'Nothing is waiting' })}${tile({ ic: 'check', title: 'Posted', value: posted.length, sub: moneyShort(sum(posted, j => j.total)) + ' in total' })}${tile({ ic: 'calendar', title: 'Posted this month', value: thisM.length, sub: moneyShort(sum(thisM, j => j.total)) })}${tile({ cls: 'dark', ic: 'x', title: 'Rejected or reversed', value: all.filter(j => ['rejected', 'reversed'].includes(j.status)).length, sub: 'Kept for the audit trail' })}</div>`;
  return tiles + fxTable({ id: 'journals', title: 'Journals', rows, ph: 'Search journals, memos or sources', sort: { k: 'date', dir: -1 }, onRow: j => openJournal(j.id), filters: [{ k: 'status', l: 'Status', o: ['draft', 'posted', 'pending', 'rejected', 'reversed'], get: j => j.status }, { k: 'source', l: 'Source', o: ['manual', 'payment', 'sale', 'commission', 'expense', 'bill', 'invoice', 'payroll', 'depr', 'asset', 'tax'], get: j => j.source }], cols: [{ k: 'no', l: 'Journal' }, { k: 'date', l: 'Date', r: j => fmtDate(j.date), sv: j => j.date }, { k: 'memo', l: 'Memo' }, { k: 'source', l: 'Source', r: j => `<span class="tag">${esc(j.source)}</span>`, x: j => j.source }, { k: 'total', l: 'Amount', num: true, r: j => money(j.total) }, { k: 'status', l: 'Status', r: j => spill(j.status) }] }, { ic: 'file', pill: fxCount(all.length, 'journal', 'journals') });
}
ACT['jv.open'] = el => openJournal(el.dataset.id);
function openJournal(id) {
  openDrawer(() => { const j = DB.get('journals', id); if (!j) return null; const a = DB.q('approvals').find(x => (j.approvalId && x.id === j.approvalId) || (['journal', 'manual_journal'].includes(x.type) && x.ref === id));
    return { title: esc(j.no) + ' · ' + esc(j.memo), body: `<div class="row" style="margin-bottom:12px">${spill(j.status)}<span class="tag">${esc(j.source)}</span></div>${kv([['Date', fmtDate(j.date)], ['Raised by', esc(userName(j.by))], ['Reference', esc(j.reference || j.ref || '—')], j.kind && j.kind !== 'normal' ? ['Type', j.kind === 'recurring' ? 'Recurring' + (j.until ? ' until ' + fmtDate(j.until) : '') : 'Reversing'] : null, j.note ? ['Note', esc(j.note)] : null])}<div class="sec"><h4>Lines</h4>${journalTable(j)}</div>${a ? `<div class="sec"><h4>Approval</h4>${chainView(a)}</div>` : ''}`, foot: (a && canDecide(a) ? `<button class="btn danger" data-act="appr.reject" data-id="${a.id}">Reject</button><button class="btn primary" data-act="appr.approve" data-id="${a.id}">Approve</button>` : '') + (['draft', 'rejected'].includes(j.status) && j.mine ? `<button class="btn danger" data-act="jv.delete" data-id="${id}">Delete</button><button class="btn" data-act="jv.edit" data-id="${id}">Edit</button><button class="btn primary" data-act="jv.send" data-id="${id}">Submit for approval</button>` : '') + (j.source === 'manual' && accW() ? `<button class="btn" data-act="jv.copy" data-id="${id}">Copy</button>` : '') + (j.status === 'posted' && accW() && perm('accounting', 'post') && j.source === 'manual' && !j.reversesId ? `<button class="btn" data-act="jv.reverse" data-id="${id}">Reverse</button>` : '') || '<button class="btn" data-act="ov.close">Close</button>' };
  }, { wide: true });
}
ACT['jv.reverse'] = el => { const j = DB.get('journals', el.dataset.id); askText('Reverse journal', 'Reason', n => { apiAct(() => API.post('/accounting/journals/' + j.id + '/reverse', { reason: n }), { reload: ['journals'], ok: r => 'Reversed as ' + r.journal_no }); }); };
let JF = null;
const jfBlank = () => ({ id: '', date: today(), memo: '', ref: '', kind: 'normal', until: '', lines: [{ acct: '', dr: '', cr: '', est: '', dept: '', note: '' }, { acct: '', dr: '', cr: '', est: '', dept: '', note: '' }] });
const jfFoot = () => `<button class="btn" data-act="ov.close">Cancel</button><button class="btn" data-act="jv.save">Save draft</button><button class="btn primary" id="jf-submit" data-act="jv.submit">Submit for approval</button>`;
function jfOpen() { const id = openModal({ title: JF.id ? 'Edit journal' : 'Manual journal', xl: true, live: false, body: jfBody(), foot: jfFoot() }); OV.stack.find(e => e.id === id).root.addEventListener('input', jfInput); jfTotals(); }
ACT['jv.new'] = () => { JF = jfBlank(); jfOpen(); };
const jfFrom = (j, copy) => ({ id: copy ? '' : j.id, date: copy ? today() : j.date, memo: copy ? j.memo : j.memo, ref: j.reference || '', kind: j.kind || 'normal', until: j.until || '', lines: j.lines.map(l => ({ acct: l.acct, dr: l.dr || '', cr: l.cr || '', est: l.est || '', dept: l.deptId || '', note: l.note || '' })) });
ACT['jv.edit'] = el => { const j = DB.get('journals', el.dataset.id); if (!j) return; closeOverlay(); JF = jfFrom(j, false); jfOpen(); };
ACT['jv.copy'] = el => { const j = DB.get('journals', el.dataset.id); if (!j) return; closeOverlay(); JF = jfFrom(j, true); JF.memo = j.memo; jfOpen(); toast('Copied into a new draft. Check the date and amounts.'); };
ACT['jv.delete'] = el => { confirmDlg('The draft is removed. It was never posted, so nothing in the books changes.', () => apiAct(() => API.del('/accounting/manual-journals/' + el.dataset.id), { reload: ['journals'], ok: 'Draft deleted' }).then(r => { if (r) closeOverlay(); }), { title: 'Delete this draft?', yes: 'Delete', danger: true }); };
ACT['jv.send'] = el => { apiAct(() => API.post('/accounting/manual-journals/' + el.dataset.id + '/submit', {}), { reload: ['journals', 'approvals'], ok: 'Submitted for approval' }).then(r => { if (r) closeOverlay(); }); };
function jfBody() {
  const accts = DB.q('accounts').sort(by(a => a.code)); const ests = DB.q('estates') || []; const depts = DB.q('depts');
  const sel = 'border:1px solid #CBD1CB;border-radius:10px;padding:8px';
  const kinds = [['normal', 'Normal (posts once)'], ['recurring', 'Recurring (repeats monthly)'], ['reversing', 'Reversing (undoes itself next month)']];
  return `<div class="fgrid"><div class="fld"><label>Journal date</label><input type="date" id="jf-date" value="${JF.date}"></div><div class="fld"><label>Reference</label><input id="jf-ref" value="${esc(JF.ref)}" placeholder="Invoice, receipt or file number"></div><div class="fld"><label>Type</label><select id="jf-kind">${opts(kinds, JF.kind)}</select></div>${JF.kind === 'recurring' ? `<div class="fld"><label>Repeat until</label><input type="date" id="jf-until" value="${JF.until}"></div>` : ''}<div class="fld" style="grid-column:1/-1"><label>Narration</label><input id="jf-memo" value="${esc(JF.memo)}" placeholder="What is this for?"></div></div><div style="overflow-x:auto"><table class="tbl" style="margin-top:12px;min-width:880px"><thead><tr><th>Account</th><th>Estate</th><th>Department</th><th>Line note</th><th class="num">Debit</th><th class="num">Credit</th><th></th></tr></thead><tbody>${JF.lines.map((l, i) => `<tr><td><select data-jf="acct" data-i="${i}" style="width:100%;min-width:230px;${sel}">${opts(accts.map(a => [a.code, a.code + ' · ' + a.name]), l.acct, 'Select account')}</select></td><td><select data-jf="est" data-i="${i}" style="${sel}">${opts(ests.map(x => [x.id, x.name]), l.est, '—')}</select></td><td><select data-jf="dept" data-i="${i}" style="${sel}">${opts(depts.map(d => [d.id, d.name]), l.dept, '—')}</select></td><td><input data-jf="note" data-i="${i}" value="${esc(l.note)}" style="width:150px;${sel}"></td><td><input type="number" data-jf="dr" data-i="${i}" value="${l.dr}" min="0" style="width:120px;text-align:right;${sel}"></td><td><input type="number" data-jf="cr" data-i="${i}" value="${l.cr}" min="0" style="width:120px;text-align:right;${sel}"></td><td><button class="btn sm ghost" data-act="jv.del" data-i="${i}" aria-label="Remove line">${icon('x', 'sm')}</button></td></tr>`).join('')}</tbody></table></div><div class="row" style="margin-top:10px"><button class="btn sm" data-act="jv.add">${icon('plus', 'sm')} Add line</button><span class="sp"></span><span id="jf-bal"></span></div><p class="small muted" style="margin-top:8px">Manual journals need approval from a different officer before they post. Save a draft to finish later.${JF.kind === 'reversing' ? ' A reversing journal posts its opposite on the first day of the next month.' : ''}</p>`;
}
function jfTotals() {
  const dr = sum(JF.lines, l => l.dr), cr = sum(JF.lines, l => l.cr), ok = Math.abs(dr - cr) < .01 && dr > 0; const el = $('#jf-bal');
  if (el) el.innerHTML = ok ? `<span class="pill ok">Balanced · ${money(dr)}</span>` : `<span class="pill warn">Out of balance by ${money(Math.abs(dr - cr))} (Dr ${money(dr)} · Cr ${money(cr)})</span>`;
  const b = $('#jf-submit'); if (b) { b.disabled = !ok; b.title = ok ? '' : 'Debits and credits must be equal first'; }
}
function jfInput(e) {
  const t = e.target;
  if (t.id === 'jf-date') JF.date = t.value; else if (t.id === 'jf-memo') JF.memo = t.value; else if (t.id === 'jf-ref') JF.ref = t.value; else if (t.id === 'jf-until') JF.until = t.value;
  else if (t.id === 'jf-kind') { JF.kind = t.value; if (e.type === 'change') jfRepaint(); } else if (t.dataset.jf) JF.lines[+t.dataset.i][t.dataset.jf] = t.value;
  jfTotals();
}
const jfRepaint = () => { const e = OV.stack[OV.stack.length - 1]; paintOverlay(e, { title: JF.id ? 'Edit journal' : 'Manual journal', body: jfBody(), foot: jfFoot() }); jfTotals(); };
ACT['jv.add'] = () => { JF.lines.push({ acct: '', dr: '', cr: '', est: '', dept: '', note: '' }); jfRepaint(); };
ACT['jv.del'] = el => { if (JF.lines.length > 2) JF.lines.splice(+el.dataset.i, 1); jfRepaint(); };
setTimeout(() => document.addEventListener('change', e => { if (JF && e.target.id && e.target.id.startsWith('jf-') || (e.target.dataset && e.target.dataset.jf && JF)) jfInput(e); }), 0);
function jfPayload() {
  const lines = JF.lines.filter(l => l.acct && (+l.dr || +l.cr));
  return { entry_date: JF.date, memo: JF.memo, reference: JF.ref.trim() || null, kind: JF.kind, repeat_until: JF.kind === 'recurring' && JF.until ? JF.until : null,
    lines: lines.map(l => ({ account_code: l.acct, debit_kobo: kobo(+l.dr || 0), credit_kobo: kobo(+l.cr || 0), memo: l.note || undefined, estate_id: l.est || null, department_id: l.dept || null })) };
}
function jfCheck(final) {
  const p = jfPayload();
  if (!JF.memo.trim() || JF.memo.trim().length < 3) return toast('Add a narration so approvers know what this is for.', 'warn');
  if (p.lines.length < 2) return toast('A journal needs at least two lines.', 'warn');
  if (final) { const dr = sum(JF.lines, l => +l.dr || 0), cr = sum(JF.lines, l => +l.cr || 0); if (Math.abs(dr - cr) > .01) return toast('Debits and credits must be equal before you submit.', 'bad'); if (periodClosed(JF.date)) return toast(monthLabel(monthKey(JF.date)) + ' is closed. Use a date in an open period.', 'bad'); if (JF.kind === 'recurring' && !JF.until) return toast('Say when a recurring journal should stop repeating.', 'warn'); }
  return p;
}
ACT['jv.save'] = () => {
  const p = jfCheck(false); if (!p) return;
  apiAct(async () => { if (JF.id) return API.put('/accounting/manual-journals/' + JF.id, p); return API.post('/accounting/manual-journals', { ...p, draft: true }); }, { reload: ['journals'], ok: 'Draft saved' }).then(r => { if (r) closeOverlay(); });
};
ACT['jv.submit'] = () => {
  const p = jfCheck(true); if (!p) return;
  apiAct(async () => { if (JF.id) { await API.put('/accounting/manual-journals/' + JF.id, p); return API.post('/accounting/manual-journals/' + JF.id + '/submit', {}); } return API.post('/accounting/manual-journals', p); }, { reload: ['journals', 'approvals'], ok: 'Submitted for approval' }).then(r => { if (r) closeOverlay(); });
};
