'use strict';
/* accounting: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

COLL.accounts = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/accounts')).map(a => ({ id: a.id, code: a.code, name: a.name, type: a.type, active: a.active }));
/* Ledger source types -> the screens' journal sources. Manual journals for payroll are recognised by their memo. */
const JV_SOURCE = { client_payment: 'payment', requisition: 'expense-pay', commission: 'commission', commission_paid: 'commission-paid', manual_journal: 'manual', reversal: 'manual', sale: 'sale' };
const jvSource = (type, memo) => (type === 'manual_journal' && /^Payroll /.test(memo || '')) ? 'payroll' : (JV_SOURCE[type] || type);
/* Posted journals come from the ledger; manual journals still awaiting approval (or rejected) come from their own list. */
COLL.journals = async () => {
  Object.keys(COLL).filter(k => k.startsWith('stmt:')).forEach(k => DB.invalidate(k));
  if (!perm('accounting', 'view')) return [];
  const [js, mjs] = await Promise.all([API.list('/accounting/journals', { limit: 2000 }), API.list('/accounting/manual-journals')]);
  const reversed = new Set(js.map(j => j.reverses_id).filter(Boolean));
  const mjOf = {}; mjs.forEach(m => { if (m.journal_id) mjOf[m.journal_id] = m; });
  const posted = js.map(j => ({
    id: j.id, no: j.journal_no, date: day(j.entry_date), memo: j.memo || '', source: jvSource(j.source_type, j.memo), ref: j.source_type === 'reversal' ? j.reverses_id : j.source_id,
    status: reversed.has(j.id) ? 'reversed' : 'posted', by: mjOf[j.id]?.created_by || j.created_by || 'system', approvalId: mjOf[j.id]?.approval_id || '', reversesId: j.reverses_id || '',
    lines: j.lines.map(l => ({ acct: l.code, dr: naira(l.debit_kobo), cr: naira(l.credit_kobo), dept: l.memo || '' })), total: naira(j.lines.reduce((s, l) => s + Number(l.debit_kobo), 0)), created: ms(j.created_at),
  }));
  const open = mjs.filter(m => m.status !== 'posted').map(m => ({
    id: m.id, no: 'MJ-' + m.id.slice(0, 6).toUpperCase(), date: day(m.entry_date), memo: m.memo, source: jvSource('manual_journal', m.memo), ref: '',
    status: m.status === 'returned' ? 'rejected' : m.status, note: m.status === 'returned' ? 'Returned for changes' : '', by: m.created_by, approvalId: m.approval_id || '',
    lines: (m.lines || []).map(l => ({ acct: l.account_code, dr: naira(l.debit_kobo), cr: naira(l.credit_kobo), dept: l.memo || '' })), total: naira((m.lines || []).reduce((s, l) => s + (l.debit_kobo || 0), 0)), created: ms(m.created_at),
  }));
  return posted.concat(open);
};
/* Periods are keyed by month (YYYY-MM) as the screens expect; pid is the server's id. */
COLL.periods = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/periods')).map(p => ({ id: day(p.start_date).slice(0, 7), pid: p.id, fy: p.fy, status: p.status, closedAt: ms(p.closed_at), closedBy: p.closed_by || '', reopened: [], checklist: {} }));
/* Not kept by the server yet: vendors and bills, bank statements, fixed assets, tax remittances. */
['vendors', 'bills', 'bankAccts', 'bankTxns', 'assets', 'taxes'].forEach(c => { COLL[c] = async () => []; });

/* Statements for a date range come from the server's trial balance, profit and loss and balance sheet. */
function stmtColl(r) {
  const k = 'stmt:' + r.from + ':' + r.to;
  if (!COLL[k]) COLL[k] = async () => { const [tb, tb0, pl, bs] = await Promise.all([API.get('/accounting/trial-balance', { as_of: r.to }), API.get('/accounting/trial-balance', { as_of: addDays(r.from, -1) }), API.get('/accounting/profit-and-loss', { from: r.from, to: r.to }), API.get('/accounting/balance-sheet', { as_of: today() })]); return [{ id: k, tb, tb0, pl, bs }]; };
  return k;
}

NEEDS.accounting = (parts) => {
  const tab = parts[0] || 'accounts'; const base = ['accounts', 'journals', 'periods'];
  return base.concat({
    journals: ['approvals'], payables: ['vendors', 'bills', 'invoices'], bank: ['bankAccts', 'bankTxns'], statements: [stmtColl(stmtRange())],
    periods: ['payments', 'bankTxns', 'assets'], tax: ['taxes', 'invoices', 'bills'], assets: ['assets'], payroll: [],
  }[tab] || []);
};

/* ---- engine overrides ---- */
/* The server posts every journal itself (payments, commissions, expenses, approved manual journals). */
function postJournal() { return null; }
/* Reversed journals stay in the ledger next to their reversal, so both count. */
function trialBalance(from, to) {
  const m = {}; DB.q('accounts').forEach(a => m[a.code] = { code: a.code, name: a.name, type: a.type, dr: 0, cr: 0 });
  DB.q('journals').filter(j => ['posted', 'reversed'].includes(j.status) && (!from || j.date >= from) && (!to || j.date <= to)).forEach(j => j.lines.forEach(l => { if (m[l.acct]) { m[l.acct].dr += l.dr; m[l.acct].cr += l.cr; } }));
  return Object.values(m).sort(by(x => x.code)).map(x => ({ ...x, bal: (x.type === 'asset' || x.type === 'expense') ? x.dr - x.cr : x.cr - x.dr }));
}
function pnl(from, to) { const tb = trialBalance(from, to); const inc = tb.filter(a => a.type === 'income' && a.bal), exp = tb.filter(a => a.type === 'expense' && a.bal); return { inc, exp, income: sum(inc, a => a.bal), expense: sum(exp, a => a.bal), net: sum(inc, a => a.bal) - sum(exp, a => a.bal) }; }
function balanceSheet(asAt) {
  const tb = trialBalance(null, asAt); const p = pnl(null, asAt);
  const assets = tb.filter(a => a.type === 'asset' && a.bal), liab = tb.filter(a => a.type === 'liability' && a.bal), eq = tb.filter(a => a.type === 'equity' && a.bal);
  return { assets, liab, eq, earnings: p.net, tAssets: sum(assets, a => a.bal), tLiab: sum(liab, a => a.bal), tEq: sum(eq, a => a.bal) + p.net };
}
function periodClosed(date) { const p = DB.q('periods').find(x => x.id === monthKey(date)); return !!p && p.status === 'closed'; }
