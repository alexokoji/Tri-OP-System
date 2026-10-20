'use strict';
/* Tri-OP business engine: ledger, sales & payments, approvals, scheduled jobs, documents, KPIs */

/* ---------- org helpers ---------- */
const empOf = uid => DB.q('employees').find(e => e.userId === uid) || null;
const deptHead = dept => { const d = DB.q('depts').find(x => x.name === dept); return d ? d.head : null; };
const usersIn = dept => DB.d.users.filter(u => u.co.includes(CO) && u.dept === dept && !u.off);
const usersWithRole = role => DB.d.users.filter(u => u.co.includes(CO) && u.role === role && !u.off);
const coUsers = () => DB.d.users.filter(u => u.co.includes(CO) && !u.off);
const salesOfficers = () => coUsers().filter(u => u.dept === 'Sales');
const managerOf = uid => { const u = userById(uid); return u && u.manager ? u.manager : deptHead(u?.dept); };

/* ---------- ledger ---------- */
const ACCT_TYPES = { asset: 'Asset', liability: 'Liability', equity: 'Equity', income: 'Income', expense: 'Expense' };
const acctByCode = c => DB.q('accounts').find(a => a.code === c);
const acctLabel = c => { const a = acctByCode(c); return a ? c + ' · ' + a.name : c; };
function periodClosed(date) { const p = DB.q('periods').find(x => x.id === monthKey(date)); return !!p && p.status === 'closed'; }
function postJournal(j) {
  const lines = j.lines.map(l => ({ acct: l.acct, dr: Math.round((+l.dr || 0) * 100) / 100, cr: Math.round((+l.cr || 0) * 100) / 100, dept: l.dept || '', memo: l.memo || '' })).filter(l => l.dr || l.cr);
  const dr = sum(lines, l => l.dr), cr = sum(lines, l => l.cr);
  if (Math.abs(dr - cr) > 0.01 || dr <= 0) throw new Error('Journal does not balance: debits ' + money(dr) + ' and credits ' + money(cr) + ' must be equal.');
  for (const l of lines) if (!acctByCode(l.acct)) throw new Error('Account ' + l.acct + ' does not exist in the chart of accounts.');
  const status = j.status || 'posted';
  if (status === 'posted' && !j.force && periodClosed(j.date)) throw new Error(monthLabel(monthKey(j.date)) + ' is closed. Ask an executive to reopen the period, or post in an open period.');
  const no = j.no || ('JV-' + j.date.slice(0, 4) + '-' + String(DB.seq('journal')).padStart(4, '0'));
  return DB.add('journals', { no, date: j.date, memo: j.memo, lines, source: j.source || 'manual', ref: j.ref || '', status, by: j.by || SESS.uid, total: dr }, { quiet: j.quiet });
}
function trialBalance(from, to) {
  const m = {}; DB.q('accounts').forEach(a => m[a.code] = { code: a.code, name: a.name, type: a.type, dr: 0, cr: 0 });
  DB.q('journals').filter(j => j.status === 'posted' && (!from || j.date >= from) && (!to || j.date <= to)).forEach(j => j.lines.forEach(l => { if (m[l.acct]) { m[l.acct].dr += l.dr; m[l.acct].cr += l.cr; } }));
  return Object.values(m).sort(by(x => x.code)).map(x => ({ ...x, bal: (x.type === 'asset' || x.type === 'expense') ? x.dr - x.cr : x.cr - x.dr }));
}
const acctBal = (code, from, to) => (trialBalance(from, to).find(a => a.code === code) || { bal: 0 }).bal;
function pnl(from, to) { const tb = trialBalance(from, to); const inc = tb.filter(a => a.type === 'income' && a.bal), exp = tb.filter(a => a.type === 'expense' && a.bal); return { inc, exp, income: sum(inc, a => a.bal), expense: sum(exp, a => a.bal), net: sum(inc, a => a.bal) - sum(exp, a => a.bal) }; }
function balanceSheet(asAt) {
  const tb = trialBalance(null, asAt); const p = pnl(null, asAt);
  const assets = tb.filter(a => a.type === 'asset' && a.bal), liab = tb.filter(a => a.type === 'liability' && a.bal), eq = tb.filter(a => a.type === 'equity' && a.bal);
  return { assets, liab, eq, earnings: p.net, tAssets: sum(assets, a => a.bal), tLiab: sum(liab, a => a.bal), tEq: sum(eq, a => a.bal) + p.net };
}
