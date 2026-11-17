import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { TriPayIngestService } from '../../integrations/tripay/tripay.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx } from '../../platform/auth/decorators';
import { OutboxService } from '../../platform/outbox/outbox.service';
import { EstatePlansService } from './estate-plans.service';
import { LayoutService } from './layout.service';

const planShape = z.object({
  plan_ref: z.string().min(1).max(60), name: z.string().min(1).max(80), months: z.number().int().min(0).max(120),
  deposit_pct: z.number().min(0).max(100).optional(), uplift_pct: z.number().min(0).max(1000).optional(), active: z.boolean().optional(),
});
class SyncDto extends createZodDto(z.object({
  prices: z.array(z.object({ size_sqm: z.number().positive(), price_kobo: z.number().int().min(0) })).min(1).optional(),
  plans: z.array(planShape).min(1).optional(),
})) {}
class LayoutDto extends createZodDto(z.object({ file: z.string().min(6) })) {}
class GalleryDto extends createZodDto(z.object({ file: z.string().min(6), caption: z.string().max(200).optional() })) {}
class PositionDto extends createZodDto(z.object({ x: z.number().min(0).max(100).nullable(), y: z.number().min(0).max(100).nullable() })) {}

/** INV-05 (plans and prices synced from Tri-Pay) and INV-06 (survey plan layout map). */
@ApiTags('Inventory') @ApiBearerAuth() @Controller()
export class InventoryPlansController {
  constructor(private db: DbService, private plans: EstatePlansService, private layout: LayoutService, private ingest: TriPayIngestService, private outbox: OutboxService, private audit: AuditService) {}

  /** The estate's payment-plan templates and price list as last synced from Tri-Pay (read-only in Tri-OP). */
  @Get('estates/:id/plans') @Can('inventory', 'view')
  async estatePlans(@Param('id') id: string) {
    return { ...(await this.plans.forEstate(id)), sync_mode: cfg.demoMode ? 'simulated' : 'request' };
  }

  /**
   * Brings the estate's plans and prices up to date. Tri-Pay owns both and pushes them as signed events. In the preview (demo mode) the
   * values given here are played back through the same inbound path as a real event; on a live system this only asks Tri-Pay to push.
   */
  @NoTx() @Post('estates/:id/tripay-sync') @Can('inventory', 'edit')
  async sync(@Param('id') id: string, @Body() dto: SyncDto, @CurrentUser() u: AuthUser) {
    const ctx = await this.db.runInTenant(u.companyId, u.id, async () => {
      const estate = await this.db.one(`SELECT id, code, name, tripay_estate_ref FROM estates WHERE id = $1`, [id]);
      if (!estate) throw new NotFoundException('Estate not found');
      const co = await this.db.one(`SELECT code FROM companies WHERE id = $1`, [this.db.companyId]);
      if (!cfg.demoMode) {
        await this.outbox.enqueue('estate.sync_requested', { estate_ref: estate.tripay_estate_ref ?? estate.code, estate: estate.name }, `estate.sync_requested:${estate.id}:${Date.now()}`);
        await this.audit.record({ action: 'estate.sync_requested', entity: 'estate', entityId: estate.id });
      }
      return { estate, company: co!.code };
    });
    if (!cfg.demoMode) return { mode: 'requested', message: 'Tri-Pay has been asked to send the latest plans and prices. They appear here when it replies.' };
    if (!dto.prices && !dto.plans) throw new BadRequestException('Give the prices or plans to send');
    const ref = ctx.estate.tripay_estate_ref ?? ctx.estate.code;
    const events: { type: string; status: string }[] = [];
    const send = async (type: string, data: object) => { const r = await this.ingest.ingest({ event_id: randomUUID(), type, company_code: ctx.company, data }); events.push({ type, status: r.status }); };
    if (dto.plans) await send('plan.template.synced', { estate_ref: ref, plans: dto.plans });
    if (dto.prices) await send('estate.prices.synced', { estate_ref: ref, prices: dto.prices });
    return { mode: 'simulated', events };
  }

  @Get('estates/:id/layout') @Can('inventory', 'view')
  layoutOf(@Param('id') id: string) { return this.layout.get(id); }

  /** Sets the survey plan: upload the image with POST /files, then pass its `file:` reference here. */
  @Put('estates/:id/layout') @Can('inventory', 'edit')
  setLayout(@Param('id') id: string, @Body() dto: LayoutDto, @CurrentUser() u: AuthUser) { return this.layout.setImage(id, dto.file, u); }

  @Delete('estates/:id/layout') @Can('inventory', 'edit')
  clearLayout(@Param('id') id: string) { return this.layout.clear(id); }

  /** Adds a picture to the estate's website gallery: upload it with POST /files, then pass its `file:` reference. */
  @Put('estates/:id/gallery') @Can('inventory', 'edit')
  addGallery(@Param('id') id: string, @Body() dto: GalleryDto, @CurrentUser() u: AuthUser) { return this.layout.addGalleryImage(id, dto.file, dto.caption, u); }

  @Delete('estates/:id/gallery/:fileId') @Can('inventory', 'edit')
  removeGallery(@Param('id') id: string, @Param('fileId') fileId: string) { return this.layout.removeGalleryImage(id, fileId); }

  /** Places a plot on the survey plan (x and y are percent of the image), or removes its marker with nulls. */
  @Put('plots/:id/position') @Can('inventory', 'edit')
  place(@Param('id') id: string, @Body() dto: PositionDto) { return this.layout.place(id, dto.x, dto.y); }
}
