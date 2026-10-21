'use strict';
/* ---------- approvals inbox ---------- */
function chainView(a) { return `<div class="row wrap" style="gap:6px">${a.steps.map((s, i) => `<span class="pill ${s.status === 'approved' ? 'ok' : ['rejected', 'returned'].includes(s.status) ? 'bad' : i === a.cur && a.status === 'pending' ? 'warn' : 'mute'}" title="${s.by ? esc(s.byName || userName(s.by)) : ''}">${esc(STEP_LABEL[s.key] || s.key)}</span>`).join('<span class="muted">›</span>')}</div>`; }
const apprBy = a => userById(a.requester) ? userName(a.requester) : (a.requesterName || '—');
const apprType = a => APPROVAL_LABEL[a.type] || capWords(a.type);
PAGES.approvals = (parts) => {
  const cur = parts[0] || 'waiting'; const all = DB.q('approvals').sort(by(a => a.ts, -1));
  const list = cur === 'waiting' ? all.filter(canDecide) : cur === 'mine' ? all.filter(a => a.requester === SESS.uid) : all;
  const tb = [{ k: 'waiting', l: 'Waiting for me', n: all.filter(canDecide).length || '' }, { k: 'mine', l: 'My requests' }].concat(can('read.all') || can('audit.view') ? [{ k: 'all', l: 'All approvals' }] : []);
  return pageHead({ title: `Approvals${pi('shield', true)}inbox`, sub: 'Multi-step chains by document type and amount. Whoever raises a request can never approve it.' }) + tabs('approvals', tb, cur) +
    table({ id: 'appr-' + cur, title: 'Approvals', empty: cur === 'waiting' ? 'Nothing is waiting on you.' : 'No approvals.', rows: () => list, sort: { k: 'ts', dir: -1 }, onRow: a => openApproval(a.id), filters: [{ k: 'type', l: 'Type', o: uniq(all.map(a => a.type)).map(t => [t, apprType({ type: t })]), get: a => a.type }, { k: 'status', l: 'Status', o: ['pending', 'approved', 'rejected', 'returned'], get: a => a.status }], cols: [{ k: 'title', l: 'Request', r: a => `<div class="cellmain"><b>${esc(a.title)}</b><span>${esc(apprType(a))} · ${esc(apprBy(a))}</span></div>` }, { k: 'amount', l: 'Amount', num: true, r: a => a.amount ? money(a.amount) : '—' }, { k: 'chain', l: 'Chain', r: chainView, x: a => a.steps.map(s => s.key + ':' + s.status).join(' › ') }, { k: 'status', l: 'Status', r: a => spill(a.status) }, { k: 'ts', l: 'Raised', sv: a => a.ts, r: a => ago(a.ts) }] });
};
async function openApproval(id) {
  try { await loadApprovalDetail(id); } catch (e) { return toast(e.message, 'bad'); }
  openDrawer(() => { const a = DB.get('approvals', id); if (!a) return null; const can1 = canDecide(a);
    return { title: esc(a.title), body: `<div class="row" style="margin-bottom:12px">${spill(a.status)} <span class="tag">${esc(apprType(a))}</span></div>${kv([['Requested by', esc(apprBy(a))], ['Amount', a.amount ? money(a.amount) : '—'], ['Raised', fmtDT(a.ts)], ['Chain', chainView(a)], ['Waiting on', a.status === 'pending' ? esc(stepActors(a).map(userName).join(', ') || 'No eligible approver. Ask an administrator.') : '—']])}${approvalDetail(a)}<div class="sec"><h4>Decisions</h4><div class="tl">${a.steps.filter(x => x.status !== 'pending').map(x => `<div class="it"><b style="font-weight:500">${esc(STEP_LABEL[x.key] || x.key)}</b> ${x.status} by ${esc(x.byName || userName(x.by))}${x.for ? ' for ' + esc(userName(x.for)) : ''}<br><span class="small muted">${x.at ? fmtDT(x.at) : ''}${x.note ? ' · ' + esc(x.note) : ''}</span></div>`).join('') || '<span class="muted">No decisions yet.</span>'}</div></div>${a.requester === SESS.uid && a.status === 'pending' ? '<div class="alert info" style="margin-top:16px">You raised this request, so someone else must approve it.</div>' : ''}`, foot: can1 ? `<button class="btn danger" data-act="appr.reject" data-id="${id}">Reject</button><button class="btn" data-act="appr.return" data-id="${id}">Return</button><button class="btn primary" data-act="appr.approve" data-id="${id}">Approve</button>` : `<button class="btn" data-act="ov.close">Close</button>` };
  }, { wide: false });
}
/* Details come from the module that raised the request, when its records are loaded. */
function approvalDetail(a) { try { return approvalDetail0(a); } catch (e) { console.warn(e); return ''; } }
function approvalDetail0(a) {
  let rows = [];
  if (a.type === 'expense') { const e = DB.get('expenses', a.ref); if (e) rows = [['Expense', esc(e.no + ' · ' + e.desc)], ['Category', esc(e.category)], ['Department', esc(e.dept)]]; }
  if (a.type === 'journal') { const j = DB.get('journals', a.ref); if (j) return `<div class="sec"><h4>Journal ${esc(j.no)}</h4>${journalTable(j)}</div>`; }
  if (a.type === 'commission') { const c = DB.get('commissions', a.ref); if (c) rows = [['Payee', esc(commissionPayee(c))], ['Sale', esc(DB.get('sales', c.saleId)?.no || '')], ['Basis', money(c.base) + ' at ' + c.rate + '%']]; }
  if (a.type === 'leave') { const l = DB.get('leaves', a.ref); if (l) rows = [['Type', esc(l.type)], ['Dates', fmtDate(l.from) + ' – ' + fmtDate(l.to) + ' (' + l.days + ' days)'], ['Reason', esc(l.reason || '—')]]; }
  if (['transfer', 'restructure', 'revocation'].includes(a.type)) { const s = DB.get('sales', a.ref); if (s) rows = [['Sale', esc(s.no)], ['Client', esc(DB.get('clients', s.clientId)?.name)], ['Plots', esc(s.plotIds.map(i => plotLabel(DB.get('plots', i))).join('; '))], ['Paid / total', money(s.paid) + ' / ' + money(s.total)], ['Reason', esc(a.meta.reason || '—')], a.meta.refund ? ['Refund', money(a.meta.refund)] : null, a.meta.toClient ? ['Transfer to', esc(DB.get('clients', a.meta.toClient)?.name)] : null]; }
  if (a.type === 'offline_payment' && a.meta.note) rows = [['Note', esc(a.meta.note)]];
  if (a.type === 'attendance_correction') rows = [['Clock in', a.meta.clock_in ? fmtDT(ms(a.meta.clock_in)) : '—'], ['Clock out', a.meta.clock_out ? fmtDT(ms(a.meta.clock_out)) : '—'], ['Reason', esc(a.meta.reason || '—')]];
  if (a.type === 'reopen') rows = [['Period', monthLabel(a.ref)], ['Reason', esc(a.meta.reason || '')]];
  rows = rows.filter(Boolean);
  return rows.length ? `<div class="sec"><h4>Details</h4>${kv(rows)}</div>` : '';
}
ACT['appr.approve'] = el => askText('Approve', 'Note (optional)', n => { decideAct(el.dataset.id, 'approved', n, 'Approved'); }, { req: false, submit: 'Approve' });
ACT['appr.reject'] = el => askText('Reject request', 'Reason (the requester will see this)', n => { decideAct(el.dataset.id, 'rejected', n, 'Rejected'); }, { submit: 'Reject' });
ACT['appr.return'] = el => askText('Return for changes', 'What needs to change (the requester will see this)', n => { decideAct(el.dataset.id, 'returned', n, 'Returned to the requester'); }, { submit: 'Return' });
