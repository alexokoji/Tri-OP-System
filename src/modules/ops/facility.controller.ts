import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PeopleDemoService } from '../../seed/people.seed';
import { FACILITY_CATEGORIES, FacilityService } from './facility.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const priority = z.enum(['low', 'normal', 'high', 'urgent']);
const category = z.string().refine((c) => FACILITY_CATEGORIES.includes(c), `Category is one of: ${FACILITY_CATEGORIES.join(', ')}`);
class RequestDto extends createZodDto(z.object({
  property: z.string().min(2).max(200), client_id: z.string().uuid().optional(), estate_id: z.string().uuid().optional(), category, priority: priority.optional(),
  description: z.string().min(3).max(3000), assignee_id: z.string().uuid().optional(), due_date: date.optional(),
})) {}
class RequestPatchDto extends createZodDto(z.object({
  property: z.string().min(2).max(200), category, priority, description: z.string().min(3).max(3000), due_date: date.nullable(), client_id: z.string().uuid().nullable(), estate_id: z.string().uuid().nullable(),
}).partial()) {}
class AssignDto extends createZodDto(z.object({ assignee_id: z.string().uuid() })) {}
class StatusDto extends createZodDto(z.object({ status: z.enum(['new', 'assigned', 'in_progress']) })) {}
class NoteDto extends createZodDto(z.object({ body: z.string().min(1).max(2000) })) {}
class CostDto extends createZodDto(z.object({ cost_kobo: z.number().int().min(0).max(1e12), note: z.string().max(300).optional() })) {}
class CompleteDto extends createZodDto(z.object({ note: z.string().min(2).max(2000), cost_kobo: z.number().int().min(0).max(1e12).optional(), force: z.boolean().optional() })) {}
class CancelDto extends createZodDto(z.object({ reason: z.string().min(3).max(300) })) {}

/** OPS-15 Facility management requests for managed properties. */
@ApiTags('Facility requests') @ApiBearerAuth() @Controller('facility-requests')
export class FacilityController {
  constructor(private svc: FacilityService, private demo: PeopleDemoService) {}

  @Get() @Can('facility', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { await this.demo.ensure(); return { data: await this.svc.list(u, q) }; }

  @Get('summary') @Can('facility', 'view')
  summary(@CurrentUser() u: AuthUser) { return this.svc.summary(u); }

  @Post() @Can('facility', 'create')
  create(@Body() dto: RequestDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto, u); }

  @Get(':id') @Can('facility', 'view')
  detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.detail(u, id); }

  @Patch(':id') @Can('facility', 'create')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestPatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto, u); }

  @Post(':id/assign') @Can('facility', 'assign')
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignDto, @CurrentUser() u: AuthUser) { return this.svc.assign(id, dto.assignee_id, u); }

  @Post(':id/status') @Can('facility', 'view')
  status(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto, @CurrentUser() u: AuthUser) { return this.svc.setStatus(id, dto.status, u); }

  @Post(':id/notes') @Can('facility', 'view')
  note(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @CurrentUser() u: AuthUser) { return this.svc.addNote(id, dto.body, u); }

  @Post(':id/cost') @Can('facility', 'view')
  cost(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CostDto, @CurrentUser() u: AuthUser) { return this.svc.setCost(id, dto.cost_kobo, dto.note, u); }

  @Post(':id/complete') @Can('facility', 'view')
  complete(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CompleteDto, @CurrentUser() u: AuthUser) { return this.svc.complete(id, dto, u); }

  @Post(':id/cancel') @Can('facility', 'view')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto, @CurrentUser() u: AuthUser) { return this.svc.cancel(id, dto.reason, u); }

  @Post(':id/reopen') @Can('facility', 'edit')
  reopen(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.reopen(id, u); }
}
