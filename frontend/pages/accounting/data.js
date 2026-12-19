'use strict';
/* accounting: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

/* People who keep the asset register (HR, property) see the Accounting area for the Fixed assets tab only. */
if (MOD_PERMS.accounting.indexOf('assets') < 0) MOD_PERMS.accounting.push('assets');
/* Approval requests raised here, and the records to reload after they are decided */
Object.assign(APPROVAL_LABEL, { vendor: 'New vendor', vendor_bill: 'Supplier bill', payroll_journal: 'Payroll journal', period_reopen: 'Period reopen' });
if (typeof APPR_COLL !== 'undefined') Object.assign(APPR_COLL, { vendor: 'vendors', vendor_bill: 'bills', payroll_journal: 'payrollJournals', period_reopen: 'periods' });

COLL.accounts = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/accounts')).map(a => ({ id: a.id, code: a.code, name: a.name, type: a.type, active: a.active }));
/* Ledger source types -> the screens' journal sources. Manual journals for payroll are recognised by their memo. */
const JV_SOURCE = { client_payment: 'payment', requisition: 'expense-pay', commission: 'commission', commission_paid: 'commission-paid', manual_journal: 'manual', reversal: 'manual', sale: 'sale', bill: 'bill', bill_payment: 'bill-pay', payroll_journal: 'payroll', depreciation: 'depr', asset_purchase: 'asset', asset_disposal: 'asset', tax_remittance: 'tax', bank_entry: 'bank' };
const jvSource = (type, memo) => (type === 'manual_journal' && /^Payroll /.test(memo || '')) ? 'payroll' : (JV_SOURCE[type] || type);
/* Posted journals come from the ledger; manual journals still awaiting approval (or rejected) come from their own list. */
COLL.journals = async () => {
  Object.keys(COLL).filter(k => k.startsWith('stmt')).forEach(k => DB.invalidate(k));
  if (!perm('accounting', 'view')) return [];
  await DB.ensure(['estates', 'depts']);
  const [js, mjs] = await Promise.all([API.list('/accounting/journals', { limit: 2000 }), API.list('/accounting/manual-journals')]);
  const reversed = new Set(js.map(j => j.reverses_id).filter(Boolean));
  const mjOf = {}; mjs.forEach(m => { if (m.journal_id) mjOf[m.journal_id] = m; });
  const posted = js.map(j => ({
    id: j.id, no: j.journal_no, date: day(j.entry_date), memo: j.memo || '', source: jvSource(j.source_type, j.memo), ref: j.source_type === 'reversal' ? j.reverses_id : j.source_id,
    status: reversed.has(j.id) ? 'reversed' : 'posted', mjId: mjOf[j.id]?.id || '', by: mjOf[j.id]?.created_by || j.created_by || 'system', approvalId: mjOf[j.id]?.approval_id || '', reversesId: j.reverses_id || '',
    lines: j.lines.map(l => ({ acct: l.code, dr: naira(l.debit_kobo), cr: naira(l.credit_kobo), dept: l.memo || '' })), total: naira(j.lines.reduce((s, l) => s + Number(l.debit_kobo), 0)), created: ms(j.created_at),
  }));
  const open = mjs.filter(m => m.status !== 'posted').map(m => ({
    id: m.id, no: 'MJ-' + m.id.slice(0, 6).toUpperCase(), date: day(m.entry_date), memo: m.memo, source: jvSource('manual_journal', m.memo), ref: '',
    status: m.status === 'returned' ? 'rejected' : m.status, note: m.status === 'returned' ? 'Returned for changes' : '', by: m.created_by, approvalId: m.approval_id || '',
    mjId: m.id, reference: m.reference || '', kind: m.kind || 'normal', until: m.repeat_until ? day(m.repeat_until) : '', mine: m.created_by === SESS.uid,
    lines: (m.lines || []).map(l => ({ acct: l.account_code, dr: naira(l.debit_kobo), cr: naira(l.credit_kobo), est: l.estate_id || '', estName: (DB.q('estates').find(x => x.id === l.estate_id) || {}).name || '', deptId: l.department_id || '', dept: (DB.q('depts').find(x => x.id === l.department_id) || {}).name || '', note: l.memo || '' })), total: naira((m.lines || []).reduce((s, l) => s + (l.debit_kobo || 0), 0)), created: ms(m.created_at),
  }));
  return posted.concat(open);
};
/* Periods are keyed by month (YYYY-MM) as the screens expect; pid is the server's id. */
COLL.periods = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/period-close')).map(p => ({
  id: p.month, pid: p.id, fy: p.fy, status: p.status, closedAt: ms(p.closed_at), closedBy: p.closed_by || '', closedByName: p.closed_by_name || '', reopened: p.reopen_count || 0,
  request: p.pending_request ? { id: p.pending_request.id, reason: p.pending_request.reason, by: p.pending_request.requested_by_name, at: ms(p.pending_request.created_at), approvalId: p.pending_request.approval_request_id } : null,
  signoffs: p.signoffs || 0, manualItems: p.manual_items || 3, start: day(p.start_date), end: day(p.end_date),
}));
COLL.reopenRequests = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/reopen-requests')).map(r => ({ id: r.id, month: r.month, reason: r.reason, byName: r.requested_by_name, by: r.requested_by, status: r.status, note: r.decision_note || '', ts: ms(r.created_at), approvalId: r.approval_request_id || '' }));

/* ---- payables (ACC-02) ---- */
const termsLabel = d => d === 0 ? 'On delivery' : 'Net ' + d;
COLL.vendors = async () => !perm('suppliers', 'view') ? [] : (await API.list('/accounting/vendors')).map(v => ({
  id: v.id, no: v.vendor_no, name: v.name, category: v.category || '', contact: v.contact_name || '', email: v.email || '', phone: v.phone || '', address: v.address || '', tin: v.tin || '',
  termsDays: v.payment_terms_days, terms: termsLabel(v.payment_terms_days), wht: !!v.wht_applies, bankName: v.bank_name || '', bankAcct: v.bank_account_no || '', bankAcctName: v.bank_account_name || '',
  notes: v.performance_notes || '', status: v.status, payable: naira(v.payable_kobo), billCount: v.bill_count || 0, approvalId: v.approval_id || '', cby: v.created_by || '',
}));
COLL.bills = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/bills')).map(b => ({
  id: b.id, no: b.bill_no, vendorId: b.vendor_id, vendorName: b.vendor_name, desc: b.description, vinv: b.vendor_invoice_no || '', date: day(b.bill_date), due: day(b.due_date),
  amount: naira(b.amount_kobo), vat: naira(b.vat_kobo), whtAmt: naira(b.wht_kobo), net: naira(b.net_kobo), paid: naira(b.paid_kobo), outstanding: naira(b.outstanding_kobo), scheduled: naira(b.scheduled_kobo),
  status: b.status, approvalId: b.approval_id || '', cby: b.created_by, byName: b.created_by_name || '', ts: ms(b.created_at),
}));
COLL.billPayments = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/bill-payments')).map(p => ({
  id: p.id, billId: p.bill_id, billNo: p.bill_no, vendorId: p.vendor_id, vendorName: p.vendor_name, amount: naira(p.amount_kobo), on: day(p.scheduled_for), paidOn: day(p.paid_on), status: p.status,
  bankId: p.bank_account_id || '', bankName: p.bank_account_name || '', ref: p.reference || '', due: day(p.due_date),
}));
/* Receivables for non-property income come from the finance area's invoices, through the accounting API. */
COLL.receivables = async () => {
  if (!perm('accounting', 'view')) return [];
  const r = await API.get('/accounting/receivables'); const b = {}; Object.entries(r.buckets).forEach(([k, v]) => { b[k] = { count: v.count, total: naira(v.total_kobo) }; });
  return [{ id: 'recv', available: r.available, total: naira(r.total_kobo), overdue: naira(r.overdue_kobo), count: r.count, buckets: b,
    items: r.items.map(i => ({ id: i.id, no: i.invoice_no, customer: i.customer_name, type: i.income_type || '', due: day(i.due_date), outstanding: naira(i.outstanding_kobo), days: i.days_overdue, bucket: i.bucket, status: i.status })) }];
};
COLL.payablesAging = async () => {
  if (!perm('accounting', 'view')) return [];
  const r = await API.get('/accounting/payables/aging'); const b = {}; Object.entries(r.buckets).forEach(([k, v]) => { b[k] = { count: v.count, total: naira(v.total_kobo) }; });
  return [{ id: 'payaging', total: naira(r.total_kobo), buckets: b }];
};

/* ---- bank (ACC-03) ---- */
COLL.bankAccts = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/bank-accounts')).map(a => ({
  id: a.id, name: a.name, bank: a.bank_name, acctNo: a.account_no || '', acctName: a.account_name || '', group: a.ledger_group || 'operations', code: a.ledger_account_code, codeName: a.ledger_account_name || '', openBal: naira(a.opening_balance_kobo), active: a.active,
  rec: { status: a.reconciliation.status, lines: a.reconciliation.lines, matched: a.reconciliation.matched, unmatched: a.reconciliation.unmatched, ignored: a.reconciliation.ignored, statement: naira(a.reconciliation.statement_balance_kobo), ledger: naira(a.reconciliation.ledger_balance_kobo), diff: naira(a.reconciliation.difference_kobo), ledgerOpen: a.reconciliation.unmatched_ledger_count, signoff: a.reconciliation.last_signoff },
}));
COLL.bankTxns = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/bank-transactions', { limit: 2000 })).map(t => ({
  id: t.id, acct: t.bank_account_id, acctName: t.bank_account_name, date: day(t.txn_date), desc: t.description, ref: t.reference || '', amount: naira(t.amount_kobo), balance: t.balance_kobo == null ? null : naira(t.balance_kobo),
  status: t.status, matched: t.journal_id || '', matchedNo: t.journal_no || '', matchedLabel: t.journal_label || '', note: t.note || '',
  rule: t.rule_name ? { name: t.rule_name, code: t.rule_account_code, acct: t.rule_account_name || t.rule_account_code, action: t.rule_action, auto: !!t.rule_auto } : null,
  sug: t.suggestion ? { journalId: t.suggestion.journal_id, no: t.suggestion.journal_no, date: day(t.suggestion.entry_date), memo: t.suggestion.memo || '', label: t.suggestion.source_label, reason: t.suggestion.reason, confident: t.suggestion.confident } : null,
}));

/* ---- statements: trial balance, profit and loss, balance sheet, cash flow; the group view only for group-wide roles ---- */
function stmtColl(r) {
  const k = 'stmt:' + r.from + ':' + r.to;
  if (!COLL[k]) COLL[k] = async () => { const [tb, tb0, pl, bs, cf] = await Promise.all([API.get('/accounting/trial-balance', { as_of: r.to }), API.get('/accounting/trial-balance', { as_of: addDays(r.from, -1) }), API.get('/accounting/profit-and-loss', { from: r.from, to: r.to }), API.get('/accounting/balance-sheet', { as_of: r.to }), API.get('/accounting/cash-flow', { from: r.from, to: r.to })]); return [{ id: k, tb, tb0, pl, bs, cf }]; };
  return k;
}
function stmtGroupColl(r) {
  const k = 'stmtg:' + r.from + ':' + r.to;
  if (!COLL[k]) COLL[k] = async () => [{ id: k, g: await API.get('/accounting/consolidation', { from: r.from, to: r.to, as_of: r.to }) }];
  return k;
}

/* ---- tax (ACC-06) ---- */
COLL.taxSched = async () => !perm('accounting', 'view') ? [] : [await API.get('/accounting/tax/schedule', { months: 6 }).then(r => ({ id: 'taxsched', rates: r.rates, months: r.months.map(m => ({
  id: m.month, month: m.month, outputVat: naira(m.output_vat_kobo), inputVat: naira(m.input_vat_kobo), netVat: naira(m.net_vat_kobo), wht: naira(m.wht_kobo), due: day(m.due_date), invoices: m.invoices, bills: m.bills, invoicesAvailable: m.invoices_available,
  vatRem: m.vat_remittance ? { id: m.vat_remittance.id, status: m.vat_remittance.status, amount: naira(m.vat_remittance.amount_kobo) } : null, whtRem: m.wht_remittance ? { id: m.wht_remittance.id, status: m.wht_remittance.status, amount: naira(m.wht_remittance.amount_kobo) } : null })) }))];
COLL.taxes = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/tax/remittances')).map(t => ({
  id: t.id, type: t.tax_type, period: t.period_month, amount: naira(t.amount_kobo), due: day(t.due_date), status: t.status, overdue: !!t.overdue, ref: t.reference || '', remittedOn: day(t.remitted_on), bankName: t.bank_account_name || '', journalNo: t.journal_no || '', by: t.remitted_by_name || '', details: t.details || {},
}));

/* ---- payroll journal (ACC-07) ---- */
COLL.payrollJournals = async () => !perm('accounting', 'view') ? [] : (await API.list('/accounting/payroll-journals')).map(p => ({
  id: p.id, no: p.payroll_no, month: p.month, date: day(p.entry_date), gross: naira(p.gross_kobo), paye: naira(p.paye_kobo), pension: naira(p.pension_kobo), employerPension: naira(p.employer_pension_kobo || 0), other: naira(p.other_deductions_kobo), net: naira(p.net_kobo),
  status: p.status, journalNo: p.journal_no || '', approvalId: p.approval_id || '', by: p.created_by, byName: p.created_by_name || '', bankName: p.bank_account_name || '', note: p.note || '', snapshot: p.export_snapshot || {}, ts: ms(p.created_at),
}));

/* ---- fixed assets (ACC-08, OPS-14) ---- */
COLL.assets = async () => !perm('assets', 'view') ? [] : (await API.list('/accounting/assets')).map(a => ({
  id: a.id, tag: a.asset_tag, name: a.name, category: a.category, desc: a.description || '', serial: a.serial_no || '', supplier: a.supplier || '', location: a.location || '', acquired: day(a.acquired_on),
  cost: naira(a.cost_kobo), residual: naira(a.residual_kobo), lifeMonths: a.life_months, acc: naira(a.accumulated_kobo), nbv: naira(a.nbv_kobo), dep: naira(a.monthly_depreciation_kobo), status: a.status,
  assignedTo: a.assigned_to || '', holder: a.holder_name || '', holderNo: a.holder_no || '', holderDept: a.holder_department || '', fully: !!a.fully_depreciated, monthsLeft: a.months_remaining,
  disposedOn: day(a.disposed_on), proceeds: a.disposal_proceeds_kobo == null ? null : naira(a.disposal_proceeds_kobo), disposalReason: a.disposal_reason || '',
}));
COLL.assetSummary = async () => {
  if (!perm('assets', 'view')) return [];
  const s = await API.get('/accounting/assets/summary');
  return [{ id: 'assetsum', active: s.active, assigned: s.assigned, cost: naira(s.cost_kobo), acc: naira(s.accumulated_kobo), nbv: naira(s.nbv_kobo), month: s.month, pending: naira(s.pending_depreciation_kobo), pendingAssets: s.pending_assets, posted: (s.posted_this_month || []).map(p => ({ no: p.journal_no, amount: naira(p.amount_kobo), assets: p.assets })) }];
};

NEEDS.accounting = (parts) => {
  const tab = parts[0] || defaultAccTab(); const base = perm('accounting', 'view') ? ['accounts', 'journals', 'periods', accSumColl(accFy()), accPrevColl(accFy())] : [];
  const r = typeof stmtRange === 'function' && tab === 'statements' && UI.stmtGroup && SESS.groupWide ? stmtRange() : null;
  const sub = parts[1] || 'pnl';
  return base.concat(tab === 'accounts' ? [accChartColl(accFy()), 'alTaxCodes', 'accSubTypes'] : [], {
    journals: ['approvals', 'recurring', 'estates', 'depts'], payables: ['payRuns', 'payBills', 'alTaxCodes', 'vendors', 'bills', 'billPayments', 'payablesAging', 'bankAccts', 'approvals'], bank: ['bankAccts', 'bankTxns', 'bankRules'].concat(parts[1] === 'reconcile' && parts[2] ? [rcColl(parts[2]), recSignColl(parts[2])] : parts[1] === 'acct' && parts[2] ? [bankLedgerColl(parts[2])].concat(tbNeeds()) : tbNeeds()),
    statements: r ? [stmtColl(r)].concat(UI.stmtGroup && SESS.groupWide ? [stmtGroupColl(r)] : []) : (['pnl', 'bs', 'tb'].includes(sub) ? [repColl(sub), 'estates', 'depts'] : rdNeeds(sub === 'cf' ? 'cash_flow' : sub)), equity: [accChartColl(accFy()), accEquityColl(), 'rdYears'], expenses: xpNeeds(parts[1]).concat(accChartColl(accFy())), receivables: rvNeeds(parts[1]), periods: ['reopenRequests', 'approvals'], tax: ['taxSched', 'taxes', 'bankAccts', 'itEst'].concat(alNeeds('tax')),
    assets: ['assets', 'assetSummary', 'bankAccts', accChartColl(accFy())].concat(alNeeds('assets')), inventory: alNeeds('inventory'), liabilities: alNeeds('liabilities'), payroll: ['payrollJournals', 'bankAccts', 'approvals'],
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
