'use strict';
/* finance: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const PAY_METHOD = { tripay: 'Bank transfer', cash: 'Cash', bank_lodgement: 'Bank lodgement' };
/* Client payments mirror Tri-Pay. Offline payments wait for a second finance officer through the approvals engine. */
COLL.payments = async () => !perm('finance', 'view') ? [] : (await API.list('/finance/payments')).map(p => ({
  id: p.id, saleId: p.sale_id, clientId: p.client_id, saleNo: p.sale_no, clientName: p.client_name, amount: naira(p.amount_kobo),
  method: PAY_METHOD[p.channel] || capWords(p.channel), channel: p.channel === 'tripay' ? 'tripay' : 'offline', ref: p.external_ref,
  date: day(p.paid_on || p.created_at), proof: '', proofName: p.proof_url ? (p.channel === 'tripay' ? 'Proof uploaded in Tri-Pay' : 'Evidence attached') : '', note: '',
  status: p.status, rejectReason: p.reject_reason || '', receiptNo: p.status === 'confirmed' ? (p.receipt_ref || p.external_ref) : '', docCode: '',
  recordedBy: p.channel === 'tripay' ? 'tripay' : (p.recorded_by || ''), confirmations: [], approvalId: p.approval_id || '', need: p.approval_steps || 1,
  ts: ms(p.created_at), confirmedAt: ms(p.confirmed_at), rejectedAt: null,
}));
COLL.commissions = async () => !perm('finance', 'view') ? [] : (await API.list('/finance/commissions')).map(c => {
  const base = naira(c.sale_price_kobo), amount = naira(c.amount_kobo);
  return { id: c.id, ref: c.external_ref, saleId: c.sale_id || '', saleNo: c.sale_no || '', realtorId: c.realtor_ref, realtorRef: c.realtor_ref, payeeName: c.realtor_name || c.realtor_ref,
    type: c.kind === 'upline' ? 'Upline referral' : c.kind === 'direct' ? 'Sales commission' : 'Commission', kind: c.kind || '',
    /* the rate and basis Tri-Pay worked it out on; when it did not say, no rate is shown (amount over the whole sale price would only be a guess, since commission follows what has been paid) */
    base: c.base_kobo != null ? naira(c.base_kobo) : base, baseKnown: c.base_kobo != null, rate: c.rate_pct != null ? Number(c.rate_pct) : (c.base_kobo != null && Number(c.base_kobo) > 0 ? Math.round(Number(c.amount_kobo) / Number(c.base_kobo) * 10000) / 100 : null),
    note: c.check_note || '', sourceRealtor: c.source_realtor_ref || '', amount, status: c.status, created: ms(c.created_at), approvedAt: ms(c.approved_at) };
});
/* Expense requisitions (FIN-08). The category is stored with the requisition; older rows fall back to their ledger account. */
const FIN_EXP_ACCT = { 'Marketing': '6100', 'Salaries': '6010' };
const expCat = r => r.category || (Object.keys(FIN_EXP_ACCT).find(k => FIN_EXP_ACCT[k] === r.expense_account_code) || 'Other');
COLL.mySuppliers = async () => !perm('suppliers', 'propose') ? [] : (await API.list('/accounting/suppliers/mine')).map(v => ({ id: v.id, no: v.vendor_no, name: v.name, category: v.category || '', status: v.status, at: v.created_at }));
COLL.expenses = async () => !perm('requisitions', 'view') ? [] : (await API.list('/requisitions')).map(r => ({
  id: r.id, no: r.req_no, desc: r.title, category: expCat(r), acct: r.expense_account_code, kind: r.kind || 'supplier_payment', estateId: r.estate_id || '', spent: r.spent_kobo == null ? null : naira(r.spent_kobo), returned: r.returned_kobo == null ? null : naira(r.returned_kobo), paidFrom: r.paid_from_code || '', amount: naira(r.amount_kobo), userId: r.requested_by,
  dept: r.department_name || userById(r.requested_by)?.dept || '', status: r.status === 'returned' ? 'rejected' : r.status, rejectReason: r.reject_reason || (r.status === 'returned' ? 'Returned for changes' : ''),
  date: day(r.created_at), proof: '', approvalId: r.approval_id || '', paidAt: ms(r.paid_at), created: ms(r.created_at),
  attachments: (r.attachments || []).map(a => ({ id: a.file_id, name: a.name, type: a.content_type, size: a.size_bytes, url: a.download_url, at: ms(a.attached_at) })),
}));
/* Approval limits by amount, from the chains configured in Admin: one row per band. */
COLL.expLimits = async () => !perm('requisitions', 'view') ? [] : ((await API.maybe('/requisitions/limits')) || { bands: [] }).bands.map((b, i) => ({ id: 'band' + i, from: naira(b.min_kobo), to: b.max_kobo == null ? null : naira(b.max_kobo), steps: b.steps }));
/* Budget line check for one requisition, fetched when its drawer opens. */
async function loadExpenseDetail(id) { const d = await API.maybe('/requisitions/' + id); const e = DB.get('expenses', id); if (e && d) e.budget = d.budget_check || null; }

/* ---- FIN-05 invoices ---- */
const INV_INCOME = { facility_management: 'Facility management', consultancy: 'Consultancy', rent: 'Rent', other: 'Other' };
const INV_INCOME_KEY = Object.fromEntries(Object.entries(INV_INCOME).map(([k, v]) => [v, k]));
/* The screens (and Accounting's receivables) know "sent" for an invoice that is out and not fully paid; `state` is the server's word. */
const INV_SCREEN_STATUS = { draft: 'draft', issued: 'sent', part_paid: 'sent', paid: 'paid', void: 'void' };
function mapInvoice(i) {
  const overdue = !!i.overdue; const state = i.status;
  return {
    id: i.id, no: i.invoice_no || 'Draft', rawNo: i.invoice_no || '', customer: i.customer_name, ref: i.customer_ref || '', category: INV_INCOME[i.income_type] || capWords(i.income_type), incomeType: i.income_type,
    issued: day(i.issue_date), due: day(i.due_date), total: naira(i.total_kobo), amount: naira(i.subtotal_kobo), vat: naira(i.vat_kobo), vatRate: Number(i.vat_rate) || 0, paid: naira(i.paid_kobo), balance: naira(i.total_kobo - i.paid_kobo),
    status: INV_SCREEN_STATUS[state] || state, state, overdue, daysOverdue: i.days_overdue || 0, desc: i.description || '', terms: i.terms_days, pending: i.pending_payments || 0, voidReason: i.void_reason || '',
    label: overdue ? 'overdue' : state === 'part_paid' ? 'part paid' : state, created: ms(i.created_at), lines: null, payments: null,
  };
}
let FIN_INV_AGING = null;
COLL.invoices = async () => {
  if (!perm('invoices', 'view')) return [];
  const [l, a] = await Promise.all([API.list('/invoices'), API.maybe('/invoices/aging')]);
  FIN_INV_AGING = a; const rows = l.map(mapInvoice);
  /* an invoice whose drawer was opened keeps its lines and payments fresh when the list reloads */
  const open = (DB.d.invoices || []).filter(x => x.lines).map(x => x.id);
  await Promise.all(open.map(async id => { const r = rows.find(x => x.id === id); if (!r) return; try { Object.assign(r, invoiceDetail(await API.get('/invoices/' + id))); } catch (e) { } }));
  return rows;
};
function invoiceDetail(d) {
  return {
    lines: d.lines.map(l => ({ seq: l.seq, desc: l.description, qty: Number(l.quantity), unit: naira(l.unit_price_kobo), amount: naira(l.amount_kobo), tax: l.tax_code || '' })),
    payments: d.payments.map(p => ({ id: p.id, amount: naira(p.amount_kobo), method: capWords(p.method), date: day(p.paid_on), ref: p.reference || '', note: p.note || '', status: p.status, reason: p.reject_reason || '', receipt: p.receipt_no || '', by: p.recorded_by_name || '', approvalId: p.approval_id || '', proof: p.proof_url || '' })),
    journal: d.journal_no || '',
  };
}
/* Lines, payments and the ledger journal for one invoice, fetched when its drawer opens. */
async function loadInvoiceDetail(id) {
  const d = await API.get('/invoices/' + id); const cur = DB.get('invoices', id); const m = mapInvoice(d);
  Object.assign(m, invoiceDetail(d));
  if (cur) Object.assign(cur, m); else (DB.d.invoices = DB.d.invoices || []).push(m);
  return DB.get('invoices', id);
}

/* ---- FIN-09 budgets ---- */
const BUD = { fy: null };            // the financial year on show (named by the year it ends in); null = the current one
let FIN_BUD = null;                  // the server's totals, unbudgeted spend and ledger comparison for that year
COLL.budgets = async () => {
  if (!perm('budgets', 'view')) return [];
  const r = await API.get('/finance/budgets', BUD.fy ? { fy: BUD.fy } : undefined); FIN_BUD = r;
  return r.data.map(b => ({ id: b.id, fy: r.fy_label, fyNo: b.fy, dept: b.department_name, deptId: b.department_id, cat: b.category, amount: naira(b.amount_kobo), act: naira(b.actual_kobo), committed: naira(b.committed_kobo), left: naira(b.remaining_kobo), p: b.used_pct, flag: b.flag, willExceed: b.will_exceed }));
};
COLL.budChanges = async () => !perm('budgets', 'view') ? [] : (await API.list('/finance/budgets/changes', BUD.fy ? { fy: BUD.fy } : undefined)).map(c => ({
  id: c.id, dept: c.department_name, deptId: c.department_id, cat: c.category, current: naira(c.current_kobo), requested: naira(c.requested_kobo), reason: c.reason, status: c.status, direct: c.direct, by: c.requested_by, byName: c.requested_by_name,
  approvalId: c.approval_id || '', note: c.decision_note || '', ts: ms(c.created_at),
}));

/* ---- FIN-06 collections ---- */
let FIN_COLL = null;                 // follow-up metric, ageing buckets and escalation thresholds from the server
const COLL_LEVELS = ['Reminder', 'Manager alert', 'HOD alert', 'Default review'];
/* Everyone on an instalment plan, with Tri-Pay's own plan, paid and balance figures when they have been read (Collections). */
COLL.collBook = async () => !perm('finance', 'view') ? [] : (await API.list('/finance/collections/book')).map(r => {
  const tp = r.tripay; const t = today(); const known = tp && (tp.instalments || []).length;
  const sched = (known ? tp.instalments.map(x => ({ no: x.no, due: day(x.due_date), amount: naira(x.amount_kobo), paid: naira(x.paid_kobo || 0), status: x.status || '' }))
    : (r.installments || []).map((x, i) => ({ no: i, due: day(x.due_date), amount: naira(x.amount_kobo), paid: naira(x.paid_kobo), status: '' })))
    .map(x => ({ ...x, status: x.status || (x.paid >= x.amount - .5 ? 'paid' : x.due < t ? 'overdue' : 'upcoming') }));
  const total = tp && tp.total_kobo != null ? naira(tp.total_kobo) : naira(r.price_kobo); const paid = tp && tp.paid_kobo != null ? naira(tp.paid_kobo) : naira(r.paid_kobo); const left = Math.max(0, total - paid);
  const late = sched.filter(x => x.status === 'overdue' || (x.status !== 'paid' && x.due && x.due < t && x.paid < x.amount - .5));
  const overdue = tp && tp.overdue_kobo != null ? naira(tp.overdue_kobo) : sum(late, x => x.amount - x.paid);
  const oldest = late.map(x => x.due).sort()[0]; const days = oldest ? Math.max(1, Math.round((new Date(t + 'T00:00:00') - new Date(oldest + 'T00:00:00')) / 864e5)) : 0;
  const open = sched.filter(x => x.status !== 'paid'); const next = (tp && tp.next_due_date ? day(tp.next_due_date) : '') || (open[0] ? open[0].due : '');
  const months = r.plan_months || Math.max(0, sched.length - (sched[0] && sched[0].no === 0 ? 1 : 0));
  const state = r.status === 'completed' || (left <= 0 && total > 0) ? 'Completed' : overdue > 0 ? 'Overdue' : (tp && tp.status === 'awaiting_deposit') || r.status === 'pending' ? 'Waiting for the deposit' : 'On track';
  return { id: r.id, saleNo: r.sale_no, clientId: r.client_id, clientName: r.client_name, estate: r.estate_name, plot: r.plot_number, planName: r.plan_name || (months ? months + ' months' : ''), months, interest: r.plan_uplift_pct != null ? Number(r.plan_uplift_pct) : null,
    total, paid, left, overdue, days, next, state, sched, fromTriPay: !!tp, triopPaid: naira(r.paid_kobo), mismatch: !!tp && tp.paid_kobo != null && Math.abs(naira(tp.paid_kobo) - naira(r.paid_kobo)) > 1, deposit: naira(r.deposit_kobo), created: ms(r.created_at) };
});
COLL.collOverdue = async () => {
  if (!perm('collections', 'view')) return [];
  const r = await API.get('/finance/collections'); FIN_COLL = r;
  return r.data.map(i => ({
    id: i.installment_id, key: i.key, saleId: i.sale_id, saleNo: i.sale_no, clientId: i.client_id, clientName: i.client_name, label: i.label, due: day(i.due_date), days: i.days_overdue, out: naira(i.outstanding_kobo),
    bucket: i.bucket, lvl: COLL_LEVELS[i.level] || 'Reminder', level: i.level, officer: i.officer_id || '', followed: i.followed_up, count: i.followups, promise: i.promise_date || '',
    fu: i.last_followup ? { id: i.last_followup.id, ts: ms(i.last_followup.at), outcome: i.last_followup.outcome || '', kind: i.last_followup.kind, note: i.last_followup.note || '', promise: i.last_followup.promised_date || '', by: i.last_followup.by, byName: i.last_followup.by_name || '' } : null,
    task: i.task ? { id: i.task.id, status: i.task.status, kind: i.task.kind } : null,
  }));
};
/* Follow-up entries (the last one for each overdue instalment), keyed like the prototype: sale id and instalment number. */
COLL.collections = async () => { await DB.ensure(['collOverdue']); return DB.q('collOverdue').filter(o => o.fu).map(o => ({ id: o.fu.id, key: o.key, saleId: o.saleId, ts: o.fu.ts, by: o.fu.by, note: o.fu.note, outcome: o.fu.outcome, promise: o.fu.promise })); };
/* Download a file the server protects (the browser's own links carry no sign-in). */
const finFile = (path, name) => viewFile(path, name);
/* Upload a file picked in a form (a data URL) and return its reference. */
async function finUpload(dataUrl, name) { const blob = await (await fetch(dataUrl)).blob(); return (await API.upload(new File([blob], name || 'attachment', { type: blob.type }))).ref; }
/* Approval screens know these document types by name. */
if (typeof APPROVAL_LABEL !== 'undefined') Object.assign(APPROVAL_LABEL, { invoice_payment: 'Invoice payment confirmation', budget_change: 'Budget change' });
if (typeof APPR_COLL !== 'undefined') Object.assign(APPR_COLL, { invoice_payment: 'invoices', budget_change: 'budgets' });
/* Tri-Pay message log: events received from Tri-Pay and messages Tri-OP sends to it. */
const WH_STATUS = { processed: 'delivered', sent: 'delivered', failed: 'failed', received: 'retrying', pending: 'retrying' };
/* What Tri-OP has read from Tri-Pay's API: payments and purchases with their status. */
COLL.tripayPulled = async () => (perm('integrations', 'view') || perm('finance', 'view')) ? ((await API.maybe('/integrations/tripay/pulled')) || { data: [], counts: [], paths: {}, last_pull: null, ready: false }) : { data: [], counts: [], paths: {}, last_pull: null, ready: false };
COLL.webhooks = async () => {
  if (!perm('integrations', 'view') && !perm('finance', 'view')) return [];
  const [inb, out] = await Promise.all([API.list('/integrations/inbound'), API.list('/integrations/outbox')]);
  return inb.map(e => ({ id: 'in' + e.id, event: e.type, dir: 'in', key: e.event_id, sig: 'Checked on receipt', payload: e.payload || {}, status: WH_STATUS[e.status] || e.status, attempts: 1, error: e.error || '', ts: ms(e.received_at) }))
    .concat(out.map(o => ({ id: 'out' + o.id, event: o.topic, dir: 'out', key: o.idempotency_key || o.topic + ':' + o.id, sig: 'Added when sent', payload: o.payload || {}, status: WH_STATUS[o.status] || o.status, attempts: o.attempts, error: o.last_error || '', ts: ms(o.created_at) })));
};

NEEDS.finance = (parts) => {
  const tab = parts[0] || 'confirm'; const base = ['payments', 'sales', 'clients'];
  return base.concat({
    payments: ['tripayPulled'], confirm: ['plots', 'tripayPulled'], collections: ['collOverdue', 'collBook', 'tripayPulled'], commissions: ['commissions', 'realtors', 'campaigns', 'journals', 'tripayPulled'], invoices: ['invoices', 'approvals', 'alTaxCodes'],
    expenses: ['expenses', 'approvals', 'expLimits', 'xpAccounts', 'mySuppliers'], claims: xpNeeds(parts[1]), budgets: ['budgets', 'budChanges', 'approvals'], reports: ['accounts', 'journals', 'commissions', 'realtors'], tripay: ['webhooks', 'journals', 'tripayPulled'],
  }[tab] || []);
};

/* Demo mode lets Finance play Tri-Pay's part (confirm, reject, simulate a client payment) through the server's sandbox. */
let FIN_DEMO = null;
async function tripayDemo() { if (FIN_DEMO === null) FIN_DEMO = !!(await fetch(API_BASE + '/health').then(r => r.json()).catch(() => ({}))).demo_mode; return FIN_DEMO; }
const TRIPAY_ONLY = 'Client payments are confirmed on the Tri-Pay screen. Outside demo mode, open Tri-Pay to confirm or reject this payment.';

/* ---- engine overrides: the server confirms, posts and notifies; these call it ---- */
async function recordPayment({ saleId, amount, method, date, ref, proof, proofName, note }) {
  const s = DB.get('sales', saleId); if (!s) throw new Error('Choose a sale.'); if (!(amount > 0)) throw new Error('Enter an amount above zero.');
  let proof_file;
  if (proof) { const blob = await (await fetch(proof)).blob(); proof_file = (await API.upload(new File([blob], proofName || 'payment-evidence', { type: blob.type }))).ref; }
  return API.post('/finance/offline-payments', { sale_id: saleId, amount_kobo: kobo(amount), channel: method === 'Cash' ? 'cash' : 'bank_lodgement', paid_on: date || today(), note: [ref ? method + ' ref ' + ref : '', note || ''].filter(Boolean).join('. ') || undefined, proof_file });
}
async function confirmPayment(id) {
  const p = DB.get('payments', id);
  if (p.channel === 'offline') { if (!p.approvalId) throw new Error('This payment has no approval request to confirm.'); await API.post('/approvals/' + p.approvalId + '/approve', {}); return 'done'; }
  if (!(await tripayDemo())) throw new Error(TRIPAY_ONLY);
  await API.post('/integrations/tripay-mock/confirm', { payment_id: p.ref }); return 'done';
}
async function rejectPayment(id, reason) {
  const p = DB.get('payments', id);
  if (p.channel === 'offline') { if (!p.approvalId) throw new Error('This payment has no approval request to reject.'); return API.post('/approvals/' + p.approvalId + '/reject', { comment: reason }); }
  if (!(await tripayDemo())) throw new Error(TRIPAY_ONLY);
  return API.post('/integrations/tripay-mock/reject', { payment_id: p.ref, reason });
}
/* Plot status, commissions, receipts and Tri-Pay messages follow a confirmed payment on the server. */
function afterPayment() { }
function createCommissions() { }
function tripaySend() { return null; }
function overdueItems() {
  const t = today(); const out = [];
  DB.q('sales').filter(s => ['active', 'pending'].includes(s.status)).forEach(s => (s.schedule || []).forEach(r => { if (r.due < t && r.paid < r.amount - 0.5 && !(s.status === 'pending' && r.no === 0)) out.push({ id: s.id + ':' + r.no, sale: s, row: r, days: daysBetween(r.due, t), out: r.amount - r.paid }); }));
  return out;
}
function commissionPayee(c) {
  if (String(c.realtorId).startsWith('consultant:')) { const cm = DB.get('campaigns', c.realtorId.split(':')[1]); return 'Consultant · ' + (cm ? cm.consultant : ''); }
  const r = typeof rltOf === 'function' ? rltOf(c.realtorId) : DB.get('realtors', c.realtorId); return r ? r.name : (c.payeeName || '—');
}
