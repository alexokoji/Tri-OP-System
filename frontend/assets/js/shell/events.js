'use strict';
/* ---------- global events ---------- */
document.addEventListener('click', e => {
  const t = e.target;
  if (!t.closest('.search')) $('#sres')?.classList.add('hide');
  const a = t.closest('[data-act]');
  if (a && ACT[a.dataset.act]) { if (a.tagName === 'A' && a.dataset.act !== 'sclose' && a.dataset.act !== 'nread') e.preventDefault(); try { ACT[a.dataset.act](a, e); } catch (err) { console.error(err); toast(err.message || 'Something went wrong', 'bad'); } return; }
  if (tableClick(e)) return;
});
document.addEventListener('input', e => {
  if (e.target.id === 'gsearch') { paintSearch(e.target.value); return; }
  if (tableInput(e)) return;
});
document.addEventListener('change', e => {
  if (e.target.dataset.on && ACT[e.target.dataset.on]) { ACT[e.target.dataset.on](e.target, e); return; }
  if (e.target.id === 'cosw') { CO = e.target.value; SESS.co = CO; saveSession(); audit('switch-company', 'session', CO, ''); render(); return; }
  if (e.target.closest('[data-autosave]') && !e.target.matches('[data-file]')) { const box = e.target.closest('[data-autosave]'); if (box.dataset.autosave.startsWith('users|') && e.target.name?.startsWith('prefs_')) { const f = $$('input[name^=prefs_]', box); const prefs = Object.fromEntries(f.map(x => [x.name.replace('prefs_', ''), x.checked])); DB.set('users', SESS.uid, { prefs }); const s = $('[data-saved]', box); if (s) s.textContent = '✓ Saved'; return; } autosaveChange(e.target); return; }
  if (tableChange(e)) return;
  const fi = e.target.closest('[data-file]'); if (fi && e.target.files && !e.target.closest('#overlay')) { const file = e.target.files[0]; if (!file) return; const rd = new FileReader(); rd.onload = () => { e.target.dataset.url = rd.result; e.target.dataset.fname = file.name; }; rd.readAsDataURL(file); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && OV.stack.length) closeOverlay(); if (e.key === 'Enter' && e.target.id === 'gsearch' && e.target.value.trim().length > 1) { go('search?q=' + encodeURIComponent(e.target.value.trim())); $('#sres')?.classList.add('hide'); } });
window.addEventListener('hashchange', () => { closeAllOverlays(); render(); });
window.addEventListener('storage', e => { if (e.key === LS_REV && SESS.uid) { DB.load(); if (ROUTE.parts[0] === 'chat' && typeof chatRefresh === 'function' && chatRefresh()) return; if (!OV.stack.length && !(document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) render(); } });
