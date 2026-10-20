'use strict';
/* ----- audit log (PLT-07) ----- */
function admAudit() {
  const rows = () => DB.q('audit').slice().sort(by(a => a.ts, -1));
  return `<div class="alert info" style="margin-bottom:14px">${icon('lock', 'sm')}<span>Every change, approval, export and login is written here. The log is append-only: entries cannot be edited or deleted by anyone, including administrators. Financial records are kept for 7 years.</span></div>` + table({ id: 'audit', title: 'Audit log', rows, ph: 'Search the audit log', ps: 15, sort: { k: 'ts', dir: -1 }, filters: [{ k: 'action', l: 'Action', o: uniq(DB.q('audit').map(a => a.action)).sort(), get: a => a.action }, { k: 'entity', l: 'Record type', o: uniq(DB.q('audit').map(a => a.entity)).sort(), get: a => a.entity }, { k: 'user', l: 'User', o: uniq(DB.q('audit').map(a => a.user)).map(u => [u, userName(u)]), get: a => a.user }], cols: [{ k: 'ts', l: 'When', r: a => fmtDT(a.ts), sv: a => a.ts }, { k: 'name', l: 'Who' }, { k: 'action', l: 'Action', r: a => `<span class="tag">${esc(a.action)}</span>` }, { k: 'entity', l: 'Record' }, { k: 'detail', l: 'Detail', r: a => `<span class="small">${esc(a.detail)}</span>`, x: a => a.detail }] });
}
