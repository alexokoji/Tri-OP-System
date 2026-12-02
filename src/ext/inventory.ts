/**
 * Extra controllers and providers for the inventory area. app.module.ts spreads both arrays into the application.
 *
 * The permission catalog (src/platform/rbac/catalog.ts) imports this file for `permissions`, and the services below import the policy service,
 * which imports the catalog. Loading the classes while the catalog is still loading would leave them undefined, so the arrays are
 * filled the first time they are read (which is when app.module.ts spreads them, after every module has loaded).
 */
const lazy = (load: () => any[]): any[] => {
  const list: any[] = [];
  let loaded = false;
  Object.defineProperty(list, Symbol.iterator, {
    value: function* () {
      if (!loaded) { loaded = true; list.push(...load()); }
      yield* Array.prototype[Symbol.iterator].call(list);
    },
  });
  return list;
};

export const controllers: any[] = lazy(() => [
  require('../modules/inventory/plans.controller').InventoryPlansController,
  require('../modules/inventory/titles.controller').TitlesController,
  require('../modules/inventory/inspections.controller').InspectionsController,
  require('../modules/inventory/plot-requests.controller').PlotRequestsController,
]);
export const providers: any[] = lazy(() => [
  require('../modules/inventory/estate-plans.service').EstatePlansService,
  require('../modules/inventory/layout.service').LayoutService,
  require('../modules/inventory/titles.service').TitlesService,
  require('../modules/inventory/inspections.service').InspectionsService,
  require('../modules/inventory/plot-requests.service').PlotRequestsService,
  require('../modules/inventory/inventory-demo.service').InventoryBackground,
]);

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  modules: {
    inspections: ['view', 'create', 'edit'],      // INV-09: book, move, cancel and record site inspections
    plot_requests: ['view', 'create', 'refund'],  // workflow 3: request a plot transfer, plan restructure or revocation (approval is decided in the approvals inbox)
  },
  grants: {
    super_admin: { inspections: ['view', 'create', 'edit'], plot_requests: ['view', 'create', 'refund'] },
    group_executive: { inspections: ['view'], plot_requests: ['view'] },
    company_executive: { inspections: ['view'], plot_requests: ['view'] },
    operations_director: { inspections: ['view'], plot_requests: ['view'] },
    auditor: { inspections: ['view'], plot_requests: ['view'] },
    head_of_department: { inspections: ['view'] },
    finance_officer: { plot_requests: ['view', 'refund'] },                                  // revocations carry refunds that Finance asks for from the contract (Receivables), then pays and posts
    // Sales managers also delete leads and clients (soft delete). Module grants replace the role's list, so the existing actions are repeated.
    sales_manager: { crm: ['view', 'create', 'edit', 'delete', 'assign', 'convert', 'export'], inspections: ['view', 'create', 'edit'], plot_requests: ['view', 'create'] },
    sales_executive: { inspections: ['view', 'create', 'edit'], plot_requests: ['view'] },
    property_manager: { inspections: ['view', 'create', 'edit'], plot_requests: ['view', 'create'] },
    customer_experience: { inspections: ['view'], plot_requests: ['view'] },
    customer_experience_lead: { inspections: ['view'], plot_requests: ['view'] },
  },
};
