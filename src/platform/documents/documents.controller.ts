import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser, Public } from '../auth/decorators';
import { PlatformSeedService } from '../../seed/platform.seed';
import { DocumentsService } from './documents.service';

class IssueDto extends createZodDto(z.object({
  type: z.string().regex(/^[a-z_]{2,40}$/),
  sale_id: z.string().uuid().optional(), payment_id: z.string().uuid().optional(), client_id: z.string().uuid().optional(),
  data: z.record(z.any()).optional(),
  title: z.string().min(2).max(200).optional(), body_html: z.string().min(1).max(50_000).optional(),
  related_type: z.string().max(40).optional(), related_id: z.string().max(80).optional(),
  code: z.string().regex(/^TRC-[A-Z0-9]{8}$/).optional(),
})) {}
class TemplateDto extends createZodDto(z.object({ name: z.string().min(2).max(120), body: z.string().min(1).max(50_000) }).partial()) {}
class PreviewDto extends createZodDto(z.object({ body: z.string().min(1).max(50_000) })) {}
class VoidDto extends createZodDto(z.object({ reason: z.string().min(3).max(500) })) {}
class RegisterQuery extends createZodDto(z.object({
  type: z.string().optional(), q: z.string().optional(), related_id: z.string().optional(), sale_id: z.string().uuid().optional(), client_id: z.string().uuid().optional(),
  status: z.enum(['valid', 'void']).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).optional(), page_size: z.coerce.number().int().min(1).max(200).optional(),
})) {}

const hits = new Map<string, number[]>();

const appBase = (req: any) => `${req.protocol}://${req.get('host')}/app`;

@ApiTags('Documents') @ApiBearerAuth() @Controller()
export class DocumentsController {
  constructor(private svc: DocumentsService, private seed: PlatformSeedService) {}

  /** PLT-03: the register of every issued document, within the person's scope. */
  @Get('documents') @Can('documents', 'view')
  async register(@CurrentUser() u: AuthUser, @Query() q: RegisterQuery) { await this.seed.ensure(); return this.svc.register(u, q); }

  @Get('documents/templates') @Can('documents', 'templates')
  templates() { return this.svc.templates(); }

  @Post('documents/templates/preview') @Can('documents', 'templates') @HttpCode(200)
  preview(@Body() dto: PreviewDto) { return this.svc.preview(dto.body); }

  @Put('documents/templates/:type') @Can('documents', 'templates')
  saveTemplate(@Param('type') type: string, @Body() dto: TemplateDto) {
    if (dto.name === undefined && dto.body === undefined) throw new BadRequestException('Nothing to save');
    return this.svc.saveTemplate(type, dto);
  }

  @Post('documents/templates/:type/reset') @Can('documents', 'templates') @HttpCode(200)
  resetTemplate(@Param('type') type: string) { return this.svc.resetTemplate(type); }

  /** Issues a letter or receipt from the company's template for a sale, payment or client; returns the register entry (with the rendered HTML and code). */
  @Post('documents/issue') @Can('documents', 'issue')
  issue(@Body() dto: IssueDto, @CurrentUser() u: AuthUser, @Req() req: any) { return this.svc.issue(dto, u, appBase(req)); }

  @Get('documents/:code') @Can('documents', 'view')
  get(@Param('code') code: string, @CurrentUser() u: AuthUser) { return this.svc.get(u, code.toUpperCase()); }

  @Get('documents/:code/pdf') @Can('documents', 'view')
  async pdf(@Param('code') code: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.pdf(u, code.toUpperCase());
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(f.data.length), 'Content-Disposition': `inline; filename="${f.name}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(f.data);
  }

  @Post('documents/:code/void') @Can('documents', 'void') @HttpCode(200)
  void(@Param('code') code: string, @Body() dto: VoidDto, @CurrentUser() u: AuthUser) { return this.svc.void(u, code.toUpperCase(), dto.reason); }

  /** Checked by the page the QR code opens. No sign-in; shows only that the document is genuine, its kind, date and the holder's shortened name. */
  @Public() @Get('public/documents/:code')
  async verify(@Param('code') code: string, @Req() req: any) {
    const ip = req.ip ?? 'unknown'; const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 60) throw new BadRequestException('Too many checks; try again in a minute');
    hits.set(ip, [...recent, now]);
    if (!/^[A-Za-z0-9-]{6,24}$/.test(code)) throw new BadRequestException('That is not a document code');
    return this.svc.verify(code);
  }
}
