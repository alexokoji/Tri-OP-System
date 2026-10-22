import { DashboardsSchedulesModuleParts } from '../modules/dashboards/schedules.parts';
import { LookupsController, LookupsService, SharedSettingsController } from '../platform/admin/lookups.controller';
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

import { controllers, providers } from './platform';

/**
 * The platform area's controllers and providers. They are added to the arrays exported by ./platform from here, and this file is loaded
 * by modules/dashboards/dashboards.controller.ts, because ./platform is imported by the permission catalog and importing these classes
 * from there would create a circular import.
 */
controllers.push(DocumentsController, NumberingController, LookupsController, SharedSettingsController, ApiTokensController, DataController, ...DashboardsSchedulesModuleParts.controllers);
providers.push(
  DocumentsService, NumberingAdmin, LookupsService, ApiTokensService, ImportService, ExportService, MaintenanceService, MigrationService, PlatformSeedService,
  ...DashboardsSchedulesModuleParts.providers,
);
