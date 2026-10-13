import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ReportingService } from './reporting.service';

const submitters = z.discriminatedUnion('type', [
  z.object({ type: z.literal('department_heads') }),
  z.object({ type: z.literal('role'), role_keys: z.array(z.string().min(1)).min(1) }),
  z.object({ type: z.literal('users'), user_ids: z.array(z.string().uuid()).min(1) }),
]);
const base = {
  name: z.string().min(3).max(100), description: z.string().max(500).optional(), sections: z.array(z.record(z.any())).min(1).max(40),
  submitters: submitters.optional(), department_ids: z.array(z.string().uuid()).nullable().optional(),
  reviewer: z.enum(['line_manager', 'department_head', 'company_executive']).optional(), due_days_after: z.number().int().min(0).max(60).optional(),
};
class TemplateDto extends createZodDto(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/), cadence: z.enum(['weekly', 'monthly', 'quarterly', 'annual', 'adhoc']), ...base })) {}
class TemplatePatchDto extends createZodDto(z.object({ ...base, cadence: z.enum(['weekly', 'monthly', 'quarterly', 'annual', 'adhoc']), active: z.boolean() }).partial()) {}
class RequestDto extends createZodDto(z.object({ user_ids: z.array(z.string().uuid()).min(1).max(200), due_at: z.string().datetime(), title: z.string().max(120).optional() })) {}
class RunDto extends createZodDto(z.object({ as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })) {}
class ContentDto extends createZodDto(z.object({ content: z.record(z.any()) })) {}
class SubmitDto extends createZodDto(z.object({ content: z.record(z.any()).optional() })) {}
class ReviewDto extends createZodDto(z.object({ decision: z.enum(['accept', 'return']), comment: z.string().max(2000).optional() })) {}

@ApiTags('Reports') @ApiBearerAuth() @Controller('reports')
export class ReportingController {
  constructor(private svc: ReportingService) {}

  // Templates (RPT-01)
  @Get('templates') @Can('reports', 'view', 'manage')
  async templates(@Query('include_inactive') inc?: string) { return { data: await this.svc.listTemplates(inc === 'true') }; }

  @Post('templates') @Can('reports', 'manage')
  createTemplate(@Body() dto: TemplateDto, @CurrentUser() u: AuthUser) { return this.svc.createTemplate(dto as any, u); }

  @Get('templates/:id') @Can('reports', 'view', 'manage')
  template(@Param('id') id: string) { return this.svc.getTemplate(id); }

  @Patch('templates/:id') @Can('reports', 'manage')
  updateTemplate(@Param('id') id: string, @Body() dto: TemplatePatchDto, @CurrentUser() u: AuthUser) { return this.svc.updateTemplate(id, dto as any, u); }

  @Post('templates/:id/request') @Can('reports', 'manage')
  request(@Param('id') id: string, @Body() dto: RequestDto, @CurrentUser() u: AuthUser) { return this.svc.requestAdhoc(id, dto, u); }

  @Post('obligations/run') @Can('reports', 'manage')
  run(@Body() dto: RunDto) { return this.svc.ensureObligations(dto.as_of); }

  // Writing and reviewing (RPT-02, RPT-03)
  @Get('mine') @Can('reports', 'submit')
  async mine(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return { data: await this.svc.mine(u, status) }; }

  @Get('to-review') @Can('reports', 'review')
  async toReview(@CurrentUser() u: AuthUser) { return { data: await this.svc.toReview(u) }; }

  @Get('register') @Can('reports', 'view')
  register(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.svc.register(u, q); }

  @Get('submissions/:id') @Can('reports', 'view')
  get(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.get(u, id); }

  @Put('submissions/:id') @Can('reports', 'submit')
  save(@Param('id') id: string, @Body() dto: ContentDto, @CurrentUser() u: AuthUser) { return this.svc.save(u, id, dto.content); }

  @Post('submissions/:id/submit') @Can('reports', 'submit')
  submit(@Param('id') id: string, @Body() dto: SubmitDto, @CurrentUser() u: AuthUser) { return this.svc.submit(u, id, dto.content); }

  @Post('submissions/:id/review') @Can('reports', 'review')
  review(@Param('id') id: string, @Body() dto: ReviewDto, @CurrentUser() u: AuthUser) { return this.svc.review(u, id, dto.decision, dto.comment); }
}
