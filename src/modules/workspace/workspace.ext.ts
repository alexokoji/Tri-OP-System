import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { ApiKeysService } from './api-keys.service';
import { FormsController } from './forms.controller';
import { IntegrationsAdminController } from './integrations-admin.controller';
import { PublicApiController } from './public-api.controller';
import { WebhooksService } from './webhooks.service';
import { FormsService } from './forms.service';

/** What the workspace area adds to the application (registered through src/ext/workspace.ts). */
export const controllers: any[] = [DocumentsController, FormsController, IntegrationsAdminController, PublicApiController];
export const providers: any[] = [DocumentsService, FormsService, ApiKeysService, WebhooksService];
