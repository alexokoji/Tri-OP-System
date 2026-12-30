'use strict';
/* ---------- backend API client ----------
   The interface talks to the Tri-OP backend over JSON. Tokens are kept in this browser; an expired access token is
   refreshed once, then the person is sent back to sign in. Money from the API is integer kobo; screens use naira. */

const LS_AUTH = 'triop.auth.v2';
const API_BASE = (window.TRIOP_API_BASE || (location.protocol.startsWith('http') ? location.origin : 'http://localhost:3000')).replace(/\/$/, '');
const AUTH = { access: null, refresh: null };
try { Object.assign(AUTH, JSON.parse(localStorage.getItem(LS_AUTH) || '{}')); } catch (e) { }
const saveAuth = () => { try { localStorage.setItem(LS_AUTH, JSON.stringify({ access: AUTH.access, refresh: AUTH.refresh })); } catch (e) { } };
const clearAuth = () => { AUTH.access = AUTH.refresh = null; saveAuth(); };

class ApiError extends Error {
  constructor(status, body) {
    const m = body && body.message; const errs = body && Array.isArray(body.errors) ? body.errors : null;
    const msg = errs && errs.length ? errs.map(x => (x.path && x.path.length ? capWords(x.path.join(' ')) + ': ' : '') + x.message).join('; ')
      : Array.isArray(m) ? m.map(x => x.message || x).join('; ') : (typeof m === 'string' ? m : 'Request failed (' + status + ')');
    super(msg); this.status = status; this.body = body; this.code = body && body.code;
  }
}

let refreshing = null;
async function refreshTokens() {
  if (!AUTH.refresh) return false;
  refreshing = refreshing || fetch(API_BASE + '/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh_token: AUTH.refresh }) })
    .then(async r => { if (!r.ok) return false; const t = await r.json(); AUTH.access = t.access_token; AUTH.refresh = t.refresh_token; saveAuth(); return true; })
    .catch(() => false).finally(() => { setTimeout(() => { refreshing = null; }, 0); });
  return refreshing;
}

function qs(q) { if (!q) return ''; const p = Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== ''); return p.length ? '?' + p.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') : ''; }

async function apiRequest(method, path, { body, query, raw, token, retry = true, form } = {}) {
  if (method === 'GET' && !token && !readAllowed(path)) throw new ApiError(403, { message: 'Your role cannot view this.' });
  const headers = {}; const tk = token || AUTH.access;
  if (tk) headers.authorization = 'Bearer ' + tk;
  if (body !== undefined && !form) headers['content-type'] = 'application/json';
  const r = await fetch(API_BASE + path + qs(query), { method, headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
  if (r.status === 401 && retry && !token && AUTH.refresh && !path.startsWith('/auth/')) {
    if (await refreshTokens()) return apiRequest(method, path, { body, query, raw, retry: false, form });
    clearAuth(); if (typeof onSignedOut === 'function') onSignedOut('Your session has ended. Sign in again.');
  }
  if (raw) { if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => null)); return r; }
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}
const API = {
  get: (p, query, o) => apiRequest('GET', p, { query, ...o }),
  post: (p, body, o) => apiRequest('POST', p, { body: body ?? {}, ...o }),
  put: (p, body, o) => apiRequest('PUT', p, { body: body ?? {}, ...o }),
  patch: (p, body, o) => apiRequest('PATCH', p, { body: body ?? {}, ...o }),
  del: (p, o) => apiRequest('DELETE', p, o),
  upload: (file, extra = {}) => { const f = new FormData(); f.append('file', file); for (const k in extra) if (extra[k] != null) f.append(k, extra[k]); return apiRequest('POST', '/files', { form: f }); },
  /* list helper: unwraps { data: [...] } and returns [] when the role may not see the list */
  list: async (p, query) => { if (!readAllowed(p)) return []; try { const r = await apiRequest('GET', p, { query }); return Array.isArray(r) ? r : (r && Array.isArray(r.data) ? r.data : (r && Array.isArray(r.items) ? r.items : [])); } catch (e) { if (e.status === 403 || e.status === 404) return []; throw e; } },
  /* every page of a paged list (page / page_size, up to 200 per page) */
  all: async (p, query = {}, size = 200) => { const out = []; for (let page = 1; page <= 100; page++) { const rows = await API.list(p, { ...query, page, page_size: size }); out.push(...rows); if (rows.length < size) break; } return out; },
  /* like get, but returns null when forbidden or missing */
  maybe: async (p, query) => { if (!readAllowed(p)) return null; try { return await apiRequest('GET', p, { query }); } catch (e) { if (e.status === 403 || e.status === 404) return null; throw e; } },
};

/* Lists the signed-in role may not read are skipped instead of being requested and refused. Mirrors the server's @Can checks. */
const READ_GATE = [['/library', 'library', 'view'], ['/mail', 'mail', 'view'], ['/forms', 'forms', 'view'], ['/realtors', 'realtors', 'view'], ['/marketing', 'marketing', 'view'], ['/zoho', 'workspace', 'view'], ['/estates', 'inventory', 'view'], ['/plots', 'inventory', 'view'], ['/reservations', 'inventory', 'view'], ['/sales', 'crm', 'view'], ['/clients', 'crm', 'view'], ['/leads', 'crm', 'view'], ['/hr/employees', 'hr', 'view'], ['/hr/attendance', 'attendance', 'view'], ['/performance', 'performance', 'view'], ['/cx', 'cx', 'view']];
function readAllowed(path) { if (!SESS || !SESS.uid) return true; const base = path.split('?')[0]; const g = READ_GATE.find(([pre]) => base === pre || base.startsWith(pre + '/')); return !g || perm(g[1], g[2]); }

/* conversions between the API and the screens */
const naira = k => k == null ? 0 : Math.round(Number(k)) / 100;          // kobo -> naira
const kobo = n => Math.round((Number(n) || 0) * 100);                     // naira -> kobo
const ms = t => t ? new Date(t).getTime() : null;                         // timestamp -> epoch ms
const day = t => t ? String(t).slice(0, 10) : '';                        // timestamp/date -> YYYY-MM-DD
const capWords = s => String(s || '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());

/* Runs an API action from a button or form: shows errors as toasts, refreshes the named collections and re-renders. */
async function apiAct(fn, { reload = [], ok, render: rr = true } = {}) {
  try {
    const r = await fn();
    if (reload.length) DB.invalidate(reload);
    if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
    if (rr) await refresh();
    return r;
  } catch (e) { console.error(e); toast(e.message || 'Something went wrong', 'bad'); return undefined; }
}

/* Parts of the prototype that the backend does not support yet. The screen stays; saving explains why it cannot. */
const notYet = what => toast((what ? what + ' is' : 'This is') + ' not connected to the Tri-OP server yet.', 'warn');
const notYetNote = what => `<div class="alert info" style="margin-bottom:14px">${icon('help', 'sm')}<span>${esc(what)} is not connected to the Tri-OP server yet. What you see here is empty until it is.</span></div>`;
