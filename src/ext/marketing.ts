/**
 * Marketing: campaigns, spend, tracking links, content calendar, audiences and broadcasts, tied to leads, sales and revenue.
 * Same arrangement as the other area extensions (see growth.ts): the lists are filled the first time they are read, to avoid the import cycle with the
 * permission catalog.
 */
export const controllers: any[] = [];
export const providers: any[] = [];
let filled = false;
function fill() {
  if (filled) return;
  filled = true;
  /* eslint-disable @typescript-eslint/no-var-requires */
  controllers.push(require('../modules/marketing/marketing.controller').MarketingController, require('../modules/marketing/marketing-public.controller').MarketingPublicController);
  providers.push(require('../modules/marketing/marketing.service').MarketingService, require('../modules/marketing/lead-capture.service').LeadCaptureService, require('../modules/marketing/ad-platforms.service').AdPlatformsService);
}
for (const list of [controllers, providers]) {
  const inOrder = Array.prototype[Symbol.iterator];
  Object.defineProperty(list, Symbol.iterator, { value: function (this: any[]) { fill(); return inOrder.call(this); } });
}

const ROLES = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'head_of_department', 'finance_officer', 'sales_manager', 'sales_executive', 'property_manager', 'customer_experience', 'customer_experience_lead', 'hr_officer', 'project_manager', 'tarp_admin', 'realtors_development', 'auditor', 'staff', 'marketing_manager'];
const ALL = ['view', 'create', 'edit', 'delete', 'spend', 'broadcast', 'export'];

export const permissions: {
  modules: Record<string, string[]>;
  grants: Record<string, Record<string, string[] | '*'>>;
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;
} = {
  modules: { marketing: ALL },
  grants: Object.fromEntries(ROLES.map((r) => {
    const g: Record<string, string[]> =
      r === 'super_admin' || r === 'marketing_manager' ? { marketing: ALL }
      : r === 'head_of_department' ? { marketing: ['view', 'create', 'edit', 'spend', 'export'] }
      : ['group_executive', 'company_executive', 'operations_director', 'finance_officer', 'auditor'].includes(r) ? { marketing: ['view', 'export'] }
      : ['sales_manager', 'sales_executive', 'tarp_admin', 'realtors_development', 'customer_experience', 'customer_experience_lead', 'project_manager'].includes(r) ? { marketing: ['view'] }
      : {};
    return [r, g];
  })),
  scopes: Object.fromEntries(ROLES.map((r) => [r, { marketing: 'company' as const }])),
};
