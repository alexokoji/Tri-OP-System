'use strict';
/* Finance (M-FIN) including the embedded Tri-Pay screens */

const FIN_TABS = () => withForms(FIN_TABS_BASE());
const FIN_TABS_BASE = () => [{ k: 'confirm', l: 'Confirm Payments', n: Stat.pendingPay().length || null }, { k: 'payments', l: 'Payments' }, { k: 'collections', l: 'Collections' }, { k: 'commissions', l: 'Commissions' }, { k: 'invoices', l: 'Invoices' }, { k: 'expenses', l: 'Expenses' }, ...(perm('accounting', 'view') ? [] : [{ k: 'claims', l: 'Claims & receipts' }]), { k: 'budgets', l: 'Budgets' }, { k: 'reports', l: 'Reports' }, { k: 'tripay', l: 'Tri-Pay' }];
const finW = () => modAccess('finance') === 'write';

PAGES.finance = (parts, q) => {
  const tab = parts[0] || 'confirm'; const tl = FIN_TABS(); const pend = Stat.pendingPay();
  let body = ''; if (tab === 'confirm') body = finConfirm(); else if (tab === 'payments') body = finPayments(); else if (tab === 'collections') body = finCollections(); else if (tab === 'commissions') body = finCommissions(); else if (tab === 'invoices') body = finInvoices(); else if (tab === 'expenses') body = finExpenses(); else if (tab === 'claims') body = xpPage('finance/claims', parts[1]); else if (tab === 'budgets') body = finBudgets(); else if (tab === 'reports') body = finReports(); else if (tab === 'tripay') body = finTripay();
  openFromQuery('i', id => openInvoice(id)); openFromQuery('x', id => openExpense(id));
  return fxPage('pg-fin-' + tab, pageHead({ title: 'Tri-Pay', sub: `${pend.length} payments to confirm · ${moneyShort(Stat.receivables())} receivable · ${moneyShort(sum(Stat.aging()))} overdue`, acts: finW() && can('fin.confirm') ? `<button class="btn primary" data-act="pay.new">${icon('plus', 'sm')} Record payment</button>` : '' }) + `<div class="fx-seg">${seg(tl, tab, { base: 'finance' })}</div>` + insStrip('finance', tab) + body);
};