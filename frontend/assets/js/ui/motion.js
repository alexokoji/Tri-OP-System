'use strict';
/* ---------- motion and small design touches ----------
   Runs after every page draw (the router calls motion(same)). `same` is true when the page was only redrawn
   (a filter, a saved change), so nothing animates again; it is false when the person arrived at the page. */
const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Every password box gets a show / hide eye, so people can check what they typed. */
function wrapPasswords(root) {
  (root || document).querySelectorAll('input[type=password]').forEach(inp => {
    if (inp.closest('.pwwrap') || inp.closest('.afld')) return;
    const w = document.createElement('span'); w.className = 'pwwrap'; inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'eye'; b.setAttribute('aria-label', 'Show password'); b.setAttribute('aria-pressed', 'false'); b.innerHTML = icon('eye');
    b.addEventListener('click', () => { const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; b.innerHTML = icon(show ? 'eyeoff' : 'eye'); b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); b.setAttribute('aria-pressed', String(show)); inp.focus(); });
    w.appendChild(b);
  });
}
/* Dialogs are drawn outside the page, so they are watched separately. */
document.addEventListener('DOMContentLoaded', () => {
  const ov = document.getElementById('overlay'); if (!ov) return;
  new MutationObserver(() => wrapPasswords(ov)).observe(ov, { childList: true, subtree: true });
});

/* Card headers written by hand (<section class="card"><h3>) get the same round icon as the ones the card() helper builds. */
function dressCardHeaders(root) {
  root.querySelectorAll('section.card > h3:first-child, .card > .ch:not(:has(.ci))').forEach(el => {
    const ic = (s => `<span class="ci">${icon(iconFor(s))}</span>`);
    if (el.tagName === 'H3') { const ch = document.createElement('div'); ch.className = 'ch'; el.parentNode.insertBefore(ch, el); ch.innerHTML = ic(el.textContent); ch.appendChild(el); }
    else { const h = el.querySelector('h3'); el.insertAdjacentHTML('afterbegin', ic(h ? h.textContent : '')); }
  });
}

/* Numbers in the big tiles count up to their value. Only the first number in the text moves; the rest stays as written. */
function countUp(el) {
  const node = [...el.childNodes].find(n => n.nodeType === 3 && /\d/.test(n.nodeValue)); if (!node) return;
  const text = node.nodeValue; const m = text.match(/(\d[\d,]*)(\.\d+)?/); if (!m) return;
  const target = Number(m[1].replace(/,/g, '')); if (!isFinite(target) || target < 10 || target > 1e12) return;
  const dec = m[2] ? m[2].length - 1 : 0; const useComma = m[1].includes(','); const t0 = performance.now(), dur = 900;
  const fmt = v => { const n = dec ? v.toFixed(dec) : String(Math.round(v)); return useComma ? Number(n).toLocaleString('en-GB', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : n; };
  const step = now => { const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 4); node.nodeValue = text.replace(m[0], p < 1 ? fmt(target * e) : m[0]); if (p < 1 && node.isConnected) requestAnimationFrame(step); else node.nodeValue = text; };
  requestAnimationFrame(step);
}

const revealIO = 'IntersectionObserver' in window && !REDUCED ? new IntersectionObserver(entries => {
  entries.forEach(e => {
    if (!e.isIntersecting) return; const el = e.target; revealIO.unobserve(el);
    el.style.transitionDelay = (Number(el.dataset.rvd) || 0) + 'ms'; el.classList.add('rv-in');
    setTimeout(() => { el.classList.remove('rv', 'rv-in'); el.style.transitionDelay = ''; }, 900);
  });
}, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 }) : null;

function motion(same) {
  const main = document.getElementById('main'); if (!main) return;
  wrapPasswords(main);
  dressCardHeaders(main);
  if (same || REDUCED) return;
  let i = 0;
  main.querySelectorAll('.pagehead,.hhero,.hcard,.tabrow,.tabs,.tile,.cta,.ql,.card,.tcard,.gantt,.cal,.chat').forEach(el => { el.style.setProperty('--i', Math.min(i++, 14)); });
  /* Cards that start below the fold wait, then rise into place as they scroll into view. */
  if (revealIO) {
    const vh = window.innerHeight;
    main.querySelectorAll('.tile,.card,.tcard,.dAcard,.ql,.cta,.hcard,.gantt,.cal').forEach(el => {
      if (el.closest('.rv') || el.getBoundingClientRect().top < vh * 0.92) return;
      el.classList.add('rv'); revealIO.observe(el);
    });
  }
  main.querySelectorAll('.pbars .pb').forEach((el, k) => { el.querySelector('.bar')?.style.setProperty('--k', k); });
  main.querySelectorAll('.caps').forEach(c => c.querySelectorAll('i').forEach((el, k) => el.style.setProperty('--k', k)));
  main.querySelectorAll('.tile .big, .stat b').forEach(countUp);
}
