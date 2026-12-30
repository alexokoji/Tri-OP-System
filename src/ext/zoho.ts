/**
 * Workspace: the company's Zoho WorkDrive inside Tri-OP (browse, upload, download, share, organise). Same arrangement as the other area extensions
 * (see growth.ts): the lists are filled the first time they are read, to avoid the import cycle with the permission catalog.
 */
export const controllers: any[] = [];
export const providers: any[] = [];
let filled = false;
function fill() {
  if (filled) return;
  filled = true;
  /* eslint-disable @typescript-eslint/no-var-requires */
  controllers.push(require('../modules/zoho/zoho.controller').ZohoController);
  providers.push(require('../modules/zoho/zoho.service').ZohoService, require('../modules/zoho/workspace-access.service').WorkspaceAccessService);
}
for (const list of [controllers, providers]) {
  const inOrder = Array.prototype[Symbol.iterator];
  Object.defineProperty(list, Symbol.iterator, { value: function (this: any[]) { fill(); return inOrder.call(this); } });
}

/** Everyone connected to the one company drive sees all of it, so access is given to the roles that work with company files; others can be added in Admin → Roles. */
const WORKERS = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'head_of_department', 'finance_officer', 'sales_manager', 'property_manager', 'customer_experience_lead', 'hr_officer', 'project_manager', 'marketing_manager', 'realtors_development'];
const MANAGERS = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'head_of_department', 'marketing_manager'];

export const permissions: {
  modules: Record<string, string[]>;
  grants: Record<string, Record<string, string[] | '*'>>;
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;
} = {
  modules: { workspace: ['view', 'upload', 'manage', 'connect'] },
  grants: Object.fromEntries(WORKERS.map((r) => [r, { workspace: r === 'super_admin' ? ['view', 'upload', 'manage', 'connect'] : MANAGERS.includes(r) ? ['view', 'upload', 'manage'] : ['view', 'upload'] }])),
  scopes: Object.fromEntries(WORKERS.map((r) => [r, { workspace: 'company' as const }])),
};
