import { Module, OnModuleInit } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';
import { AllExceptionsFilter } from './common/errors.filter';
import { DbService } from './db/db.service';
import { migrate } from './db/migrate';
import { TriPayController } from './integrations/tripay/tripay.controller';
import { TriPayIngestService } from './integrations/tripay/tripay.service';
import { TriPaySettingsService } from './integrations/tripay/tripay-settings.service';
import { TriPayPullService } from './integrations/tripay/tripay-pull.service';
import { CrmController } from './modules/crm/crm.controller';
import { CrmService } from './modules/crm/crm.service';
import { DashboardsController } from './modules/dashboards/dashboards.controller';
import { FinanceController } from './modules/finance/finance.controller';
import { FinanceService } from './modules/finance/finance.service';
import { LedgerService } from './modules/finance/ledger.service';
import { CxController } from './modules/cx/cx.controller';
import { CxService } from './modules/cx/cx.service';
import { CxRelationshipController } from './modules/cx/relationship.controller';
import { CxRelationshipBackground, CxRelationshipService } from './modules/cx/relationship.service';
import { MilestonesService } from './modules/cx/milestones.service';
import { AttendanceService } from './modules/hr/attendance.service';
import { HrController } from './modules/hr/hr.controller';
import { HrService } from './modules/hr/hr.service';
import { LeaveService } from './modules/hr/leave.service';
import { EmploymentService } from './modules/hr/employment.service';
import { EmploymentController } from './modules/hr/employment.controller';
import { LoansService } from './modules/hr/loans.service';
import { LoansController } from './modules/hr/loans.controller';
import { PayrollService } from './modules/hr/payroll.service';
import { InventoryController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { RealtorsController } from './modules/realtors/realtors.controller';
import { RealtorsService } from './modules/realtors/realtors.service';
import { PerformanceController } from './modules/performance/performance.controller';
import { PerformanceService } from './modules/performance/performance.service';
import { ReportingController } from './modules/reporting/reporting.controller';
import { ReportingService } from './modules/reporting/reporting.service';
import { LearningController } from './modules/learning/learning.controller';
import { LearningService } from './modules/learning/learning.service';
import { AssessmentsService } from './modules/learning/assessments.service';
import { ChatController } from './modules/chat/chat.controller';
import { ChatService } from './modules/chat/chat.service';
import { FilesController } from './platform/files/files.controller';
import { FilesService } from './platform/files/files.service';
import { StorageService } from './platform/storage/storage.service';
import { MessagingController } from './platform/messaging/messaging.controller';
import { MessagingService } from './platform/messaging/messaging.service';
import { TasksController } from './modules/tasks/tasks.controller';
import { OpsController } from './modules/ops/ops.controller';
import { ProjectsController } from './modules/ops/projects.controller';
import { ProjectsService } from './modules/ops/projects.service';
import { RecurringService } from './modules/ops/recurring.service';
import { TasksService } from './modules/ops/tasks.service';
import { TimeService } from './modules/ops/time.service';
import { AdminController } from './platform/admin/admin.controller';
import { UserPurgeController } from './platform/admin/user-purge.controller';
import { UserPurgeService } from './platform/admin/user-purge.service';
import { DataEraseController } from './platform/admin/data-erase.controller';
import { DataEraseService } from './platform/admin/data-erase.service';
import { ProvisioningService } from './platform/admin/provisioning.service';
import { ApprovalsController } from './platform/approvals/approvals.controller';
import { ApprovalsService } from './platform/approvals/approvals.service';
import { AuditController } from './platform/audit/audit.controller';
import { AuditService } from './platform/audit/audit.service';
import { UiController } from './platform/ui.controller';
import { AuthController } from './platform/auth/auth.controller';
import { AuthGuard } from './platform/auth/auth.guard';
import { AuthService } from './platform/auth/auth.service';
import { TenantInterceptor } from './platform/auth/tenant.interceptor';
import { JobsService } from './platform/jobs/jobs.service';
import { NotificationsController, NotificationsService } from './platform/notifications/notifications.service';
import { NumberingService } from './platform/numbering.service';
import { HttpTriPayClient, MockTriPayClient, OutboxService } from './platform/outbox/outbox.service';
import { PolicyService } from './platform/rbac/policy.service';
import { PreviewController } from './platform/preview.controller';
import { PublicController } from './platform/public.controller';
import { DirectoryController } from './platform/directory.controller';
import { ReceivablesService } from './modules/accounting/receivables.service';
import * as extFinance from './ext/finance';
import * as extAccounting from './ext/accounting';
import * as extInventory from './ext/inventory';
import * as extPlatform from './ext/platform';
import * as extPeople from './ext/people';
import * as extGrowth from './ext/growth';
import * as extMarketing from './ext/marketing';
import * as extZoho from './ext/zoho';
import * as extChannels from './ext/channels';
import * as extWorkspace from './ext/workspace';
import * as extMail from './ext/mail';

@Module({
  controllers: [
    ...extFinance.controllers, ...extAccounting.controllers, ...extInventory.controllers, ...extPlatform.controllers, ...extPeople.controllers, ...extGrowth.controllers, ...extMarketing.controllers, ...extZoho.controllers, ...extChannels.controllers, ...extWorkspace.controllers, ...extMail.controllers,
    PreviewController, PublicController, DirectoryController, UiController, AuthController, AdminController, UserPurgeController, DataEraseController, AuditController, ApprovalsController, NotificationsController,
    InventoryController, CrmController, FinanceController, TasksController, ProjectsController, OpsController, PerformanceController, ReportingController, LearningController, ChatController, FilesController, MessagingController, DashboardsController, RealtorsController, HrController, EmploymentController, LoansController, CxController, CxRelationshipController, TriPayController,
  ],
  providers: [
    ...extFinance.providers, ...extAccounting.providers, ...extInventory.providers, ...extPlatform.providers, ...extPeople.providers, ...extGrowth.providers, ...extMarketing.providers, ...extZoho.providers, ...extChannels.providers, ...extWorkspace.providers, ...extMail.providers,
    DbService, ReceivablesService, AuthService, PolicyService, AuditService, NumberingService, NotificationsService, HttpTriPayClient, MockTriPayClient, OutboxService,
    ApprovalsService, ProvisioningService, UserPurgeService, DataEraseService, JobsService, TriPayPullService, InventoryService, LedgerService, FinanceService, CrmService, RealtorsService, PerformanceService, ReportingService, LearningService, AssessmentsService, ChatService, FilesService, StorageService, MessagingService, TasksService, ProjectsService, RecurringService, TimeService, CxService, CxRelationshipService, CxRelationshipBackground, MilestonesService, HrService, LeaveService, EmploymentService, LoansService, AttendanceService, PayrollService, TriPayIngestService, TriPaySettingsService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantInterceptor },
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements OnModuleInit {
  constructor(private db: DbService, private prov: ProvisioningService) {}
  async onModuleInit() {
    await this.db.init();
    await migrate(this.db);
    // Existing companies pick up the default grants of modules added since they were set up
    const companies = (await this.db.system<{ id: string }>(`SELECT id FROM companies`)).rows;
    for (const c of companies) await this.db.runInTenant(c.id, undefined, () => this.prov.grantNewModules());
  }
}
