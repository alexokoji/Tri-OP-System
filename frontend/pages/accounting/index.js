'use strict';
/* Accounting (M-ACC): chart of accounts, journals, payables, bank, statements, period close, tax, fixed assets, payroll */

const ACC_TABS = [{ k: 'accounts', l: 'Chart Of Accounts' }, { k: 'journals', l: 'Journals' }, { k: 'expenses', l: 'Expenses' }, { k: 'receivables', l: 'Receivables' }, { k: 'payables', l: 'Payables' }, { k: 'bank', l: 'Bank' }, { k: 'assets', l: 'Assets' }, { k: 'inventory', l: 'Inventory' }, { k: 'liabilities', l: 'Liabilities' }, { k: 'equity', l: 'Equity' }, { k: 'payroll', l: 'Payroll Journal' }, { k: 'tax', l: 'Tax' }, { k: 'periods', l: 'Period Close' }, { k: 'statements', l: 'Reports' }];
/* People who only keep the asset register (HR, property) see that tab alone. */
const accTabs = () => withForms(perm('accounting', 'view') ? ACC_TABS : ACC_TABS.filter(t => t.k === 'assets'));
const defaultAccTab = () => perm('accounting', 'view') ? 'accounts' : 'assets';
const accW = () => modAccess('accounting') === 'write' && can('acc.journal');

PAGES.accounting = (parts, q) => {
  const tab = parts[0] && accTabs().some(t => t.k === parts[0]) ? parts[0] : defaultAccTab(); const fy = fiscalYear();
  const pend = DB.q('journals').filter(j => j.status === 'pending').length;
  let body = ''; if (tab === 'accounts') body = accAccounts(); else if (tab === 'journals') body = accJournals() + rcSection(); else if (tab === 'expenses') body = xpPage('accounting/expenses', parts[1]); else if (tab === 'receivables') body = rvPage(parts[1]); else if (tab === 'payables') body = accPayables(parts[1]); else if (tab === 'bank') body = parts[1] === 'reconcile' ? bankReconPage(parts[2]) : parts[1] === 'acct' ? bankAcctPage(parts[2]) : bankTreasury(); else if (tab === 'statements') body = accReports(parts[1] || 'pnl'); else if (tab === 'equity') body = accEquity() + rdYearEnd(); else if (tab === 'periods') body = accPeriods(); else if (tab === 'tax') body = accTax() + alTaxCodes(); else if (tab === 'assets') body = accAssetsPage(parts[1]); else if (tab === 'inventory') body = alInventory(parts[1]); else if (tab === 'liabilities') body = alLiabilities(); else if (tab === 'payroll') body = accPayroll();
  openFromQuery('j', id => openJournal(id));
  return fxPage('pg-acc-' + tab, pageHead({ title: "Accounting", sub: `${esc(company().name)} · ${fy.label} (1 July – 30 June) · ${pend} journals awaiting approval`, acts: (perm('accounting', 'export') ? `<button class="btn" data-act="pack.open">${icon('download', 'sm')} Download All</button>` : '') + (accW() ? `<button class="btn primary" data-act="jv.new">${icon('plus', 'sm')} Manual journal</button>` : '') }) + accCards(tab === 'accounts') + `<div class="fx-seg">${seg(accTabs(), tab, { base: 'accounting' })}</div>` + insStrip('accounting', tab) + body);
};
