'use strict';
/* One-screen bank reconciliation (spec 11.7): bank statement lines on the left, TriOp entries on the right, live figures on top. */
const rcColl = id => accSpecColl('recon:' + id, '/accounting/bank-accounts/' + id + '/reconciliation');

function bankReconPage(id) {
  const a = DB.get('bankAccts', id); const r = (DB.get('accspec:recon:' + id, 'accspec:recon:' + id) || {}).d;
  if (!a || !r) return `<div class="card"><div class="empty">That bank account was not found.</div></div>`;
  if (!BANK_RELOAD.includes('accspec:recon:' + id)) BANK_RELOAD.push('accspec:recon:' + id);
  const post = accCan('post'), edit = accCan('create');
  const lines = DB.q('bankTxns').filter(t => t.acct === id && t.status === 'unmatched').sort(by(t => t.date));
  const ign = DB.q('bankTxns').filter(t => t.acct === id && t.status === 'ignored').length;
  const ledger = r.unmatched_ledger || [];
  const others = DB.q('bankAccts').filter(x => x.active && x.id !== id).length;
  const diff = naira(r.difference_kobo), done = !lines.length && !r.difference_kobo;
  const fig = (l, v, cls) => `<div class="rc-fig ${cls || ''}"><div class="small muted">${l}</div><div class="rc-val">${money(v)}</div></div>`;
  const left = lines.length ? lines.map(t => `<div class="rc-row"><div class="rc-main"><div class="small muted">${fmtDate(t.date)}${t.ref ? ' · ' + esc(t.ref) : ''}</div><b style="font-weight:500">${esc(t.desc)}</b>
      ${t.rule ? `<div class="small" style="margin-top:2px">Rule <b>${esc(t.rule.name)}</b>: ${t.rule.action === 'transfer' ? 'transfer to ' : 'record as '}${esc(t.rule.acct)}</div>` : ''}
      ${t.sug ? `<div class="small" style="margin-top:2px">Looks like <b>${esc(t.sug.no)}</b> (${fmtDate(t.sug.date)}${t.sug.memo ? ' · ' + esc(t.sug.memo) : ''}) <span class="muted">· ${esc(t.sug.reason)}</span></div>` : ''}</div>
      <div class="rc-amt num ${t.amount < 0 ? 'neg' : ''}">${money(t.amount)}</div>
      ${edit ? `<div class="rc-btns">${t.rule && post ? `<button class="btn sm primary" data-act="bank.rule" data-id="${t.id}">Apply rule</button>` : ''}${t.sug ? `<button class="btn sm primary" data-act="bank.accept" data-id="${t.id}" data-j="${t.sug.journalId}">Match</button>` : `<button class="btn sm" data-act="bank.match" data-id="${t.id}">Match…</button>`}
        ${post ? `<button class="btn sm" data-act="bank.entry" data-id="${t.id}">Create entry</button>${others ? `<button class="btn sm" data-act="bank.xfer" data-id="${t.id}">Transfer</button>` : ''}` : ''}
        <button class="btn sm ghost" data-act="bank.ignore" data-id="${t.id}">Skip</button></div>` : ''}</div>`).join('') : '<div class="empty">Every statement line is matched or skipped.</div>';
  const right = ledger.length ? ledger.map(j => `<div class="rc-row"><div class="rc-main"><div class="small muted">${fmtDate(day(j.entry_date))} · ${esc(j.journal_no)}</div><b style="font-weight:500">${esc(j.memo || j.source_label)}</b><div class="small muted">${esc(j.source_label)}</div></div><div class="rc-amt num ${j.net_kobo < 0 ? 'neg' : ''}">${money(naira(j.net_kobo))}</div></div>`).join('') : '<div class="empty">Everything in the books is on the statement.</div>';
  return `<style>.rc-figs{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}.rc-fig{border:1px solid var(--line);border-radius:12px;padding:12px 14px}.rc-fig.bad{border-color:var(--bad,#c0392b)}.rc-fig.ok{border-color:var(--ok,#2e8b57)}.rc-val{font-size:20px;font-weight:600;margin-top:2px}
    .rc-cols{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}.rc-row{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--line);flex-wrap:wrap}.rc-main{flex:1;min-width:180px}.rc-amt{white-space:nowrap;font-weight:500}.rc-btns{display:flex;gap:6px;flex-wrap:wrap;width:100%;justify-content:flex-end}
    @media(max-width:900px){.rc-figs{grid-template-columns:1fr 1fr}.rc-cols{grid-template-columns:1fr}}</style>
    <div class="row wrap" style="margin-bottom:12px;gap:8px"><a class="btn" href="#/accounting/bank">Back to bank</a><b>${esc(a.name)}</b><span class="chip">${esc(a.bank)} · ${esc(a.acctNo)}</span><span class="chip">As at ${fmtDate(r.as_of)}</span>${ign ? `<span class="chip">${ign} skipped</span>` : ''}<span style="flex:1"></span>
      ${post ? `<button class="btn primary" data-act="bank.signoff" data-id="${id}" data-back="1" ${done ? '' : 'disabled title="Match or skip every line and bring the difference to zero first"'}>Finish</button>` : ''}</div>
    <div class="rc-figs">${fig('Balance per bank statement', naira(r.statement_balance_kobo))}${fig('Balance in TriOp (ledger)', naira(r.ledger_balance_kobo))}${fig('Adjusted statement balance', naira(r.adjusted_balance_kobo))}${fig('Difference', diff, diff ? 'bad' : 'ok')}</div>
    <div class="rc-cols"><div class="card"><div class="card-h"><h3>On the bank statement, not in TriOp (${lines.length})</h3></div><div class="card-b">${left}</div></div>
    <div class="card"><div class="card-h"><h3>In TriOp, not on the statement (${ledger.length})</h3></div><div class="card-b">${right}</div></div></div><div style="margin-top:16px">${recSignCard(id)}</div>`;
}
ACT['bank.xfer'] = el => {
  const t = DB.get('bankTxns', el.dataset.id); const own = DB.get('bankAccts', t.acct); const o = DB.q('bankAccts').filter(x => x.active && x.id !== t.acct);
  openForm({ title: t.amount < 0 ? 'Transfer to another bank account' : 'Transfer from another bank account', submit: 'Post and match', fields: [{ n: 'h', t: 'html', html: `<p><b>${esc(t.desc)}</b> · ${fmtDate(t.date)} · ${money(t.amount)}</p><p class="small muted">Posts a journal between ${esc(own.name)} and the account you choose, then matches this line. No income or expense is recorded.</p>` }, { n: 'other', l: t.amount < 0 ? 'Money went to' : 'Money came from', t: 'select', req: true, blank: false, o: o.map(x => [x.code, x.name + ' · ' + x.acctNo]) }],
    onSubmit: v => { apiAct(() => API.post('/accounting/bank-transactions/' + t.id + '/transfer', { other_code: v.other }), { reload: BANK_RELOAD, ok: 'Transfer posted and matched' }).then(r => { if (r) closeAllOverlays(); }); } });
};
/* The reconciliation button now opens the one-screen page. */
ACT['bank.recon'] = el => { location.hash = '#/accounting/bank/reconcile/' + el.dataset.id; };
