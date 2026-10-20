'use strict';
/* ---------- login ---------- */
function loginPage() {
  const groups = [['Executives', ['u_md', 'u_coo']], ['Heads of department', ['u_ops', 'u_sales', 'u_rd', 'u_cxh']], ['Finance and HR', ['u_fin1', 'u_fin2', 'u_hr']], ['Staff', ['u_s1', 'u_cx1', 'u_op1']], ['System and audit', ['u_admin', 'u_aud']]];
  return `<div class="login"><section class="l">${leafBg}<div class="row" style="gap:14px"><span style="width:46px;display:block">${logoSvg('#fff')}</span><div><div style="font-size:20px">Tri-OP</div><div style="color:#9fb7a8;font-size:13px">Triconna Real Estate</div></div></div><div><h1>One calm place to run <em>sales</em>, money and people.</h1><p style="color:#bcd3c4;margin-top:16px;max-width:460px">Inventory, CRM, finance and accounting, realtors, HR, tasks, chat and learning, each person seeing only what their role allows.</p></div><div class="small" style="color:#7f9b8a">TRC-OPS-SPEC-001 · Prototype with demo data stored in this browser</div></section>
  <section class="r"><div style="max-width:560px;margin:0 auto"><h2 style="font-size:28px;letter-spacing:-.02em;margin-bottom:6px">Sign in</h2><p class="muted" style="margin-bottom:20px">Pick a demo account to see the role-based view. Executive, Finance, HR and Admin roles ask for a two-factor code (demo code: <b>123456</b>).</p>
  ${groups.map(([g, ids]) => `<div class="small muted" style="margin:14px 0 6px;text-transform:uppercase;letter-spacing:.06em">${g}</div><div class="stack" style="gap:8px">${ids.map(id => { const u = userById(id); const r = ROLES[u.role]; return `<button class="ucard" data-act="login" data-u="${id}">${avatar(u.name)}<div class="grow"><b>${esc(u.name)}</b><span>${esc(u.title)} · ${esc(r.label)}</span></div>${r.tfa ? `<span class="pill nodot">${icon('lock', 'sm')} 2FA</span>` : ''}${icon('chevr', 'sm')}</button>`; }).join('')}</div>`).join('')}
  <div class="hr"></div><a class="btn" href="#/f/form-a">${icon('share', 'sm')} Realtor registration (Form A)</a> <button class="btn ghost" data-act="demo.reset">Reset demo data</button></div></section></div>`;
}
ACT['login'] = el => {
  const u = userById(el.dataset.u);
  if (u.expires && u.expires < today()) return toast('This access ended on ' + fmtDate(u.expires) + '. Ask an administrator to extend it.', 'bad');
  const done = () => { SESS.uid = u.id; SESS.co = u.co.includes(CO) ? CO : u.co[0]; CO = SESS.co; saveSession(); audit('login', 'session', u.id, ROLES[u.role].label + (ROLES[u.role].tfa ? ' (2FA)' : '')); location.hash = '#/dashboard'; render(); };
  if (ROLES[u.role].tfa) openForm({ title: 'Two-factor sign-in', submit: 'Verify and sign in', fields: [{ n: 'code', l: 'Six-digit code from your authenticator app', req: true, ph: '123456', hint: 'Demo code: 123456', vf: v => v === '123456' ? '' : 'That code is not valid. Enter 123456 for the demo.' }], onSubmit: () => { done(); } });
  else done();
};
ACT['logout'] = () => { audit('logout', 'session', SESS.uid, ''); SESS.uid = null; saveSession(); closeAllOverlays(); location.hash = '#/login'; render(); };
ACT['demo.reset'] = () => confirmDlg('This replaces all data in this browser with the original demo data.', () => { DB.reset(); SESS.uid = null; saveSession(); location.hash = '#/login'; render(); toast('Demo data reset'); }, { danger: true, yes: 'Reset data' });
ACT['switch.user'] = el => { closeAllOverlays(); SESS.uid = null; saveSession(); location.hash = '#/login'; render(); };
