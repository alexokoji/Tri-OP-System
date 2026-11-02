'use strict';
/* ---------- login ---------- */
const MFA_ROLES = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'finance_officer', 'hr_officer'];
const DEMO_GROUPS = [['Executives', ['group_executive', 'company_executive', 'operations_director']], ['Heads of department', ['head_of_department', 'sales_manager', 'customer_experience_lead', 'realtors_development', 'project_manager']], ['Finance and HR', ['finance_officer', 'hr_officer']], ['Staff', ['sales_executive', 'customer_experience', 'property_manager', 'tarp_admin', 'staff']], ['System and audit', ['super_admin', 'auditor']]];
let DEMO = null;
function loginPage() {
  return `<div class="auth">
  <aside class="aside" aria-label="About Tri-OP">
    <div class="abrand"><span class="amark">${logoSvg('#fff')}</span><div><b>Triconna Real Estate</b><small>Tri-OP Management System</small></div></div>
    <div class="apitch"><i class="rule"></i><h2>One workspace for the whole team.</h2>
      <p>Sales, finance, property, operations and people, together in one place, so every plot, payment and task is seen by the right people at the right time.</p></div>
    <div class="afoot">© ${new Date().getFullYear()} Triconna Real Estate</div>
  </aside>
  <main class="apanel"><div class="col"><div class="box" id="authbox">
    <h1>Welcome back</h1>
    <p class="lead">Sign in to your workspace and pick up your approvals, sales and team work where you left them.</p>
    <form id="loginf" data-submit="login.pw" novalidate>
      <div class="afld"><label for="lg-email">Work email</label><span class="lic">${icon('mail')}</span><input id="lg-email" name="email" type="email" autocomplete="username" placeholder="you@company.com" required autofocus></div>
      <div class="afld"><label for="lg-pw">Password</label><span class="lic">${icon('lock')}</span><input id="lg-pw" name="password" type="password" autocomplete="current-password" placeholder="Enter your password" required><button type="button" class="eye" data-act="pw.eye" aria-label="Show password" aria-pressed="false">${icon('eye')}</button></div>
      <button class="btn dark go" type="submit"><span>Sign in</span>${icon('chevr')}</button>
    </form>
    <p class="help">Executive, Finance, HR and Admin roles also confirm with a code from an authenticator app.<br>Forgot your password? Ask your administrator to reset it.</p>
    <div class="alt"><a class="btn" href="#/f/form-a">${icon('share', 'sm')} Realtor registration (Form A)</a></div>
  </div><div id="demo-accts">${demoCards()}</div><div class="foot">TRC-OPS-SPEC-001 · Secure sign-in</div></div></main></div>`;
}
function demoCards() {
  if (!DEMO || !DEMO.accounts.length) return '';
  const rows = DEMO.accounts;
  return `<details class="demo"><summary>${icon('users', 'sm')} Demo accounts (this is a demo server)</summary><div class="dl">` + DEMO_GROUPS.map(([g, keys]) => { const us = rows.filter(u => keys.includes(u.role)); return us.length ? `<div class="small muted" style="margin:14px 8px 6px;text-transform:uppercase;letter-spacing:.06em;font-weight:700">${g}</div><div class="stack" style="gap:8px">${us.map(u => `<button class="ucard" data-act="login" data-email="${esc(u.email)}">${avatar(u.name)}<div class="grow"><b>${esc(u.name)}</b><span>${esc(u.email)} · ${esc(capWords(u.role))}</span></div>${MFA_ROLES.includes(u.role) ? `<span class="pill nodot">${icon('lock', 'sm')} 2FA</span>` : ''}${icon('chevr', 'sm')}</button>`).join('')}</div>` : ''; }).join('') + `</div></details>`;
}
function paintLoginAccounts() {
  if (DEMO) return;
  API.get('/public/demo-accounts').then(d => { DEMO = d; const el = $('#demo-accts'); if (el) el.innerHTML = demoCards(); }).catch(() => { DEMO = { accounts: [] }; });
}
async function doLogin(email, password, totp) {
  preShow('Taking you to your dashboard…');
  try {
    const r = await API.post('/auth/login', { email, password, ...(totp ? { totp } : {}) });
    if (r.status === 'mfa_setup_required') return enrolTwoFactor(r.setup_token);
    await signIn(r);
  } catch (e) {
    if (e.code === 'mfa_required') return openForm({ title: 'Two-factor sign-in', submit: 'Verify and sign in', fields: [{ n: 'code', l: 'Six-digit code from your authenticator app', req: true, ph: '123456', vf: v => /^\d{6}$/.test(v) ? '' : 'Enter the six digits shown in your app.' }], onSubmit: v => { doLogin(email, password, v.code); } });
    const box = $('#authbox'); if (box) { box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake'); }
    toast(e.message === 'Invalid credentials' ? 'That email and password do not match.' : e.message, 'bad');
  } finally { preHide(); }          // on success the dashboard is already drawn behind it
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
ACT['login.pw'] = async f => { const email = f.querySelector('[name=email]').value.trim(), pw = f.querySelector('[name=password]').value; if (!email || !pw) return toast('Enter your email and password.', 'warn'); await doLogin(email, pw); };
ACT['pw.eye'] = b => { const inp = b.parentNode.querySelector('input'); const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; b.innerHTML = icon(show ? 'eyeoff' : 'eye'); b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); b.setAttribute('aria-pressed', String(show)); inp.focus(); };
ACT['login'] = el => doLogin(el.dataset.email, DEMO.password);
ACT['logout'] = () => { const t = AUTH.refresh; clearAuth(); if (t) API.post('/auth/logout', { refresh_token: t }).catch(() => { }); endSession(); closeAllOverlays(); location.hash = '#/login'; render(); };
ACT['switch.user'] = () => ACT['logout']();
