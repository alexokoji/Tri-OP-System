import { APP_INTERCEPTOR } from '@nestjs/core';
import { AccountingController } from '../modules/accounting/accounting.controller';
import { AssetsService } from '../modules/accounting/assets.service';
import { BankService } from '../modules/accounting/bank.service';
import { CloseService } from '../modules/accounting/close.service';
import { AccountingDemoInterceptor } from '../modules/accounting/demo.interceptor';
import { PayablesService } from '../modules/accounting/payables.service';
import { PayrollJournalService } from '../modules/accounting/payroll-journal.service';
import { AccountingSetupService } from '../modules/accounting/setup.service';
import { StatementsService } from '../modules/accounting/statements.service';
import { TaxService } from '../modules/accounting/tax.service';
import { AccountingSeedService } from '../seed/accounting.seed';

/** Extra controllers and providers for the accounting area. Each is added to the application in app.module.ts. */
export const controllers: any[] = [AccountingController];
export const providers: any[] = [
  AccountingSetupService, PayablesService, BankService, StatementsService, CloseService, TaxService, PayrollJournalService, AssetsService, AccountingSeedService,
  // Listed here, ahead of the tenant interceptor, so the demo seed runs before a request's transaction opens
  { provide: APP_INTERCEPTOR, useClass: AccountingDemoInterceptor },
];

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
