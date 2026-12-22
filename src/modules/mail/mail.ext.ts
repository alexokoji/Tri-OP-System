import { MailController } from './mail.controller';
import { MailBackground, MailService } from './mail.service';

/** What the mail area adds to the application (registered through src/ext/mail.ts). */
export const controllers: any[] = [MailController];
export const providers: any[] = [MailService, MailBackground];
