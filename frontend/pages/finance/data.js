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
/* Follow-up logs per overdue instalment are not kept by the server yet. */
COLL.collections = async () => [];
COLL.commissions = async () => !perm('finance', 'view') ? [] : (await API.list('/finance/commissions')).map(c => {
  const base = naira(c.sale_price_kobo), amount = naira(c.amount_kobo);
  return { id: c.id, ref: c.external_ref, saleId: c.sale_id || '', saleNo: c.sale_no || '', realtorId: c.realtor_ref, realtorRef: c.realtor_ref, payeeName: c.realtor_name || c.realtor_ref,
    type: 'Sales commission', base, rate: base ? Math.round(amount / base * 1000) / 10 : 0, amount, status: c.status, created: ms(c.created_at), approvedAt: ms(c.approved_at) };
});
/* Expense requisitions. The category is kept in the justification; the ledger account is the server's chart. */
const FIN_EXP_ACCT = { 'Marketing': '5300', 'Salaries': '5400' };
const expCat = r => { const m = /^Category: (.+)$/m.exec(r.justification || ''); return m ? m[1] : (Object.keys(FIN_EXP_ACCT).find(k => FIN_EXP_ACCT[k] === r.expense_account_code) || 'Other'); };
COLL.expenses = async () => !perm('requisitions', 'view') ? [] : (await API.list('/requisitions')).map(r => ({
  id: r.id, no: r.req_no, desc: r.title, category: expCat(r), acct: r.expense_account_code, amount: naira(r.amount_kobo), userId: r.requested_by,
  dept: r.department_name || userById(r.requested_by)?.dept || '', status: r.status === 'returned' ? 'rejected' : r.status, rejectReason: r.status === 'returned' ? 'Returned for changes' : '',
  date: day(r.created_at), proof: '', approvalId: r.approval_id || '', paidAt: ms(r.paid_at), created: ms(r.created_at),
}));
COLL.invoices = async () => [];
COLL.budgets = async () => [];
/* Tri-Pay message log: events received from Tri-Pay and messages Tri-OP sends to it. */
const WH_STATUS = { processed: 'delivered', sent: 'delivered', failed: 'failed', received: 'retrying', pending: 'retrying' };
COLL.webhooks = async () => {
  if (!perm('integrations', 'view') && !perm('finance', 'view')) return [];
  const [inb, out] = await Promise.all([API.list('/integrations/inbound'), API.list('/integrations/outbox')]);
  return inb.map(e => ({ id: 'in' + e.id, event: e.type, dir: 'in', key: e.event_id, sig: 'Checked on receipt', payload: e.payload || {}, status: WH_STATUS[e.status] || e.status, attempts: 1, error: e.error || '', ts: ms(e.received_at) }))
    .concat(out.map(o => ({ id: 'out' + o.id, event: o.topic, dir: 'out', key: o.idempotency_key || o.topic + ':' + o.id, sig: 'Added when sent', payload: o.payload || {}, status: WH_STATUS[o.status] || o.status, attempts: o.attempts, error: o.last_error || '', ts: ms(o.created_at) })));
};

NEEDS.finance = (parts) => {
  const tab = parts[0] || 'confirm'; const base = ['payments', 'sales', 'clients'];
  return base.concat({
    confirm: ['plots'], collections: ['collections'], commissions: ['commissions', 'realtors', 'campaigns', 'journals'], invoices: ['invoices'],
    expenses: ['expenses', 'approvals'], budgets: ['budgets', 'expenses'], reports: ['accounts', 'journals', 'commissions', 'realtors'], tripay: ['webhooks', 'journals'],
  }[tab] || []);
};

/* Demo mode lets Finance play Tri-Pay's part (confirm, reject, simulate a client payment) through the server's sandbox. */
let FIN_DEMO = null;
async function tripayDemo() { if (FIN_DEMO === null) FIN_DEMO = !!(await fetch(API_BASE + '/health').then(r => r.json()).catch(() => ({}))).demo_mode; return FIN_DEMO; }
const TRIPAY_ONLY = 'Confirming Tri-Pay payments from Tri-OP is not connected to the Tri-OP server yet. Use the Tri-Pay confirmation screen.';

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
