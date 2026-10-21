import { AppraisalsController } from '../modules/performance/appraisals.controller';
import { AppraisalsService } from '../modules/performance/appraisals.service';
import { DigestController } from '../modules/reporting/digest.controller';
import { DigestService } from '../modules/reporting/digest.service';
import { LearningExtrasController } from '../modules/learning/lnd-extras.controller';
import { LearningExtrasService } from '../modules/learning/lnd-extras.service';
import { ChatExtrasController } from '../modules/chat/chat-extras.controller';
import { SlackImportService } from '../modules/chat/slack-import.service';
import { GrowthSeed } from '../seed/growth.seed';

/** Extra controllers and providers for the growth area. Each is added to the application in app.module.ts. */
export const controllers: any[] = [AppraisalsController, DigestController, LearningExtrasController, ChatExtrasController];
export const providers: any[] = [AppraisalsService, DigestService, LearningExtrasService, SlackImportService, GrowthSeed];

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
