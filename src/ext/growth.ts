/**
 * Extra controllers and providers for the growth area. Each is added to the application in app.module.ts.
 *
 * The permission catalog imports this file, and the services need the permission service, which imports the catalog. Importing the
 * services here at the top would therefore make that cycle fail at start-up (their injected types would still be undefined). The lists
 * are filled the first time they are read, which is when app.module spreads them, after everything else has loaded.
 */
export const controllers: any[] = [];
export const providers: any[] = [];
let filled = false;
function fill() {
  if (filled) return;
  filled = true;
  /* eslint-disable @typescript-eslint/no-var-requires */
  controllers.push(
    require('../modules/performance/appraisals.controller').AppraisalsController, require('../modules/reporting/digest.controller').DigestController,
    require('../modules/learning/lnd-extras.controller').LearningExtrasController, require('../modules/chat/chat-extras.controller').ChatExtrasController);
  providers.push(
    require('../modules/performance/appraisals.service').AppraisalsService, require('../modules/reporting/digest.service').DigestService,
    require('../modules/learning/lnd-extras.service').LearningExtrasService, require('../modules/chat/slack-import.service').SlackImportService, require('../seed/growth.seed').GrowthSeed);
}
for (const list of [controllers, providers]) {
  const inOrder = Array.prototype[Symbol.iterator];
  Object.defineProperty(list, Symbol.iterator, { value: function (this: any[]) { fill(); return inOrder.call(this); } });
}

const ALL_ROLES = ['super_admin', 'group_executive', 'company_executive', 'operations_director', 'head_of_department', 'finance_officer', 'sales_manager', 'sales_executive', 'property_manager', 'customer_experience', 'customer_experience_lead', 'hr_officer', 'project_manager', 'tarp_admin', 'realtors_development', 'auditor', 'staff'];
/** Roles that read every appraisal; everyone else sees their own and those of the people they manage. */
const WIDE_APPRAISALS = ['group_executive', 'company_executive', 'operations_director', 'hr_officer', 'auditor'];

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  modules: {
    // PRF-03: everyone takes part in an appraisal; HR starts and closes cycles; HR and executives calibrate
    appraisals: ['view', 'manage', 'calibrate'],
    // RPT-04: the executive weekly digest
    digest: ['view', 'manage'],
  },
  grants: Object.fromEntries(ALL_ROLES.map((r) => {
    const g: Record<string, string[]> = { appraisals: r === 'hr_officer' ? ['view', 'manage', 'calibrate'] : ['group_executive', 'company_executive'].includes(r) ? ['view', 'calibrate'] : ['view'] };
    if (['group_executive', 'company_executive', 'operations_director', 'auditor', 'hr_officer'].includes(r)) g.digest = r === 'auditor' || r === 'hr_officer' ? ['view'] : ['view', 'manage'];
    // IT manages learning, so it can also open it; the auditor reads it, as everything else
    if (r === 'super_admin') g.learning = ['view', 'results', 'manage'];
    if (r === 'auditor') { g.learning = ['view', 'results']; g.performance = ['view']; }
    return [r, g];
  })),
  scopes: Object.fromEntries(ALL_ROLES.map((r) => [r, { appraisals: WIDE_APPRAISALS.includes(r) ? 'company' as const : 'own' as const }])),
};
