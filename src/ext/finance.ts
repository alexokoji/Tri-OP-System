/**
 * Extra controllers and providers for the finance area. Each is added to the application in app.module.ts.
 *
 * The permission catalog imports this file, and the services import the permission catalog, so the classes are loaded
 * only when app.module spreads these arrays (every other module is loaded by then). Loading them here at the top would
 * leave the services holding half-loaded imports.
 */
function lazy(load: () => any[]): any[] {
  const arr: any[] = [];
  Object.defineProperty(arr, Symbol.iterator, { value: function* () { yield* load(); } });
  return arr;
}
export const controllers: any[] = lazy(() => require('../modules/finance/finance.ext').controllers);
export const providers: any[] = lazy(() => require('../modules/finance/finance.ext').providers);

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  modules: {
    invoices: ['view', 'create', 'issue', 'pay', 'void', 'export'],      // FIN-05: other-income invoices; payments need a second officer
    budgets: ['view', 'request', 'set', 'export'],                       // FIN-09: view; ask for a change; an executive sets a line directly
    collections: ['view', 'log', 'remind'],                              // FIN-06: overdue installments, follow-up log, reminders
  },
  grants: {
    finance_officer: { invoices: ['view', 'create', 'issue', 'pay', 'void', 'export'], budgets: ['view', 'request', 'export'], collections: ['view', 'log', 'remind'] },
    company_executive: { invoices: ['view', 'export'], budgets: ['view', 'set', 'export'], collections: ['view'] },
    group_executive: { invoices: ['view', 'export'], budgets: ['view', 'export'], collections: ['view'] },
    operations_director: { invoices: ['view'], budgets: ['view'], collections: ['view'] },
    auditor: { invoices: ['view', 'export'], budgets: ['view', 'export'], collections: ['view'] },
    head_of_department: { budgets: ['view', 'request'], collections: ['view', 'log'] },
    sales_manager: { collections: ['view', 'log', 'remind'] },
    sales_executive: { collections: ['view', 'log', 'remind'] },
    customer_experience: { collections: ['view', 'log'] },
    customer_experience_lead: { collections: ['view', 'log'] },
  },
  scopes: {
    head_of_department: { budgets: 'department', collections: 'department' },
    sales_manager: { collections: 'team' },
    sales_executive: { collections: 'own' },
    customer_experience: { collections: 'company' },
    customer_experience_lead: { collections: 'company' },
  },
};
