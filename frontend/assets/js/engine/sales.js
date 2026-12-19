'use strict';
/* ---------- sales & schedules ---------- */
function buildSchedule(total, plan, start) {
  if (!plan.months) return [{ no: 0, label: 'Outright payment', due: start, amount: total, paid: 0 }];
  const dep = Math.round(total * plan.depositPct / 100), rest = total - dep, each = Math.floor(rest / plan.months / 100) * 100;
  const rows = [{ no: 0, label: 'Initial deposit', due: start, amount: dep, paid: 0 }];
  for (let i = 1; i <= plan.months; i++) rows.push({ no: i, label: 'Instalment ' + i + ' of ' + plan.months, due: addMonths(start, i), amount: i === plan.months ? rest - each * (plan.months - 1) : each, paid: 0 });
  return rows;
}
function createSale({ clientId, plotIds, planId, officer, realtorId, date, leadId, estateId }) {
  const plots = plotIds.map(id => DB.get('plots', id)); const estate = estateOf(estateId || plots[0].estate);
  for (const p of plots) { if (!['available', 'reserved'].includes(p.status)) throw new Error(`${plotLabel(p)} is ${PLOT_LABEL[p.status].toLowerCase()}. A plot can belong to only one active sale.`); if (p.status === 'reserved' && p.reservedFor && p.reservedFor !== (leadId || clientId) && p.reservedFor !== clientId) throw new Error(`${plotLabel(p)} is reserved for someone else.`); const act = activeSaleOfPlot(p.id); if (act) throw new Error(`${plotLabel(p)} already belongs to sale ${act.no}.`); }
  const plan = estate.plans.find(x => x.id === planId); if (!plan) throw new Error('Choose a payment plan.');
  const base = sum(plots, p => p.price), total = Math.round(base * (1 + (plan.uplift || 0) / 100)), d = date || today();
  const schedule = buildSchedule(total, plan, d);
  const no = 'SL-' + d.slice(0, 4) + '-' + String(DB.seq('sale')).padStart(4, '0');
  const sale = DB.add('sales', { no, clientId, estateId: estate.id, plotIds, planId, planName: plan.name, months: plan.months, base, total, deposit: schedule[0].amount, schedule, paid: 0, officer: officer || SESS.uid, realtorId: realtorId || '', date: d, status: 'pending', leadId: leadId || '' });
  const hold = DB.setting('reservationDays');
  plots.forEach(p => { if (p.status === 'available') setPlotStatus(p, 'reserved', 'Sale ' + no, { reservedUntil: addDays(d, hold), reservedFor: clientId, saleId: sale.id, clientId }); else DB.set('plots', p.id, { reservedUntil: addDays(d, hold), saleId: sale.id, clientId, reservedFor: clientId }); });
  postJournal({ date: d, memo: 'Sale booked ' + no, lines: [{ acct: '1100', dr: total }, { acct: '4000', cr: total }], source: 'sale', ref: sale.id, quiet: true, force: true });
  tripaySend('plan.published', { sale: no, client: clientId, total, schedule: schedule.length });
  return sale;
}
function refreshSale(s) {
  let left = sum(DB.q('payments').filter(p => p.saleId === s.id && p.status === 'confirmed'), p => p.amount); const paid = left;
  const sch = s.schedule.map(r => { const a = Math.min(r.amount, left); left -= a; return { ...r, paid: a }; });
  const complete = paid >= s.total - 0.5;
  DB.set('sales', s.id, { schedule: sch, paid, status: complete ? 'completed' : (s.status === 'pending' && paid >= s.deposit - 0.5 ? 'active' : s.status) }, { quiet: true });
  return DB.get('sales', s.id);
}
const saleBalance = s => Math.max(0, s.total - s.paid);
function overdueItems() {
  const t = today(); const out = [];
  DB.q('sales').filter(s => ['active', 'pending'].includes(s.status)).forEach(s => s.schedule.forEach(r => { if (r.due < t && r.paid < r.amount - 0.5 && !(s.status === 'pending' && r.no === 0)) out.push({ id: s.id + ':' + r.no, sale: s, row: r, days: daysBetween(r.due, t), out: r.amount - r.paid }); }));
  return out;
}
function recordPayment({ saleId, amount, method, channel = 'offline', date, ref, proof, proofName, note }) {
  const s = DB.get('sales', saleId); if (!s) throw new Error('Choose a sale.'); if (!(amount > 0)) throw new Error('Enter an amount above zero.');
  if (amount > saleBalance(s) + 1) throw new Error('This amount is more than the outstanding balance of ' + money(saleBalance(s)) + '.');
  const p = DB.add('payments', { saleId, clientId: s.clientId, amount, method, channel, date: date || today(), ref: ref || '', proof: proof || '', proofName: proofName || '', note: note || '', status: 'pending', recordedBy: channel === 'tripay' ? 'tripay' : SESS.uid, confirmations: [], ts: Date.now() });
  if (channel === 'tripay') tripaySend('payment.proof', { payment: p.id, sale: s.no, amount }, 'in'); else tripaySend('payment.recorded', { payment: p.id, sale: s.no, amount, method });
  return p;
}
const needConfirms = p => (p.amount >= DB.setting('secondApprovalAmount') ? 2 : 1);
function confirmPayment(id) {
  const p = DB.get('payments', id); const u = me();
  if (!can('fin.confirm') && !can('fin.confirm2')) throw new Error('Only Finance officers can confirm payments.');
  if (p.recordedBy === u.id) throw new Error('You recorded this payment, so someone else must confirm it.');
  if ((p.confirmations || []).some(c => c.by === u.id)) throw new Error('You have already confirmed this payment. A second officer must confirm it.');
  const conf = (p.confirmations || []).concat([{ by: u.id, at: Date.now() }]);
  const need = needConfirms(p);
  if (conf.length < need) { DB.set('payments', id, { confirmations: conf, status: 'awaiting second' }, { action: 'confirm-1' }); usersWithRole('finance').concat(usersWithRole('companyexec')).filter(x => x.id !== u.id).forEach(x => notify(x.id, 'Second confirmation needed', money(p.amount) + ' · ' + (DB.get('sales', p.saleId)?.no || ''), '#/finance/confirm')); return 'first'; }
  DB.set('payments', id, { confirmations: conf, status: 'confirmed', confirmedAt: Date.now(), receiptNo: 'RC-' + today().slice(0, 4) + '-' + String(DB.seq('receipt')).padStart(5, '0') }, { action: 'confirm' });
  const pay = DB.get('payments', id); const sale = refreshSale(DB.get('sales', pay.saleId));
  postJournal({ date: pay.date > today() ? today() : pay.date, memo: 'Payment ' + pay.receiptNo + ' · ' + sale.no, lines: [{ acct: pay.method === 'Cash' ? '1020' : '1010', dr: pay.amount }, { acct: '1100', cr: pay.amount }], source: 'payment', ref: pay.id, quiet: true });
  afterPayment(sale, pay);
  const doc = issueDoc('receipt', { payment: pay, sale, client: DB.get('clients', sale.clientId) }); DB.set('payments', id, { docCode: doc.code }, { quiet: true });
  tripaySend('payment.confirmed', { payment: id, receipt: pay.receiptNo }); tripaySend('receipt.released', { receipt: pay.receiptNo, verify: doc.code });
  const cl = DB.get('clients', sale.clientId); if (cl) { sendExternal('sms', cl.phone, `Triconna: payment of ${money(pay.amount)} confirmed. Receipt ${pay.receiptNo}.`); sendExternal('email', cl.email, `Receipt ${pay.receiptNo} for ${money(pay.amount)}`); }
  return 'done';
}
function rejectPayment(id, reason) {
  const p = DB.get('payments', id); DB.set('payments', id, { status: 'rejected', rejectReason: reason, rejectedBy: SESS.uid, rejectedAt: Date.now() }, { action: 'reject' });
  tripaySend('payment.rejected', { payment: id, reason }); const cl = DB.get('clients', p.clientId); if (cl) sendExternal('sms', cl.phone, 'Triconna: we could not confirm your payment. Reason: ' + reason);
}
function afterPayment(sale, pay) {
  const plots = sale.plotIds.map(i => DB.get('plots', i));
  if (sale.status === 'active' || sale.status === 'completed') {
    plots.forEach(p => { if (p.status === 'reserved') { setPlotStatus(p, 'allocated', 'Deposit confirmed (' + pay.receiptNo + ')', { reservedUntil: '' }); } });
    if (!DB.q('commissions').some(c => c.saleId === sale.id)) createCommissions(sale);
    if (sale.leadId) { const ld = DB.get('leads', sale.leadId); if (ld && ld.stage !== 'Won') DB.set('leads', ld.id, { stage: 'Won', lastTouch: Date.now() }, { quiet: true }); }
    if (!(sale.notified || {}).alloc) { notifyClientMilestone(sale, 'allocation'); DB.set('sales', sale.id, { notified: { ...(sale.notified || {}), alloc: true } }, { quiet: true }); }
  }
  if (sale.status === 'completed') {
    plots.forEach(p => { const q = DB.get('plots', p.id); if (q.status === 'allocated') setPlotStatus(q, 'paid', 'Fully paid', { docs: q.docs || { survey: { s: 'Pending' }, deed: { s: 'Pending' }, cofo: { s: 'Pending' } } }); });
    notifyClientMilestone(sale, 'full payment'); DB.q('tickets');
    const t = DB.add('tasks', { title: 'Start title documentation · ' + sale.no, desc: 'Sale fully paid. Prepare survey, deed of assignment and C of O.', assignee: deptHead('Operations') || sale.officer, due: addDays(today(), 14), priority: 'High', status: 'todo', link: { type: 'sale', id: sale.id }, history: [], comments: [], auto: 'docs', project: '' }, { quiet: true });
  }
}
function notifyClientMilestone(sale, what) { const cl = DB.get('clients', sale.clientId); if (cl) { sendExternal('sms', cl.phone, `Triconna: your ${what} milestone for ${sale.no} is recorded.`); DB.add('interactions', { clientId: cl.id, type: 'System', note: 'Milestone notification sent: ' + what, ts: Date.now(), by: 'system' }, { quiet: true }); } }
function createCommissions(sale) {
  const rl = DB.get('realtors', sale.realtorId); if (!rl) return; const r = DB.setting('commissionRates');
  const rate = rl.level === 'Level 3' ? r.L3 : rl.level === 'Maverick' || rl.level === 'Level 2' ? r.L2 : r.L1;
  DB.add('commissions', { saleId: sale.id, realtorId: rl.id, type: 'Sales commission', base: sale.total, rate, amount: Math.round(sale.total * rate / 100), status: 'calculated' }, { quiet: true });
  if (rl.source === 'Referral' && rl.sourceRef) { const up = DB.get('realtors', rl.sourceRef); if (up) DB.add('commissions', { saleId: sale.id, realtorId: up.id, type: 'Referral (3%)', base: sale.total, rate: r.Referral, amount: Math.round(sale.total * r.Referral / 100), status: 'calculated' }, { quiet: true }); }
  if (rl.source === 'Ads: Consultant campaign' && rl.sourceRef) { const cm = DB.get('campaigns', rl.sourceRef); if (cm) DB.add('commissions', { saleId: sale.id, realtorId: 'consultant:' + cm.id, type: 'Consultant (3%)', base: sale.total, rate: r.Referral, amount: Math.round(sale.total * r.Referral / 100), status: 'calculated' }, { quiet: true }); }
}
function commissionPayee(c) { if (String(c.realtorId).startsWith('consultant:')) { const cm = DB.get('campaigns', c.realtorId.split(':')[1]); return 'Consultant · ' + (cm ? cm.consultant : ''); } const r = DB.get('realtors', c.realtorId); return r ? r.name : '—'; }
