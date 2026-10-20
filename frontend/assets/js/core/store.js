'use strict';
/* ---------- data store ---------- */
const GLOBAL = new Set(['companies', 'users', 'roles']);
let CO = 'tre';
const DB = {
  d: null, rev: 0, timer: null,
  load() { try { const raw = localStorage.getItem(LS_DB); if (!raw) return false; this.d = JSON.parse(raw); this.rev = +localStorage.getItem(LS_REV) || 0; return true; } catch (e) { return false; } },
  init() { if (!this.load()) { this.d = Seed.build(); this.flush(); } },
  reset() { this.d = Seed.build(); this.flush(); },
  flush() { clearTimeout(this.timer); this.timer = null; try { this.rev = (+localStorage.getItem(LS_REV) || this.rev) + 1; localStorage.setItem(LS_DB, JSON.stringify(this.d)); localStorage.setItem(LS_REV, String(this.rev)); } catch (e) { console.warn('Storage write failed', e); if (typeof toast === 'function') toast('Browser storage is full. Export your data from Admin → Data administration.', 'bad'); } },
  dirty() { if (!this.timer) this.timer = setTimeout(() => this.flush(), 40); },
  sync() { const r = +localStorage.getItem(LS_REV) || 0; if (r > this.rev) this.load(); },
  q(c) { const a = this.d[c] || []; return GLOBAL.has(c) ? a.filter(r => !r.del) : a.filter(r => !r.del && r.co === CO); },
  all(c) { return this.d[c] || []; },
  get(c, id) { return (this.d[c] || []).find(r => r.id === id); },
  add(c, o, opt = {}) {
    this.sync();
    const r = Object.assign({ co: CO, cby: SESS.uid }, o);
    r.created = r.created || Date.now(); r.co = r.co || CO;
    if (!r.id) r.id = c.slice(0, 3) + '_' + rid();
    (this.d[c] = this.d[c] || []).push(r);
    if (!opt.quiet) audit('create', c, r.id, o.name || o.title || o.no || '');
    this.dirty(); return r;
  },
  set(c, id, patch, opt = {}) {
    this.sync();
    const r = this.get(c, id); if (!r) return null;
    const ch = [];
    for (const k in patch) { if (JSON.stringify(r[k]) !== JSON.stringify(patch[k])) { if (!['log', 'history', 'comments', 'schedule'].includes(k)) ch.push(k + ': ' + short(r[k]) + ' → ' + short(patch[k])); } }
    Object.assign(r, patch, { upd: Date.now() });
    if (!opt.quiet && ch.length) audit(opt.action || 'update', c, id, ch.join('; ').slice(0, 300));
    this.dirty(); return r;
  },
  del(c, id) { const r = this.get(c, id); if (!r) return; this.sync(); r.del = true; r.delAt = Date.now(); r.delBy = SESS.uid; audit('delete', c, id, r.name || r.title || r.no || ''); this.dirty(); },
  restore(c, id) { const r = this.get(c, id); if (!r) return; this.sync(); delete r.del; audit('restore', c, id, r.name || r.title || ''); this.dirty(); },
  purge(c, id) { this.sync(); this.d[c] = this.d[c].filter(r => r.id !== id); audit('purge', c, id, ''); this.dirty(); },
  seq(name, co = CO) {
    this.sync(); this.d.seq = this.d.seq || {}; const k = co + ':' + name; this.d.seq[k] = (this.d.seq[k] || 0) + 1; this.dirty(); return this.d.seq[k];
  },
  peekSeq(name, co = CO) { return ((this.d.seq || {})[co + ':' + name] || 0) + 1; },
  setting(k) { const s = (this.d.settings || {})[CO] || {}; return s[k] ?? (DEFAULT_SETTINGS[k]); },
  setSetting(k, v) { this.d.settings[CO] = this.d.settings[CO] || {}; this.d.settings[CO][k] = v; audit('setting', 'settings', k, short(v)); this.dirty(); }
};
['beforeunload', 'pagehide', 'visibilitychange'].forEach(ev => window.addEventListener(ev, () => { if (DB.timer && DB.d) DB.flush(); }));
const short = v => { const s = typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''); return s.length > 40 ? s.slice(0, 40) + '…' : s; };
const DEFAULT_SETTINGS = {
  reservationDays: 7, secondApprovalAmount: 5000000, lateTime: '08:30', closeTime: '17:30', staleLeadHours: 48, realtorStallDays: 14, protectionDays: 30,
  slaHours: { Urgent: 4, High: 24, Medium: 48, Low: 96 }, commissionRates: { Associate: 5, Maverick: 7, Referral: 3 }, followupHours: 48,
  officeIp: '41.58.0.0/16', retentionDays: 365, vatRate: 7.5, whtRate: 5
};

function audit(action, entity, ref, detail) {
  if (DB.quiet) return;
  const u = (typeof me === 'function' && SESS.uid) ? me() : null;
  DB.d.audit.push({ id: 'aud_' + rid(), ts: Date.now(), user: SESS.uid || 'system', name: u ? u.name : 'System', co: CO, action, entity, ref, detail: detail || '' });
  DB.dirty();
}
