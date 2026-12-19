'use strict';
/* ----- Customer experience: clients -----
   The people the company sells to. Customer experience keeps their records: personal details, contact, identification (NIN and another ID),
   next of kin and notes. The NIN and the other ID number are stored encrypted by the server and shown masked; "Show NIN" opens them in full for
   people who may edit clients, and each view is written to the audit trail. */
const CXC_TITLES = ['Mr', 'Mrs', 'Miss', 'Ms', 'Chief', 'Dr', 'Engr.', 'Barr.', 'Pastor', 'Alhaji', 'Alhaja', 'Prof.'];
const CXC_MARITAL = ['Single', 'Married', 'Divorced', 'Widowed', 'Separated'];
const CXC_ID_TYPES = ['National ID (NIN slip)', "Driver's licence", 'International passport', "Voter's card", 'Other'];
const CXC_KIN = ['Spouse', 'Parent', 'Child', 'Sibling', 'Other relative', 'Friend', 'Employer', 'Other'];
const CXC_STATES = ['Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno', 'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT Abuja', 'Gombe', 'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos', 'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto', 'Taraba', 'Yobe', 'Zamfara', 'Outside Nigeria'];
const cxcW = () => perm('crm', 'create') || perm('crm', 'edit');
const cxcCanEdit = () => perm('crm', 'edit');
const cxcAge = dob => { if (!dob) return ''; const d = new Date(dob + 'T00:00:00'); if (isNaN(d)) return ''; const n = new Date(); let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--; return a >= 0 && a < 130 ? a : ''; };
const cxcP = c => c.profile || {};
const cxcKin = c => cxcP(c).next_of_kin || {};
const cxcComplete = c => { const p = cxcP(c), k = cxcKin(c); const need = [c.name, c.phone, c.address, p.date_of_birth, p.gender, p.has_nin, k.name, k.phone]; return Math.round(need.filter(Boolean).length / need.length * 100); };

function cxcRow(c) {
  const p = cxcP(c), k = cxcKin(c); const tks = DB.q('tickets').filter(t => t.clientId === c.id);
  const ss = DB.q('sales').filter(s => s.clientId === c.id && !['revoked', 'expired'].includes(s.status));
  return { ...c, nin: p.has_nin ? p.nin_masked : '', kinName: k.name || '', kinPhone: k.phone || '', occupation: p.occupation || '', nSales: ss.length, openTk: tks.filter(t => !['Resolved', 'Closed'].includes(t.status)).length, complete: cxcComplete(c), officerName: userName(c.officer), quiet: cxQuiet(c), lastContactAt: c.lastContact || 0 };
}

function cxClients() {
  const rows = () => DB.q('clients').map(cxcRow);
  const all = rows(); const noKin = all.filter(c => !c.kinName).length, noNin = all.filter(c => !c.nin).length;
  const by_ = k => all.filter(c => c.payStatus === k).length; const quiet = all.filter(c => c.quiet).length;
  const tiles = sgTiles([
    { cls: 'lime', ic: 'users', title: 'Clients', value: all.length, delta: monthDelta(DB.q('clients'), c => c.created), sub: all.filter(c => c.nSales).length + ' with a purchase' },
    { ic: 'coins', title: 'Active installment', value: by_('active_installment'), sub: by_('completed') + ' completed · ' + by_('defaulting') + ' defaulting' },
    { ic: 'phone', title: 'Due a check-in', value: quiet, sub: 'Not spoken to for ' + cxs().checkin_months + ' months (' + cxs().checkin_months_hni + ' for HNI)' },
    { cls: 'dark', ic: 'headset', title: 'Open tickets', value: sum(all, c => c.openTk), delta: monthDelta(DB.q('tickets'), t => t.created, { lower: true }), sub: all.filter(c => c.openTk).length + ' clients waiting for us' }
  ]);
  const seg = sgFilter('cxclients', 'pay', Object.entries(CX_PAY).map(([k, v]) => [k, v[0], by_(k)]), 'All clients');
  return tiles + sgBar(seg) + table({ id: 'cxclients', title: 'Clients', rows, ph: 'Search by name, phone, email or NIN', sort: { k: 'name', dir: 1 }, onRow: c => go('cx/client/' + c.id),
    filters: [{ k: 'pay', l: 'Payment status', o: Object.entries(CX_PAY).map(([k, v]) => [k, v[0]]), get: c => c.payStatus }, { k: 'hni', l: 'HNI', o: [['yes', 'HNI'], ['no', 'Not HNI']], get: c => c.hni ? 'yes' : 'no' }, { k: 'res', l: 'Diaspora or local', o: [['diaspora', 'Diaspora'], ['local', 'Local']], get: c => c.residency }, { k: 'quiet', l: 'Contact', o: [['yes', 'Due a check-in']], get: c => c.quiet ? 'yes' : '' }, { k: 'gap', l: 'Record', o: [['nin', 'No NIN'], ['kin', 'No next of kin'], ['tk', 'Open ticket']], get: c => (!c.nin ? 'nin ' : '') + (!c.kinName ? 'kin ' : '') + (c.openTk ? 'tk' : ''), match: (v, g) => g.includes(v) }],
    cols: [
      { k: 'name', l: 'Client', r: c => `<div class="row">${photoAvatar(c.name, cxcP(c).photo_file_id)}<div class="cellmain"><b>${esc(c.name)}</b><span>${esc(c.phone)}${c.email ? ' · ' + esc(c.email) : ''}</span></div></div>`, x: c => c.name },
      { k: 'payStatus', l: 'Payment', r: c => payPill(c.payStatus) + (c.hni ? ' ' + spill('HNI', 'dark') : '') + (c.residency ? ' ' + spill(c.residency === 'diaspora' ? 'Diaspora' : 'Local', 'info') : ''), x: c => (CX_PAY[c.payStatus] || [''])[0] },
      { k: 'lastContactAt', l: 'Last contact', sv: c => c.lastContactAt, r: c => c.lastContact ? (c.quiet ? spill(ago(c.lastContact), 'warn') : ago(c.lastContact)) : '<span class="pill mute nodot">Never logged</span>', x: c => c.lastContact ? fmtDate(isoDate(c.lastContact)) : '' },
      { k: 'nin', l: 'NIN', r: c => c.nin ? `<code>${esc(c.nin)}</code>` : '<span class="pill mute">Not on record</span>', x: c => c.nin },
      { k: 'kinName', l: 'Next of kin', r: c => c.kinName ? `<div class="cellmain"><b>${esc(c.kinName)}</b><span>${esc(c.kinPhone || '')}</span></div>` : '<span class="pill mute">Not on record</span>', x: c => c.kinName },
      { k: 'nSales', l: 'Purchases', num: true, r: c => c.nSales, x: c => c.nSales },
      { k: 'openTk', l: 'Open tickets', num: true, r: c => c.openTk ? spill(String(c.openTk), 'warn') : '0', x: c => c.openTk },
      { k: 'complete', l: 'Record', num: true, r: c => `<span class="small">${c.complete}%</span>`, x: c => c.complete + '%' }
    ] });
}

/* The form is the same for a new client and for editing one. */
function cxcFields(c, editing) {
  const p = cxcP(c || {}), k = cxcKin(c || {});
  const hasNin = !!p.has_nin;
  return [
    { n: 'sep1', t: 'sep', l: 'Basic information' },
    { n: 'title', l: 'Title', t: 'select', o: CXC_TITLES, half: true },
    { n: 'name', l: 'Full name', req: true, half: true, ph: 'As it should appear on their documents' },
    { n: 'maiden_name', l: 'Maiden name', half: true, ph: 'If applicable' },
    { n: 'gender', l: 'Gender', t: 'select', o: [['male', 'Male'], ['female', 'Female'], ['other', 'Other']], half: true },
    { n: 'date_of_birth', l: 'Date of birth', t: 'date', half: true, vf: v => v && v > today() ? 'The date of birth cannot be in the future' : '' },
    { n: 'marital_status', l: 'Marital status', t: 'select', o: CXC_MARITAL, half: true },
    { n: 'nationality', l: 'Nationality', half: true },
    { n: 'state_of_origin', l: 'State of origin', t: 'select', o: CXC_STATES, half: true },
    { n: 'sepE', t: 'sep', l: 'Current employment' },
    { n: 'employer', l: 'Employer', half: true, ph: 'Company or business name' },
    { n: 'designation', l: 'Designation', half: true, ph: 'Their role' },
    { n: 'occupation', l: 'Occupation', half: true, ph: 'Profession' },
    { n: 'work_phone', l: 'Work telephone', t: 'tel', half: true },
    { n: 'sep2', t: 'sep', l: 'Contact' },
    { n: 'phone', l: 'Phone', t: 'tel', req: true, half: true },
    { n: 'alternate_phone', l: 'Alternative phone', t: 'tel', half: true },
    { n: 'email', l: 'Email', t: 'email', half: true },
    { n: 'address', l: 'Permanent address', t: 'textarea', ph: 'Street, city, state' },
    { n: 'mailing_address', l: 'Residential mailing address', t: 'textarea', ph: 'If different from above' },
    { n: 'sep3', t: 'sep', l: 'Identification' },
    { n: 'nin', l: 'National Identification Number (NIN)', half: true, ph: hasNin ? 'Saved (' + p.nin_masked + '). Type to replace' : '11 digits', hint: hasNin ? 'Leave blank to keep the saved NIN.' : 'Kept encrypted. Shown masked on screen.', vf: v => v && !/^\d{11}$/.test(v) ? 'The NIN is exactly 11 digits' : '' },
    { n: 'id_type', l: 'Other ID (optional)', t: 'select', o: CXC_ID_TYPES, half: true },
    { n: 'id_number', l: 'Other ID number', half: true, ph: p.id_number_masked ? 'Saved (' + p.id_number_masked + '). Type to replace' : '' },
    { n: 'sep4', t: 'sep', l: 'Next of kin' },
    { n: 'nok_name', l: 'Full name', half: true },
    { n: 'nok_relationship', l: 'Relationship', t: 'select', o: CXC_KIN, half: true },
    { n: 'nok_phone', l: 'Phone', t: 'tel', half: true },
    { n: 'nok_email', l: 'Email', t: 'email', half: true },
    { n: 'nok_address', l: 'Address', t: 'textarea' },
    { n: 'sepP', t: 'sep', l: 'Purpose of purchase' },
    { n: 'purpose_of_purchase', l: 'Purpose', t: 'select', o: ['Residential', 'Reselling'] },
    { n: 'sepB', t: 'sep', l: 'Their bank account (used for any refund)' },
    { n: 'refund_bank', l: 'Bank name', half: true },
    { n: 'refund_account_number', l: 'Account number', half: true, ph: '10 digits', vf: v => v && !/^\d{10}$/.test(v) ? 'The account number is 10 digits' : '' },
    { n: 'refund_account_name', l: 'Account name', ph: 'As it appears on the account' },
    { n: 'sepR', t: 'sep', l: 'Referral, terms and signature' },
    { n: 'referral_code', l: 'Referral code (if a realtor referred them)', half: true, ph: 'The code the realtor gave them' },
    { n: 'signature_name', l: 'Signature (type their full name as entered above)', half: true },
    { n: 'terms_accepted', t: 'check', l: 'The client has read and accepted the terms, and signed the subscription form' },
    { n: 'sep5', t: 'sep', l: 'Other' },
    { n: 'officer', l: 'Assigned officer', t: 'select', o: coUsers().map(u => [u.id, u.name]), half: true },
    { n: 'notes', l: 'Notes', t: 'textarea', ph: 'Preferences, how to reach them, anything the team should know' }
  ];
}
const cxcSubVals = p => { const wf = p.website_form || {}, ex = wf.extra || {}; return { maiden_name: ex.maiden_name || '', mailing_address: ex.mailing_address || '', designation: ex.designation || '', work_phone: ex.work_phone || '', purpose_of_purchase: ex.purpose_of_purchase || '', refund_bank: ex.refund_bank || '', refund_account_number: ex.refund_account_number || '', refund_account_name: ex.refund_account_name || '', referral_code: (p.referral || {}).code || '', signature_name: wf.signature_name || '', terms_accepted: !!wf.terms_accepted }; };
const cxcVals = c => { const p = cxcP(c || {}), k = cxcKin(c || {}); return c ? { title: p.title || '', name: c.name, gender: p.gender || '', date_of_birth: p.date_of_birth || '', marital_status: p.marital_status || '', nationality: p.nationality || 'Nigerian', state_of_origin: p.state_of_origin || '', occupation: p.occupation || '', employer: p.employer || '', phone: c.phone, alternate_phone: p.alternate_phone || '', email: c.email || '', address: c.address || '', nin: '', id_type: p.id_type || '', id_number: '', ...cxcSubVals(p), nok_name: k.name || '', nok_relationship: k.relationship || '', nok_phone: k.phone || '', nok_email: k.email || '', nok_address: k.address || '', officer: c.officer || '', notes: p.notes || '' } : { nationality: 'Nigerian' }; };
function cxcBody(v, editing) {
  const profile = { title: v.title || '', gender: v.gender || '', date_of_birth: v.date_of_birth || '', marital_status: v.marital_status || '', nationality: v.nationality || '', state_of_origin: v.state_of_origin || '', occupation: v.occupation || '', employer: v.employer || '', alternate_phone: v.alternate_phone || '', id_type: v.id_type || '', notes: v.notes || '',
    next_of_kin: { name: v.nok_name || '', relationship: v.nok_relationship || '', phone: v.nok_phone || '', email: v.nok_email || '', address: v.nok_address || '' } };
  const ex = {}; ['maiden_name', 'mailing_address', 'designation', 'work_phone', 'purpose_of_purchase', 'refund_bank', 'refund_account_number', 'refund_account_name'].forEach(k => { ex[k] = (v[k] || '').trim(); });
  profile.website_form = { signature_name: (v.signature_name || '').trim(), terms_accepted: !!v.terms_accepted, extra: ex };
  profile.referral_code = (v.referral_code || '').trim();
  if (v.nin) profile.nin = v.nin;                  // blank keeps what is saved
  if (v.id_number) profile.id_number = v.id_number;
  const body = { name: v.name.trim(), phone: v.phone.trim(), email: v.email || (editing ? '' : undefined), address: v.address || undefined, profile };
  if (v.officer) body.assigned_officer_id = v.officer;
  return body;
}
ACT['cxc.new'] = () => {
  if (!perm('crm', 'create')) return toast('You do not have permission to add clients.', 'warn');
  openForm({ title: 'New client · Subscription form', wide: true, draft: 'cx-client-new', fields: cxcFields(null), vals: cxcVals(null), submit: 'Add client',
    onSubmit: v => {
      const d = typeof findDup === 'function' ? findDup(v) : null; if (d && DB.get('clients', d.id)) { toast('A client with this phone or email already exists: ' + d.name, 'bad'); return false; }
      apiAct(() => API.post('/clients', cxcBody(v, false)), { reload: ['clients'], ok: 'Client added' }).then(c => { if (c) { try { sessionStorage.removeItem('triop.draft.cx-client-new'); } catch (e) { } go((/^#\/crm/.test(location.hash) ? 'crm' : 'cx') + '/client/' + c.id); } });
    } });
};
/* When the form is opened on the way to a sale, SUBF_NEXT holds what to do once it is complete (open the sale form). */
let SUBF_NEXT = null;
ACT['cxc.edit'] = el => {
  const c = DB.get('clients', el.dataset.id); if (!c) return;
  if (!cxcCanEdit()) return toast('You do not have permission to edit clients.', 'warn');
  const next = SUBF_NEXT && SUBF_NEXT.id === c.id ? SUBF_NEXT.fn : null; SUBF_NEXT = null;
  const docs = `<span class="small muted" style="margin-right:auto">Passport photo and ID are uploaded here:</span><button type="button" class="btn sm" data-act="cxc.photo" data-id="${c.id}">${icon('upload', 'sm')} Passport photo</button><button type="button" class="btn sm" data-act="cxc.ninfile" data-id="${c.id}">${icon('upload', 'sm')} ID document</button>`;
  openForm({ title: 'Client · Subscription form', wide: true, fields: cxcFields(c, true), vals: cxcVals(c), submit: next ? 'Save and continue to the sale' : 'Save changes', extra: docs,
    onSubmit: v => {
      apiAct(() => API.patch('/clients/' + c.id, cxcBody(v, true)), { reload: ['clients'], ok: 'Client saved' }).then(r => {
        if (!r || !next) return;
        const m = subFormMissing(DB.get('clients', c.id) || c);
        if (!m.length) { setTimeout(next, 80); return; }
        toast('The subscription form is not complete yet. Still to fill: ' + m.slice(0, 6).join(', ') + (m.length > 6 ? ' and more' : '') + '.', 'warn');
        go((/^#\/cx/.test(location.hash) ? 'cx' : 'crm') + '/client/' + c.id);
      });
    } });
};
ACT['cxc.nin'] = async el => {
  const id = el.dataset.id; const c = DB.get('clients', id);
  try {
    const r = await API.get('/clients/' + id + '/identity');
    openModal({ title: 'Identification: ' + esc(c.name), live: false, body: `<div class="stack"><div class="kv"><dt>NIN</dt><dd><code>${esc(r.nin || 'Not on record')}</code></dd><dt>${esc(r.id_type || 'Other ID')}</dt><dd><code>${esc(r.id_number || 'Not on record')}</code></dd></div><p class="small muted">This view has been written to the audit log.</p></div>`, foot: '<button class="btn" data-act="ov.close">Close</button>' });
  } catch (e) { toast(e.message, 'bad'); }
};

function cxClientPage(id) {
  const c = DB.get('clients', id);
  if (!c) return pageHead({ title: 'Client not found' }) + card('', `<p>This client does not exist or was deleted.</p><p style="margin-top:12px"><a class="btn" href="#/cx/clients">Back to clients</a></p>`);
  const p = cxcP(c), k = cxcKin(c); const w = cxcCanEdit(); const rp = cxProfile(id); const idOk = rp ? rp.can_see_identity : cxcCanEdit();
  const ss = DB.q('sales').filter(s => s.clientId === id); const live = ss.filter(s => !['revoked', 'expired'].includes(s.status));
  const tks = DB.q('tickets').filter(t => t.clientId === id).sort(by(t => t.created || 0, -1));
  const dash = '<span class="muted">—</span>'; const v = x => x ? esc(x) : dash;
  const age = cxcAge(p.date_of_birth);
  const tiles = sgTiles([
    { cls: 'lime', ic: 'estate', title: 'Plots', value: live.reduce((n, s) => n + (s.plotIds || []).length, 0), sub: live.length + ' active sales' },
    { ic: 'coins', title: 'Total paid', value: moneyShort(sum(live, s => s.paid)), sub: 'of ' + moneyShort(sum(live, s => s.total)) },
    { ic: 'headset', title: 'Tickets', value: tks.length, sub: tks.filter(t => !['Resolved', 'Closed'].includes(t.status)).length + ' open' },
    { cls: 'dark', ic: 'shield', title: 'Record complete', value: cxcComplete(c) + '%', sub: 'Details, NIN and next of kin' }
  ]);
  const acts = (cxMayLog() ? `<button class="btn" data-act="cxi.new" data-id="${id}">${icon('chat', 'sm')} Log Conversation</button>` : '') + (apptW() ? `<button class="btn" data-act="appt.new" data-client="${id}">${icon('calendar', 'sm')} Book Appointment</button>` : '') + (w ? `<button class="btn primary" data-act="cxc.edit" data-id="${id}">${icon('edit', 'sm')} Edit Client</button>` : '') + (perm('crm', 'delete') ? `<button class="btn" data-act="cxc.delete" data-id="${id}">${icon('trash', 'sm')} Delete Client</button>` : '') + (cxW() ? `<button class="btn" data-act="tk.new" data-client="${id}">${icon('headset', 'sm')} Log Ticket</button>` : '') + `<a class="btn" href="#/crm/client/${id}">${icon('users', 'sm')} Sales View</a>`;
  const cards = [
    card('Basic information', kv([['Title', v(p.title)], ['Full name', v(c.name)], ['Gender', p.gender ? esc(capWords(p.gender)) : dash], ['Date of birth', p.date_of_birth ? esc(fmtDate(p.date_of_birth)) + (age !== '' ? ` <span class="muted">(${age} years)</span>` : '') : dash], ['Marital status', v(p.marital_status)], ['Nationality', v(p.nationality)], ['State of origin', v(p.state_of_origin)], ['Occupation', v(p.occupation)], ['Employer or business', v(p.employer)]]), { ic: 'user' }),
    card('Contact', kv([['Phone', v(c.phone)], ['Alternative phone', v(p.alternate_phone)], ['Email', v(c.email)], ['Residential address', v(c.address)], ['Assigned officer', v(userName(c.officer))]]), { ic: 'phone' }),
    card('Identification', kv([['NIN', p.has_nin ? `<code>${esc(p.nin_masked)}</code>` : '<span class="pill mute">Not on record</span>'], [p.id_type || 'Other ID', p.id_number_masked ? `<code>${esc(p.id_number_masked)}</code>` : dash]]) + cxcNinDoc(c, w) + (p.has_nin || p.id_number_masked ? (w ? `<div style="margin-top:12px"><button class="btn sm" data-act="cxc.nin" data-id="${id}">${icon('eye', 'sm')} Show Full NIN</button><span class="small muted" style="margin-left:10px">Each view is recorded in the audit log.</span></div>` : '') : (w ? `<p class="small muted" style="margin-top:10px">Use Edit Client to add the NIN.</p>` : '')), { ic: 'shield' }),
    card('Next of kin', kv([['Full name', v(k.name)], ['Relationship', v(k.relationship)], ['Phone', v(k.phone)], ['Email', v(k.email)], ['Address', v(k.address)]]), { ic: 'users' }),
    cxcSubForm(c, w),
    card('Notes', p.notes ? `<p style="white-space:pre-wrap">${esc(p.notes)}</p>` : emptyState('No notes yet.', 'file'), { ic: 'file' }),
    card('Purchases', ss.length ? ss.map(s => lrow({ ic: 'receipt', title: esc(s.no) + ' · ' + esc((s.plotIds || []).map(i => plotLabel(DB.get('plots', i))).join('; ')), sub: fmtDate(s.date) + ' · ' + money(s.paid) + ' of ' + money(s.total), right: spill(s.status), href: '#/crm/sales' })).join('') : emptyState('No purchases yet.', 'estate'), { ic: 'estate' }),
    card('Tickets', tks.length ? tks.slice(0, 10).map(t => lrow({ ic: 'headset', title: esc(t.subject), sub: esc(t.no) + ' · ' + esc(t.category || ''), right: spill(t.status), href: `#/cx/tickets?t=${t.id}` })).join('') : emptyState('No tickets for this client.', 'headset'), { ic: 'headset' })
  ];
  if (!idOk) cards[2] = card('Identification', '<p class="muted">NIN and ID details are visible only to the roles that need them.</p>', { ic: 'shield' });
  const R = rp ? cxRelCards(c, rp, w) : null;
  const relGrid = R ? `<div class="grid g2" style="align-items:start"><div class="stack">${R.convo}${R.tk}${R.scores}${R.rv}</div><div class="stack">${R.plan}${R.docCard}${R.chg}${R.tags}</div></div><h3 style="margin:28px 0 12px">Client record</h3>` : '<p class="muted" style="margin:12px 0">Loading the relationship details…</p>';
  const hero = `<div class="prof-hero">${profilePic(c.name, p.photo_file_id)}<div class="who"><h2>${esc(c.name)}</h2><div class="small muted">${p.occupation ? esc(p.occupation) + (p.employer ? ' · ' + esc(p.employer) : '') : 'Client'}</div><div class="pacts"><button class="btn sm" data-act="cxc.stmt" data-id="${id}">${icon('receipt', 'sm')} Statement of Account</button>${w ? `<button class="btn sm" data-act="cxc.photo" data-id="${id}">${icon('upload', 'sm')} ${p.photo_file_id ? 'Change Photo' : 'Upload Photo'}</button>` : ''}${w && p.photo_file_id ? `<button class="btn sm" data-act="cxc.photo.rm" data-id="${id}">${icon('trash', 'sm')} Remove Photo</button>` : ''}</div></div></div>`;
  return sgPage('cx pg-sales-cx-client', pageHead({ title: esc(c.name), sub: esc(c.phone) + (c.email ? ' · ' + esc(c.email) : ''), acts }) + hero + (rp ? cxRelTiles(c, rp) : tiles) + relGrid + `<div class="grid g2" style="align-items:start"><div class="stack">${cards[0]}${cards[2]}${cards[4]}</div><div class="stack">${cards[1]}${cards[3]}${cards[5]}${cards[6]}</div></div>`);
}

/* The client's photograph (the passport picture they sent) and the copy of their NIN slip: uploaded from the client's page, viewed in the document viewer. */
const cxcNinDoc = (c, w) => {
  const d = cxcP(c).nin_doc;
  if (!d) return `<div class="sec-nin">${w ? `<button class="btn sm" data-act="cxc.ninfile" data-id="${c.id}">${icon('upload', 'sm')} Upload NIN Document</button><span class="small muted" style="margin-left:10px">A scan or photo of the NIN slip or card (PDF or picture).</span>` : '<span class="small muted">No NIN document on file.</span>'}</div>`;
  return `<div class="sec-nin" style="margin-top:12px">${lrow({ ic: 'file', title: esc(d.name), sub: 'NIN document · ' + Math.max(1, Math.round((d.size_bytes || 0) / 1024)) + ' KB · added ' + fmtDate(isoDate(Date.parse(d.added_at))), right: `<button class="btn sm" data-act="file.view" data-url="/files/${esc(d.file_id)}/download" data-name="${esc(d.name)}" data-type="${esc(d.content_type || '')}">${icon('eye', 'sm')} View</button>` + (w ? `<button class="btn sm" data-act="cxc.ninfile" data-id="${c.id}">${icon('upload', 'sm')} Replace</button><button class="btn sm" data-act="cxc.ninfile.rm" data-id="${c.id}" aria-label="Remove the NIN document">${icon('trash', 'sm')}</button>` : '') })}</div>`;
};
ACT['cxc.photo'] = async el => {
  const id = el.dataset.id; const f = await uploadPicked(await pickFile('image/png,image/jpeg,image/gif,image/webp')); if (!f) return;
  const old = cxcP(DB.get('clients', id)).photo_file_id;
  apiAct(() => API.put('/clients/' + id + '/photo', { file_ref: f.ref }), { reload: ['clients'], ok: 'Photo saved' }).then(r => { if (r && old) forgetImg(old); });
};
ACT['cxc.photo.rm'] = el => confirmDlg('Remove this client\'s photograph?', () => { const id = el.dataset.id; apiAct(() => API.del('/clients/' + id + '/photo'), { reload: ['clients'], ok: 'Photo removed' }); }, { title: 'Remove photo', yes: 'Remove', danger: true });
ACT['cxc.ninfile'] = async el => {
  const id = el.dataset.id; const f = await uploadPicked(await pickFile('application/pdf,image/png,image/jpeg,image/gif,image/webp')); if (!f) return;
  apiAct(() => API.put('/clients/' + id + '/nin-document', { file_ref: f.ref }), { reload: ['clients'], ok: 'NIN document saved' });
};
ACT['cxc.ninfile.rm'] = el => confirmDlg('Remove the NIN document from this client\'s record?', () => { const id = el.dataset.id; apiAct(() => API.del('/clients/' + id + '/nin-document'), { reload: ['clients'], ok: 'NIN document removed' }); }, { title: 'Remove NIN document', yes: 'Remove', danger: true });
ACT['cxc.delete'] = el => { const c = DB.get('clients', el.dataset.id); if (!c) return; confirmDlg('Delete <b>' + esc(c.name) + '</b>? The client is removed from the lists and kept in the recycle bin. A client with a live sale cannot be deleted.', () => { apiAct(() => API.del('/clients/' + c.id), { reload: ['clients'], ok: 'Client deleted', render: false }).then(r => { if (r) go('cx/clients'); }); }, { title: 'Delete client', yes: 'Delete', danger: true }); };

/* ---------- the client's statement of account: view, PDF, email ---------- */
ACT['cxc.stmt'] = async el => {
  const id = el.dataset.id; const c = DB.get('clients', id); let d; try { d = await API.get('/cx/clients/' + id + '/statement'); } catch (e) { return toast(e.message, 'bad'); }
  const m = k => money(naira(k)); const next = d.next_payments.length ? d.next_payments.map(n => fmtDate(n.due_date) + ' ' + m(n.amount_kobo)).join('; ') : 'None scheduled';
  openModal({ title: 'Statement of account · ' + esc((c && c.name) || d.client.name), xl: true, live: false, body: `<div class="small muted" style="margin-bottom:10px">${fmtDate(d.from)} to ${fmtDate(d.to)}${d.contracts.length ? ' · ' + d.contracts.map(x => esc(x.sale_no + ' · ' + x.plot)).join(' · ') : ''}</div>
    <table class="tbl"><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="num">Charges</th><th class="num">Payments</th><th class="num">Balance</th></tr></thead><tbody>
    <tr><td>${fmtDate(d.from)}</td><td></td><td>Balance brought forward</td><td></td><td></td><td class="num">${m(d.brought_forward_kobo)}</td></tr>
    ${d.lines.map(l => `<tr><td>${fmtDate(l.date)}</td><td>${esc(l.ref)}</td><td>${esc(l.description)}</td><td class="num">${l.charge ? m(l.charge) : ''}</td><td class="num">${l.payment ? m(l.payment) : ''}</td><td class="num">${m(l.balance_kobo)}</td></tr>`).join('')}
    <tr class="sub"><th colspan="3">Balance due</th><th class="num">${m(d.totals.charges_kobo)}</th><th class="num">${m(d.totals.payments_kobo)}</th><th class="num">${m(d.totals.balance_kobo)}</th></tr></tbody></table>
    <p style="margin-top:12px"><b>Next payments due:</b> ${next}<br><b>Overdue amount:</b> ${m(d.overdue_kobo)}${d.pay_to ? `<br><b>Pay to:</b> ${esc(d.pay_to.account_name)} · ${esc(d.pay_to.bank)} · ${esc(d.pay_to.account_no)}` : ''}</p>`,
    foot: `<button class="btn" data-act="ov.close">Close</button><button class="btn" data-act="cxc.stmtpdf" data-id="${id}">${icon('download', 'sm')} PDF</button>${perm('cx', 'edit') ? `<button class="btn primary" data-act="cxc.stmtmail" data-id="${id}">Email to client</button>` : ''}` });
};
ACT['cxc.stmtpdf'] = el => rdSave('/cx/clients/' + el.dataset.id + '/statement/pdf', {}, 'statement-of-account.pdf');
ACT['cxc.stmtmail'] = el => confirmDlg('Email this statement of account to the client as a PDF?', () => { apiAct(() => API.post('/cx/clients/' + el.dataset.id + '/statement/email', {}), { ok: 'Statement queued for the client' }); }, { title: 'Email statement', yes: 'Send' });

/* The subscription form: the one form every client fills, on the website (when they buy by themselves) or here in Tri-OP (when a sales officer sells to them).
   Both save to the same place, so the sales team, Customer Experience and Tri-Pay all see the same answers. */
const SUBF_TECH = k => /^plot_\d+_/.test(k) || ['plots_total_kobo', 'plots_quantity', 'currency', 'referred', 'referral_code'].includes(k);
const SUBF_LABELS = { maiden_name: 'Maiden name', mailing_address: 'Residential mailing address', designation: 'Designation', work_phone: 'Work telephone', purpose_of_purchase: 'Purpose of purchase', refund_bank: 'Refund bank', refund_account_number: 'Refund account number', refund_account_name: 'Refund account name', estate: 'Estate', estate_id: '', estate_code: '' };
/* What the form still lacks. These are the same items the website form insists on. */
function subFormMissing(c) {
  const p = cxcP(c), k = cxcKin(c), wf = p.website_form || {}, ex = wf.extra || {};
  return [['Full name', c.name], ['Date of birth', p.date_of_birth], ['Email', c.email], ['Mobile', c.phone], ['Permanent address', c.address], ['Employer', p.employer], ['Designation', ex.designation], ['Occupation', p.occupation], ['Work telephone', ex.work_phone],
    ['Next of kin name', k.name], ['Next of kin relationship', k.relationship], ['Next of kin telephone', k.phone], ['Purpose of purchase', ex.purpose_of_purchase], ['Refund bank', ex.refund_bank], ['Refund account number', ex.refund_account_number], ['Refund account name', ex.refund_account_name],
    ['Means of identification', p.has_nin || p.id_number_masked], ['ID upload', p.nin_doc], ['Passport photograph', p.photo_file_id], ['Terms accepted', wf.terms_accepted], ['Signature', wf.signature_name]].filter(x => !x[1]).map(x => x[0]);
}
function cxcSubForm(c, w) {
  const p = cxcP(c), f = p.website_form || {}, r = p.referral, ex = f.extra || {}; const plotsN = Number(ex.plots_quantity) || 0; const miss = subFormMissing(c);
  const plotRows = Array.from({ length: plotsN }, (_, i) => { const n = i + 1; return ['Plot ' + n, esc((ex['plot_' + n + '_number'] ? 'Plot ' + ex['plot_' + n + '_number'] : '') + (ex['plot_' + n + '_block'] ? ' · ' + ex['plot_' + n + '_block'] : '') + (ex['plot_' + n + '_size_sqm'] ? ' · ' + ex['plot_' + n + '_size_sqm'] + ' sqm' : '')) + ' · <b>' + money(naira(ex['plot_' + n + '_price_kobo'] || 0)) + '</b>']; });
  if (plotsN) plotRows.push(['Total of chosen plots', '<b>' + money(naira(ex.plots_total_kobo || 0)) + '</b>']);
  const extra = Object.entries(ex).filter(([k, x]) => !SUBF_TECH(k) && SUBF_LABELS[k] !== '' && x !== '' && x != null).map(([k, x]) => [esc(SUBF_LABELS[k] || capWords(String(k).replace(/_/g, ' '))), esc(typeof x === 'object' ? JSON.stringify(x) : String(x))]);
  const rows = [['Status', miss.length ? spill(miss.length + ' item' + (miss.length > 1 ? 's' : '') + ' still to fill', 'warn') : spill('Complete', 'ok')], ['Filled in', f.source === 'website' ? 'On the Triconna website' : f.source === 'tri-op' ? 'In Tri-OP' : '<span class="muted">Not started</span>']];
  if (r) { rows.push(['Referral code', '<code>' + esc(r.code || '') + '</code>']); if (r.name) rows.push(['Referred by', esc(r.name)]); }
  if (f.signature_name || f.terms_accepted || f.signed_on) rows.push(['Signed as', f.signature_name ? esc(f.signature_name) : '<span class="muted">Not set</span>'], ['Terms accepted', f.terms_accepted ? spill('Accepted', 'ok') : spill('Not accepted', 'mute')], ['Form date', f.signed_on ? esc(fmtDate(f.signed_on)) : '<span class="muted">Not set</span>']);
  const todo = miss.length ? `<p class="small muted" style="margin-top:12px">Still to fill: ${esc(miss.join(', '))}.</p>` : '';
  const btn = w ? `<div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap"><button class="btn sm primary" data-act="cxc.edit" data-id="${c.id}">${icon('edit', 'sm')} ${f.source ? 'Edit' : 'Fill in'} subscription form</button>${p.photo_file_id ? '' : `<button class="btn sm" data-act="cxc.photo" data-id="${c.id}">${icon('upload', 'sm')} Passport photo</button>`}${p.nin_doc ? '' : `<button class="btn sm" data-act="cxc.ninfile" data-id="${c.id}">${icon('upload', 'sm')} ID document</button>`}</div>` : '';
  return card('Subscription form', kv(rows.concat(plotRows, extra)) + todo + btn, { ic: 'file' });
}
