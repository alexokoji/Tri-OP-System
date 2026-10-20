'use strict';
/* ---------- payables & receivables ---------- */
function accPayables() {
  const bills = () => DB.q('bills').map(b => ({ ...b, vendor: DB.get('vendors', b.vendorId)?.name || '', net: b.amount + b.vat - (b.whtAmt || 0) }));
  const unpaidInv = DB.q('invoices').filter(i => i.status === 'sent'); const t = today();
  const bk = [0, 0, 0, 0]; unpaidInv.forEach(i => { const d = Math.max(0, daysBetween(i.due, t)); bk[d <= 30 ? 0 : d <= 60 ? 1 : d <= 90 ? 2 : 3] += i.total; });
  return notYetNote('Payables (vendors and bills)') + `<div class="grid g3" style="margin-bottom:16px">${tile({ ic: 'wallet', title: 'Payable to vendors', value: moneyShort(sum(DB.q('bills').filter(b => b.status !== 'paid'), b => b.amount + b.vat - (b.whtAmt || 0))), sub: DB.q('bills').filter(b => b.status !== 'paid').length + ' open bills' })}${tile({ cls: 'tea', ic: 'receipt', title: 'Receivable (other income)', value: moneyShort(sum(unpaidInv, i => i.total)), sub: unpaidInv.length + ' invoices · ' + moneyShort(bk[1] + bk[2] + bk[3]) + ' overdue' })}${tile({ cls: 'dark', ic: 'users', title: 'Vendors', value: DB.q('vendors').length })}</div>` +
    table({ id: 'bills', title: 'Vendor bills', rows: bills, ph: 'Search bills or vendors', sort: { k: 'due', dir: 1 }, filters: [{ k: 'status', l: 'Status', o: ['draft', 'approved', 'paid'], get: b => b.status }], tools: accW() ? `<button class="btn sm" data-act="vendor.new">New vendor</button><button class="btn sm primary" data-act="bill.new">${icon('plus', 'sm')} New bill</button>` : '', onRow: b => b.status !== 'paid' && accW() ? openBill(b.id) : null, cols: [{ k: 'no', l: 'Bill', r: b => `<div class="cellmain"><b>${esc(b.no)}</b><span>${esc(b.vendor)}</span></div>`, x: b => b.no + ' ' + b.vendor }, { k: 'desc', l: 'Description' }, { k: 'due', l: 'Due', r: b => fmtDate(b.due), sv: b => b.due }, { k: 'amount', l: 'Amount', num: true, r: b => money(b.amount) }, { k: 'vat', l: 'VAT', num: true, r: b => money(b.vat) }, { k: 'whtAmt', l: 'WHT', num: true, r: b => b.whtAmt ? money(b.whtAmt) : '—' }, { k: 'net', l: 'Net payable', num: true, r: b => money(b.net) }, { k: 'status', l: 'Status', r: b => spill(b.status === 'approved' && b.due < t ? 'Overdue' : b.status), x: b => b.status }] }) +
    `<div style="margin-top:16px">${table({ id: 'vendors', title: 'Vendors', rows: () => DB.q('vendors'), cols: [{ k: 'name', l: 'Vendor' }, { k: 'email', l: 'Email' }, { k: 'phone', l: 'Phone' }, { k: 'terms', l: 'Terms' }, { k: 'tin', l: 'TIN' }, { k: 'wht', l: 'WHT', r: v => v.wht ? 'Applies' : '—', x: v => v.wht ? 'Yes' : 'No' }] })}</div>`;
}
ACT['vendor.new'] = () => notYet('Payables');
ACT['bill.new'] = () => notYet('Payables');
function openBill(id) {
  openDrawer(() => { const b = DB.get('bills', id); if (!b) return null; const v = DB.get('vendors', b.vendorId); const own = b.cby === SESS.uid;
    return { title: esc(b.no) + ' · ' + esc(v?.name), body: `${spill(b.status)}${kv([['Description', esc(b.desc)], ['Amount', money(b.amount)], ['VAT', money(b.vat)], ['WHT deducted', money(b.whtAmt || 0)], ['Net payable', `<b>${money(b.amount + b.vat - (b.whtAmt || 0))}</b>`], ['Due', fmtDate(b.due)], ['Expense account', esc(acctLabel(b.cat))]])}`, foot: b.status === 'draft' ? (own ? '<span class="small muted">You entered this bill, so another officer approves it.</span>' : `<button class="btn primary" data-act="bill.approve" data-id="${id}">Approve and post</button>`) : b.status === 'approved' ? `<button class="btn primary" data-act="bill.pay" data-id="${id}">Pay now</button>` : '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
ACT['bill.approve'] = () => notYet('Payables');
ACT['bill.pay'] = () => notYet('Payables');
