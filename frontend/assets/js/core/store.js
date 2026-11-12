'use strict';
/* ---------- data store ----------
   An in-memory cache of records loaded from the backend API. Each collection has a loader (COLL[name]) that fetches
   and maps API rows into the shape the screens use. Pages list the collections they need (NEEDS); the router loads
   them before drawing. After a change is saved through the API, the affected collections are invalidated and reloaded.
   DB.add / DB.set only change this cache: use them for screen state, never to save business data. */
const GLOBAL = new Set(['companies', 'users', 'roles']);
let CO = '';
const COLL = {};    // name -> async () => rows (or { load, ttl })
const NEEDS = {};   // module -> (parts, q) => [collection names]
const DB = {
  d: { companies: [], users: [], depts: [], roles: [], audit: [], settings: {}, seq: {} }, rev: 0, timer: null, at: {}, pending: {}, failed: {},
  /* cache control */
  has(c) { return !!this.at[c]; },
  async ensure(names, force) {
    const list = Array.from(new Set((names || []).filter(Boolean)));
    await Promise.all(list.map(c => (force || !this.at[c]) ? this.reload(c) : null));
  },
  reload(c) {
    if (this.pending[c]) return this.pending[c];
    const def = COLL[c]; const load = typeof def === 'function' ? def : def && def.load;
    if (!load) { this.d[c] = this.d[c] || []; this.at[c] = Date.now(); return Promise.resolve(); }
    return (this.pending[c] = Promise.resolve().then(load).then(rows => { this.d[c] = rows || []; this.at[c] = Date.now(); delete this.failed[c]; })
      .catch(e => { console.warn('Could not load ' + c, e); this.d[c] = this.d[c] || []; this.at[c] = Date.now(); this.failed[c] = e.message || String(e); })
      .finally(() => { delete this.pending[c]; }));
  },
  invalidate(names) { (Array.isArray(names) ? names : [names]).forEach(c => { delete this.at[c]; }); },
  clear() { this.d = { companies: [], users: [], depts: [], roles: [], audit: [], settings: {}, seq: {} }; this.at = {}; this.failed = {}; },
  /* kept for the screens: there is nothing to persist locally */
  load() { return true; }, init() { }, reset() { }, flush() { }, dirty() { }, sync() { },
  q(c) { return (this.d[c] || []).filter(r => !r.del); },
  all(c) { return this.d[c] || []; },
  get(c, id) { return (this.d[c] || []).find(r => r.id === id); },
  add(c, o) {
    const r = Object.assign({ co: CO, cby: SESS.uid }, o);
    r.created = r.created || Date.now(); r.co = r.co || CO;
    if (!r.id) r.id = c.slice(0, 3) + '_' + rid();
    (this.d[c] = this.d[c] || []).push(r);
    return r;
  },
  set(c, id, patch) { const r = this.get(c, id); if (!r) return null; Object.assign(r, patch, { upd: Date.now() }); return r; },
  del(c, id) { const r = this.get(c, id); if (!r) return; r.del = true; r.delAt = Date.now(); r.delBy = SESS.uid; },
  restore(c, id) { const r = this.get(c, id); if (r) delete r.del; },
  purge(c, id) { this.d[c] = (this.d[c] || []).filter(r => r.id !== id); },
  seq(name, co = CO) { this.d.seq = this.d.seq || {}; const k = co + ':' + name; this.d.seq[k] = (this.d.seq[k] || 0) + 1; return this.d.seq[k]; },
  peekSeq(name, co = CO) { return ((this.d.seq || {})[co + ':' + name] || 0) + 1; },
  setting(k) { const s = (this.d.settings || {})[CO] || {}; return s[k] ?? (DEFAULT_SETTINGS[k]); },
  setSetting(k, v) { this.d.settings[CO] = this.d.settings[CO] || {}; this.d.settings[CO][k] = v; }
};
const short = v => { const s = typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''); return s.length > 40 ? s.slice(0, 40) + '…' : s; };
const DEFAULT_SETTINGS = {
  reservationDays: 7, secondApprovalAmount: 5000000, lateTime: '08:30', closeTime: '17:30', staleLeadHours: 48, realtorStallDays: 14, protectionDays: 30,
  slaHours: { Urgent: 4, High: 24, Medium: 48, Low: 96 }, commissionRates: { Associate: 5, Maverick: 7, Referral: 3 }, followupHours: 48, stdPlotMin: 450, stdPlotMax: 465,
  officeIp: '41.58.0.0/16', retentionDays: 365, vatRate: 7.5, whtRate: 5
};

/* The backend keeps the audit trail; nothing is recorded in the browser. */
function audit() { }
