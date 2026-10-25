'use strict';
/* Finance and Accounting: small shared widgets for the Figma look (loaded before both modules). Styles: assets/css/figma-finance.css */

/* A row of capsules, filled dark up to `v` of `max`, dashed for the rest (the Figma utilisation meter). */
function fxCaps(v, max, n = 16, warn = false) {
  const on = max > 0 ? Math.max(v > 0 ? 1 : 0, Math.min(n, Math.round(v / max * n))) : 0;
  return `<div class="fx-caps ${warn ? 'warn' : ''}" role="img" aria-label="${pct(v, max)} percent">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? '' : 'off'}" style="--k:${i}"></i>`).join('')}</div>`;
}
/* A note with a round icon (replaces the plain coloured alert bar). tone: '', 'warn', 'bad', 'ok' */
const fxNote = (ic, html, tone = '') => `<div class="fx-note ${tone}"><span class="lead">${icon(ic)}</span><div class="nt">${html}</div></div>`;
/* A table inside a sage card with a header: round icon, title, optional pill on the right. */
function fxTable(def, { ic, pill = '' } = {}) {
  const html = table(def);
  const head = `<div class="fx-th"><span class="ci">${icon(ic || iconFor(def.title))}</span><h3>${esc(def.title || '')}</h3><span class="sp"></span>${pill}</div>`;
  return html.replace(/^(<div class="tcard"[^>]*>)/, m => m + head);
}
const fxCount = (n, one, many) => `<span class="fx-count">${n} ${n === 1 ? one : many}</span>`;
/* Segmented control that switches a page view held in `UI`-style state and redraws (act receives data-k). */
const fxSeg = (items, cur, act) => seg(items, cur, { act });
/* Whole days between a timestamp and now. */
const fxDays = ts => Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 864e5));
/* A white list row used for money items: lead initials, two lines, amount and chip on the right. */
const fxMoneyRow = o => lrow(o);
/* Wraps a finance or accounting page so its styles stay scoped. */
const fxPage = (cls, html) => `<div class="pg-fin ${cls}">${html}</div>`;
