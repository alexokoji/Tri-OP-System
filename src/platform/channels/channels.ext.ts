import { CallsController } from './calls.controller';
import { CallsService } from './calls.service';
import { LinkedDocsController } from './linked-docs.controller';
import { LinkedDocsService } from './linked-docs.service';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';
import { ChannelsSeed } from '../../seed/channels.seed';

/** What the channels area adds to the application (registered through src/ext/channels.ts). */
export const controllers: any[] = [WhatsappController, LinkedDocsController, CallsController];
export const providers: any[] = [WhatsappService, LinkedDocsService, CallsService, ChannelsSeed];
