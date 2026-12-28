import { Body, Controller, Delete, ForbiddenException, Get, Headers, HttpCode, NotFoundException, Post, Put, Query, Req, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { MockTriPayClient } from '../../platform/outbox/outbox.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { TriPayIngestService } from './tripay.service';
import { TriPaySettingsService, triPayDiag } from './tripay-settings.service';
import { TriPayPullService } from './tripay-pull.service';
import { ReferralService } from '../../modules/workspace/referral.service';
import { RealtorsService } from '../../modules/realtors/realtors.service';

export function signTriPay(ts: string, rawBody: string) {
  return createHmac('sha256', cfg.tripayWebhookSecret).update(`${ts}.${rawBody}`).digest('hex');
}

class TriPaySettingsDto extends createZodDto(z.object({
  base_url: z.string().max(300).optional(), referral_url: z.string().max(400).optional(), checkout_url: z.string().max(400).optional(),
  api_key: z.string().max(500).optional(), clear_api_key: z.boolean().optional(), webhook_secret: z.string().max(200).optional(), generate_webhook_secret: z.boolean().optional(),
})) {}
class PullPathsDto extends createZodDto(z.object({ payments: z.string().max(300).optional(), purchases: z.string().max(300).optional() })) {}
class TriPayTestDto extends createZodDto(z.object({ code: z.string().trim().min(1).max(40) })) {}
const originOf = (req: any) => `${req.headers['x-forwarded-proto'] ?? req.protocol ?? 'https'}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;

class SimPlanDto extends createZodDto(z.object({ sale_ref: z.string(), months: z.number().int().min(1).max(36).default(6), first_due_in_days: z.number().int().default(30) })) {}
class SimPaymentDto extends createZodDto(z.object({ sale_ref: z.string(), amount_kobo: z.number().int().positive() })) {}
class SimConfirmDto extends createZodDto(z.object({ payment_id: z.string() })) {}
class SimRejectDto extends createZodDto(z.object({ payment_id: z.string(), reason: z.string().min(3, 'A reason is required') })) {}
class SimCommissionDto extends createZodDto(z.object({ sale_ref: z.string(), realtor_ref: z.string().default('TARP-DEMO-001'), amount_kobo: z.number().int().positive() })) {}

@ApiTags('Integrations: Tri-Pay') @Controller('integrations')
export class TriPayController {
  constructor(private ingest: TriPayIngestService, private db: DbService, private mock: MockTriPayClient, private policy: PolicyService, private settings: TriPaySettingsService, private pulls: TriPayPullService, private referrals: ReferralService, private realtors: RealtorsService) {}

  /** Integration staff, or Finance (who work the embedded Tri-Pay screens), may see the log and play Tri-Pay in demo mode. */
  private allow(user: AuthUser, integrations: string, finance: string) {
    if (!this.policy.can(user, 'integrations', integrations) && !this.policy.can(user, 'finance', finance)) {
      throw new ForbiddenException(`Missing permission integrations.${integrations} or finance.${finance}`);
    }
  }

  /** Signed, idempotent webhook. Signature = HMAC-SHA256(secret, `${timestamp}.${rawBody}`), 5-minute replay window. */
  @Public() @Post('tripay/webhooks') @HttpCode(200)
  async webhook(@Req() req: any, @Headers('x-tripay-timestamp') ts: string, @Headers('x-tripay-signature') sig: string) {
    const raw: string = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
    const reject = (reason: string, plain: string) => { triPayDiag.lastRejected = { at: new Date().toISOString(), reason: plain }; throw new UnauthorizedException(reason); };
    if (!ts || !sig) reject('Missing signature headers', 'An event arrived without the x-tripay-timestamp and x-tripay-signature headers.');
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) reject('Timestamp outside the allowed window', 'An event arrived with a timestamp more than 5 minutes away from now (the clocks differ, or it is an old event sent again).');
    const expected = Buffer.from(signTriPay(ts, raw), 'hex'), given = Buffer.from(sig, 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) reject('Bad signature', 'An event arrived with a signature that does not match. Tri-Pay and Tri-OP are not using the same webhook secret: make a new one here and give it to Tri-Pay.');
    return this.ingest.ingest(req.body);
  }

  /** Reads from Tri-Pay's API with the saved key: which lists it makes available, the pull itself, and what has been pulled. */
  @ApiBearerAuth() @Post('tripay/discover') @HttpCode(200) @Can('admin', 'manage_settings')
  discover() { return this.pulls.discover(); }
  @ApiBearerAuth() @Put('tripay/pull-paths') @Can('admin', 'manage_settings')
  pullPaths(@Body() dto: PullPathsDto) { return this.pulls.setPaths(dto); }
  @ApiBearerAuth() @Post('tripay/pull') @HttpCode(200) @Can('admin', 'manage_settings')
  pull() { return this.pulls.pull({ full: true }); }       // pressed by hand: read everything again, so nothing an earlier read missed stays missing
  @ApiBearerAuth() @Post('tripay/apply-payments') @HttpCode(200) @Can('admin', 'manage_settings')
  applyPayments() { return this.pulls.applyPaidPayments(); }
  @ApiBearerAuth() @Get('tripay/pulled')
  async pulled(@CurrentUser() u: AuthUser, @Query('kind') kind?: string, @Query('bucket') bucket?: string) { this.allow(u, 'view', 'view'); await this.pulls.freshen(); return this.pulls.list({ kind, bucket }); }

  /** The Tri-Pay connection entered in the Admin console. Keys are never returned. */
  @ApiBearerAuth() @Get('tripay/settings') @Can('admin', 'manage_settings')
  getSettings(@Req() req: any) { return this.settings.view(originOf(req)); }

  /** Saves the connection. Send generate_webhook_secret to make a new secret: it is returned once, as new_webhook_secret. */
  @ApiBearerAuth() @Put('tripay/settings') @Can('admin', 'manage_settings')
  saveSettings(@Body() dto: TriPaySettingsDto, @Req() req: any) { return this.settings.save(dto, originOf(req)); }

  @ApiBearerAuth() @Delete('tripay/settings') @Can('admin', 'manage_settings')
  clearSettings(@Req() req: any) { return this.settings.clear(originOf(req)); }

  /** Tries the referral check with a real code, to see whether Tri-Pay's answer (or Tri-OP's own list) accepts it. */
  @ApiBearerAuth() @Post('tripay/settings/test-referral') @Can('admin', 'manage_settings') @HttpCode(200)
  testReferral(@Body() dto: TriPayTestDto) { return this.referrals.check(dto.code); }

  /** Checks the address, the API key and whether Tri-Pay is up, without changing anything. */
  @ApiBearerAuth() @Post('tripay/settings/test') @Can('admin', 'manage_settings') @HttpCode(200)
  testConnection() { return this.settings.test(); }

  /** Tells Tri-Pay about every realtor it has not been told about yet (realtors created before the connection was set up). Safe to press again. */
  @ApiBearerAuth() @Post('tripay/realtors/sync') @Can('admin', 'manage_settings') @HttpCode(200)
  syncRealtors() { return this.realtors.announceAllToTriPay(); }

  @ApiBearerAuth() @Get('outbox')
  async outbox(@CurrentUser() u: AuthUser) {
    this.allow(u, 'view', 'view');
    return { data: await this.db.rows(`SELECT id, topic, idempotency_key, status, attempts, last_error, created_at, sent_at, payload FROM outbox ORDER BY id DESC LIMIT 100`) };
  }

  @ApiBearerAuth() @Get('inbound')
  async inbound(@CurrentUser() u: AuthUser) {
    this.allow(u, 'view', 'view');
    return { data: await this.db.rows(`SELECT id, event_id, type, status, error, received_at, processed_at, payload FROM inbound_events ORDER BY id DESC LIMIT 100`) };
  }

  // ───────── Preview-only Tri-Pay simulator (DEMO_MODE=true) ─────────
  /** Builds an event inside the caller's tenant, then ingests it through the same path as the real webhook. */
  private async simulate(user: AuthUser, type: string, build: () => Promise<any>) {
    if (!cfg.demoMode) throw new NotFoundException();
    this.allow(user, 'manage', 'confirm');
    const { code, data } = await this.db.runInTenant(user.companyId, user.id, async () => {
      const co = await this.db.one(`SELECT code FROM companies WHERE id = $1`, [this.db.companyId]);
      return { code: co!.code, data: await build() };
    });
    return this.ingest.ingest({ event_id: randomUUID(), type, company_code: code, data });
  }

  @ApiBearerAuth() @Get('tripay-mock/received') @Can('integrations', 'view')
  mockReceived() { return { note: 'Messages the preview Tri-Pay stub received from Tri-OP (demo mode)', data: [...this.mock.received].reverse() }; }

  @ApiBearerAuth() @NoTx() @Post('tripay-mock/plan')
  simPlan(@Body() dto: SimPlanDto, @CurrentUser() u: AuthUser) {
    return this.simulate(u, 'plan.published', async () => {
      const sale = await this.db.one(`SELECT price_kobo FROM sales WHERE sale_no = $1`, [dto.sale_ref]);
      if (!sale) throw new NotFoundException('Unknown sale');
      const per = Math.floor(sale.price_kobo / dto.months), installments: { due_date: string; amount_kobo: number }[] = [];
      for (let i = 0; i < dto.months; i++) {
        const d = new Date(Date.now() + (dto.first_due_in_days + i * 30) * 864e5).toISOString().slice(0, 10);
        installments.push({ due_date: d, amount_kobo: i === dto.months - 1 ? sale.price_kobo - per * (dto.months - 1) : per });
      }
      return { sale_ref: dto.sale_ref, installments, tripay_ref: `TP-${dto.sale_ref}` };
    });
  }

  @ApiBearerAuth() @NoTx() @Post('tripay-mock/payment')
  simPayment(@Body() dto: SimPaymentDto, @CurrentUser() u: AuthUser) {
    return this.simulate(u, 'payment.pending', async () => ({
      payment_id: `TP-PAY-${randomUUID().slice(0, 8)}`, sale_ref: dto.sale_ref, amount_kobo: dto.amount_kobo, proof_url: 'https://example.invalid/proof.jpg',
    }));
  }

  @ApiBearerAuth() @NoTx() @Post('tripay-mock/confirm')
  simConfirm(@Body() dto: SimConfirmDto, @CurrentUser() u: AuthUser) {
    return this.simulate(u, 'payment.confirmed', async () => {
      const pay = await this.db.one(`SELECT cp.*, s.sale_no FROM client_payments cp JOIN sales s ON s.id = cp.sale_id WHERE cp.external_ref = $1`, [dto.payment_id]);
      if (!pay) throw new NotFoundException('Unknown payment');
      return { payment_id: dto.payment_id, sale_ref: pay.sale_no, amount_kobo: pay.amount_kobo, receipt_ref: `RCT-${randomUUID().slice(0, 8).toUpperCase()}` };
    });
  }

  @ApiBearerAuth() @NoTx() @Post('tripay-mock/reject')
  simReject(@Body() dto: SimRejectDto, @CurrentUser() u: AuthUser) {
    return this.simulate(u, 'payment.rejected', async () => ({ payment_id: dto.payment_id, reason: dto.reason }));
  }

  @ApiBearerAuth() @NoTx() @Post('tripay-mock/commission')
  simCommission(@Body() dto: SimCommissionDto, @CurrentUser() u: AuthUser) {
    return this.simulate(u, 'commission.approved', async () => ({
      commission_id: `COM-${randomUUID().slice(0, 8)}`, sale_ref: dto.sale_ref, realtor_ref: dto.realtor_ref, amount_kobo: dto.amount_kobo, approved_by: 'operations_director',
    }));
  }
}
