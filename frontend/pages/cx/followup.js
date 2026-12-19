'use strict';
/* Customer experience: Follow-up (who needs reaching out), Documentation (the two-week clock), Reports (the month with trends), the client list upload, the Tri-Pay check and settings. */

/* ---------- Follow-up: promises and pick-ups still waiting, changes the client has not been told about, clients going quiet ---------- */
function cxFollow() {
  const fu = DB.q('cxfollow').slice().sort(by(f => f.daysOpen, -1));
  const untold = DB.q('cxchanges').filter(c => !c.informed);
  const quiet = DB.q('clients').filter(c => (c.payStatus || c.purchases) && cxQuiet(c)).sort(by(c => c.lastContact || 0));
  const tiles = sgTiles([
    { cls: 'lime', ic: 'clipboard', title: 'Waiting for the client', value: fu.length, sub: fu.filter(f => f.kind === 'payment').length + ' payment promises · ' + fu.filter(f => f.kind === 'pickup').length + ' pick-ups' },
    { ic: 'warn', title: 'Changes not yet told', value: untold.length, sub: untold.length ? 'The client should hear it from us first' : 'Everyone is up to date' },
    { ic: 'phone', title: 'Due a check-in', value: quiet.length, sub: 'Not spoken to for ' + cxs().checkin_months + ' months (' + cxs().checkin_months_hni + ' for HNI)' },
    { cls: 'dark', ic: 'clock', title: 'Oldest follow-up', value: fu.length ? fu[0].daysOpen : 0, unit: 'days', sub: fu.length ? esc(fu[0].client) : 'Nothing waiting' }
  ]);
  const fuCard = card('Waiting for the client', fu.length ? fu.map(f => lrow({ ic: f.kind === 'payment' ? 'coins' : 'file', title: esc(f.client), sub: esc(CXI_FOLLOW[f.kind] || f.kind) + ' · ' + esc(f.summary) + (f.promise ? ' · promised ' + fmtDate(f.promise) : ''), right: spill(f.daysOpen + ' days open', f.daysOpen > 14 ? 'bad' : f.daysOpen > 7 ? 'warn' : 'mute') + (cxMayLog() ? ` <button class="btn sm" data-act="cxi.resolve" data-id="${f.id}">Followed through</button>` : ''), href: '#/cx/client/' + f.clientId })).join('') : emptyState('No promises or pick-ups are waiting.', 'check'), { ic: 'clipboard' });
  const chgCard = card('Changes the client has not been told about', untold.length ? untold.map(c => lrow({ ic: 'warn', title: esc(c.client), sub: esc(c.what) + ' · ' + fmtDate(isoDate(c.at)), right: cxMayLog() ? `<button class="btn sm primary" data-act="chg.inform" data-id="${c.id}">Client told</button>` : '', href: '#/cx/client/' + c.clientId })).join('') : emptyState('Every change has been told to the client.', 'check'), { ic: 'warn' });
  const quietCard = card('Due a check-in', quiet.length ? quiet.slice(0, 40).map(c => lrow({ av: c.name, title: esc(c.name) + (c.hni ? ' ' + spill('HNI', 'dark') : ''), sub: 'Last contact: ' + (c.lastContact ? fmtDate(isoDate(c.lastContact)) + ' · ' + ago(c.lastContact) : 'never logged') + ' · ' + esc(c.phone), right: payPill(c.payStatus), href: '#/cx/client/' + c.id })).join('') : emptyState('Nobody has gone quiet.', 'check'), { ic: 'phone' });
  const settings = cxW() && perm('cx', 'manage') ? `<button class="btn" data-act="cxs.edit">${icon('settings', 'sm')} Reminder Settings</button>` : '';
  return tiles + sgBar('', settings) + `<div class="grid g2" style="align-items:start"><div class="stack">${fuCard}${chgCard}</div><div class="stack">${quietCard}</div></div>`;
}

/* ---------- Documentation: a client who has paid in full is owed their documents within two weeks ---------- */
function cxDocs() {
  const all = DB.q('cxdocs'); const openC = all.filter(d => ['pending', 'in_progress'].includes(d.status));
  const tiles = sgTiles([
    { cls: 'lime', ic: 'file', title: 'In the pipeline', value: openC.length, sub: openC.filter(d => d.status === 'pending').length + ' waiting for Admin to begin' },
    { ic: 'clock', title: 'Due within a week', value: openC.filter(d => d.daysLeft != null && d.daysLeft >= 0 && d.daysLeft <= 7).length, sub: 'Send these clients an update' },
    { ic: 'warn', title: 'Overdue', value: openC.filter(d => d.daysLeft != null && d.daysLeft < 0).length, sub: 'Past the ' + cxs().documentation_days + '-day deadline' },
    { cls: 'dark', ic: 'check', title: 'Ready or collected', value: all.filter(d => ['ready', 'collected'].includes(d.status)).length, sub: all.filter(d => d.status === 'ready').length + ' ready for pick-up' }
  ]);
  const seg = sgFilter('cxdocs', 'st', Object.entries(DOC_ST).map(([k, v]) => [k, v[0], all.filter(d => d.status === k).length]), 'All');
  return tiles + sgBar(seg, `<span class="sg-hint">${icon('clock', 'sm')} The clock starts at final payment. CX and Admin are both reminded at the half-way mark, and again if it runs late.</span>`)
    + tableV({ kanban: { items: DB.q('cxdocs'), cols: Object.entries(DOC_ST).map(([k, v]) => [k, v[0], k === 'ready' || k === 'collected' ? 'check' : 'file']), of: d => d.status, open: d => vwGo('cx/client/' + d.clientId), card: d => ({ top: `<span class="tag">${esc(d.saleNo || '')}</span>`, title: d.client, sub: esc(d.plot || ''), late: d.daysLeft != null && d.daysLeft < 0 && ['pending', 'in_progress'].includes(d.status), meta: '', due: d.daysLeft == null ? '' : `<span class="wk-due ${d.daysLeft < 0 ? 'late' : ''}">${d.daysLeft < 0 ? Math.abs(d.daysLeft) + ' days late' : d.daysLeft + ' days left'}</span>` }) },
    gantt: { items: DB.q('cxdocs'), head: 'Client', legend: 'In progress', start: d => vwDay(d.opened), end: d => vwDay(d.collected) || vwDay(d.ready) || vwDay(d.deadline), title: d => d.client, sub: d => d.saleNo, label: d => (DOC_ST[d.status] || [d.status])[0], tone: d => ['ready', 'collected'].includes(d.status) ? 'done' : d.daysLeft != null && d.daysLeft < 0 ? 'late' : '', open: d => vwGo('cx/client/' + d.clientId) } }, { id: 'cxdocs', title: 'Documentation', rows: () => DB.q('cxdocs'), ph: 'Search by client or plot', sort: { k: 'deadline', dir: 1 }, onRow: d => go('cx/client/' + d.clientId), empty: 'No documentation cases yet. One opens when a client pays in full.',
      filters: [{ k: 'st', l: 'Status', o: Object.entries(DOC_ST).map(([k, v]) => [k, v[0]]), get: d => d.status }],
      cols: [{ k: 'client', l: 'Client', r: d => `<div class="cellmain"><b>${esc(d.client)}</b><span>${esc(d.saleNo)} · ${esc(d.plot)}</span></div>`, x: d => d.client },
        { k: 'status', l: 'Status', r: d => spill(DOC_ST[d.status][0], DOC_ST[d.status][1]), x: d => DOC_ST[d.status][0] },
        { k: 'deadline', l: 'Due by', sv: d => d.deadline, r: d => fmtDate(isoDate(d.deadline)), x: d => fmtDate(isoDate(d.deadline)) },
        { k: 'daysLeft', l: 'Time left', sv: d => d.daysLeft == null ? 9e9 : d.daysLeft, r: d => d.daysLeft == null ? '—' : spill(d.daysLeft < 0 ? Math.abs(d.daysLeft) + ' days overdue' : d.daysLeft + ' days', d.daysLeft < 0 ? 'bad' : d.daysLeft <= 7 ? 'warn' : 'ok'), x: d => d.daysLeft },
        { k: 'untold', l: 'Changes', r: d => d.untold ? spill(d.untold + ' not told', 'bad') : (d.changes ? spill(d.changes + ' told', 'ok') : '<span class="muted">None</span>'), x: d => d.untold },
        { k: 'clientUpdate', l: 'Update sent', r: d => d.clientUpdate ? fmtDate(isoDate(d.clientUpdate)) : '<span class="muted">—</span>', x: d => d.clientUpdate ? fmtDate(isoDate(d.clientUpdate)) : '' },
        { k: 'a', l: '', r: d => cxMayLog() ? (d.status === 'pending' ? `<button class="btn sm" data-act="doc.start" data-id="${d.id}">Admin begun</button>` : d.status === 'in_progress' ? `<button class="btn sm" data-act="doc.update" data-id="${d.id}">Update client</button> <button class="btn sm primary" data-act="doc.ready" data-id="${d.id}">Mark ready</button>` : d.status === 'ready' ? `<button class="btn sm primary" data-act="doc.collected" data-id="${d.id}">Collected</button>` : '') : '' }] });
}

/* ---------- Reports: the month with its trend, complaints by type, channels, themes ---------- */
function cxReports() {
  const r = DB.q('cxmonthly')[0]; if (!r) return emptyState('Loading the report…', 'trend');
  const m = r.trend[r.trend.length - 1], prev = r.trend[r.trend.length - 2] || {};
  const delta = (a, b, inv) => b == null || a == null ? '' : (a === b ? 'same as last month' : (a > b ? '+' : '') + (Math.round((a - b) * 10) / 10) + ' on last month');
  const tiles = sgTiles([
    { cls: 'lime', ic: 'headset', title: 'Tickets', value: m.tickets, delta: prev.tickets != null ? deltaLine(m.tickets, prev.tickets, { lower: true, vs: 'vs ' + monthLabel(prev.month) }) : '', sub: 'Raised in the month' },
    { ic: 'warn', title: 'Complaints', value: m.complaints, delta: prev.complaints != null ? deltaLine(m.complaints, prev.complaints, { lower: true, vs: 'vs ' + monthLabel(prev.month) }) : '', sub: 'Raised in the month' },
    { ic: 'smile', title: 'NPS', value: m.nps == null ? '—' : m.nps, delta: m.nps != null && prev.nps != null ? deltaLine(m.nps, prev.nps, { vs: 'vs ' + monthLabel(prev.month) }) : '', sub: m.nps_n + ' answers · CSAT ' + (m.csat == null ? '—' : m.csat) },
    { cls: 'dark', ic: 'coins', title: 'Collected in Tri-Pay', value: moneyShort(m.collected_kobo / 100), delta: prev.collected_kobo != null ? deltaLine(m.collected_kobo, prev.collected_kobo, { vs: 'vs ' + monthLabel(prev.month) }) : '', sub: m.payments + ' confirmed payments' }
  ]);
  const months = [];
  const d0 = new Date(); for (let i = 0; i < 12; i++) { const d = new Date(d0.getFullYear(), d0.getMonth() - i, 1); months.push([d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })]); }
  const picker = `<span class="row wrap"><select class="chip" style="height:40px" data-on="cxm.month" aria-label="Month">${opts(months, r.month)}</select><button class="btn" data-act="cxm.csv" data-month="${r.month}">${icon('download', 'sm')} Download</button></span>`;
  const trend = card('Four months', `<div class="scroll"><table class="tbl"><thead><tr><th>Month</th><th class="n">Tickets</th><th class="n">Complaints</th><th class="n">WhatsApp</th><th class="n">CSAT</th><th class="n">NPS</th><th class="n">Reviews left</th><th class="n">Conversations</th><th class="n">Wellness visits</th><th class="n">Collected</th></tr></thead><tbody>${r.trend.map(t => `<tr><td><b>${esc(t.month)}</b></td><td class="n">${t.tickets}</td><td class="n">${t.complaints}</td><td class="n">${t.whatsapp}</td><td class="n">${t.csat == null ? '—' : t.csat}</td><td class="n">${t.nps == null ? '—' : t.nps}</td><td class="n">${t.reviews_left}</td><td class="n">${t.interactions}</td><td class="n">${t.wellness}</td><td class="n">${moneyShort(t.collected_kobo / 100)}</td></tr>`).join('')}</tbody></table></div>`, { ic: 'trend' });
  const types = card('Complaints by type', sgRows(r.complaint_types.map(x => ({ l: cxTypeName(x.type) || 'Not specified', v: x.n })), { empty: 'No complaints this month.', ic: 'check' }), { ic: 'warn' });
  const chans = card('Tickets by channel', sgRows(r.channels.map(x => ({ l: TK_CH_IN[x.channel] || x.channel, v: x.n })), { empty: 'No tickets this month.', ic: 'inbox' }), { ic: 'chat' });
  const repeat = card('Clients who complained more than once', r.repeat_complainants.length ? r.repeat_complainants.map(x => lrow({ ic: 'warn', title: esc(x.client), right: spill(x.complaints + ' complaints', 'bad') })).join('') : emptyState('No repeat complaints.', 'check'), { ic: 'users' });
  const th = card('What drives scores', sgRows(r.themes.map(t => ({ l: t.name, v: t.feedback + t.interactions })), { empty: 'Tag scores and conversations with themes to see this.', ic: 'tag' }), { ic: 'tag' });
  const rv = card('Reviews', `<div class="kv"><dt>Left a review</dt><dd>${r.reviews.left_yes}</dd><dt>On Google</dt><dd>${r.reviews.google}</dd><dt>Has not left one</dt><dd>${r.reviews.left_no}</dd><dt>Declined</dt><dd>${r.reviews.declined}</dd><dt>Conversion</dt><dd>${r.reviews.conversion_pct}% of clients (target ${r.reviews.target_pct}%)</dd></div>`, { ic: 'trophy' });
  return tiles + sgBar('', picker) + `<div class="stack">${trend}</div><div class="grid g2" style="align-items:start;margin-top:16px"><div class="stack">${types}${repeat}</div><div class="stack">${chans}${th}${rv}</div></div>`;
}
ACT['cxm.month'] = el => { CXM_MONTH = el.value; DB.invalidate('cxmonthly'); render(); };
ACT['cxm.csv'] = el => apiAct(() => hrDownload('/cx/reports/monthly.csv', 'cx-report-' + el.dataset.month + '.csv', { month: el.dataset.month }), { render: false });

/* ---------- the client list upload ---------- */
ACT['cxc.import'] = () => {
  const id = openModal({ title: 'Upload The Client List', wide: true, live: false, body: `<p class="muted" style="margin-bottom:10px">One row per client, with a header row. Columns (any order): <code>name, phone, email, payment_status, plan, next_due_date, balance, plot, birthday, hni, residency, last_contact, product_interest, address</code>. <b>name</b> and <b>phone</b> are required. Payment status is <i>active installment</i>, <i>completed</i> or <i>defaulting</i>; include completed clients. A phone number already in the system updates that client. <a href="#" data-act="cxc.template">Download a template</a></p>
    <label class="chip" style="width:100%"><input type="file" id="cxcf" accept=".csv,text/csv" aria-label="Choose the client list"></label><div id="cxcres" style="margin-top:12px"></div>`,
    foot: `<button class="btn" data-act="ov.close">Cancel</button><button class="btn primary" id="cxcgo" disabled>Import</button>` });
  const e = OV.stack.find(x => x.id === id); let csv = '';
  const show = (r, committed) => { $('#cxcres', e.root).innerHTML = `<div class="alert ${r.errors.length ? '' : 'ok'}"><span>${committed ? 'Imported: ' : 'This would add '}<b>${r.created}</b> new clients and update <b>${r.updated}</b>${r.skipped ? `, and skip <b>${r.skipped}</b>` : ''}. Active installment ${r.by_status.active_installment}, completed ${r.by_status.completed}, defaulting ${r.by_status.defaulting}, no status ${r.by_status.none}.</span></div>${r.errors.length ? `<div class="small" style="margin-top:8px;max-height:160px;overflow:auto">${r.errors.slice(0, 40).map(x => `Row ${x.row}${x.name ? ' (' + esc(x.name) + ')' : ''}: ${esc(x.message)}`).join('<br>')}</div>` : ''}`; };
  $('#cxcf', e.root).addEventListener('change', ev => { const f = ev.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = async () => { csv = rd.result; try { const r = await API.post('/cx/clients/import', { csv, commit: false }); show(r, false); $('#cxcgo', e.root).disabled = !(r.created + r.updated); $('#cxcgo', e.root).textContent = 'Import ' + (r.created + r.updated) + ' clients'; } catch (er) { $('#cxcres', e.root).innerHTML = `<div class="alert"><span>${esc(er.message)}</span></div>`; } }; rd.readAsText(f); });
  $('#cxcgo', e.root).addEventListener('click', async () => { const b = $('#cxcgo', e.root); b.disabled = true; try { const r = await API.post('/cx/clients/import', { csv, commit: true }); show(r, true); DB.invalidate('clients'); toast('Clients imported', 'ok'); render(); b.textContent = 'Done'; } catch (er) { toast(er.message, 'bad'); b.disabled = false; } });
};
ACT['cxc.template'] = () => download('client-list-template.csv', 'name,phone,email,payment_status,plan,next_due_date,balance,plot,birthday,hni,residency,last_contact,product_interest,address\nAda Obi,08031234567,ada@mail.example,active installment,12 months,2027-02-01,1500000,A12 Swiss Garden,1980-03-14,no,local,2026-09-01,,12 Allen Ave Ikeja\nBola Ade,08051234567,,completed,,,0,,1975-07-14,yes,diaspora,2026-06-20,wellness', 'text/csv');

/* ---------- check the list against the Tri-Pay schedule ---------- */
ACT['cxc.check'] = () => {
  const id = openModal({ title: 'Check The List Against Tri-Pay', wide: true, live: false, body: `<p class="muted" style="margin-bottom:10px">Compares each active client\'s plan, next due date and balance on the client list with the schedule Tri-Pay holds. Check a sample after an upload, then everyone once the sample is clean.</p><div class="row wrap"><label class="chip"><span style="margin-right:8px">Sample of</span><input type="number" id="cxsample" value="10" min="1" max="500" style="width:70px" aria-label="Sample size"></label><button class="btn primary" id="cxsgo">Check A Sample</button><button class="btn" id="cxall">Check Everyone</button></div><div id="cxcheck" style="margin-top:14px"></div>`, foot: '<button class="btn" data-act="ov.close">Close</button>' });
  const e = OV.stack.find(x => x.id === id);
  const run = async n => { const box = $('#cxcheck', e.root); box.innerHTML = '<p class="muted">Checking…</p>'; try { const r = await API.get('/cx/clients/reconcile', n ? { sample: n } : undefined);
    box.innerHTML = `<div class="alert ${r.differs || r.not_in_tripay ? '' : 'ok'}"><span>Checked <b>${r.checked}</b>${r.sampled ? ' of ' + r.of : ''} active clients: <b>${r.matches}</b> match, <b>${r.differs}</b> differ, <b>${r.not_in_tripay}</b> are not in Tri-Pay${r.no_list_data ? ', ' + r.no_list_data + ' had nothing to compare' : ''}.</span></div>`
      + (r.items.filter(i => i.result !== 'matches').length ? `<div style="margin-top:10px;max-height:320px;overflow:auto">${r.items.filter(i => i.result !== 'matches').map(i => lrow({ ic: 'warn', title: esc(i.name) + (i.sale_no ? ' · ' + esc(i.sale_no) : ''), sub: esc((i.differences || []).join(' | ')), right: spill(i.result === 'differs' ? 'Differs' : i.result === 'not_in_tripay' ? 'Not in Tri-Pay' : 'No data', 'warn'), href: '#/cx/client/' + i.client_id })).join('')}</div>` : ''); } catch (er) { box.innerHTML = `<div class="alert"><span>${esc(er.message)}</span></div>`; } };
  $('#cxsgo', e.root).addEventListener('click', () => run(Math.max(1, +$('#cxsample', e.root).value || 10))); $('#cxall', e.root).addEventListener('click', () => run(0));
};

/* ---------- settings: how long before a check-in, the documentation clock, the review target, and the lists CX picks from ---------- */
ACT['cxs.edit'] = () => {
  const s = cxs(); const list = a => a.map(x => x.name).join('\n');
  openForm({ title: 'Reminder Settings', wide: true, vals: { m: String(s.checkin_months), h: String(s.checkin_months_hni), d: String(s.documentation_days), r: String(s.review_target_pct), th: list(s.themes), ct: list(s.complaint_types) }, submit: 'Save', fields: [
    { n: 'm', l: 'Check in after this many months without contact', t: 'number', req: true, half: true, min: 1 }, { n: 'h', l: 'HNI clients: months', t: 'number', req: true, half: true, min: 1 },
    { n: 'd', l: 'Days to deliver documents after final payment', t: 'number', req: true, half: true, min: 2 }, { n: 'r', l: 'Review target (% of clients)', t: 'number', req: true, half: true, min: 0, max: 100 },
    { n: 'th', l: 'Feedback themes (one per line)', t: 'textarea', req: true }, { n: 'ct', l: 'Complaint types (one per line)', t: 'textarea', req: true }],
  onSubmit: v => {
    const keyOf = (n, used) => { let k = n.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40); if (!/^[a-z]/.test(k)) k = 'x_' + k; while (used.has(k)) k += '_2'; used.add(k); return k; };
    const pairs = (text, old) => { const used = new Set(); return text.split('\n').map(x => x.trim()).filter(Boolean).map(name => { const ex = old.find(o => o.name.toLowerCase() === name.toLowerCase()); const key = ex ? ex.key : keyOf(name, used); used.add(key); return { key, name }; }); };
    apiAct(() => API.put('/cx/settings', { checkin_months: +v.m, checkin_months_hni: +v.h, documentation_days: +v.d, review_target_pct: +v.r, themes: pairs(v.th, s.themes), complaint_types: pairs(v.ct, s.complaint_types) }), { reload: ['cxsettings'], ok: 'Settings saved' });
  } });
};
