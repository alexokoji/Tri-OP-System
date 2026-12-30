import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { AdPlatformsService } from './ad-platforms.service';
import { LeadCaptureService } from './lead-capture.service';
import { MarketingService } from './marketing.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const OBJECTIVES = ['leads', 'sales', 'awareness', 'events', 'retention', 'recruitment'] as const;
const STATUSES = ['draft', 'planned', 'active', 'paused', 'completed', 'cancelled'] as const;
const CONTENT_TYPES = ['post', 'reel', 'video', 'email', 'sms', 'whatsapp', 'flyer', 'billboard', 'radio', 'blog', 'event', 'other'] as const;
const CONTENT_STATUSES = ['idea', 'drafting', 'review', 'approved', 'scheduled', 'published', 'cancelled'] as const;

const campaignFields = {
  name: z.string().trim().min(2).max(160), objective: z.enum(OBJECTIVES), status: z.enum(STATUSES), start_date: date, end_date: date, budget_kobo: z.number().int().min(0),
  goal_leads: z.number().int().min(0), goal_sales_kobo: z.number().int().min(0), estate_id: z.string().uuid(), owner_id: z.string().uuid(), audience: z.string().max(2000),
  landing_url: z.string().url().max(500), description: z.string().max(10000), tags: z.array(z.string().trim().min(1).max(40)).max(20), code: z.string().max(24),
};
class CampaignDto extends createZodDto(z.object({ ...campaignFields }).partial({ objective: true, status: true, start_date: true, end_date: true, budget_kobo: true, goal_leads: true, goal_sales_kobo: true, estate_id: true, owner_id: true, audience: true, landing_url: true, description: true, tags: true, code: true })) {}
class CampaignPatchDto extends createZodDto(z.object({
  ...campaignFields, start_date: date.nullable(), end_date: date.nullable(), goal_leads: z.number().int().min(0).nullable(), goal_sales_kobo: z.number().int().min(0).nullable(), estate_id: z.string().uuid().nullable(),
  owner_id: z.string().uuid().nullable(), audience: z.string().max(2000).nullable(), landing_url: z.string().url().max(500).nullable(), description: z.string().max(10000).nullable(),
}).partial()) {}
class StatusDto extends createZodDto(z.object({ status: z.enum(STATUSES) })) {}
class ArchiveDto extends createZodDto(z.object({ archived: z.boolean() })) {}
class SpendDto extends createZodDto(z.object({ campaign_id: z.string().uuid(), spend_date: date.optional(), channel: z.string().trim().min(2).max(60), vendor: z.string().max(120).optional(), description: z.string().max(500).optional(), amount_kobo: z.number().int().min(1), reference: z.string().max(80).optional() })) {}
class SpendPatchDto extends createZodDto(z.object({ spend_date: date, channel: z.string().trim().min(2).max(60), vendor: z.string().max(120).nullable(), description: z.string().max(500).nullable(), amount_kobo: z.number().int().min(1), reference: z.string().max(80).nullable() }).partial()) {}
class MetaDto extends createZodDto(z.object({ ad_account_id: z.string().trim().min(5).max(30), access_token: z.string().trim().min(20).max(1000), fx_rate: z.number().positive().max(100000).optional() })) {}
class SyncDto extends createZodDto(z.object({ days: z.number().int().min(1).max(365).optional() })) {}
class StatDto extends createZodDto(z.object({ campaign_id: z.string().uuid(), platform: z.string().trim().min(1).max(40), day: date.optional(), impressions: z.number().int().min(0).optional(), reach: z.number().int().min(0).optional(), clicks: z.number().int().min(0).optional(), leads: z.number().int().min(0).optional() })) {}
class LinkMetaDto extends createZodDto(z.object({ ext_campaign_id: z.string().trim().min(1).max(40), campaign_id: z.string().uuid() })) {}
class CsvDto extends createZodDto(z.object({ csv: z.string().min(10).max(2_000_000) })) {}
class LinkDto extends createZodDto(z.object({ campaign_id: z.string().uuid().optional(), recruit_campaign_id: z.string().uuid().optional(), creative_id: z.string().uuid().optional(), name: z.string().trim().min(2).max(120), channel: z.string().trim().min(2).max(60), destination_url: z.string().url().max(500).optional(), utm_source: z.string().max(60).optional(), utm_medium: z.string().max(60).optional(), utm_content: z.string().max(100).optional() })) {}
const CREATIVE_TYPES = ['video', 'reel', 'graphic', 'carousel', 'story', 'text', 'audio', 'other'] as const;
class GenerateDto extends createZodDto(z.object({ campaign_id: z.string().uuid().optional(), recruit_campaign_id: z.string().uuid().optional(), creative_id: z.string().uuid().optional(), creative: z.object({ name: z.string().trim().min(2).max(120), type: z.enum(CREATIVE_TYPES).optional(), notes: z.string().max(1000).optional() }).optional(), channels: z.array(z.string().trim().min(2).max(60)).min(1).max(15), destination_url: z.string().url().max(500).optional() })) {}
class CreativeDto extends createZodDto(z.object({ campaign_id: z.string().uuid().optional(), recruit_campaign_id: z.string().uuid().optional(), name: z.string().trim().min(2).max(120), type: z.enum(CREATIVE_TYPES).optional(), notes: z.string().max(1000).optional() })) {}
class CreativePatchDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(120), type: z.enum(CREATIVE_TYPES), notes: z.string().max(1000).nullable(), active: z.boolean() }).partial()) {}
class LinkPatchDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(120), channel: z.string().trim().min(2).max(60), destination_url: z.string().url().max(500), utm_source: z.string().max(60).nullable(), utm_medium: z.string().max(60).nullable(), utm_content: z.string().max(100).nullable(), active: z.boolean() }).partial()) {}
const contentFields = { campaign_id: z.string().uuid(), title: z.string().trim().min(2).max(200), type: z.enum(CONTENT_TYPES), channel: z.string().max(60), status: z.enum(CONTENT_STATUSES), scheduled_for: date, owner_id: z.string().uuid(), url: z.string().url().max(500), body: z.string().max(20000), notes: z.string().max(5000) };
class ContentDto extends createZodDto(z.object(contentFields).partial({ campaign_id: true, type: true, channel: true, status: true, scheduled_for: true, owner_id: true, url: true, body: true, notes: true })) {}
class ContentPatchDto extends createZodDto(z.object({ ...contentFields, campaign_id: z.string().uuid().nullable(), channel: z.string().max(60).nullable(), scheduled_for: date.nullable(), url: z.string().url().max(500).nullable(), body: z.string().max(20000).nullable(), notes: z.string().max(5000).nullable() }).partial()) {}
const filters = z.object({
  stages: z.array(z.string().max(40)).max(30).optional(), sources: z.array(z.string().max(40)).max(30).optional(), campaign_ids: z.array(z.string().uuid()).max(50).optional(), interest: z.string().max(100).optional(),
  created_from: date.optional(), created_to: date.optional(), assigned_to: z.string().uuid().optional(), estate_ids: z.array(z.string().uuid()).max(50).optional(), with_balance: z.boolean().optional(), has_sale: z.boolean().optional(),
});
class AudienceDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(120), kind: z.enum(['leads', 'clients']), filters: filters.default({}) })) {}
class AudiencePatchDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(120), filters }).partial()) {}
class PreviewDto extends createZodDto(z.object({ kind: z.enum(['leads', 'clients']), filters: filters.default({}) })) {}
class BroadcastDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(160), channel: z.enum(['email', 'sms']), subject: z.string().max(200).optional(), body: z.string().min(2).max(5000), campaign_id: z.string().uuid().optional(), audience_id: z.string().uuid() })) {}

@ApiTags('Marketing') @ApiBearerAuth() @Controller('marketing')
export class MarketingController {
  constructor(private svc: MarketingService, private capture: LeadCaptureService, private ads: AdPlatformsService) {}

  // Lead capture: the address landing pages post to
  @Get('capture') @Can('marketing', 'view')
  captureInfo() { return this.capture.info(); }
  @Post('capture/rotate') @Can('marketing', 'edit')
  rotateKey() { return this.capture.rotate().then(() => this.capture.info()); }
  @Post('capture/test') @Can('marketing', 'create')
  captureTest() { return this.capture.test(); }
  @Post('capture/clear-tests') @Can('marketing', 'create')
  clearTests() { return this.capture.clearTest(); }

  // Ad platforms: what Meta, Google, TikTok and the rest report, next to what Tri-OP sees
  @Get('platforms') @Can('marketing', 'view')
  async platforms(@Query('campaign_id') campaignId?: string, @Query('from') from?: string, @Query('to') to?: string) {
    const [status, by, unmatched, recent] = await Promise.all([this.ads.status(), this.ads.byPlatform(campaignId, from, to), this.ads.unmatched(), this.ads.recent()]);
    return { ...status, by_platform: by, unmatched: unmatched.map((u: any) => ({ ...u, spend_kobo: Number(u.spend_kobo), impressions: Number(u.impressions), clicks: Number(u.clicks) })), recent };
  }
  @Post('platforms/meta/connect') @Can('marketing', 'edit')
  connectMeta(@Body() dto: MetaDto, @CurrentUser() u: AuthUser) { return this.ads.connectMeta(dto, u.id); }
  @Post('platforms/meta/disconnect') @Can('marketing', 'edit')
  disconnectMeta(@CurrentUser() u: AuthUser) { return this.ads.disconnectMeta(u.id); }
  @Post('platforms/meta/sync') @Can('marketing', 'spend')
  syncMeta(@Body() dto: SyncDto) { return this.ads.syncMeta(dto.days ?? 30); }
  @Post('platforms/meta/link') @Can('marketing', 'spend')
  linkMeta(@Body() dto: LinkMetaDto, @CurrentUser() u: AuthUser) { return this.ads.link(dto.ext_campaign_id, dto.campaign_id, u.id); }
  @Post('platforms/stats') @Can('marketing', 'spend')
  addStat(@Body() dto: StatDto, @CurrentUser() u: AuthUser) { return this.ads.addManual(dto as any, u.id); }
  @Post('platforms/import') @Can('marketing', 'spend')
  importStats(@Body() dto: CsvDto, @CurrentUser() u: AuthUser) { return this.ads.importCsv(dto.csv, u.id); }
  @Delete('platforms/stats/:id') @Can('marketing', 'spend')
  removeStat(@Param('id', ParseUUIDPipe) id: string) { return this.ads.remove(id); }

  @Get('overview') @Can('marketing', 'view')
  overview(@Query('months') months?: string) { return this.svc.overview(months ? Number(months) : 6); }

  // Campaigns
  @Get('campaigns') @Can('marketing', 'view')
  campaigns(@Query() q: { status?: string; objective?: string; q?: string; archived?: string }) { return this.svc.listCampaigns({ ...q, archived: q.archived === 'true' || q.archived === '1' }); }
  @Post('campaigns') @Can('marketing', 'create')
  createCampaign(@Body() dto: CampaignDto, @CurrentUser() u: AuthUser) { return this.svc.createCampaign(dto as any, u.id); }
  @Get('campaigns/:id') @Can('marketing', 'view')
  campaign(@Param('id', ParseUUIDPipe) id: string) { return this.svc.getCampaign(id); }
  @Patch('campaigns/:id') @Can('marketing', 'edit')
  updateCampaign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CampaignPatchDto) { return this.svc.updateCampaign(id, dto as any); }
  @Post('campaigns/:id/status') @Can('marketing', 'edit')
  status(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) { return this.svc.setStatus(id, dto.status); }
  @Post('campaigns/:id/duplicate') @Can('marketing', 'create')
  duplicate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.duplicate(id, u.id); }
  @Post('campaigns/:id/archive') @Can('marketing', 'edit')
  archive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ArchiveDto) { return this.svc.archive(id, dto.archived); }
  @Delete('campaigns/:id') @Can('marketing', 'delete')
  removeCampaign(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeCampaign(id); }

  // Spend
  @Get('spend') @Can('marketing', 'view')
  spend(@Query() q: { campaign_id?: string; from?: string; to?: string; channel?: string }) { return this.svc.listSpend(q); }
  @Post('spend') @Can('marketing', 'spend')
  addSpend(@Body() dto: SpendDto, @CurrentUser() u: AuthUser) { return this.svc.addSpend(dto as any, u.id); }
  @Post('spend/import') @Can('marketing', 'spend')
  importSpend(@Body() dto: CsvDto, @CurrentUser() u: AuthUser) { return this.svc.importSpend(dto.csv, u.id); }
  @Patch('spend/:id') @Can('marketing', 'spend')
  updateSpend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SpendPatchDto) { return this.svc.updateSpend(id, dto as any); }
  @Delete('spend/:id') @Can('marketing', 'spend')
  removeSpend(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeSpend(id); }

  // Tracking links
  @Get('links') @Can('marketing', 'view')
  links(@Query() q: { campaign_id?: string; recruit_campaign_id?: string; creative_id?: string }) { return this.svc.listLinks(q); }
  @Post('links') @Can('marketing', 'create')
  createLink(@Body() dto: LinkDto, @CurrentUser() u: AuthUser) { return this.svc.createLink(dto as any, u.id); }
  @Post('links/generate') @Can('marketing', 'create')
  generateLinks(@Body() dto: GenerateDto, @CurrentUser() u: AuthUser) { return this.svc.createLinks(dto as any, u.id); }

  // Ad creatives
  @Get('creatives') @Can('marketing', 'view')
  creatives(@Query() q: { campaign_id?: string; recruit_campaign_id?: string }) { return this.svc.creatives(q); }
  @Post('creatives') @Can('marketing', 'create')
  createCreative(@Body() dto: CreativeDto, @CurrentUser() u: AuthUser) { return this.svc.createCreative(dto as any, u.id); }
  @Patch('creatives/:id') @Can('marketing', 'edit')
  updateCreative(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreativePatchDto) { return this.svc.updateCreative(id, dto as any); }
  @Delete('creatives/:id') @Can('marketing', 'delete')
  removeCreative(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeCreative(id); }

  @Get('links/:id/stats') @Can('marketing', 'view')
  linkStats(@Param('id', ParseUUIDPipe) id: string) { return this.svc.linkStats(id); }
  @Patch('links/:id') @Can('marketing', 'edit')
  updateLink(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkPatchDto) { return this.svc.updateLink(id, dto as any); }
  @Delete('links/:id') @Can('marketing', 'delete')
  removeLink(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeLink(id); }

  // Content calendar
  @Get('content') @Can('marketing', 'view')
  content(@Query() q: { campaign_id?: string; status?: string; from?: string; to?: string }) { return this.svc.listContent(q); }
  @Post('content') @Can('marketing', 'create')
  createContent(@Body() dto: ContentDto, @CurrentUser() u: AuthUser) { return this.svc.createContent(dto as any, u.id); }
  @Patch('content/:id') @Can('marketing', 'edit')
  updateContent(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ContentPatchDto) { return this.svc.updateContent(id, dto as any); }
  @Delete('content/:id') @Can('marketing', 'edit')
  removeContent(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeContent(id); }

  // Audiences and broadcasts
  @Get('audiences') @Can('marketing', 'view')
  audiences() { return this.svc.listAudiences(); }
  @Post('audiences/preview') @Can('marketing', 'view')
  preview(@Body() dto: PreviewDto) { return this.svc.previewAudience(dto.kind, dto.filters as any); }
  @Post('audiences') @Can('marketing', 'create')
  createAudience(@Body() dto: AudienceDto, @CurrentUser() u: AuthUser) { return this.svc.createAudience(dto as any, u.id); }
  @Put('audiences/:id') @Can('marketing', 'edit')
  updateAudience(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AudiencePatchDto) { return this.svc.updateAudience(id, dto as any); }
  @Delete('audiences/:id') @Can('marketing', 'edit')
  removeAudience(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeAudience(id); }
  @Get('broadcasts') @Can('marketing', 'view')
  broadcasts() { return this.svc.listBroadcasts(); }
  @Post('broadcasts') @Can('marketing', 'broadcast')
  createBroadcast(@Body() dto: BroadcastDto, @CurrentUser() u: AuthUser) { return this.svc.createBroadcast(dto as any, u.id); }
  @Post('broadcasts/:id/send') @Can('marketing', 'broadcast')
  sendBroadcast(@Param('id', ParseUUIDPipe) id: string) { return this.svc.sendBroadcast(id); }
  @Delete('broadcasts/:id') @Can('marketing', 'broadcast')
  removeBroadcast(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeBroadcast(id); }
}
