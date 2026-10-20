import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { AssessmentsService } from './assessments.service';
import { LearningService } from './learning.service';

const audience = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({ type: z.literal('departments'), ids: z.array(z.string().uuid()) }),
  z.object({ type: z.literal('roles'), keys: z.array(z.string().min(1)) }),
  z.object({ type: z.literal('users'), ids: z.array(z.string().uuid()) }),
]);
const weights = z.object({ attendance: z.number(), assignments: z.number(), assessments: z.number(), reading: z.number() });
const quarter = z.string().regex(/^\d{4}-Q[1-4]$/, 'Use YYYY-Qn');
const when = z.string().datetime();
/** A web link, or `file:<id>` for a file uploaded through POST /files. */
const linkOrFile = z.string().refine((v) => /^file:[0-9a-f-]{36}$/i.test(v) || /^https?:\/\/\S+$/.test(v), 'Give a web link, or the ref of an uploaded file');

class ProgrammeDto extends createZodDto(z.object({ title: z.string().min(3).max(120), theme: z.string().max(200).optional(), quarter, description: z.string().max(2000).optional(), audience: audience.optional(), weights: weights.optional(), pass_mark: z.number().int().min(1).max(100).optional(), owner_id: z.string().uuid().optional() })) {}
class ProgrammePatchDto extends createZodDto(z.object({ title: z.string().min(3).max(120), theme: z.string().max(200), description: z.string().max(2000), audience, weights, pass_mark: z.number().int().min(1).max(100), owner_id: z.string().uuid() }).partial()) {}
class SessionDto extends createZodDto(z.object({ title: z.string().min(3).max(160), description: z.string().max(2000).optional(), starts_at: when, ends_at: when, location: z.string().max(200).optional(), meeting_link: z.string().url().optional(), facilitator_id: z.string().uuid().optional(), facilitator_name: z.string().max(120).optional(), mandatory: z.boolean().optional(), audience: audience.optional() })) {}
class SessionPatchDto extends createZodDto(z.object({ title: z.string().min(3).max(160), description: z.string().max(2000), starts_at: when, ends_at: when, location: z.string().max(200), meeting_link: z.string().url(), status: z.literal('cancelled') }).partial()) {}
class RsvpDto extends createZodDto(z.object({ response: z.enum(['yes', 'no']) })) {}
class InviteDto extends createZodDto(z.object({ user_ids: z.array(z.string().uuid()).min(1).max(500) })) {}
class AttendanceDto extends createZodDto(z.object({ marks: z.array(z.object({ user_id: z.string().uuid(), status: z.enum(['present', 'late', 'absent', 'excused']), note: z.string().max(300).optional() })).min(1).max(500) })) {}
class MaterialDto extends createZodDto(z.object({ title: z.string().min(2).max(160), kind: z.enum(['link', 'document', 'video', 'reading']).optional(), url: linkOrFile, description: z.string().max(1000).optional(), required: z.boolean().optional(), session_id: z.string().uuid().optional(), position: z.number().int().optional() })) {}
class DoneDto extends createZodDto(z.object({ done: z.boolean() })) {}
class AssignmentDto extends createZodDto(z.object({ title: z.string().min(3).max(160), instructions: z.string().max(4000).optional(), due_at: when, max_score: z.number().positive().max(1000).optional(), weight: z.number().int().min(1).max(10).optional(), allow_late: z.boolean().optional(), session_id: z.string().uuid().optional() })) {}
class SubmissionDto extends createZodDto(z.object({ content: z.string().max(20000).optional(), url: linkOrFile.optional() })) {}
class GradeSubmissionDto extends createZodDto(z.object({ score: z.number().min(0), feedback: z.string().max(4000).optional() })) {}
class BankDto extends createZodDto(z.object({ title: z.string().min(3).max(120), description: z.string().max(500).optional() })) {}
const question = z.object({ kind: z.enum(['mcq', 'multi', 'short']), prompt: z.string().min(3).max(2000), options: z.array(z.object({ key: z.string().min(1).max(10), text: z.string().min(1).max(500) })).optional(), correct: z.array(z.string()).optional(), points: z.number().positive().max(100).optional(), explanation: z.string().max(1000).optional() });
class QuestionsDto extends createZodDto(z.object({ questions: z.array(question).min(1).max(200) })) {}
class QuestionPatchDto extends createZodDto(question.partial().extend({ active: z.boolean().optional() })) {}
class AssessmentDto extends createZodDto(z.object({ bank_id: z.string().uuid(), title: z.string().min(3).max(160), instructions: z.string().max(2000).optional(), question_count: z.number().int().min(1).max(200), duration_minutes: z.number().int().min(1).max(600), pass_mark: z.number().int().min(1).max(100).optional(), max_attempts: z.number().int().min(1).max(20).optional(), opens_at: when.optional(), closes_at: when.optional(), weight: z.number().int().min(1).max(10).optional(), show_results: z.enum(['after_submit', 'after_close', 'never']).optional(), shuffle_options: z.boolean().optional() })) {}
class AnswersDto extends createZodDto(z.object({ answers: z.record(z.any()) })) {}
class SubmitAttemptDto extends createZodDto(z.object({ answers: z.record(z.any()).optional() })) {}
class MarksDto extends createZodDto(z.object({ marks: z.record(z.number()) })) {}

@ApiTags('Learning') @ApiBearerAuth() @Controller('learning')
export class LearningController {
  constructor(private svc: LearningService, private tests: AssessmentsService) {}

  // The person's own view
  @Get('me') @Can('learning', 'view')
  my(@CurrentUser() u: AuthUser) { return this.svc.my(u); }

  @Get('reading-list') @Can('learning', 'view')
  async reading(@CurrentUser() u: AuthUser) { return { data: await this.svc.readingList(u) }; }

  @Get('certificates') @Can('learning', 'view')
  async certificates(@CurrentUser() u: AuthUser, @Query('scope') scope?: string) { return { data: scope === 'all' ? await this.svc.allCertificates(u) : await this.svc.certificates(u.id) }; }

  // Programmes (LND-01)
  @Get('programmes') @Can('learning', 'view')
  async programmes(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.listProgrammes(u, q) }; }

  @Post('programmes') @Can('learning', 'manage')
  create(@Body() dto: ProgrammeDto, @CurrentUser() u: AuthUser) { return this.svc.createProgramme(dto as any, u); }

  @Get('programmes/:id') @Can('learning', 'view')
  programme(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.getProgramme(u, id); }

  @Patch('programmes/:id') @Can('learning', 'manage')
  update(@Param('id') id: string, @Body() dto: ProgrammePatchDto) { return this.svc.updateProgramme(id, dto as any); }

  @Post('programmes/:id/activate') @Can('learning', 'manage')
  activate(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.setProgrammeStatus(id, 'active', u); }

  @Post('programmes/:id/close') @Can('learning', 'manage')
  close(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.setProgrammeStatus(id, 'closed', u); }

  @Get('programmes/:id/results') @Can('learning', 'results')
  results(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.results(u, id); }

  @Post('programmes/:id/certificates') @Can('learning', 'manage')
  issue(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.issueCertificates(id, u); }

  @Get('results') @Can('learning', 'results')
  quarterResults(@Query('quarter') q: string, @CurrentUser() u: AuthUser) { return this.svc.quarterResults(u, q); }

  @Get('people/:userId') @Can('learning', 'view')
  profile(@Param('userId') userId: string, @CurrentUser() u: AuthUser) { return this.svc.profile(u, userId); }

  // Sessions and attendance (LND-02)
  @Post('programmes/:id/sessions') @Can('learning', 'manage')
  createSession(@Param('id') id: string, @Body() dto: SessionDto, @CurrentUser() u: AuthUser) { return this.svc.createSession(id, dto as any, u); }

  @Get('sessions') @Can('learning', 'view')
  async sessions(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.listSessions(u, q) }; }

  @Get('sessions/:id') @Can('learning', 'view')
  session(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.getSession(u, id); }

  @Patch('sessions/:id') @Can('learning', 'manage')
  updateSession(@Param('id') id: string, @Body() dto: SessionPatchDto, @CurrentUser() u: AuthUser) { return this.svc.updateSession(id, dto as any, u); }

  @Post('sessions/:id/rsvp') @Can('learning', 'view')
  rsvp(@Param('id') id: string, @Body() dto: RsvpDto, @CurrentUser() u: AuthUser) { return this.svc.rsvp(u, id, dto.response); }

  @Post('sessions/:id/invite') @Can('learning', 'manage')
  invite(@Param('id') id: string, @Body() dto: InviteDto, @CurrentUser() u: AuthUser) { return this.svc.invite(id, dto.user_ids, u); }

  @Put('sessions/:id/attendance') @Can('learning', 'view')
  attendance(@Param('id') id: string, @Body() dto: AttendanceDto, @CurrentUser() u: AuthUser) { return this.svc.markAttendance(u, id, dto.marks); }

  // Materials and reading (LND-03, LND-08)
  @Post('programmes/:id/materials') @Can('learning', 'manage')
  addMaterial(@Param('id') id: string, @Body() dto: MaterialDto, @CurrentUser() u: AuthUser) { return this.svc.addMaterial(id, dto, u); }

  @Get('programmes/:id/materials') @Can('learning', 'view')
  async materials(@Param('id') id: string, @CurrentUser() u: AuthUser) { return { data: await this.svc.materials(u, id) }; }

  @Delete('materials/:id') @Can('learning', 'manage')
  removeMaterial(@Param('id') id: string) { return this.svc.removeMaterial(id); }

  @Put('materials/:id/progress') @Can('learning', 'view')
  materialDone(@Param('id') id: string, @Body() dto: DoneDto, @CurrentUser() u: AuthUser) { return this.svc.setMaterialDone(u, id, dto.done); }

  // Assignments (LND-06)
  @Post('programmes/:id/assignments') @Can('learning', 'manage')
  createAssignment(@Param('id') id: string, @Body() dto: AssignmentDto, @CurrentUser() u: AuthUser) { return this.svc.createAssignment(id, dto, u); }

  @Get('assignments') @Can('learning', 'view')
  async assignments(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.listAssignments(u, q) }; }

  @Get('assignments/:id') @Can('learning', 'view')
  assignment(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.getAssignment(u, id); }

  @Post('assignments/:id/submit') @Can('learning', 'view')
  submitWork(@Param('id') id: string, @Body() dto: SubmissionDto, @CurrentUser() u: AuthUser) { return this.svc.submit(u, id, dto); }

  @Put('submissions/:id/grade') @Can('learning', 'grade')
  gradeWork(@Param('id') id: string, @Body() dto: GradeSubmissionDto, @CurrentUser() u: AuthUser) { return this.svc.gradeSubmission(u, id, dto); }

  // Question banks and assessments (LND-04, LND-05)
  @Get('banks') @Can('learning', 'manage')
  async banks() { return { data: await this.tests.listBanks() }; }

  @Post('banks') @Can('learning', 'manage')
  createBank(@Body() dto: BankDto, @CurrentUser() u: AuthUser) { return this.tests.createBank(dto, u); }

  @Get('banks/:id') @Can('learning', 'manage')
  bank(@Param('id') id: string) { return this.tests.getBank(id); }

  @Post('banks/:id/questions') @Can('learning', 'manage')
  addQuestions(@Param('id') id: string, @Body() dto: QuestionsDto) { return this.tests.addQuestions(id, dto.questions as any); }

  @Patch('questions/:id') @Can('learning', 'manage')
  updateQuestion(@Param('id') id: string, @Body() dto: QuestionPatchDto) { return this.tests.updateQuestion(id, dto as any); }

  @Post('programmes/:id/assessments') @Can('learning', 'manage')
  createAssessment(@Param('id') id: string, @Body() dto: AssessmentDto, @CurrentUser() u: AuthUser) { return this.tests.create(id, dto, u); }

  @Post('assessments/:id/publish') @Can('learning', 'manage')
  publish(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.tests.setStatus(id, 'published', u); }

  @Post('assessments/:id/close') @Can('learning', 'manage')
  closeAssessment(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.tests.setStatus(id, 'closed', u); }

  @Get('assessments') @Can('learning', 'view')
  async assessments(@CurrentUser() u: AuthUser, @Query('programme_id') programmeId?: string) { return { data: await this.tests.list(u, { programme_id: programmeId }) }; }

  @Post('assessments/:id/start') @Can('learning', 'view')
  start(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.tests.start(u, id); }

  @Get('attempts') @Can('learning', 'results')
  async attempts(@CurrentUser() u: AuthUser, @Query('user_id') userId?: string) { return { data: await this.tests.attempts(u, { user_id: userId }) }; }

  @Get('attempts/:id') @Can('learning', 'view')
  attempt(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.tests.view(u, id); }

  @Put('attempts/:id/answers') @Can('learning', 'view')
  saveAnswers(@Param('id') id: string, @Body() dto: AnswersDto, @CurrentUser() u: AuthUser) { return this.tests.saveAnswers(u, id, dto.answers); }

  @Post('attempts/:id/submit') @Can('learning', 'view')
  submitAttempt(@Param('id') id: string, @Body() dto: SubmitAttemptDto, @CurrentUser() u: AuthUser) { return this.tests.submit(u, id, dto.answers); }

  @Get('grading-queue') @Can('learning', 'grade')
  async queue() { return { data: await this.tests.gradingQueue() }; }

  @Put('attempts/:id/grade') @Can('learning', 'grade')
  gradeAttempt(@Param('id') id: string, @Body() dto: MarksDto, @CurrentUser() u: AuthUser) { return this.tests.grade(u, id, dto.marks); }
}
