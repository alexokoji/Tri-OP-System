import { DashboardsSchedulesModuleParts } from '../modules/dashboards/schedules.parts';
import { LookupsController, LookupsService } from '../platform/admin/lookups.controller';
import { NumberingAdmin, NumberingController } from '../platform/admin/numbering.controller';
import { ApiTokensController, ApiTokensService } from '../platform/admin/tokens.controller';
import { DataController } from '../platform/data/data.controller';
import { ExportService } from '../platform/data/export.service';
import { ImportService } from '../platform/data/import.service';
import { MaintenanceService } from '../platform/data/maintenance.service';
import { MigrationService } from '../platform/data/migration.service';
import { DocumentsController } from '../platform/documents/documents.controller';
import { DocumentsService } from '../platform/documents/documents.service';
import { PlatformSeedService } from '../seed/platform.seed';

/** Extra controllers and providers for the platform area. Each is added to the application in app.module.ts. */
export const controllers: any[] = [DocumentsController, NumberingController, LookupsController, ApiTokensController, DataController, ...DashboardsSchedulesModuleParts.controllers];
export const providers: any[] = [
  DocumentsService, NumberingAdmin, LookupsService, ApiTokensService, ImportService, ExportService, MaintenanceService, MigrationService, PlatformSeedService,
  ...DashboardsSchedulesModuleParts.providers,
];

const DATA_ALL = ['export', 'import', 'migrate', 'integrity', 'bin', 'merge', 'backup'];

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  modules: {
    documents: ['view', 'issue', 'templates', 'void'],
    scheduled_reports: ['view', 'manage'],
    data: DATA_ALL,
  },
  grants: {
    super_admin: { documents: ['view', 'templates', 'void'], scheduled_reports: ['view', 'manage'], data: DATA_ALL },
    group_executive: { documents: ['view'], scheduled_reports: ['view', 'manage'], data: ['export', 'integrity'] },
    company_executive: { documents: ['view'], scheduled_reports: ['view', 'manage'], data: ['export', 'integrity'] },
    operations_director: { documents: ['view', 'issue'], scheduled_reports: ['view'] },
    auditor: { documents: ['view'], data: ['export', 'integrity'] },
    finance_officer: { documents: ['view', 'issue'] },
    sales_manager: { documents: ['view', 'issue'] },
    sales_executive: { documents: ['view', 'issue'] },
    property_manager: { documents: ['view', 'issue'] },
    customer_experience: { documents: ['view', 'issue'] },
    customer_experience_lead: { documents: ['view', 'issue'] },
  },
  scopes: {
    sales_manager: { documents: 'team' },
    sales_executive: { documents: 'own' },
  },
};
