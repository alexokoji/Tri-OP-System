import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../auth/decorators';
import { PolicyService } from '../rbac/policy.service';
import { ccfg } from './channels.config';
import { WhatsappService } from './whatsapp.service';
import { parseMeta, parseTwilio, verifyMeta, verifyTwilio } from './whatsapp.providers';

const uuid = z.string().uuid();
const values = z.record(z.string().max(64), z.string().max(500)).optional();
const category = z.enum(['utility', 'marketing', 'authentication']);
const language = z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'Use a language code such as en or en_US');
class SendDto extends createZodDto(z.object({ client_id: uuid.optional(), realtor_id: uuid.optional(), text: z.string().max(4000).optional(), template_id: uuid.optional(), params: values })
  .refine((v) => !!v.client_id !== !!v.realtor_id, 'Give a client_id or a realtor_id, not both')) {}
class PreferenceDto extends createZodDto(z.object({ client_id: uuid.optional(), realtor_id: uuid.optional(), opted_out: z.boolean() }).refine((v) => !!v.client_id !== !!v.realtor_id, 'Give a client_id or a realtor_id, not both')) {}
class BulkDto extends createZodDto(z.object({ template_id: uuid, params: values, stage: z.string().max(40).optional(), batch: z.string().max(80).optional(), source: z.string().max(40).optional(), realtor_ids: z.array(uuid).max(2000).optional() })) {}
class TestDto extends createZodDto(z.object({ to: z.string().min(5).max(40), template_id: uuid.optional(), params: values })) {}
class TemplateDto extends createZodDto(z.object({ title: z.string().min(2).max(80), name: z.string().max(100).optional(), language: language.optional(), category: category.optional(), body: z.string().min(1).max(1024), examples: z.record(z.string().max(64), z.string().max(200)).optional() })) {}
class TemplatePatchDto extends createZodDto(z.object({ title: z.string().min(2).max(80), category, body: z.string().min(1).max(1024), examples: z.record(z.string().max(64), z.string().max(200)) }).partial()) {}
class DecisionDto extends createZodDto(z.object({ status: z.enum(['approved', 'rejected', 'disabled']), reason: z.string().max(300).optional(), provider_template_id: z.string().max(200).optional() })) {}
class OptoutDto extends createZodDto(z.object({ address: z.string().min(5).max(40) })) {}
class AssignDto extends createZodDto(z.object({ client_id: uuid.optional(), realtor_id: uuid.optional(), lead_id: uuid.optional() })) {}
class SimulateDto extends createZodDto(z.object({ from: z.string().max(40).optional(), text: z.string().max(1000).optional(), message_id: uuid.optional(), status: z.enum(['delivered', 'read', 'failed']).optional() })) {}

/** In demo mode and tests (the memory and log drivers) the webhooks use these stand-in secrets, so they can be exercised without a real account. */
const dev = () => ['memory', 'log'].includes(ccfg.whatsappDriver);
export const webhookSecrets = {
  get metaAppSecret() { return ccfg.meta.appSecret || (dev() ? 'dev-whatsapp-app-secret' : ''); },
  get metaVerifyToken() { return ccfg.meta.verifyToken || (dev() ? 'dev-whatsapp-verify-token' : ''); },
  get twilioToken() { return ccfg.twilio.authToken || (dev() ? 'dev-whatsapp-twilio-token' : ''); },
};

@ApiTags('Channels: WhatsApp') @Controller()
export class WhatsappController {
  constructor(private svc: WhatsappService, private db: DbService, private policy: PolicyService) {}

  private async companyOf(code?: string): Promise<string | null> {
    if (!code) return null;
    return (await this.db.system(`SELECT id FROM companies WHERE lower(code) = lower($1)`, [code])).rows[0]?.id ?? null;
  }

  // ───────── The providers call these (no sign-in; the signature is the proof) ─────────

  /** Meta checks the address once with a GET carrying hub.verify_token and expects hub.challenge back. */
  @Public() @NoTx() @Get('integrations/whatsapp/meta')
  verify(@Query() q: Record<string, string>) {
    const token = webhookSecrets.metaVerifyToken;
    if (!token) throw new ServiceUnavailableException('WhatsApp (Meta) is not set up: set WHATSAPP_META_VERIFY_TOKEN');
    if (q['hub.mode'] !== 'subscribe' || q['hub.verify_token'] !== token) throw new ForbiddenException('Verification failed');
    return q['hub.challenge'] ?? '';
  }

  /** Replies and delivery reports from Meta's Cloud API, signed with the app secret (`X-Hub-Signature-256`). */
  @Public() @NoTx() @Post('integrations/whatsapp/meta') @HttpCode(200)
  async meta(@Req() req: any, @Query('company') company?: string) {
    const secret = webhookSecrets.metaAppSecret;
    if (!secret) throw new ServiceUnavailableException('WhatsApp (Meta) is not set up: set WHATSAPP_META_APP_SECRET');
    const raw: Buffer | string = req.rawBody ?? JSON.stringify(req.body ?? {});
    if (!verifyMeta(secret, raw, req.headers['x-hub-signature-256'])) throw new UnauthorizedException('Bad signature');
    return this.handle('meta', parseMeta(req.body), await this.companyOf(company));
  }

  /** Replies and delivery reports from Twilio, signed with the account's auth token (`X-Twilio-Signature`). */
  @Public() @NoTx() @Post('integrations/whatsapp/twilio') @HttpCode(200)
  async twilio(@Req() req: any, @Query('company') company?: string) {
    const token = webhookSecrets.twilioToken;
    if (!token) throw new ServiceUnavailableException('WhatsApp (Twilio) is not set up: set TWILIO_AUTH_TOKEN');
    const url = (ccfg.publicUrl || `${req.protocol}://${req.get('host')}`) + req.originalUrl;
    if (!verifyTwilio(token, url, req.body ?? {}, req.headers['x-twilio-signature'])) throw new UnauthorizedException('Bad signature');
    return this.handle('twilio', parseTwilio(req.body), await this.companyOf(company));
  }

  private async handle(provider: string, ev: ReturnType<typeof parseMeta>, companyId: string | null) {
    const statuses = await this.svc.applyStatuses(provider, ev.statuses);
    const messages = await this.svc.receive(provider, ev.messages, { companyId });
    return { statuses, messages };
  }

  // ───────── Staff: the conversation on a record ─────────

  private canPickTemplates(u: AuthUser) {
    return this.policy.can(u, 'crm', 'view') || this.policy.can(u, 'realtors', 'message') || this.policy.can(u, 'admin', 'manage_settings');
  }

  /** Templates to choose from when sending. Approved ones only, unless the person administers the integration. */
  @ApiBearerAuth() @Get('channels/whatsapp/templates')
  async templates(@CurrentUser() u: AuthUser, @Query('all') all?: string) {
    if (!this.canPickTemplates(u)) throw new ForbiddenException('Missing permission crm.view or realtors.message');
    return { data: await this.svc.templates(all === 'true' && this.policy.can(u, 'admin', 'manage_settings')) };
  }

  @ApiBearerAuth() @Get('channels/whatsapp/conversation')
  conversation(@CurrentUser() u: AuthUser, @Query('client_id') client_id?: string, @Query('realtor_id') realtor_id?: string) {
    return this.svc.conversation(u, { client_id, realtor_id });
  }

  /** Sends a WhatsApp message to a client (needs crm.edit) or a realtor (needs realtors.message). It is logged on the record. */
  @ApiBearerAuth() @Post('channels/whatsapp/send')
  send(@CurrentUser() u: AuthUser, @Body() dto: SendDto) { return dto.client_id ? this.svc.sendToClient(u, dto) : this.svc.sendToRealtor(u, dto); }

  @ApiBearerAuth() @Put('channels/whatsapp/preference')
  preference(@CurrentUser() u: AuthUser, @Body() dto: PreferenceDto) { return this.svc.setPreference(u, dto); }

  /** RLT-07: a template message to a stage, batch or source of realtors. */
  @ApiBearerAuth() @Post('channels/whatsapp/realtors/bulk') @Can('realtors', 'message')
  bulk(@CurrentUser() u: AuthUser, @Body() dto: BulkDto) { return this.svc.bulkToRealtors(u, dto); }

  // ───────── Administration (admin.manage_settings) ─────────

  @ApiBearerAuth() @Get('admin/channels/whatsapp/status') @Can('admin', 'manage_settings')
  status() { return this.svc.status(); }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/test') @Can('admin', 'manage_settings')
  test(@CurrentUser() u: AuthUser, @Body() dto: TestDto) { return this.svc.sendTest(u, dto); }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/templates') @Can('admin', 'manage_settings')
  createTemplate(@CurrentUser() u: AuthUser, @Body() dto: TemplateDto) { return this.svc.createTemplate(u, dto); }

  @ApiBearerAuth() @Patch('admin/channels/whatsapp/templates/:id') @Can('admin', 'manage_settings')
  updateTemplate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TemplatePatchDto) { return this.svc.updateTemplate(u, id, dto); }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/templates/:id/submit') @Can('admin', 'manage_settings')
  submitTemplate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.submitTemplate(u, id); }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/templates/:id/sync') @Can('admin', 'manage_settings')
  syncTemplate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.syncTemplate(u, id); }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/templates/:id/decision') @Can('admin', 'manage_settings')
  decide(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto) { return this.svc.decideTemplate(u, id, dto); }

  @ApiBearerAuth() @Get('admin/channels/whatsapp/optouts') @Can('admin', 'manage_settings')
  async optouts() { return { data: await this.svc.optouts() }; }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/optouts') @Can('admin', 'manage_settings')
  addOptout(@CurrentUser() u: AuthUser, @Body() dto: OptoutDto) { return this.svc.addOptout(u, dto.address); }

  @ApiBearerAuth() @Delete('admin/channels/whatsapp/optouts/:id') @Can('admin', 'manage_settings')
  removeOptout(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.removeOptout(u, id); }

  @ApiBearerAuth() @Get('admin/channels/whatsapp/inbound') @Can('admin', 'manage_settings')
  async inbound(@Query() q: Record<string, string>) { return { data: await this.svc.inbound(q) }; }

  @ApiBearerAuth() @Post('admin/channels/whatsapp/inbound/:id/assign') @Can('admin', 'manage_settings')
  assign(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignDto) { return this.svc.assignInbound(u, id, dto); }

  /** Demo mode and tests only (in-memory driver): pretend a reply or a delivery report arrived. */
  @ApiBearerAuth() @NoTx() @Post('admin/channels/whatsapp/simulate') @Can('admin', 'manage_settings') @HttpCode(200)
  simulate(@CurrentUser() u: AuthUser, @Body() dto: SimulateDto) { return this.svc.simulate(u, dto); }
}
