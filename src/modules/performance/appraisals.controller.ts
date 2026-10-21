import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { AppraisalsService } from './appraisals.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const rating = z.number().int().min(1).max(5);
const audience = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({ type: z.literal('departments'), ids: z.array(z.string().uuid()).min(1) }),
  z.object({ type: z.literal('users'), ids: z.array(z.string().uuid()).min(1) }),
]);
class CycleDto extends createZodDto(z.object({
  name: z.string().min(3).max(80), description: z.string().max(1000).optional(), period_start: date, period_end: date,
  self_due: date.optional(), manager_due: date.optional(), calibration_due: date.optional(), audience: audience.optional(),
})) {}
class ParticipantsDto extends createZodDto(z.object({ user_ids: z.array(z.string().uuid()).min(1).max(500) })) {}
class SelfDto extends createZodDto(z.object({ text: z.string().trim().min(10, 'Write at least a couple of sentences').max(8000), rating: rating.optional() })) {}
class ManagerDto extends createZodDto(z.object({ text: z.string().trim().min(10, 'Write at least a couple of sentences').max(8000), rating })) {}
class CalibrateDto extends createZodDto(z.object({ final_rating: rating, note: z.string().max(2000).optional() })) {}

/** Appraisal cycles (PRF-03). Reading is scoped to the person, their reports, or everyone for HR, executives and the auditor. */
@ApiTags('Performance') @ApiBearerAuth() @Controller('performance')
export class AppraisalsController {
  constructor(private svc: AppraisalsService) {}

  @Get('appraisal-cycles') @Can('appraisals', 'view')
  async cycles(@CurrentUser() u: AuthUser) { return { data: await this.svc.listCycles(u) }; }

  @Post('appraisal-cycles') @Can('appraisals', 'manage')
  start(@Body() dto: CycleDto, @CurrentUser() u: AuthUser) { return this.svc.createCycle(dto as any, u); }

  @Post('appraisal-cycles/:id/close') @Can('appraisals', 'manage')
  close(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.closeCycle(id, u); }

  @Post('appraisal-cycles/:id/participants') @Can('appraisals', 'manage')
  add(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ParticipantsDto, @CurrentUser() u: AuthUser) { return this.svc.addParticipants(id, dto.user_ids, u); }

  @Get('appraisals') @Can('appraisals', 'view')
  async list(@CurrentUser() u: AuthUser, @Query('cycle_id') cycleId?: string, @Query('user_id') userId?: string, @Query('status') status?: string) {
    return { data: await this.svc.list(u, { cycle_id: cycleId, user_id: userId, status }) };
  }

  @Get('appraisals/:id') @Can('appraisals', 'view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.get(u, id); }

  @Post('appraisals/:id/self-review') @Can('appraisals', 'view')
  self(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SelfDto, @CurrentUser() u: AuthUser) { return this.svc.selfReview(u, id, dto); }

  @Post('appraisals/:id/manager-review') @Can('appraisals', 'view')
  manager(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ManagerDto, @CurrentUser() u: AuthUser) { return this.svc.managerReview(u, id, dto); }

  @Post('appraisals/:id/calibrate') @Can('appraisals', 'calibrate')
  calibrate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CalibrateDto, @CurrentUser() u: AuthUser) { return this.svc.calibrate(u, id, dto); }
}
