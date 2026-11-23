'use strict';
/* ---------- approvals engine ---------- */
const APPROVAL_LABEL = { sourcefix: 'Realtor source correction', expense: 'Expense requisition', journal: 'Manual journal', commission: 'Commission payout', leave: 'Leave request', transfer: 'Plot transfer', restructure: 'Plan restructure', revocation: 'Plot revocation', reopen: 'Period reopen', refund: 'Refund' };
const STEP_LABEL = { manager: 'Line manager', hod: 'Head of department', finance: 'Finance officer', exec: 'Executive', opsdir: 'Operations Director', hr: 'HR officer' };
function chainFor(type, amount) { const rule = DB.q('rules').find(r => r.type === type); if (!rule) return ['opsdir']; const tier = rule.tiers.find(t => t.max == null || amount <= t.max) || rule.tiers[rule.tiers.length - 1]; return tier.steps.slice(); }
function startApproval({ type, ref, title, amount = 0, requester, meta = {}, chain }) {
  const steps = (chain || chainFor(type, amount)).map(k => ({ key: k, status: 'pending' }));
  const a = DB.add('approvals', { type, ref, title, amount, requester: requester || SESS.uid, steps, cur: 0, status: steps.length ? 'pending' : 'approved', meta, ts: Date.now() });
  if (!steps.length) finishApproval(a, true); else notifyStep(a);
  return a;
}
function baseActors(step, a) {
  const req = a.requester, u = userById(req); let ids = [];
  switch (step.key) {
    case 'manager': ids = [managerOf(req)]; break;
    case 'hod': ids = [deptHead(u?.dept)]; break;
    case 'finance': ids = usersWithRole('finance').map(x => x.id); break;
    case 'hr': ids = usersWithRole('hr').map(x => x.id); break;
    case 'exec': ids = usersWithRole('companyexec').concat(usersWithRole('groupexec')).map(x => x.id); break;
    case 'opsdir': ids = DB.d.users.filter(x => x.co.includes(CO) && (x.flags || []).includes('opsdirector')).map(x => x.id).concat(usersWithRole('companyexec').map(x => x.id)); break;
  }
  return uniq(ids.filter(Boolean));
}
function stepActors(a, step = a.steps[a.cur]) {
  if (!step) return []; const base = baseActors(step, a); const t = today(); const ids = new Set(base);
  base.forEach(id => { const x = userById(id); if (x?.deleg && x.deleg.to && x.deleg.until >= t) ids.add(x.deleg.to); if (onLeaveToday(id)) { const d = x?.deleg?.to || x?.deputy; if (d) ids.add(d); } });
  DB.d.users.forEach(x => { if (x.role === 'groupexec' && step.key !== 'manager' && x.co.includes(CO)) ids.add(x.id); });
  ids.delete(a.requester); (a.steps.filter(s => s.status === 'approved').map(s => s.by)).forEach(b => ids.delete(b));
  return [...ids];
}
const onLeaveToday = uid => DB.q('leaves').some(l => l.userId === uid && l.status === 'approved' && l.from <= today() && l.to >= today());
function notifyStep(a) { stepActors(a).forEach(id => notify(id, 'Approval needed: ' + a.title, (APPROVAL_LABEL[a.type] || a.type) + (a.amount ? ' · ' + money(a.amount) : '') + ' · from ' + userName(a.requester), '#/approvals')); }
const canDecide = a => a.status === 'pending' && stepActors(a).includes(SESS.uid);
function decide(id, verdict, note = '') {
  const a = DB.get('approvals', id); if (!canDecide(a)) throw new Error('You cannot decide this request. You may be the requester, or it is waiting on someone else.');
  const steps = a.steps.map((s, i) => i === a.cur ? { ...s, status: verdict, by: SESS.uid, at: Date.now(), note } : s);
  if (verdict === 'rejected') { DB.set('approvals', id, { steps, status: 'rejected' }, { action: 'reject' }); finishApproval(DB.get('approvals', id), false, note); return; }
  const next = a.cur + 1;
  if (next >= steps.length) { DB.set('approvals', id, { steps, status: 'approved', cur: next }, { action: 'approve' }); finishApproval(DB.get('approvals', id), true); }
  else { DB.set('approvals', id, { steps, cur: next }, { action: 'approve-step' }); notifyStep(DB.get('approvals', id)); }
}
function finishApproval(a, ok, note) {
  const h = APPR[a.type]; if (h) { if (ok && h.ok) h.ok(a); if (!ok && h.no) h.no(a, note); }
  notify(a.requester, (ok ? 'Approved: ' : 'Rejected: ') + a.title, note || '', a.meta?.link || '#/approvals');
}
const APPR = {
  expense: {
    ok(a) { const e = DB.get('expenses', a.ref); if (!e) return; DB.set('expenses', e.id, { status: 'approved' }, { quiet: true }); try { const ex = EXP_ACCT[e.category] || '5500'; postJournal({ date: today(), memo: 'Expense ' + e.no + ' · ' + e.desc, lines: [{ acct: ex, dr: e.amount, dept: e.dept }, { acct: '2200', cr: e.amount }], source: 'expense', ref: e.id, quiet: true }); } catch (x) { DB.set('expenses', e.id, { postError: x.message }, { quiet: true }); } },
    no(a, n) { DB.set('expenses', a.ref, { status: 'rejected', rejectReason: n }, { quiet: true }); }
  },
  journal: {
    ok(a) { const j = DB.get('journals', a.ref); if (!j) return; if (periodClosed(j.date)) { DB.set('journals', j.id, { status: 'rejected', note: 'Period closed' }); return; } DB.set('journals', j.id, { status: 'posted', approvedBy: a.steps.map(s => s.by).filter(Boolean) }, { quiet: true }); },
    no(a, n) { DB.set('journals', a.ref, { status: 'rejected', note: n }, { quiet: true }); }
  },
  commission: {
    ok(a) { const c = DB.get('commissions', a.ref); if (!c) return; DB.set('commissions', c.id, { status: 'approved', approvedAt: Date.now() }, { quiet: true }); try { postJournal({ date: today(), memo: 'Commission ' + commissionPayee(c) + ' · ' + (DB.get('sales', c.saleId)?.no || ''), lines: [{ acct: '5100', dr: c.amount, dept: 'Sales' }, { acct: '2100', cr: c.amount }], source: 'commission', ref: c.id, quiet: true }); } catch (x) { } },
    no(a, n) { DB.set('commissions', a.ref, { status: 'calculated', note: 'Returned: ' + n }, { quiet: true }); }
  },
  leave: {
    ok(a) { DB.set('leaves', a.ref, { status: 'approved' }, { quiet: true }); const l = DB.get('leaves', a.ref); const e = empOf(l.userId); if (e && l.type === 'Annual') { DB.set('employees', e.id, { leaveTaken: (e.leaveTaken || 0) + l.days }, { quiet: true }); } },
    no(a, n) { DB.set('leaves', a.ref, { status: 'rejected', note: n }, { quiet: true }); }
  },
  transfer: {
    ok(a) { const m = a.meta; const s = DB.get('sales', a.ref); if (!s) return; DB.set('sales', s.id, { clientId: m.toClient, history: (s.history || []).concat([{ ts: Date.now(), what: 'Transferred from ' + (DB.get('clients', s.clientId)?.name || '') + ' to ' + (DB.get('clients', m.toClient)?.name || '') }]) }); s.plotIds.forEach(p => DB.set('plots', p, { clientId: m.toClient })); tripaySend('plan.updated', { sale: s.no, transfer: m.toClient }); issueDoc('allocation', { sale: DB.get('sales', s.id), client: DB.get('clients', m.toClient), plots: s.plotIds.map(i => DB.get('plots', i)) }); },
    no() { }
  },
  restructure: {
    ok(a) { const m = a.meta; const s = DB.get('sales', a.ref); if (!s) return; const plan = estateOf(s.estateId).plans.find(p => p.id === m.planId); if (!plan) return; const remaining = s.total - s.paid; const sch = [{ no: 0, label: 'Paid to date', due: s.date, amount: s.paid, paid: s.paid }]; const each = Math.floor(remaining / plan.months / 100) * 100; for (let i = 1; i <= plan.months; i++) sch.push({ no: i, label: 'Instalment ' + i + ' of ' + plan.months, due: addMonths(today(), i), amount: i === plan.months ? remaining - each * (plan.months - 1) : each, paid: 0 }); DB.set('sales', s.id, { schedule: sch, planName: plan.name + ' (restructured)', months: plan.months, history: (s.history || []).concat([{ ts: Date.now(), what: 'Restructured to ' + plan.name }]) }); tripaySend('plan.updated', { sale: s.no, plan: plan.name }); },
    no() { }
  },
  revocation: {
    ok(a) {
      const s = DB.get('sales', a.ref); if (!s) return; const refund = a.meta.refund || 0; const out = s.total - s.paid;
      try { if (out > 0) postJournal({ date: today(), memo: 'Revocation ' + s.no + ': reverse outstanding', lines: [{ acct: '4000', dr: out }, { acct: '1100', cr: out }], source: 'revocation', ref: s.id, quiet: true }); if (refund > 0) postJournal({ date: today(), memo: 'Refund ' + s.no, lines: [{ acct: '4000', dr: refund }, { acct: '1010', cr: refund }], source: 'refund', ref: s.id, quiet: true }); } catch (x) { }
      DB.set('sales', s.id, { status: 'revoked', history: (s.history || []).concat([{ ts: Date.now(), what: 'Revoked. Refund ' + money(refund) }]) });
      s.plotIds.forEach(pid => { const p = DB.get('plots', pid); if (['allocated', 'paid', 'documented'].includes(p.status)) setPlotStatus(p, 'revoked', 'Sale ' + s.no + ' revoked'); const q = DB.get('plots', pid); if (q.status === 'reserved') setPlotStatus(q, 'available', 'Sale revoked'); DB.set('plots', pid, { clientId: '', saleId: '' }); });
      DB.q('commissions').filter(c => c.saleId === s.id && c.status === 'calculated').forEach(c => DB.set('commissions', c.id, { status: 'cancelled' }, { quiet: true })); tripaySend('plan.cancelled', { sale: s.no }); issueDoc('revocation', { sale: DB.get('sales', s.id), client: DB.get('clients', s.clientId), refund });
    }, no() { }
  },
  reopen: { ok(a) { DB.set('periods', a.ref, { status: 'open', reopened: (DB.get('periods', a.ref).reopened || []).concat([{ ts: Date.now(), by: a.steps.map(s => s.by).filter(Boolean).join(','), reason: a.meta.reason }]) }, { action: 'reopen' }); }, no() { } }
};
const EXP_ACCT = { 'Marketing': '6100', 'Rent & utilities': '6200', 'Office & admin': '6500', 'Travel & logistics': '6300', 'Professional fees': '6400', 'Training': '6200', 'Site works': '1210', 'Salaries': '6010', 'Other': '6200' };
const EXP_CATS = Object.keys(EXP_ACCT);
function requestLeave(v) {
  const l = DB.add('leaves', { userId: SESS.uid, type: v.type, from: v.from, to: v.to, days: leaveDays(v.from, v.to), reason: v.reason || '', status: 'pending' });
  startApproval({ type: 'leave', ref: l.id, title: v.type + ' leave · ' + userName(SESS.uid) + ' · ' + l.days + ' day' + (l.days > 1 ? 's' : ''), meta: { link: '#/hr/leave' } }); return l;
}
function leaveDays(from, to) { let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) { const w = new Date(d + 'T00:00:00').getDay(); if (w !== 0 && w !== 6) n++; } return Math.max(n, 1); }
