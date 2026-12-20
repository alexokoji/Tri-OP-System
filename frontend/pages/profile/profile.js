'use strict';
/* Profile: account details (/me and /dashboards/me), notification preferences, password, two-factor, approval delegation */
COLL.notifPrefs = async () => { const r = await API.get('/notifications/preferences'); const rows = r.data || []; const all = rows.find(p => p.type_prefix === '*'); return [{ id: SESS.uid, rows, prefs_email: all ? all.email : true, prefs_sms: all ? all.sms : false, prefs_whatsapp: all ? !!all.whatsapp : false, prefs_app: true }]; };
/* The signed-in person's own staff record and payout account (open to every member of staff), and their picture for the header. */
const MYPIC = { id: '', loaded: false };
COLL.myHr = async () => {
  const [h, a] = await Promise.all([API.maybe('/hr/me'), API.maybe('/hr/me/account')]);
  MYPIC.loaded = true; MYPIC.id = (h && h.profile && h.profile.photo_file_id) || '';
  return h ? [{ id: 'me', ...h, account: a || {} }] : [];
};
/* The header shows the picture once it is known; it is fetched once after sign-in. */
function loadMyPic() {
  if (MYPIC.loaded || MYPIC.busy || !SESS || !SESS.uid) return; MYPIC.busy = true;
  API.maybe('/hr/me').then(h => { MYPIC.loaded = true; MYPIC.busy = false; const id = (h && h.profile && h.profile.photo_file_id) || ''; if (id !== MYPIC.id) { MYPIC.id = id; renderBadge(); } }).catch(() => { MYPIC.loaded = true; MYPIC.busy = false; });
}
NEEDS.profile = () => ['dashMe', 'notifPrefs', 'delegations', 'employees', 'myHr'];
/* '*' is the person's default for every notification; more specific rows the server holds are kept */
AUTOPRE.notifPrefs = (id, patch, rec) => {
  delete patch.prefs_app; const next = { ...rec, ...patch };
  const preferences = rec.rows.filter(p => p.type_prefix !== '*').map(p => ({ type_prefix: p.type_prefix, email: p.email, sms: p.sms, whatsapp: !!p.whatsapp })).concat([{ type_prefix: '*', email: !!next.prefs_email, sms: !!next.prefs_sms, whatsapp: !!next.prefs_whatsapp }]);
  API.put('/notifications/preferences', { preferences }).then(r => { rec.rows = r.data || rec.rows; }).catch(e => toast(e.message, 'bad'));
};
PAGES.profile = () => {
  const u = me(); const e = empOf(u.id); const acct = (DB.d.dashMe && DB.d.dashMe.user) || {}; const myRoles = (SESS.roles || []).map(k => DB.get('roles', k)).filter(Boolean);
  const deleg = DB.q('delegations').filter(d => d.from === SESS.uid).sort(by(d => d.until, -1))[0]; const toMe = DB.q('delegations').filter(d => d.to === SESS.uid);
  const cos = u.co.map(c => DB.get('companies', c)?.name).filter(Boolean);
  const demoSrv = DEMO && DEMO.accounts && DEMO.accounts.length;
  const row = (ic, title, sub, right) => `<div class="setrow"><span class="ci" style="width:38px;height:38px;border-radius:50%;background:var(--honey);display:grid;place-items:center;flex:none">${icon(ic)}</span><div class="sb"><b>${title}</b><span>${sub}</span></div>${right}</div>`;
  const tfaOn = !!acct.totp_enabled;
  const h = DB.q('myHr')[0] || null; const hp = (h && h.profile) || {}; const ec = (h && h.emergency_contact) || {}; const ac = (h && h.account) || {};
  return pageHead({ title: 'My Profile', sub: esc(u.title) + (u.dept ? ' · ' + esc(u.dept) : ''), acts: `<button class="btn dark" data-act="logout">${icon('logout', 'sm')} Sign out</button>` }) +
    `<div class="profile"><div class="col2">
    <section class="card"><div class="idcard">${photoAvatar(u.name, MYPIC.id, 'lg')}<div class="who"><b>${esc(u.name)}</b><span>${esc(u.email)}</span></div></div>
      ${h ? `<div class="actrow" style="margin:12px 0 14px"><button class="btn sm" data-act="me.photo">${icon('upload', 'sm')} ${MYPIC.id ? 'Change Picture' : 'Add a Picture'}</button>${MYPIC.id ? `<button class="btn sm" data-act="me.photo.rm">${icon('trash', 'sm')} Remove</button>` : ''}</div>` : ''}
      <div class="chips"><span class="pill dark">${esc(u.roleLabel)}</span>${cos.map(c => `<span class="pill">${esc(c)}</span>`).join('')}${u.dept ? `<span class="pill">${esc(u.dept)}</span>` : ''}${SESS.groupWide ? '<span class="pill ok">All companies</span>' : ''}</div>
      <div class="hr"></div>
      ${kv([['What your role allows', esc(myRoles.map(r => r.description).filter(Boolean).join(' ') || '—')]].concat(acct.expires_at ? [['Access ends', fmtDate(day(acct.expires_at))]] : []))}</section>
    ${h ? `<section class="card"><div class="ch"><span class="ci">${icon('phone')}</span><h3>My details</h3><button class="btn sm" data-act="me.edit" style="margin-left:auto">${icon('edit', 'sm')} Edit</button></div>
      ${kv([['Phone', esc(h.phone || acct.phone || u.phone || '—')], ['Other phone', esc(hp.alt_phone || '—')], ['Personal email', esc(h.personal_email || '—')], ['Home address', esc(h.address || '—')], ['Marital status', esc(hp.marital_status || '—')], ['About me', esc(hp.about || '—')]])}
      <h4 style="margin:14px 0 6px">Next of kin</h4>
      ${kv([['Name', esc(ec.name || '—')], ['Phone', esc(ec.phone || '—')], ['Relationship', esc(ec.relationship || '—')]])}
      <p class="small muted" style="margin-top:10px">Your job title, pay, department and manager are kept by HR.</p></section>
    <section class="card"><div class="ch"><span class="ci">${icon('coins')}</span><h3>My account details</h3><button class="btn sm" data-act="me.account" style="margin-left:auto">${icon(ac.account_number ? 'edit' : 'plus', 'sm')} ${ac.account_number ? 'Edit' : 'Add'}</button></div>
      ${ac.account_number ? kv([['Bank', esc(ac.bank_name)], ['Account number', '<b>' + esc(ac.account_number) + '</b>'], ['Account name', esc(ac.account_name || '—')]]) : `<p class="small muted">No account added yet.</p>`}
      <p class="small muted" style="margin-top:10px">This is where a staff loan or your salary is paid. Only you, HR and Finance can see it.</p></section>` : `<section class="card"><div class="ch"><span class="ci">${icon('user')}</span><h3>My details</h3></div><p class="small muted">Your login is not linked to a staff record yet, so phone, picture and account details cannot be kept here. Ask HR to link it.</p></section>`}
    ${e ? `<section class="card"><div class="ch"><span class="ci">${icon('briefcase')}</span><h3>My employment</h3></div>${kv([['Manager', esc(userName(e.manager) !== '—' ? userName(e.manager) : (e.managerName || '—'))], ['Start date', e.start ? fmtDate(e.start) : '—'], ['Grade', esc(e.grade || '—')], ['Annual leave', e.leaveAllow != null ? (e.leaveAllow - (e.leaveTaken || 0)) + ' of ' + e.leaveAllow + ' days left' : '—']])}</section>` : ''}
    </div><div class="col2">
    <section class="card"><div class="ch"><span class="ci">${icon('lock')}</span><h3>Security</h3></div>
      ${row('shield', 'Two-factor sign-in', tfaOn ? 'A code from your authenticator app is asked at every sign-in.' : acct.mfa_required ? 'Required for your role, and not set up yet.' : 'Optional, and not set up.', tfaOn ? spill('On', 'ok') : `<button class="btn sm" data-act="tfa.setup">Set up</button>`)}
      ${row('key', 'Password', 'Use at least 10 characters and change it if you think someone else knows it.', `<button class="btn sm" data-act="pw.change">Change</button>`)}
      <div class="actrow">${demoSrv ? `<button class="btn" data-act="switch.user">${icon('refresh', 'sm')} Switch demo user</button>` : ''}<button class="btn danger" data-act="logout">${icon('logout', 'sm')} Sign out</button></div></section>
    <section class="card"><div class="ch"><span class="ci">${icon('bell')}</span><h3>Notification preferences</h3></div>${DB.q('notifPrefs')[0] ? autoForm('notifPrefs', SESS.uid, [{ n: 'prefs_email', l: 'Email', t: 'check' }, { n: 'prefs_sms', l: 'SMS', t: 'check' }, { n: 'prefs_whatsapp', l: 'WhatsApp (needs a phone number on your profile)', t: 'check' }, { n: 'prefs_app', l: 'In-app messages', t: 'check', ro: true }], DB.q('notifPrefs')[0]) : '<p class="muted">Preferences could not be loaded.</p>'}<p class="small muted" style="margin-top:6px">Critical alerts (SLA breaches, payment holds, security) are always delivered and cannot be switched off: they always come by email, whatever you choose here.</p></section>
    <section class="card"><div class="ch"><span class="ci">${icon('users')}</span><h3>Approval delegation</h3></div><p class="small muted" style="margin-bottom:12px">While you are away, someone else can approve on your behalf. Every delegated decision is logged.</p>${deleg ? row('user', 'Delegated to ' + esc(userName(deleg.to)), `From ${fmtDate(deleg.start)} until ${fmtDate(deleg.until)}`, '') : ''}${toMe.map(d => row('user', esc(userName(d.from)) + ' delegated to you', 'Until ' + fmtDate(d.until), '')).join('')}${perm('approvals', 'view') ? `<button class="btn" data-act="deleg.set">${icon('users', 'sm')} ${deleg ? 'Change delegate' : 'Set delegate'}</button>` : ''}</section>
    </div></div>`;
};
ACT['deleg.set'] = () => openForm({ title: 'Delegate approvals', fields: [{ n: 'to', l: 'Delegate to', t: 'select', req: true, o: coUsers().filter(x => x.id !== SESS.uid && x.role !== 'auditor').map(x => [x.id, x.name + ' · ' + x.title]) }, { n: 'until', l: 'Until', t: 'date', req: true, min: today() }], submit: 'Save delegation', onSubmit: v => { if (v.until < today()) { toast('Choose a date from today.', 'warn'); return false; } apiAct(() => API.post('/approvals/delegations', { delegate_id: v.to, from_date: today(), to_date: v.until }), { reload: ['delegations'], ok: 'Delegation saved' }); } });
ACT['pw.change'] = () => openForm({ title: 'Change password', submit: 'Change password', fields: [{ n: 'cur', l: 'Current password', t: 'password', req: true }, { n: 'next', l: 'New password', t: 'password', req: true, hint: 'At least 10 characters, mixing three of: lower case, upper case, digits, symbols.' }, { n: 'again', l: 'New password again', t: 'password', req: true }], onSubmit: v => {
  if (v.next !== v.again) { toast('The new passwords do not match.', 'warn'); return false; }
  apiAct(() => API.post('/auth/change-password', { current_password: v.cur, new_password: v.next }), { render: false }).then(r => { if (r) { toast('Password changed. Sign in again with your new password.'); ACT['logout'](); } });
} });
ACT['tfa.setup'] = async () => {
  let s; try { s = await API.post('/auth/2fa/setup', {}); } catch (e) { return toast(e.message, 'bad'); }
  openForm({ title: 'Set up two-factor sign-in', submit: 'Verify', fields: [{ t: 'html', html: `<p>Scan this code with Google Authenticator, Microsoft Authenticator or similar. You will be asked for a code from the app at every sign-in.</p><div style="width:180px;margin:14px auto">${qrSvg(s.otpauth_url, 4)}</div><p class="small muted">Or enter this key: <b>${esc(s.secret)}</b></p>` }, { n: 'code', l: 'Six-digit code from the app', req: true, vf: v => /^\d{6}$/.test(v) ? '' : 'Enter the six digits shown in your app.' }],
    onSubmit: v => { apiAct(async () => { const t = await API.post('/auth/2fa/verify', { code: v.code }); AUTH.access = t.access_token; AUTH.refresh = t.refresh_token; saveAuth(); return t; }, { reload: ['dashMe'], ok: 'Two-factor sign-in is on' }); } });
};

/* ---- Staff change their own details ---- */
const meReload = ok => ({ reload: ['myHr', 'employees', 'dashMe'], ok });
ACT['me.photo'] = async () => {
  const f = await uploadPicked(await pickFile('image/png,image/jpeg,image/gif,image/webp')); if (!f) return; const old = MYPIC.id;
  apiAct(async () => { const r = await API.put('/hr/me/photo', { file_ref: f.ref }); MYPIC.id = r.photo_file_id; if (old) forgetImg(old); const e = empOf(SESS.uid); if (e) e.photo = r.photo_file_id; }, meReload('Your picture is saved'));
};
ACT['me.photo.rm'] = () => confirmDlg('Remove your picture? Your initials will show instead.', () => {
  const old = MYPIC.id;
  apiAct(async () => { await API.del('/hr/me/photo'); MYPIC.id = ''; if (old) forgetImg(old); const e = empOf(SESS.uid); if (e) e.photo = ''; }, meReload('Picture removed'));
}, { title: 'Remove picture', yes: 'Remove', danger: true });
ACT['me.edit'] = () => {
  const h = DB.q('myHr')[0]; if (!h) return; const hp = h.profile || {}; const ec = h.emergency_contact || {};
  openForm({ title: 'Edit my details', submit: 'Save', vals: { phone: h.phone || '', alt: hp.alt_phone || '', email: h.personal_email || '', address: h.address || '', marital: hp.marital_status || '', about: hp.about || '', ecn: ec.name || '', ecp: ec.phone || '', ecr: ec.relationship || '' },
    fields: [{ n: 'phone', l: 'Phone', t: 'tel', half: true, vf: v => v && !/^[0-9+()\-\s]{6,30}$/.test(v) ? 'Enter a valid phone number' : '' }, { n: 'alt', l: 'Other phone', t: 'tel', half: true },
      { n: 'email', l: 'Personal email', t: 'email', vf: v => v && !/^\S+@\S+\.\S+$/.test(v) ? 'Enter a valid email address' : '' }, { n: 'address', l: 'Home address', t: 'textarea' },
      { n: 'marital', l: 'Marital status', t: 'select', o: ['Single', 'Married', 'Divorced', 'Widowed', 'Prefer not to say'], half: true }, { n: 'about', l: 'About me (optional)', t: 'textarea' },
      { n: 's1', l: 'Next of kin', t: 'sep' }, { n: 'ecn', l: 'Name', half: true }, { n: 'ecr', l: 'Relationship', half: true }, { n: 'ecp', l: 'Phone', t: 'tel' }],
    onSubmit: v => { apiAct(() => API.patch('/hr/me', { phone: v.phone.trim(), alt_phone: v.alt.trim(), personal_email: v.email.trim(), address: v.address.trim(), marital_status: v.marital, about: v.about.trim(), emergency_contact: { name: v.ecn.trim(), phone: v.ecp.trim(), relationship: v.ecr.trim() } }), meReload('Your details are saved')); } });
};
ACT['me.account'] = () => {
  const h = DB.q('myHr')[0]; if (!h) return; const a = h.account || {};
  openForm({ title: a.account_number ? 'Edit my account details' : 'Add my account details', submit: 'Save', vals: { bank: a.bank_name || '', no: a.account_number || '', name: a.account_name || (DB.get('users', SESS.uid) || {}).name || '' },
    fields: [{ n: 'note', t: 'html', html: `<div class="alert info" style="margin-bottom:10px">${icon('info', 'sm')}<span>This is the account a staff loan or your salary is paid into. Only you, HR and Finance can see it.</span></div>` },
      { n: 'bank', l: 'Bank', req: true }, { n: 'no', l: 'Account number', req: true, hint: '10 digits', vf: v => /^\d{10}$/.test(String(v).trim()) ? '' : 'The account number must be 10 digits' }, { n: 'name', l: 'Account name', req: true }],
    onSubmit: v => { apiAct(() => API.put('/hr/me/account', { bank_name: v.bank.trim(), account_number: v.no.trim(), account_name: v.name.trim() }), meReload('Account details saved')); } });
};
