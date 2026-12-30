import { BadRequestException, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { NoTx, Public } from '../../platform/auth/decorators';
import { DbService } from '../../db/db.service';
import { LeadCaptureService } from './lead-capture.service';
import { MarketingService } from './marketing.service';

/** The body as text, up to 32 KB: a text/plain POST is not read by the JSON parser, and the same route also takes application/json. */
async function bodyOf(req: any): Promise<any> {
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) return req.body;
  const text: string = await new Promise((resolve, reject) => { let n = 0; const parts: Buffer[] = []; req.on('data', (c: Buffer) => { n += c.length; if (n > 32 * 1024) { reject(new BadRequestException('That is too large')); req.destroy(); } else parts.push(c); }); req.on('end', () => resolve(Buffer.concat(parts).toString('utf8'))); req.on('error', reject); });
  if (!text.trim()) throw new BadRequestException('Send the lead as JSON in the body');
  try { const j = JSON.parse(text); if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('x'); return j; } catch { throw new BadRequestException('The body must be one JSON object, for example {"id":"abc","name":"Ada"}'); }
}

/** The short tracking link a campaign hands out: /m/<code>. It counts the visit and sends the visitor on to the campaign's page. */
@ApiTags('Marketing') @Controller()
export class MarketingPublicController {
  constructor(private svc: MarketingService, private capture: LeadCaptureService, private db: DbService) {}

  @Public() @NoTx() @Get('m/:code')
  async follow(@Param('code') code: string, @Headers('referer') referrer: string, @Headers('user-agent') ua: string, @Res() res: Response) {
    const to = await this.svc.followLink(code, referrer ?? null, ua ?? null).catch(() => null);
    if (!to) return res.status(404).set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).send('This link is not active.');
    return res.status(302).set({ Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
  }

  /**
   * Leads from a landing page or form. Send a POST whose body is JSON, sent as plain text (Content-Type: text/plain), so the browser needs no CORS set-up.
   * The same id sent again updates that lead. The key in the address is the company's capture key (Marketing, Lead capture).
   */
  @Public() @NoTx() @Post('public/marketing/leads/:key') @HttpCode(200)
  async receive(@Param('key') key: string, @Req() req: any) {
    const companyId = await this.capture.company(key, String(req.ip ?? ''));
    const body = await bodyOf(req);
    return this.db.runInTenant(companyId, undefined, () => this.capture.receive(body));
  }
}
