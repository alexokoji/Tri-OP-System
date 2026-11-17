import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { FIELD_TYPES, FormsService, MODULES } from './forms.service';

const field = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Field ids are lowercase letters, digits and underscores'),
  type: z.enum(FIELD_TYPES), label: z.string().trim().min(1).max(300), required: z.boolean().optional(),
  placeholder: z.string().max(200).optional(), help: z.string().max(500).optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(60).optional(), map: z.string().max(40).optional(),
});
const settings = z.object({
  submit_label: z.string().trim().max(40), success_message: z.string().trim().max(500), closed_message: z.string().trim().max(500),
  action: z.enum(['none', 'crm_lead', 'cx_ticket']), notify_user_ids: z.array(z.string().uuid()).max(30), ticket_category: z.string().max(40),
}).partial();
const moduleKey = z.enum(MODULES as [string, ...string[]]);
class FormDto extends createZodDto(z.object({ title: z.string().trim().min(2).max(200), module: moduleKey.default('general'), description: z.string().max(2000).optional(), fields: z.array(field).max(80).optional(), settings: settings.optional() })) {}
class FormPatchDto extends createZodDto(z.object({ title: z.string().trim().min(2).max(200), module: moduleKey, description: z.string().max(2000), fields: z.array(field).max(80), settings, status: z.enum(['draft', 'published', 'closed']) }).partial()) {}
class SubStatusDto extends createZodDto(z.object({ status: z.enum(['new', 'reviewed', 'archived']) })) {}
class PublicSubmitDto extends createZodDto(z.object({ answers: z.record(z.any()), website: z.string().max(200).optional() })) {}

/** The form builder: forms for any module, a public link for each, and the responses. */
@ApiTags('Forms') @ApiBearerAuth() @Controller()
export class FormsController {
  constructor(private svc: FormsService) {}

  @Get('forms') @Can('forms', 'view')
  async list(@Query('module') module?: string) { return { data: await this.svc.list(module) }; }

  @Post('forms') @Can('forms', 'manage')
  create(@Body() dto: FormDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto as any, u); }

  @Get('forms/:id') @Can('forms', 'view')
  get(@Param('id', ParseUUIDPipe) id: string) { return this.svc.get(id); }

  @Patch('forms/:id') @Can('forms', 'manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FormPatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto as any, u); }

  @Delete('forms/:id') @Can('forms', 'manage')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.remove(id, u); }

  @Post('forms/:id/duplicate') @Can('forms', 'manage')
  duplicate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.duplicate(id, u); }

  @Get('forms/:id/submissions') @Can('forms', 'view')
  async submissions(@Param('id', ParseUUIDPipe) id: string, @Query('status') status?: string) { return { data: await this.svc.submissions(id, status) }; }

  @Get('forms/:id/submissions.csv') @Can('forms', 'view') @Header('content-type', 'text/csv; charset=utf-8')
  csv(@Param('id', ParseUUIDPipe) id: string) { return this.svc.csv(id); }

  @Patch('forms/:id/submissions/:sid') @Can('forms', 'manage')
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Param('sid', ParseUUIDPipe) sid: string, @Body() dto: SubStatusDto) { return this.svc.setSubmissionStatus(id, sid, dto.status); }

  @Delete('forms/:id/submissions/:sid') @Can('forms', 'manage')
  removeSubmission(@Param('id', ParseUUIDPipe) id: string, @Param('sid', ParseUUIDPipe) sid: string, @CurrentUser() u: AuthUser) { return this.svc.removeSubmission(id, sid, u); }

  // ── public: what a visitor sees and sends (no sign-in; the link is the key) ──
  @Public() @NoTx() @Get('public/forms/:slug')
  publicForm(@Param('slug') slug: string) { return this.svc.publicForm(slug); }

  @Public() @NoTx() @Post('public/forms/:slug/submit') @HttpCode(201)
  submit(@Param('slug') slug: string, @Body() dto: PublicSubmitDto, @Req() req: any) { return this.svc.submitPublic(slug, dto.answers, dto.website, req.ip ?? 'unknown'); }
}
