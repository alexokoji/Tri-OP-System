'use strict';
/* ---------- light / dark theme ----------
   The choice is kept in localStorage ("triop.theme") and applied to <html data-theme> before the stylesheets load (see index.html),
   so a returning user never sees a flash of the other theme. The toggle lives in the page header (shell() in router.js). */
const THEME = {
  key: 'triop.theme',
  get() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; },
  apply(t) {
    const root = document.documentElement; root.classList.add('theming'); clearTimeout(THEME.t); THEME.t = setTimeout(() => root.classList.remove('theming'), 500);   // colours fade between the two themes
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem(THEME.key, t); } catch (e) { /* private mode: the choice lasts for this visit only */ }
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', t === 'dark' ? '#131315' : '#003D20');
    document.querySelectorAll('.themebtn').forEach(THEME.paint);
    document.querySelectorAll('.themerow').forEach((r) => { r.outerHTML = THEME.row(); });
  },
  /* The button always offers the other theme: a moon in light mode, a sun in dark mode. */
  paint(b) {
    const dark = THEME.get() === 'dark';
    b.innerHTML = icon(dark ? 'sun' : 'moon');
    b.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    b.setAttribute('title', dark ? 'Switch to light mode' : 'Switch to dark mode');
    b.setAttribute('aria-pressed', String(dark));
  },
  /* The same switch as a row for the phone menu, so it is one tap from anywhere. The menu stays open when it is used. */
  row() {
    const dark = THEME.get() === 'dark';
    return `<button type="button" class="lrow clk themerow" data-act="theme" aria-pressed="${dark}"><span class="lead">${icon(dark ? 'sun' : 'moon')}</span><div class="lm"><b>${dark ? 'Light mode' : 'Dark mode'}</b><span>${dark ? 'Switch to the light theme' : 'Switch to the dark theme'}</span></div></button>`;
  },
  button() { const dark = THEME.get() === 'dark'; return `<button class="iconbtn themebtn" data-act="theme" aria-pressed="${dark}" aria-label="${dark ? 'Switch to light mode' : 'Switch to dark mode'}" title="${dark ? 'Switch to light mode' : 'Switch to dark mode'}">${icon(dark ? 'sun' : 'moon')}</button>`; },
};
ACT['theme'] = () => THEME.apply(THEME.get() === 'dark' ? 'light' : 'dark');
