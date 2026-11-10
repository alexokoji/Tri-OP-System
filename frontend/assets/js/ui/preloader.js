'use strict';
/* ---------- preloader ----------
   The pulsing logo is shown while the app first loads (markup is in index.html so it paints at once), while signing in hands over to the
   Home menu (login.js), and when a page is opened from a menu (render() in router.js) until that page has loaded. */
const PRE = { at: Date.now(), timer: 0 };
function preShow(text) {
  const el = document.getElementById('preloader'); if (!el) return;
  clearTimeout(PRE.timer); PRE.at = Date.now();
  const t = document.getElementById('preloader-text'); if (t) t.textContent = text || 'Loading…';
  el.hidden = false; void el.offsetWidth; el.classList.remove('hide');
}
/* Stays up for at least `min` ms so it never flashes, then fades out. */
function preHide(min = 700) {
  const el = document.getElementById('preloader'); if (!el || el.hidden) return;
  clearTimeout(PRE.timer);
  PRE.timer = setTimeout(() => { el.classList.add('hide'); PRE.timer = setTimeout(() => { el.hidden = true; }, 400); }, Math.max(0, min - (Date.now() - PRE.at)));
}
/* The sign-in photo is part of the first screen, so the loader waits for it (but never more than a few seconds). */
function preImages(...srcs) {
  return Promise.race([Promise.all(srcs.map(src => new Promise(res => { const i = new Image(); i.onload = i.onerror = res; i.src = src; }))), new Promise(res => setTimeout(res, 4000))]);
}
