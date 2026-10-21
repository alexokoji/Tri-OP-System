import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { LearningExtrasService } from './lnd-extras.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const uuid = z.string().uuid();
class PaperDto extends createZodDto(z.object({ title: z.string().trim().min(3).max(160), max_score: z.number().positive().max(10000), pass_mark: z.number().int().min(1).max(100).optional(), held_on: date.optional(), weight: z.number().int().min(1).max(10).optional(), instructions: z.string().max(2000).optional() })) {}
class ScoresDto extends createZodDto(z.object({ sat_on: date.optional(), scores: z.array(z.object({ user_id: uuid, score: z.number().min(0), note: z.string().max(300).optional() })).min(1).max(500) })) {}
class AssignDto extends createZodDto(z.object({ book: z.string().trim().min(2).max(200), author: z.string().max(120).optional(), url: z.string().url().optional(), user_ids: z.array(uuid).min(1).max(300), target_date: date, programme_id: uuid.optional() })) {}
class CheckInDto extends createZodDto(z.object({ progress: z.number().int().min(0).max(100), note: z.string().max(500).optional(), summary: z.string().max(4000).optional() })) {}
class RemindDto extends createZodDto(z.object({ only_unanswered: z.boolean().optional() })) {}
class ImportDto extends createZodDto(z.object({ kind: z.enum(['results', 'training']), csv: z.string().min(10).max(2_000_000), dry_run: z.boolean().optional(), filename: z.string().max(200).optional() })) {}

/** Learning gaps: paper exam scores (LND-04), books assigned to people (LND-07), manual session reminders (LND-02), CSV import of past records (LND-10). */
@ApiTags('Learning') @ApiBearerAuth() @Controller('learning')
export class LearningExtrasController {
  constructor(private svc: LearningExtrasService) {}

  // Paper exams
  @Post('programmes/:id/paper-exams') @Can('learning', 'manage')
  paper(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PaperDto, @CurrentUser() u: AuthUser) { return this.svc.createPaper(id, dto, u); }

  @Get('assessments/:id/paper-scores') @Can('learning', 'grade', 'manage')
  scores(@Param('id', ParseUUIDPipe) id: string) { return this.svc.paperScores(id); }

  @Put('assessments/:id/paper-scores') @Can('learning', 'grade', 'manage')
  enter(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ScoresDto, @CurrentUser() u: AuthUser) { return this.svc.enterScores(u, id, dto.scores, dto.sat_on); }

  @Delete('assessments/:id/paper-scores/:userId') @Can('learning', 'manage')
  removeScore(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() u: AuthUser) { return this.svc.removePaperScore(id, userId, u); }

  // Reading assigned to people
  @Get('reading-assignments') @Can('learning', 'view')
  async readings(@CurrentUser() u: AuthUser, @Query('user_id') userId?: string, @Query('status') status?: string) { return { data: await this.svc.readingAssignments(u, { user_id: userId, status }) }; }

  @Post('reading-assignments') @Can('learning', 'manage')
  assign(@Body() dto: AssignDto, @CurrentUser() u: AuthUser) { return this.svc.assignReading(dto, u); }

  @Get('reading-assignments/:id') @Can('learning', 'view')
  reading(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.reading(u, id); }

  @Post('reading-assignments/:id/check-in') @Can('learning', 'view')
  checkIn(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CheckInDto, @CurrentUser() u: AuthUser) { return this.svc.checkIn(u, id, dto); }

  @Delete('reading-assignments/:id') @Can('learning', 'manage')
  removeReading(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.removeReading(id, u); }

  // Reminders by hand
  @Post('sessions/:id/remind') @Can('learning', 'manage')
  remind(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RemindDto, @CurrentUser() u: AuthUser) { return this.svc.remindSession(id, u, !!dto.only_unanswered); }

  // Importing past records
  @Get('import/template') @Can('learning', 'manage')
  template(@Query('kind') kind: string) { return this.svc.template(kind === 'training' ? 'training' : 'results'); }

  @Get('import/history') @Can('learning', 'manage')
  async history() { return { data: await this.svc.imports() }; }

  @Post('import') @Can('learning', 'manage')
  import(@Body() dto: ImportDto, @CurrentUser() u: AuthUser) { return this.svc.importCsv(u, dto.kind, dto.csv, dto.dry_run ?? true, dto.filename); }
}
