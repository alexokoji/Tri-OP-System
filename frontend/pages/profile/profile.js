'use strict';
/* Profile: account details (/me and /dashboards/me), notification preferences, password, two-factor, approval delegation */
COLL.notifPrefs = async () => { const r = await API.get('/notifications/preferences'); const rows = r.data || []; const all = rows.find(p => p.type_prefix === '*'); return [{ id: SESS.uid, rows, prefs_email: all ? all.email : true, prefs_sms: all ? all.sms : false, prefs_whatsapp: all ? !!all.whatsapp : false, prefs_app: true }]; };
NEEDS.profile = () => ['dashMe', 'notifPrefs', 'delegations', 'employees'];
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
  return pageHead({ title: `${esc(u.name.split(' ')[0])}${pi('user', true)}profile`, sub: esc(u.title) + (u.dept ? ' · ' + esc(u.dept) : ''), acts: `<button class="btn dark" data-act="logout">${icon('logout', 'sm')} Sign out</button>` }) +
    `<div class="profile"><div class="col2">
    <section class="card"><div class="idcard">${avatar(u.name, 'lg')}<div class="who"><b>${esc(u.name)}</b><span>${esc(u.email)}</span></div></div>
      <div class="chips"><span class="pill dark">${esc(u.roleLabel)}</span>${cos.map(c => `<span class="pill">${esc(c)}</span>`).join('')}${u.dept ? `<span class="pill">${esc(u.dept)}</span>` : ''}${SESS.groupWide ? '<span class="pill ok">All companies</span>' : ''}</div>
      <div class="hr"></div>
      ${kv([['What your role allows', esc(myRoles.map(r => r.description).filter(Boolean).join(' ') || '—')], ['Phone', esc(acct.phone || u.phone || '—')]].concat(acct.expires_at ? [['Access ends', fmtDate(day(acct.expires_at))]] : []))}</section>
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
