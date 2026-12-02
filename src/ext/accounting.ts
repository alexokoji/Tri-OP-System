import { APP_INTERCEPTOR } from '@nestjs/core';

/**
 * The permission catalog imports this file while it is still loading, so nothing here may import (even indirectly) the policy service or the catalog
 * at load time. The classes are therefore required when app.module reads the arrays, by which time everything is loaded.
 */
function lazy(load: () => any[]): any[] {
  let cache: any[] | undefined;
  const get = () => (cache ??= load());
  return new Proxy([] as any[], { get: (_t, p) => Reflect.get(get(), p), has: (_t, p) => Reflect.has(get(), p), ownKeys: () => Reflect.ownKeys(get()), getOwnPropertyDescriptor: (_t, p) => Reflect.getOwnPropertyDescriptor(get(), p) });
}

/** Extra controllers and providers for the accounting area. Each is added to the application in app.module.ts. */
export const controllers: any[] = lazy(() => [require('../modules/accounting/foundation.controller').AccountingFoundationController, require('../modules/accounting/flow.controller').AccountingFlowController, require('../modules/accounting/expenses.controller').ExpensesController, require('../modules/accounting/receivables.controller').ReceivablesController, require('../modules/accounting/vouchers.controller').VouchersController, require('../modules/accounting/treasury.controller').TreasuryController, require('../modules/accounting/assets-liabilities.controller').AssetsLiabilitiesController, require('../modules/accounting/reports.controller').ReportsController, require('../modules/accounting/accounting.controller').AccountingController]);
export const providers: any[] = lazy(() => {
  const m = (f: string) => require(`../modules/accounting/${f}`);
  return [
    m('setup.service').AccountingSetupService, m('payables.service').PayablesService, m('bank.service').BankService, m('statements.service').StatementsService, m('close.service').CloseService,
    m('tax.service').TaxService, m('bank-rules.service').BankRulesService, m('pay-runs.service').PayRunsService, m('recurring.service').RecurringEntriesService, m('recon-undo.service').ReconUndoService, m('payroll-journal.service').PayrollJournalService, m('assets.service').AssetsService, m('foundation.service').AccountingFoundationService, m('expenses.service').ExpensesService, m('treasury.service').TreasuryService, m('inventory-cost.service').InventoryCostService, m('liabilities.service').LiabilitiesService, m('reports.service').ReportsService, m('client-docs.service').ClientDocsService, m('pack.service').PackService, require('../seed/accounting.seed').AccountingSeedService,
    // Listed ahead of the tenant interceptor, so the demo seed runs before a request's transaction opens
    { provide: APP_INTERCEPTOR, useClass: m('demo.interceptor').AccountingDemoInterceptor },
  ];
});

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  // The company asset register (OPS-14): finance keeps it, HR and property assign assets to staff, executives and the auditor read it
  modules: { assets: ['view', 'manage', 'assign'] },
  grants: {
    super_admin: { assets: ['view', 'assign'] },
    group_executive: { assets: ['view'] }, company_executive: { assets: ['view'] }, operations_director: { assets: ['view'] }, auditor: { assets: ['view'] },
    finance_officer: { assets: ['view', 'manage', 'assign'] },
    hr_officer: { assets: ['view', 'assign'] }, property_manager: { assets: ['view', 'assign'] },
  },
};
