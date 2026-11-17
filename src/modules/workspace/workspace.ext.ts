import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { FormsController } from './forms.controller';
import { FormsService } from './forms.service';

/** What the workspace area adds to the application (registered through src/ext/workspace.ts). */
export const controllers: any[] = [DocumentsController, FormsController];
export const providers: any[] = [DocumentsService, FormsService];
