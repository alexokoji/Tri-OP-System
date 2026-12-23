import { CxRelationshipService } from '../cx/relationship.service';
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Post, Patch, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { pageOf } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { sizeClass, standardBand } from './plot-size';
import { InventoryBackground } from './inventory-demo.service';
import { InventoryService, PLOT_TRANSITIONS } from './inventory.service';

const PLOT_STATUS = z.enum(['available', 'reserved', 'allocated', 'fully_paid', 'documented', 'withheld', 'revoked']);
const siteFields = { description: z.string().max(4000).nullable(), promo: z.string().max(300).nullable(), inspection_schedule: z.string().max(200).nullable(), title_type: z.string().max(100).nullable(), initial_deposit_kobo: z.number().int().min(0).nullable(), initial_deposit_pct: z.number().min(0).max(100).nullable(), website_visible: z.boolean() };
class EstateDto extends createZodDto(z.object({
  code: z.string().min(2).max(20), name: z.string().min(2), location: z.string().optional(), tripay_estate_ref: z.string().optional(), ...siteFields,
}).partial({ description: true, promo: true, inspection_schedule: true, title_type: true, initial_deposit_kobo: true, initial_deposit_pct: true, website_visible: true })) {}
class EstatePatchDto extends createZodDto(z.object({
  name: z.string().min(2), location: z.string(), status: z.enum(['active', 'closed']),
  code: z.string().min(2).max(20), tripay_estate_ref: z.string().max(100).nullable(), ...siteFields,
}).partial()) {}
class BlockDto extends createZodDto(z.object({ name: z.string().min(1).max(60) })) {}
const plotShape = z.object({
  plot_number: z.string().min(1), block_id: z.string().uuid().optional(), survey_number: z.string().optional(),
  size_sqm: z.number().positive(), title_type: z.string().optional(), property_type: z.string().default('land'),
  price_kobo: z.number().int().min(0),
});
class PlotDto extends createZodDto(plotShape) {}
class BulkPlotsDto extends createZodDto(z.object({ plots: z.array(plotShape).min(1).max(500) })) {}
class PlotPatchDto extends createZodDto(plotShape.partial().extend({ block_id: z.string().uuid().nullable().optional(), survey_number: z.string().nullable().optional(), title_type: z.string().nullable().optional() })) {}
class EstatePricesDto extends createZodDto(z.object({
  prices: z.array(z.object({ size_sqm: z.number().positive().max(1e7), price_kobo: z.number().int().min(0).max(1e15) })).min(1).max(30),
})) {}
class RemovePlotsDto extends createZodDto(z.object({ plot_ids: z.array(z.string().uuid()).min(1).max(500) })) {}
class StatusDto extends createZodDto(z.object({ status: PLOT_STATUS, reason: z.string().min(3, 'A reason is required') })) {}
class ReserveDto extends createZodDto(z.object({
  lead_id: z.string().uuid().optional(), client_id: z.string().uuid().optional(), days: z.number().int().min(1).max(90).optional(),
})) {}

@ApiTags('Inventory') @ApiBearerAuth() @Controller()
export class InventoryController {
  constructor(private db: DbService, private svc: InventoryService, private audit: AuditService, private bg: InventoryBackground, private cxRel: CxRelationshipService) {}

  @Get('estates') @Can('inventory', 'view')
  async estates() { await this.bg.ensureDemo(); return { data: await this.svc.estatesWithCounts() }; }

  @Post('estates') @Can('inventory', 'create')
  async createEstate(@Body() dto: EstateDto) {
    const row = await this.db.one(
      `INSERT INTO estates (company_id, code, name, location, tripay_estate_ref, description, promo, inspection_schedule, title_type, initial_deposit_kobo, website_visible, initial_deposit_pct) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [this.db.companyId, dto.code.toUpperCase(), dto.name, dto.location ?? null, dto.tripay_estate_ref ?? null, dto.description ?? null, dto.promo ?? null, dto.inspection_schedule ?? null, dto.title_type ?? null, dto.initial_deposit_kobo ?? null, dto.website_visible ?? true, dto.initial_deposit_pct ?? null]);
    await this.audit.record({ action: 'estate.created', entity: 'estate', entityId: row.id, after: row });
    return row;
  }

  @Get('estates/:id') @Can('inventory', 'view')
  async estate(@Param('id') id: string) {
    const e = await this.db.one(`SELECT * FROM estates WHERE id = $1`, [id]);
    if (!e) throw new NotFoundException('Estate not found');
    const blocks = await this.db.rows(`SELECT * FROM phases_blocks WHERE estate_id = $1 ORDER BY name`, [id]);
    return { ...e, blocks };
  }

  @Patch('estates/:id') @Can('inventory', 'edit')
  async patchEstate(@Param('id') id: string, @Body() dto: EstatePatchDto) {
    const before = await this.db.one(`SELECT * FROM estates WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Estate not found');
    const r = await this.db.attempt(() => this.db.one(
      `UPDATE estates SET name = coalesce($2, name), location = coalesce($3, location), status = coalesce($4, status), code = coalesce($5, code),
              tripay_estate_ref = CASE WHEN $6::boolean THEN $7 ELSE tripay_estate_ref END,
              description = CASE WHEN $8::boolean THEN $9 ELSE description END, promo = CASE WHEN $10::boolean THEN $11 ELSE promo END,
              inspection_schedule = CASE WHEN $12::boolean THEN $13 ELSE inspection_schedule END, title_type = CASE WHEN $14::boolean THEN $15 ELSE title_type END,
              initial_deposit_kobo = CASE WHEN $16::boolean THEN $17 ELSE initial_deposit_kobo END, website_visible = coalesce($18, website_visible), initial_deposit_pct = CASE WHEN $19::boolean THEN $20 ELSE initial_deposit_pct END WHERE id = $1 RETURNING *`,
      [id, dto.name ?? null, dto.location ?? null, dto.status ?? null, dto.code ? dto.code.toUpperCase() : null, dto.tripay_estate_ref !== undefined, dto.tripay_estate_ref ?? null,
        dto.description !== undefined, dto.description ?? null, dto.promo !== undefined, dto.promo ?? null, dto.inspection_schedule !== undefined, dto.inspection_schedule ?? null,
        dto.title_type !== undefined, dto.title_type ?? null, dto.initial_deposit_kobo !== undefined, dto.initial_deposit_kobo ?? null, dto.website_visible ?? null, dto.initial_deposit_pct !== undefined, dto.initial_deposit_pct ?? null]));
    if (!r.ok) throw new ConflictException('Another estate already uses that code');
    await this.audit.record({ action: 'estate.updated', entity: 'estate', entityId: id, before, after: r.value });
    return r.value;
  }

  /**
   * Removes an estate that was never used: its plots must have no sales, reservations, titles, inspections or status history.
   * Anything else is refused, because those records belong to the clients and the books; close the estate instead.
   */
  @Delete('estates/:id') @Can('inventory', 'delete')
  async deleteEstate(@Param('id') id: string) {
    const before = await this.db.one(`SELECT * FROM estates WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Estate not found');
    const r = await this.db.attempt(async () => {
      await this.db.query(`DELETE FROM plots WHERE estate_id = $1`, [id]);
      await this.db.query(`DELETE FROM phases_blocks WHERE estate_id = $1`, [id]);
      await this.db.query(`DELETE FROM estate_plans WHERE estate_id = $1`, [id]);
      await this.db.query(`DELETE FROM estate_prices WHERE estate_id = $1`, [id]);
      await this.db.query(`DELETE FROM estates WHERE id = $1`, [id]);
    });
    if (!r.ok) throw new ConflictException('This estate has plots with sales, reservations, titles, inspections or status history, so it cannot be deleted. Close the estate instead (Edit estate, then set it to Closed).');
    await this.audit.record({ action: 'estate.deleted', entity: 'estate', entityId: id, before });
    return { deleted: true };
  }

  @Post('estates/:id/blocks') @Can('inventory', 'create')
  async addBlock(@Param('id') id: string, @Body() dto: BlockDto) {
    if (!(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [id]))) throw new NotFoundException('Estate not found');
    const r = await this.db.attempt(() => this.db.one(`INSERT INTO phases_blocks (company_id, estate_id, name) VALUES ($1,$2,$3) RETURNING *`, [this.db.companyId, id, dto.name.trim()]));
    if (!r.ok) throw new ConflictException(`A block called "${dto.name.trim()}" already exists in this estate`);
    await this.audit.record({ action: 'block.created', entity: 'estate', entityId: id, meta: { name: dto.name.trim() } });
    return r.value;
  }

  @Patch('estates/:id/blocks/:blockId') @Can('inventory', 'edit')
  async renameBlock(@Param('id') id: string, @Param('blockId') blockId: string, @Body() dto: BlockDto) {
    const r = await this.db.attempt(() => this.db.one(`UPDATE phases_blocks SET name = $3 WHERE id = $2 AND estate_id = $1 RETURNING *`, [id, blockId, dto.name.trim()]));
    if (!r.ok) throw new ConflictException(`A block called "${dto.name.trim()}" already exists in this estate`);
    if (!r.value) throw new NotFoundException('Block not found');
    await this.audit.record({ action: 'block.renamed', entity: 'estate', entityId: id, meta: { block_id: blockId, name: dto.name.trim() } });
    return r.value;
  }

  /** Removing a block does not remove its plots: they stay in the estate with no block. */
  @Delete('estates/:id/blocks/:blockId') @Can('inventory', 'delete')
  async deleteBlock(@Param('id') id: string, @Param('blockId') blockId: string) {
    const b = await this.db.one<any>(`SELECT * FROM phases_blocks WHERE id = $2 AND estate_id = $1`, [id, blockId]);
    if (!b) throw new NotFoundException('Block not found');
    const moved = await this.db.rows(`UPDATE plots SET block_id = NULL WHERE block_id = $1 RETURNING id`, [blockId]);
    await this.db.query(`DELETE FROM phases_blocks WHERE id = $1`, [blockId]);
    await this.audit.record({ action: 'block.deleted', entity: 'estate', entityId: id, meta: { name: b.name, plots_unassigned: moved.length } });
    return { deleted: true, plots_unassigned: moved.length };
  }

  /** INV-06: colour-coded grid data: every plot with its status, plus counts per status. */
  /**
   * Sets the price for each plot size of an estate from Tri-Op itself (sizes not yet on the list are added). Plots still for sale follow the new price;
   * plots in a sale keep theirs, and so does every sale.
   */
  @Put('estates/:id/prices') @Can('inventory', 'edit')
  async setPrices(@Param('id') id: string, @Body() dto: EstatePricesDto, @CurrentUser() u: AuthUser) {
    if (!(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [id]))) throw new NotFoundException('Estate not found');
    if (new Set(dto.prices.map((p) => p.size_sqm)).size !== dto.prices.length) throw new BadRequestException('A size appears twice');
    let plotsUpdated = 0; const changes: any[] = [];
    for (const p of dto.prices) {
      const before: any = await this.db.one(`SELECT price_kobo FROM estate_prices WHERE estate_id = $1 AND size_sqm = $2`, [id, p.size_sqm]);
      await this.db.query(
        `INSERT INTO estate_prices (company_id, estate_id, size_sqm, price_kobo, synced_at) VALUES ($1,$2,$3,$4, now())
         ON CONFLICT (estate_id, size_sqm) DO UPDATE SET price_kobo = EXCLUDED.price_kobo, synced_at = now()`, [this.db.companyId, id, p.size_sqm, p.price_kobo]);
      if (!before || Number(before.price_kobo) !== p.price_kobo) changes.push({ size_sqm: p.size_sqm, from: before ? Number(before.price_kobo) : null, to: p.price_kobo });
      plotsUpdated += (await this.db.query(`UPDATE plots SET price_kobo = $3 WHERE estate_id = $1 AND size_sqm = $2 AND status IN ('available','reserved','withheld') AND price_kobo <> $3`, [id, p.size_sqm, p.price_kobo])).rowCount;
    }
    await this.db.query(`UPDATE estates SET prices_synced_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ action: 'estate.prices_edited', entity: 'estate', entityId: id, meta: { by: u.email, changes, plots_updated: plotsUpdated } });
    return { estate_id: id, changed: changes.length, plots_updated: plotsUpdated };
  }

  /** Removes several plots at once (to bring an estate down to the right number). Plots that were used are kept and reported back with the reason. */
  @Post('estates/:id/plots/remove') @Can('inventory', 'delete')
  async removePlots(@Param('id') id: string, @Body() dto: RemovePlotsDto) {
    if (!(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [id]))) throw new NotFoundException('Estate not found');
    const deleted: string[] = []; const kept: { plot_number: string; reason: string }[] = [];
    for (const pid of dto.plot_ids) {
      const before = await this.db.one<any>(`SELECT * FROM plots WHERE id = $1 AND estate_id = $2`, [pid, id]);
      if (!before) continue;
      const r = await this.db.attempt(() => this.db.query(`DELETE FROM plots WHERE id = $1`, [pid]));
      if (r.ok) { deleted.push(before.plot_number); await this.audit.record({ action: 'plot.deleted', entity: 'plot', entityId: pid, before }); }
      else kept.push({ plot_number: before.plot_number, reason: 'has sales, reservations, titles, inspections or status history' });
    }
    return { deleted: deleted.length, deleted_plots: deleted, kept };
  }

  @Get('estates/:id/grid') @Can('inventory', 'view')
  async grid(@Param('id') id: string) {
    const plots = await this.db.rows(
      `SELECT p.id, p.plot_number, p.block_id, b.name AS block, p.size_sqm, p.price_kobo, p.status
         FROM plots p LEFT JOIN phases_blocks b ON b.id = p.block_id WHERE p.estate_id = $1
        ORDER BY b.name NULLS FIRST, length(p.plot_number), p.plot_number`, [id]);
    const counts: Record<string, number> = {};
    for (const p of plots) counts[p.status] = (counts[p.status] ?? 0) + 1;
    return { estate_id: id, counts, plots };
  }

  @Post('estates/:id/plots') @Can('inventory', 'create')
  async addPlots(@Param('id') id: string, @Body() dto: PlotDto) { return this.insertPlots(id, [dto]).then((r) => r[0]); }

  @Post('estates/:id/plots/bulk') @Can('inventory', 'create')
  async addPlotsBulk(@Param('id') id: string, @Body() dto: BulkPlotsDto) { return { created: (await this.insertPlots(id, dto.plots)).length }; }

  private async insertPlots(estateId: string, plots: z.infer<typeof plotShape>[]) {
    if (!(await this.db.one(`SELECT 1 FROM estates WHERE id = $1`, [estateId]))) throw new NotFoundException('Estate not found');
    const out: any[] = [];
    for (const p of plots) {
      const r = await this.db.attempt(() => this.db.one(
        `INSERT INTO plots (company_id, estate_id, block_id, plot_number, survey_number, size_sqm, title_type, property_type, price_kobo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [this.db.companyId, estateId, p.block_id ?? null, p.plot_number.trim(), p.survey_number ?? null, p.size_sqm, p.title_type ?? null, p.property_type, p.price_kobo]));
      if (!r.ok) throw new ConflictException(`Plot ${p.plot_number} already exists in this estate`);
      out.push(r.value);
    }
    await this.audit.record({ action: 'plots.created', entity: 'estate', entityId: estateId, meta: { count: out.length } });
    return out;
  }

  @Get('plots') @Can('inventory', 'view')
  async plots(@Query() q: Record<string, string>) {
    const { limit, offset } = pageOf({ page: Number(q.page), page_size: Number(q.page_size) });
    const w: string[] = ['TRUE']; const p: any[] = [];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
    if (q.estate_id) add('p.estate_id = ?', q.estate_id);
    if (q.status) add('p.status = ?', q.status);
    if (q.min_price_kobo) add('p.price_kobo >= ?', Number(q.min_price_kobo));
    if (q.max_price_kobo) add('p.price_kobo <= ?', Number(q.max_price_kobo));
    if (q.q) {
      p.push(`%${q.q}%`);
      w.push(`(p.plot_number ILIKE $${p.length} OR p.survey_number ILIKE $${p.length} OR e.name ILIKE $${p.length})`);
    }
    const sql = w.join(' AND ');
    const rows = await this.db.rows(
      `SELECT p.*, e.name AS estate_name, e.code AS estate_code, b.name AS block, s.id AS sale_id, s.sale_no, s.client_id, c.name AS client_name
         FROM plots p JOIN estates e ON e.id = p.estate_id LEFT JOIN phases_blocks b ON b.id = p.block_id
         LEFT JOIN sales s ON s.plot_id = p.id AND s.status IN ('active','completed') LEFT JOIN clients c ON c.id = s.client_id
        WHERE ${sql} ORDER BY e.name, length(p.plot_number), p.plot_number LIMIT ${limit} OFFSET ${offset}`, p);
    const band = standardBand((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings);
    return { data: rows.map((r: any) => ({ ...r, size_class: sizeClass(r.size_sqm, band) })), standard_plot: band };
  }

  @Get('plots/:id') @Can('inventory', 'view')
  async plot(@Param('id') id: string) {
    const p = await this.db.one(`SELECT p.*, e.name AS estate_name FROM plots p JOIN estates e ON e.id = p.estate_id WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('Plot not found');
    const [history, sale, reservation, tickets] = await Promise.all([
      this.db.rows(`SELECT h.*, u.full_name AS actor_name FROM plot_status_history h LEFT JOIN users u ON u.id = h.actor_id WHERE plot_id = $1 ORDER BY h.id`, [id]),
      this.db.one(`SELECT s.id, s.sale_no, s.status, s.price_kobo, s.paid_kobo, c.name AS client_name FROM sales s JOIN clients c ON c.id = s.client_id WHERE s.plot_id = $1 AND s.status IN ('active','completed')`, [id]),
      this.db.one(`SELECT * FROM reservations WHERE plot_id = $1 AND status = 'active'`, [id]),
      this.db.rows(`SELECT id, ticket_no, subject, status, priority FROM tickets WHERE plot_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]),
    ]);
    const band = standardBand((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings);
    return { ...p, size_class: sizeClass(p.size_sqm, band), allowed_transitions: PLOT_TRANSITIONS[p.status], history, sale: sale ?? null, reservation: reservation ?? null, tickets };
  }

  @Patch('plots/:id') @Can('inventory', 'edit')
  async patchPlot(@Param('id') id: string, @Body() dto: PlotPatchDto) {
    const before = await this.db.one<any>(`SELECT * FROM plots WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Plot not found');
    const sold = ['allocated', 'fully_paid', 'documented'].includes(before.status);
    if (sold && ((dto.price_kobo !== undefined && Number(dto.price_kobo) !== Number(before.price_kobo)) || (dto.size_sqm !== undefined && Number(dto.size_sqm) !== Number(before.size_sqm))))
      throw new ConflictException('This plot is sold, so its price and size are fixed. Change the sale instead.');
    if (dto.block_id) { const b = await this.db.one(`SELECT 1 FROM phases_blocks WHERE id = $1 AND estate_id = $2`, [dto.block_id, before.estate_id]); if (!b) throw new NotFoundException('That block is not in this estate'); }
    if (dto.plot_number !== undefined) dto.plot_number = dto.plot_number.trim();
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(dto)) { if (v !== undefined) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    if (!sets.length) return before;
    const r = await this.db.attempt(() => this.db.one(`UPDATE plots SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, p));
    if (!r.ok) throw new ConflictException(`Plot ${dto.plot_number} already exists in this estate`);
    await this.audit.record({ action: 'plot.updated', entity: 'plot', entityId: id, before, after: r.value });
    // A change to a plot someone has bought is a change to their property: CX tells them before they find it in their documents
    const changed = Object.keys(dto).filter((k) => (dto as any)[k] !== undefined && String((before as any)[k] ?? '') !== String((r.value as any)[k] ?? ''));
    if (changed.length) await this.cxRel.recordChangeForPlot(id, `Plot ${r.value.plot_number}: ${changed.map((k) => `${k.replace(/_/g, ' ')} changed from ${(before as any)[k] ?? 'blank'} to ${(r.value as any)[k] ?? 'blank'}`).join('; ')}`);
    return r.value;
  }

  /** A plot that was never reserved, sold, titled or inspected can be removed. Otherwise it is kept for the record: withhold or revoke it. */
  @Delete('plots/:id') @Can('inventory', 'delete')
  async deletePlot(@Param('id') id: string) {
    const before = await this.db.one<any>(`SELECT * FROM plots WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Plot not found');
    const r = await this.db.attempt(() => this.db.query(`DELETE FROM plots WHERE id = $1`, [id]));
    if (!r.ok) throw new ConflictException('This plot has sales, reservations, titles, inspections or status history, so it cannot be deleted. Withhold or revoke it instead.');
    await this.audit.record({ action: 'plot.deleted', entity: 'plot', entityId: id, before });
    return { deleted: true };
  }

  @Post('plots/:id/status') @Can('inventory', 'edit')
  setStatus(@Param('id') id: string, @Body() dto: StatusDto) { return this.svc.transition(id, dto.status, dto.reason); }

  @Post('plots/:id/reserve') @Can('inventory', 'reserve')
  reserve(@Param('id') id: string, @Body() dto: ReserveDto, @CurrentUser() u: AuthUser) { return this.svc.reserve(id, dto, u.id); }

  @Post('reservations/:id/release') @Can('inventory', 'reserve')
  release(@Param('id') id: string) { return this.svc.releaseReservation(id); }

  @Get('reservations') @Can('inventory', 'view')
  async reservations(@Query('status') status = 'active') {
    return { data: await this.db.rows(
      `SELECT r.*, p.plot_number, e.name AS estate_name FROM reservations r JOIN plots p ON p.id = r.plot_id JOIN estates e ON e.id = p.estate_id
        WHERE r.status = $1 ORDER BY r.expires_at`, [status]) };
  }
}
