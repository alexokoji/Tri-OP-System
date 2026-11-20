/**
 * Extra controllers and providers for the workspace area: Documents, the Form Builder, integration API keys and outgoing webhooks.
 * Each is added to the application in app.module.ts.
 *
 * Like the other area extensions, the permission catalog imports this file and the services import the permission catalog, so the classes are
 * loaded only when app.module spreads these arrays (after every other module is loaded).
 */
function lazy(load: () => any[]): any[] {
  const arr: any[] = [];
  Object.defineProperty(arr, Symbol.iterator, { value: function* () { yield* load(); } });
  return arr;
}
export const controllers: any[] = lazy(() => require('../modules/workspace/workspace.ext').controllers);
export const providers: any[] = lazy(() => require('../modules/workspace/workspace.ext').providers);

const EVERYONE = ['auditor', 'company_executive', 'customer_experience', 'customer_experience_lead', 'finance_officer', 'group_executive', 'head_of_department', 'hr_officer', 'operations_director', 'project_manager', 'property_manager', 'realtors_development', 'sales_executive', 'sales_manager', 'staff', 'super_admin', 'tarp_admin'];
const BUILDERS = ['company_executive', 'customer_experience_lead', 'group_executive', 'head_of_department', 'hr_officer', 'operations_director', 'project_manager', 'property_manager', 'realtors_development', 'sales_manager', 'super_admin', 'tarp_admin'];
/** Appointments: everyone but the auditor can book one and sees what they host, are invited to or booked; these roles see and manage everyone's. */
const APPT_MANAGERS = ['company_executive', 'customer_experience', 'customer_experience_lead', 'group_executive', 'operations_director', 'super_admin'];
const DOC_MANAGERS = ['company_executive', 'group_executive', 'hr_officer', 'super_admin'];

/**
 * documents: view = open what is shared with you (everyone), upload = add documents (everyone but the auditor), manage = see, change and delete any document.
 * forms: view = see forms and their submissions, manage = build, publish and delete forms.
 * appointments: view = see your own (or everyone's with company scope), create = book one, manage = move or cancel anyone's.
 */
export const permissions: {
  modules: Record<string, string[]>;
  grants: Record<string, Record<string, string[] | '*'>>;
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;
} = {
  modules: { library: ['view', 'upload', 'manage'], forms: ['view', 'manage'], appointments: ['view', 'create', 'manage'] },
  grants: Object.fromEntries(EVERYONE.map((k) => [k, {
    appointments: APPT_MANAGERS.includes(k) ? ['view', 'create', 'manage'] : k === 'auditor' ? ['view'] : ['view', 'create'],
    library: DOC_MANAGERS.includes(k) ? ['view', 'upload', 'manage'] : k === 'auditor' ? ['view'] : ['view', 'upload'],
    ...(BUILDERS.includes(k) ? { forms: ['view', 'manage'] } : ['auditor', 'customer_experience', 'finance_officer', 'sales_executive'].includes(k) ? { forms: ['view'] } : {}),
  }])),
  // Visibility of documents and forms is decided by the module itself (sharing, module), so the data scope is the whole company for these.
  scopes: Object.fromEntries(EVERYONE.map((k) => [k, { library: 'company', forms: 'company', appointments: APPT_MANAGERS.includes(k) ? 'company' : 'own' }])),
};
