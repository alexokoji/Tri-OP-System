/**
 * The permission catalog imports this file while it is itself still loading, and the services below import the policy service, which imports
 * the catalog. Loading them here at the top would hand the services an unfinished PolicyService. So the lists are read on first use, which
 * is when app.module spreads them, after everything else has loaded; `permissions` below has no imports and is safe to read early.
 */
/**
 * New permission modules for this area and the grants each role gets (merged into the permission catalog).
 *  exit_access (HR-08): view the exit log, report and exceptions; manage = issue slips, clear, cards, complete; revoke_access = switch the leaver's login off (HR and IT).
 *  facility (OPS-15): view/create requests; edit and assign are for the people who run facilities.
 */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  modules: { exit_access: ['view', 'manage', 'revoke_access'], facility: ['view', 'create', 'edit', 'assign'] },
  grants: {
    hr_officer: { exit_access: ['view', 'manage', 'revoke_access'], facility: ['view', 'create'] },
    super_admin: { exit_access: ['view', 'revoke_access'] },
    group_executive: { exit_access: ['view'], facility: ['view'] },
    company_executive: { exit_access: ['view'], facility: ['view'] },
    operations_director: { exit_access: ['view'], facility: ['view', 'create', 'edit', 'assign'] },
    auditor: { exit_access: ['view'], facility: ['view'] },
    property_manager: { facility: ['view', 'create', 'edit', 'assign'] },
    project_manager: { facility: ['view', 'create', 'edit', 'assign'] },
    head_of_department: { facility: ['view', 'create', 'assign'] },
    finance_officer: { facility: ['view', 'create'] },
    sales_manager: { facility: ['view', 'create'] },
    sales_executive: { facility: ['view', 'create'] },
    customer_experience: { facility: ['view', 'create'] },
    customer_experience_lead: { facility: ['view', 'create'] },
    tarp_admin: { facility: ['view', 'create'] },
    realtors_development: { facility: ['view', 'create'] },
    staff: { facility: ['view', 'create'] },
  },
  scopes: {
    // Everyone else sees only the facility requests they logged or are assigned; facility managers and executives see all
    finance_officer: { facility: 'own' }, sales_manager: { facility: 'own' }, customer_experience: { facility: 'own' }, customer_experience_lead: { facility: 'own' },
    tarp_admin: { facility: 'own' }, realtors_development: { facility: 'own' }, hr_officer: { facility: 'own' },
  },
};

/** Extra controllers and providers for the people area. Each is added to the application in app.module.ts. */
export declare const controllers: any[];
export declare const providers: any[];
let loaded: { controllers: any[]; providers: any[] } | undefined;
const modules = () => (loaded ??= require('./people.modules'));
Object.defineProperty(exports, 'controllers', { enumerable: true, get: () => modules().controllers });
Object.defineProperty(exports, 'providers', { enumerable: true, get: () => modules().providers });
