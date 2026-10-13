import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { Can, NoTx, Public } from '../auth/decorators';
import { DeliveryEvent, MessagingService } from './messaging.service';

class TestDto extends createZodDto(z.object({ channel: z.enum(['email', 'sms']), to: z.string().min(5).max(200) })) {}
class SuppressDto extends createZodDto(z.object({ channel: z.enum(['email', 'sms']), address: z.string().min(5).max(200) })) {}

function checkToken(token?: string) {
  const a = Buffer.from(token ?? ''), b = Buffer.from(cfg.messagingWebhookSecret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Bad token');
}

/** What each provider's delivery report means, in our terms. The shapes follow each provider's documentation. */
export const parsers: Record<string, (body: any) => DeliveryEvent[]> = {
  sendgrid: (body) => (Array.isArray(body) ? body : []).flatMap((e: any): DeliveryEvent[] => {
    const id = String(e.sg_message_id ?? '');
    if (!id) return [];
    switch (e.event) {
      case 'delivered': return [{ id, kind: 'delivered' }];
      case 'bounce': return [{ id, kind: e.type === 'blocked' ? 'bounced_soft' : 'bounced_hard', detail: String(e.reason ?? e.status ?? 'Bounced') }];
      case 'dropped': return [{ id, kind: 'bounced_hard', detail: String(e.reason ?? 'Dropped') }];
      case 'spamreport': return [{ id, kind: 'complaint' }];
      case 'unsubscribe': case 'group_unsubscribe': return [{ id, kind: 'unsubscribe' }];
      default: return [];
    }
  }),
  twilio: (b) => {
    const id = String(b?.MessageSid ?? b?.SmsSid ?? '');
    if (!id) return [];
    const s = String(b.MessageStatus ?? b.SmsStatus ?? '');
    return s === 'delivered' ? [{ id, kind: 'delivered' }] : s === 'failed' || s === 'undelivered' ? [{ id, kind: 'failed', detail: `Twilio error ${b.ErrorCode ?? 'unknown'}` }] : [];
  },
  africastalking: (b) => {
    const id = String(b?.id ?? '');
    if (!id) return [];
    const s = String(b.status ?? '');
    return s === 'Success' ? [{ id, kind: 'delivered' }] : ['Failed', 'Rejected', 'AbsentSubscriber', 'InvalidPhoneNumber'].includes(s) ? [{ id, kind: 'failed', detail: String(b.failureReason ?? s) }] : [];
  },
};

@ApiTags('Messaging') @Controller()
export class MessagingController {
  constructor(private svc: MessagingService) {}

  /** Delivery reports from a provider. Configure the provider's webhook as `.../integrations/messaging/events/<provider>?token=<MESSAGING_WEBHOOK_SECRET>`. */
  @Public() @NoTx() @Post('integrations/messaging/events/:provider') @HttpCode(200)
  async events(@Param('provider') provider: string, @Query('token') token: string, @Req() req: any) {
    checkToken(token);
    const parse = parsers[provider];
    if (!parse) return { matched: 0, ignored: 0 };
    return this.svc.applyEvents(provider, parse(req.body));
  }

  @ApiBearerAuth() @Get('admin/messaging/status') @Can('admin', 'manage_settings')
  status() { return this.svc.status(); }

  @ApiBearerAuth() @Get('admin/messaging/messages') @Can('admin', 'manage_settings')
  async messages(@Query() q: Record<string, string>) { return { data: await this.svc.messages(q) }; }

  /** Sends one message now, to check the provider is set up. */
  @ApiBearerAuth() @Post('admin/messaging/test') @Can('admin', 'manage_settings')
  test(@Body() dto: TestDto) { return this.svc.sendTest(dto.channel, dto.to); }

  @ApiBearerAuth() @Post('admin/messaging/messages/:id/retry') @Can('admin', 'manage_settings')
  retry(@Param('id', ParseUUIDPipe) id: string) { return this.svc.retry(id); }

  @ApiBearerAuth() @Get('admin/messaging/suppressions') @Can('admin', 'manage_settings')
  async suppressions() { return { data: await this.svc.suppressions() }; }

  @ApiBearerAuth() @Post('admin/messaging/suppressions') @Can('admin', 'manage_settings')
  suppress(@Body() dto: SuppressDto) { return this.svc.suppress(dto.channel, dto.address); }

  @ApiBearerAuth() @Delete('admin/messaging/suppressions/:id') @Can('admin', 'manage_settings')
  unsuppress(@Param('id', ParseUUIDPipe) id: string) { return this.svc.unsuppress(id); }
}
