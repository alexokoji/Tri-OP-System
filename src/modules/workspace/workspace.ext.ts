import { AppointmentsController } from './appointments.controller';
import { AppointmentsBackground, AppointmentsService } from './appointments.service';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { ApiKeysService } from './api-keys.service';
import { CatalogService } from './catalog.service';
import { FormPageController, FormsController } from './forms.controller';
import { InspectionCodesService } from './inspection-codes.service';
import { IntegrationsAdminController } from './integrations-admin.controller';
import { PublicApiController } from './public-api.controller';
import { PublicApiWritesController } from './public-api-writes.controller';
import { ReferralService } from './referral.service';
import { WebhooksService } from './webhooks.service';
import { FormsService } from './forms.service';

/** What the workspace area adds to the application (registered through src/ext/workspace.ts). */
export const controllers: any[] = [AppointmentsController, DocumentsController, FormsController, FormPageController, IntegrationsAdminController, PublicApiController, PublicApiWritesController];
export const providers: any[] = [ReferralService, AppointmentsService, AppointmentsBackground, DocumentsService, FormsService, ApiKeysService, WebhooksService, CatalogService, InspectionCodesService];
