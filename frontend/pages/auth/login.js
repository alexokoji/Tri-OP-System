'use strict';
/* ---------- login ---------- */
const MFA_ROLES = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'finance_officer', 'hr_officer'];
const DEMO_GROUPS = [['Executives', ['group_executive', 'company_executive', 'operations_director']], ['Heads of department', ['head_of_department', 'sales_manager', 'customer_experience_lead', 'realtors_development', 'project_manager']], ['Finance and HR', ['finance_officer', 'hr_officer']], ['Staff', ['sales_executive', 'customer_experience', 'property_manager', 'tarp_admin', 'staff']], ['System and audit', ['super_admin', 'auditor']]];
let DEMO = null;
function loginPage() {
  return `<div class="login"><section class="l">${leafBg}<div class="row" style="gap:14px"><span style="width:46px;display:block">${logoSvg('#fff')}</span><div><div style="font-size:20px">Tri-OP</div><div style="color:#9fb7a8;font-size:13px">Triconna Real Estate</div></div></div><div><h1>One calm place to run <em>sales</em>, money and people.</h1><p style="color:#bcd3c4;margin-top:16px;max-width:460px">Inventory, CRM, finance and accounting, realtors, HR, tasks, chat and learning, each person seeing only what their role allows.</p></div><div class="small" style="color:#7f9b8a">TRC-OPS-SPEC-001</div></section>
  <section class="r"><div style="max-width:560px;margin:0 auto"><h2 style="font-size:28px;letter-spacing:-.02em;margin-bottom:6px">Sign in</h2><p class="muted" style="margin-bottom:20px">Use your work email and password. Executive, Finance, HR and Admin roles also ask for a code from your authenticator app.</p>
  <form id="loginf" class="f" data-submit="login.pw" novalidate><div class="fld"><label for="lg-email">Email</label><input id="lg-email" name="email" type="email" autocomplete="username" required></div><div class="fld"><label for="lg-pw">Password</label><input id="lg-pw" name="password" type="password" autocomplete="current-password" required></div><div><button class="btn primary" type="submit">Sign in</button></div></form>
  <div id="demo-accts">${demoCards()}</div>
  <div class="hr"></div><a class="btn" href="#/f/form-a">${icon('share', 'sm')} Realtor registration (Form A)</a></div></section></div>`;
}
function demoCards() {
  if (!DEMO || !DEMO.accounts.length) return '';
  const rows = DEMO.accounts;
  return `<div class="hr"></div><p class="muted" style="margin-bottom:6px">Demo server: pick an account to see the role-based view.</p>` + DEMO_GROUPS.map(([g, keys]) => { const us = rows.filter(u => keys.includes(u.role)); return us.length ? `<div class="small muted" style="margin:14px 0 6px;text-transform:uppercase;letter-spacing:.06em">${g}</div><div class="stack" style="gap:8px">${us.map(u => `<button class="ucard" data-act="login" data-email="${esc(u.email)}">${avatar(u.name)}<div class="grow"><b>${esc(u.name)}</b><span>${esc(u.email)} · ${esc(capWords(u.role))}</span></div>${MFA_ROLES.includes(u.role) ? `<span class="pill nodot">${icon('lock', 'sm')} 2FA</span>` : ''}${icon('chevr', 'sm')}</button>`).join('')}</div>` : ''; }).join('');
}
function paintLoginAccounts() {
  if (DEMO) return;
  API.get('/public/demo-accounts').then(d => { DEMO = d; const el = $('#demo-accts'); if (el) el.innerHTML = demoCards(); }).catch(() => { DEMO = { accounts: [] }; });
}
async function doLogin(email, password, totp) {
  try {
    const r = await API.post('/auth/login', { email, password, ...(totp ? { totp } : {}) });
    if (r.status === 'mfa_setup_required') return enrolTwoFactor(r.setup_token);
    await signIn(r);
  } catch (e) {
    if (e.code === 'mfa_required') return openForm({ title: 'Two-factor sign-in', submit: 'Verify and sign in', fields: [{ n: 'code', l: 'Six-digit code from your authenticator app', req: true, ph: '123456', vf: v => /^\d{6}$/.test(v) ? '' : 'Enter the six digits shown in your app.' }], onSubmit: v => { doLogin(email, password, v.code); } });
    toast(e.message === 'Invalid credentials' ? 'That email and password do not match.' : e.message, 'bad');
  }
}
async function enrolTwoFactor(setupToken) {
  const s = await API.post('/auth/2fa/setup', {}, { token: setupToken });
  openForm({
    title: 'Set up two-factor sign-in', submit: 'Verify and sign in', fields: [
      { t: 'html', html: `<p>Your role requires a code from an authenticator app at every sign-in. Scan this code with Google Authenticator, Microsoft Authenticator or similar.</p><div style="width:180px;margin:14px auto">${qrSvg(s.otpauth_url, 4)}</div><p class="small muted">Or enter this key: <b>${esc(s.secret)}</b></p>` },
      { n: 'code', l: 'Six-digit code from the app', req: true, vf: v => /^\d{6}$/.test(v) ? '' : 'Enter the six digits shown in your app.' }],
    onSubmit: v => { API.post('/auth/2fa/verify', { code: v.code }, { token: setupToken }).then(signIn).catch(e => toast(e.message, 'bad')); }
  });
}
ACT['login.pw'] = f => { const email = f.querySelector('[name=email]').value.trim(), pw = f.querySelector('[name=password]').value; if (!email || !pw) return toast('Enter your email and password.', 'warn'); doLogin(email, pw); };
ACT['login'] = el => doLogin(el.dataset.email, DEMO.password);
ACT['logout'] = () => { const t = AUTH.refresh; clearAuth(); if (t) API.post('/auth/logout', { refresh_token: t }).catch(() => { }); endSession(); closeAllOverlays(); location.hash = '#/login'; render(); };
ACT['switch.user'] = () => ACT['logout']();
