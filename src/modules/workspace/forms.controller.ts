import { Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser, NoTx, Public } from '../../platform/auth/decorators';
import { cfg } from '../../config';
import { FIELD_TYPES, FILE_KINDS, FONTS, FormsService, MODULES, PIXEL_EVENTS, RULE_OPS } from './forms.service';

const rule = z.object({ field: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), op: z.enum(RULE_OPS), value: z.string().max(200).optional() });
const showIf = z.object({ match: z.enum(['all', 'any']).optional(), rules: z.array(rule).min(1).max(5) });
const target = z.object({ type: z.enum(['url', 'file']), url: z.string().max(500).optional(), file_ref: z.string().max(80).optional(), file_id: z.string().uuid().optional(), file_name: z.string().max(200).optional() });
const field = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Field ids are lowercase letters, digits and underscores'),
  type: z.enum(FIELD_TYPES), label: z.string().trim().min(1).max(300), required: z.boolean().optional(),
  placeholder: z.string().max(200).optional(), help: z.string().max(500).optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(60).optional(), map: z.string().max(40).optional(), show_if: showIf.nullish(),
  scale: z.object({ min: z.number().int().min(0).max(1), max: z.number().int().min(2).max(10), min_label: z.string().trim().max(60).optional(), max_label: z.string().trim().max(60).optional() }).optional(),
  file: z.object({ kinds: z.enum(FILE_KINDS), max_mb: z.number().int().min(1).max(25).optional() }).optional(),
  points: z.number().min(0).max(1000).optional(), correct: z.array(z.string().trim().max(200)).max(60).optional(),
});
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colours are written like #008C38');
const image = z.object({ file_ref: z.string().max(80).optional(), file_id: z.string().uuid().optional(), file_name: z.string().max(200).optional() });
const theme = z.object({
  header_image: image.nullable(), header_height: z.number().int(), header_fit: z.enum(['cover', 'contain']), header_position: z.enum(['center', 'top', 'bottom', 'left', 'right']),
  logo: image.nullable(), logo_size: z.number().int(), logo_align: z.enum(['left', 'center', 'right']), logo_over_header: z.boolean(),
  page_bg: colour, card_bg: colour, header_bg: colour, title_color: colour, section_color: colour, question_color: colour, text_color: colour, button_bg: colour, button_color: colour,
  button_style: z.enum(['solid', 'outline']), button_radius: z.number().int(), button_align: z.enum(['left', 'center', 'right', 'full']),
  font: z.enum(Object.keys(FONTS) as [string, ...string[]]), font_size: z.number().int(), title_size: z.number().int(), section_size: z.number().int(), question_size: z.number().int(), width: z.number().int(), radius: z.number().int(),
}).partial();
const settings = z.object({
  submit_label: z.string().trim().max(40), success_message: z.string().trim().max(500), closed_message: z.string().trim().max(500),
  action: z.enum(['none', 'crm_lead', 'cx_ticket']), notify_user_ids: z.array(z.string().uuid()).max(30), ticket_category: z.string().max(40),
  redirect: target.extend({ delay: z.number().int().min(0).max(30).optional() }).nullable(),
  redirect_rules: z.array(z.object({ when: rule, to: target })).max(20),
  meta_pixel: z.object({ pixel_id: z.string().trim().max(30), event: z.enum(PIXEL_EVENTS as [string, ...string[]]).optional() }).nullable(),
  theme: theme.nullable(),
  whatsapp: z.object({ number: z.string().trim().max(30), message: z.string().max(1000), show_button: z.boolean(), button_label: z.string().trim().max(60), redirect: z.boolean(), delay: z.number().int().min(0).max(30) }).partial().nullable(),
  quiz: z.object({ enabled: z.boolean(), show_result: z.enum(['none', 'score', 'score_answers']), pass_percent: z.number().min(0).max(100) }).partial().nullable(),
}).partial();
const moduleKey = z.enum(MODULES as [string, ...string[]]);
class FormDto extends createZodDto(z.object({ title: z.string().trim().min(2).max(200), module: moduleKey.default('general'), description: z.string().max(2000).optional(), fields: z.array(field).max(80).optional(), settings: settings.optional() })) {}
class FormPatchDto extends createZodDto(z.object({ title: z.string().trim().min(2).max(200), slug: z.string().trim().max(60), module: moduleKey, description: z.string().max(2000), fields: z.array(field).max(80), settings, status: z.enum(['draft', 'published', 'closed']) }).partial()) {}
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

  /** The file a published form sends people to after they submit (only a file the form itself names). */
  @Public() @NoTx() @Get('public/forms/:slug/file/:fileId')
  async publicFile(@Param('slug') slug: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.publicFile(slug, fileId);
    const show = f.contentType === 'application/pdf' || /^image\/(png|jpeg|gif|webp)$/.test(f.contentType);
    res.set({ 'Content-Type': f.contentType, 'Content-Length': String(f.data.length), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
      'Content-Disposition': `${show ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.name)}` });
    return new StreamableFile(f.data);
  }

  /** The banner and logo pictures of a form. */
  @Public() @NoTx() @Get('public/forms/:slug/asset/:fileId')
  async publicAsset(@Param('slug') slug: string, @Param('fileId', ParseUUIDPipe) fileId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.publicAsset(slug, fileId);
    res.set({ 'Content-Type': f.contentType, 'Content-Length': String(f.data.length), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=300', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:" });
    return new StreamableFile(f.data);
  }

  /** A file a visitor attaches to a file question (multipart, field "file"). The answer to the question is the upload_id this returns. */
  @Public() @NoTx() @Post('public/forms/:slug/upload/:fieldId') @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } }))
  upload(@Param('slug') slug: string, @Param('fieldId') fieldId: string, @UploadedFile() file: any, @Req() req: any) { return this.svc.publicUpload(slug, fieldId, file, req.ip ?? 'unknown'); }

  @Public() @NoTx() @Post('public/forms/:slug/submit') @HttpCode(201)
  submit(@Param('slug') slug: string, @Body() dto: PublicSubmitDto, @Req() req: any) { return this.svc.submitPublic(slug, dto.answers, dto.website, req.ip ?? 'unknown'); }
}

const esc = (x: unknown) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** The short, readable address of a published form: /form/<link word>. It opens the same full-page form that the embed code draws, so branding, pages and the rest look the same everywhere. */
@ApiTags('Forms') @Controller()
export class FormPageController {
  constructor(private svc: FormsService) {}

  @Public() @NoTx() @Get('form/:slug')
  async page(@Param('slug') slug: string, @Res() res: Response) {
    let title = 'Form', desc = '', status = 200;
    try { const f: any = await this.svc.publicForm(slug); title = f.title; desc = f.description || ''; } catch (e) { if (!(e instanceof NotFoundException)) throw e; status = 404; }
    res.status(status).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' }).send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>`
      + `<meta property="og:title" content="${esc(title)}">${desc ? `<meta name="description" content="${esc(desc.slice(0, 160))}"><meta property="og:description" content="${esc(desc.slice(0, 160))}">` : ''}`
      + `<style>html,body{margin:0;padding:0}body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}</style></head>`
      + `<body><div data-triop-form="${esc(slug)}" data-page="1"></div><script src="/embed/triop-form.js"></script></body></html>`);
  }
}
