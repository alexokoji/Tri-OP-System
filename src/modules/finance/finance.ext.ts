import { BudgetsController, CollectionsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';
import { CollectionsService } from './collections.service';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

/** What the finance area adds to the application (registered through src/ext/finance.ts). */
export const controllers: any[] = [InvoicesController, BudgetsController, CollectionsController];
export const providers: any[] = [InvoicesService, BudgetsService, CollectionsService];
