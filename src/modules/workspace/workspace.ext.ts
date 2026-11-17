import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

/** What the workspace area adds to the application (registered through src/ext/workspace.ts). */
export const controllers: any[] = [DocumentsController];
export const providers: any[] = [DocumentsService];
