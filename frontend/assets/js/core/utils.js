'use strict';
/* Tri-OP core: utilities, data store, session, roles & permissions, audit, notifications */

const LS_DB = 'triop.db.v1', LS_REV = 'triop.rev.v1', LS_SESS = 'triop.sess.v1', LS_UI = 'triop.ui.v1';

/* ---------- utilities ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Accounting style: a negative amount is shown in brackets, (₦1,250,000), as in the PDF and Excel reports. */
const money = n => { const s = '₦' + Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-NG'); return n < 0 ? '(' + s + ')' : s; };
const moneyShort = n => { n = Number(n) || 0; const a = Math.abs(n); const s = a >= 1e9 ? (a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(0) + 'K' : String(Math.round(a)); return n < 0 ? '(₦' + s + ')' : '₦' + s; };
const num = n => (Number(n) || 0).toLocaleString('en-NG');
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const isoDate = d => { d = d instanceof Date ? d : new Date(d); const o = d.getTimezoneOffset() * 60000; return new Date(d - o).toISOString().slice(0, 10); };
const today = () => isoDate(new Date());
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return isoDate(x); };
const addMonths = (d, n) => { const x = new Date(d); const day = x.getDate(); x.setDate(1); x.setMonth(x.getMonth() + n); const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate(); x.setDate(Math.min(day, last)); return isoDate(x); };
const daysBetween = (a, b) => Math.round((new Date(isoDate(b)) - new Date(isoDate(a))) / 864e5);
const fmtDate = d => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const fmtTime = t => t ? new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—';
const fmtDT = t => t ? fmtDate(isoDate(t)) + ', ' + fmtTime(t) : '—';
const ago = t => { const m = Math.round((Date.now() - t) / 60000); if (m < 1) return 'just now'; if (m < 60) return m + 'm ago'; const h = Math.round(m / 60); if (h < 24) return h + 'h ago'; return Math.round(h / 24) + 'd ago'; };
const monthKey = d => String(d).slice(0, 7);
const monthLabel = k => new Date(k + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
const sum = (a, f = x => x) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const uniq = a => Array.from(new Set(a));
const by = (f, dir = 1) => (a, b) => { const x = f(a), y = f(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; };
const initials = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const cap = s => String(s || '').replace(/(^|[\s_-])\w/g, m => m.toUpperCase()).replace(/_/g, ' ');
const rid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
const clone = o => JSON.parse(JSON.stringify(o));
const phoneNorm = p => String(p || '').replace(/^p:/i, '').replace(/[^\d]/g, '').replace(/^234/, '0').replace(/^(?!0)/, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function fiscalYear(d = today()) { const y = +d.slice(0, 4), m = +d.slice(5, 7); const s = m >= 7 ? y : y - 1; return { start: s + '-07-01', end: (s + 1) + '-06-30', label: 'FY' + s + '/' + String(s + 1).slice(2) }; }

function csvEscape(v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function toCSV(cols, rows) { return [cols.map(c => csvEscape(c.l)).join(',')].concat(rows.map(r => cols.map(c => csvEscape(typeof c.x === 'function' ? c.x(r) : r[c.k])).join(','))).join('\n'); }
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter(r => r.some(x => String(x).trim() !== ''));
  if (!clean.length) return [];
  const head = clean[0].map(h => h.trim());
  return clean.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
function download(name, content, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime + ';charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function tableToXls(title, cols, rows) {
  const th = cols.map(c => `<th>${esc(c.l)}</th>`).join('');
  const tr = rows.map(r => '<tr>' + cols.map(c => `<td>${esc(typeof c.x === 'function' ? c.x(r) : r[c.k])}</td>`).join('') + '</tr>').join('');
  return `<html><head><meta charset="utf-8"></head><body><table border="1"><caption>${esc(title)}</caption><tr>${th}</tr>${tr}</table></body></html>`;
}
