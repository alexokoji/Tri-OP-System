import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PeopleDemoService } from '../../seed/people.seed';
import { COST_CATEGORIES, SiteWorksService } from './site-works.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const kobo = z.number().int().min(0).max(1e13);
class ContractorDto extends createZodDto(z.object({
  name: z.string().min(2).max(160), trade: z.string().max(200).optional(), contact_name: z.string().max(160).optional(), phone: z.string().max(40).optional(), email: z.string().email().optional(),
  contract_value_kobo: kobo.optional(), note: z.string().max(1000).optional(),
})) {}
class ContractorPatchDto extends createZodDto(z.object({
  name: z.string().min(2).max(160), trade: z.string().max(200).nullable(), contact_name: z.string().max(160).nullable(), phone: z.string().max(40).nullable(), email: z.string().email().nullable(),
  contract_value_kobo: kobo, status: z.enum(['active', 'completed', 'terminated']), note: z.string().max(1000).nullable(),
}).partial()) {}
class CostDto extends createZodDto(z.object({
  contractor_id: z.string().uuid().optional(), contractor: z.string().min(2).max(160).optional(), description: z.string().min(3).max(500), amount_kobo: z.number().int().positive().max(1e13),
  cost_date: date, category: z.enum(COST_CATEGORIES).optional(), reference: z.string().max(80).optional(),
})) {}
class VoidDto extends createZodDto(z.object({ reason: z.string().min(3).max(300) })) {}
class PhotoDto extends createZodDto(z.object({ file_ref: z.string().min(3), caption: z.string().max(300).optional(), taken_on: date.optional(), milestone_id: z.string().uuid().optional() })) {}

/** OPS-13 Development projects per estate: contractors, cost entries against the budget, and site photos. */
@ApiTags('Site works') @ApiBearerAuth() @Controller('projects')
export class SiteWorksController {
  constructor(private svc: SiteWorksService, private demo: PeopleDemoService) {}

  @Get(':id/site-works') @Can('projects', 'view')
  async view(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { await this.demo.ensure(); return this.svc.view(id, u); }

  @Get(':id/site-works/costs.csv') @Can('projects', 'view') @Header('content-type', 'text/csv; charset=utf-8')
  costsCsv(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.costsCsv(id, u); }

  @Post(':id/contractors') @Can('projects', 'view')
  addContractor(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ContractorDto, @CurrentUser() u: AuthUser) { return this.svc.addContractor(id, dto, u); }

  @Patch(':id/contractors/:contractorId') @Can('projects', 'view')
  updateContractor(@Param('id', ParseUUIDPipe) id: string, @Param('contractorId', ParseUUIDPipe) cid: string, @Body() dto: ContractorPatchDto, @CurrentUser() u: AuthUser) { return this.svc.updateContractor(id, cid, dto, u); }

  @Post(':id/costs') @Can('projects', 'view')
  addCost(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CostDto, @CurrentUser() u: AuthUser) { return this.svc.addCost(id, dto, u); }

  @Post(':id/costs/:costId/void') @Can('projects', 'view')
  voidCost(@Param('id', ParseUUIDPipe) id: string, @Param('costId', ParseUUIDPipe) costId: string, @Body() dto: VoidDto, @CurrentUser() u: AuthUser) { return this.svc.voidCost(id, costId, dto.reason, u); }

  @Post(':id/photos') @Can('projects', 'view')
  addPhoto(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PhotoDto, @CurrentUser() u: AuthUser) { return this.svc.addPhoto(id, dto, u); }

  @Delete(':id/photos/:photoId') @Can('projects', 'view')
  removePhoto(@Param('id', ParseUUIDPipe) id: string, @Param('photoId', ParseUUIDPipe) photoId: string, @CurrentUser() u: AuthUser) { return this.svc.removePhoto(id, photoId, u); }
}
