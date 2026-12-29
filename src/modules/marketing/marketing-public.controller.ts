import { Controller, Get, Headers, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { NoTx, Public } from '../../platform/auth/decorators';
import { MarketingService } from './marketing.service';

/** The short tracking link a campaign hands out: /m/<code>. It counts the visit and sends the visitor on to the campaign's page. */
@ApiTags('Marketing') @Controller()
export class MarketingPublicController {
  constructor(private svc: MarketingService) {}

  @Public() @NoTx() @Get('m/:code')
  async follow(@Param('code') code: string, @Headers('referer') referrer: string, @Headers('user-agent') ua: string, @Res() res: Response) {
    const to = await this.svc.followLink(code, referrer ?? null, ua ?? null).catch(() => null);
    if (!to) return res.status(404).set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).send('This link is not active.');
    return res.status(302).set({ Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
  }
}
