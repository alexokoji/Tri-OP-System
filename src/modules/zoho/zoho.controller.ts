import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { ZohoService } from './zoho.service';

const idRule = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/, 'Not a valid Zoho id');
/** A Zoho id from the address or a form; anything else is a plain 400 instead of reaching Zoho. */
const zid = { parse: (v: unknown) => { const r = idRule.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues[0]?.message ?? 'Not a valid Zoho id'); return r.data; } };
class ConnectDto extends createZodDto(z.object({ dc: z.string().max(10), client_id: z.string().trim().min(5).max(120), client_secret: z.string().trim().max(200).optional(), code: z.string().trim().min(5).max(300) })) {}
class FolderDto extends createZodDto(z.object({ parent_id: idRule, name: z.string().trim().min(1).max(200) })) {}
class DocDto extends createZodDto(z.object({ parent_id: idRule, name: z.string().trim().min(1).max(200), kind: z.enum(['writer', 'sheet', 'show']) })) {}
class SendDto extends createZodDto(z.object({ file_id: z.string().uuid(), folder_id: idRule })) {}
class RenameDto extends createZodDto(z.object({ name: z.string().trim().min(1).max(200) })) {}
const VIEWABLE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Zoho WorkDrive inside Tri-OP (Workspace). The company connects one Zoho account; the Workspace permission decides who may use it. */
@ApiTags('Workspace (Zoho)') @ApiBearerAuth() @Controller('zoho')
export class ZohoController {
  constructor(private svc: ZohoService, private policy: PolicyService) {}

  @Get('status') @Can('workspace', 'view')
  status(@CurrentUser() u: AuthUser) { return this.svc.status(this.policy.can(u, 'workspace', 'connect')); }

  @Post('connect') @Can('workspace', 'connect')
  connect(@Body() dto: ConnectDto, @CurrentUser() u: AuthUser) { return this.svc.connect(dto, u.id); }

  @Post('disconnect') @Can('workspace', 'connect')
  disconnect(@CurrentUser() u: AuthUser) { return this.svc.disconnect(u.id); }

  @Get('roots') @Can('workspace', 'view')
  roots() { return this.svc.roots(); }

  @Get('folders/:id') @Can('workspace', 'view')
  list(@Param('id') id: string, @Query('offset') offset?: string) { return this.svc.list(zid.parse(id), Math.max(0, Number(offset) || 0)); }

  @Get('items/:id') @Can('workspace', 'view')
  info(@Param('id') id: string) { return this.svc.info(zid.parse(id)); }

  /** The file itself. Pictures and PDFs can be shown in the page with ?inline=1; everything else is a download. */
  @Get('items/:id/download') @Can('workspace', 'view')
  async download(@Param('id') id: string, @Res({ passthrough: true }) res: Response, @Query('inline') inline?: string) {
    const f = await this.svc.download(zid.parse(id));
    const show = inline === '1' && VIEWABLE.has(f.contentType);
    res.set({
      'Content-Type': f.contentType, 'Content-Length': String(f.buffer.length),
      'Content-Disposition': `${show ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'", 'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(f.buffer);
  }

  @Post('upload') @Can('workspace', 'upload')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } }))
  upload(@UploadedFile() file: Express.Multer.File, @Body('folder_id') folderId: string, @CurrentUser() u: AuthUser) {
    if (!file) throw new BadRequestException('Choose a file');
    return this.svc.upload(zid.parse(folderId), { originalname: Buffer.from(file.originalname, 'latin1').toString('utf8'), buffer: file.buffer, mimetype: file.mimetype }, u.id);
  }

  @Post('folders') @Can('workspace', 'manage')
  createFolder(@Body() dto: FolderDto, @CurrentUser() u: AuthUser) { return this.svc.createFolder(dto.parent_id, dto.name, u.id); }

  /** A new Writer document, Sheet spreadsheet or Show presentation, made in Zoho. */
  @Post('documents') @Can('workspace', 'upload')
  createDocument(@Body() dto: DocDto, @CurrentUser() u: AuthUser) { return this.svc.createDocument(dto.parent_id, dto.name, dto.kind, u.id); }

  /** A file from Tri-OP (Documents, for example) sent into a Zoho folder. */
  @Post('send') @Can('workspace', 'upload')
  send(@Body() dto: SendDto, @CurrentUser() u: AuthUser) { return this.svc.sendFile(dto.file_id, dto.folder_id, u); }

  /** A Zoho file kept in Tri-OP's Documents. */
  @Post('items/:id/save-to-documents') @Can('workspace', 'view')
  saveToDocuments(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    if (!this.policy.can(u, 'library', 'upload')) throw new BadRequestException('Your role cannot add documents');
    return this.svc.saveToDocuments(zid.parse(id), u);
  }

  @Patch('items/:id') @Can('workspace', 'manage')
  rename(@Param('id') id: string, @Body() dto: RenameDto, @CurrentUser() u: AuthUser) { return this.svc.rename(zid.parse(id), dto.name, u.id); }

  @Delete('items/:id') @Can('workspace', 'manage')
  trash(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.trash(zid.parse(id), u.id); }

  @Post('items/:id/share') @Can('workspace', 'manage')
  share(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.shareLink(zid.parse(id), u.id); }
}
