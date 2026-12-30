import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { WorkspaceAccessService } from './workspace-access.service';
import { ZohoService } from './zoho.service';

const idRule = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/, 'Not a valid Zoho id');
/** A Zoho id from the address or a form; anything else is a plain 400 instead of reaching Zoho. */
const zid = { parse: (v: unknown) => { const r = idRule.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues[0]?.message ?? 'Not a valid Zoho id'); return r.data; } };
class ConnectDto extends createZodDto(z.object({ dc: z.string().max(10), client_id: z.string().trim().min(5).max(120), client_secret: z.string().trim().max(200).optional(), code: z.string().trim().min(5).max(300) })) {}
class FolderDto extends createZodDto(z.object({ parent_id: idRule, name: z.string().trim().min(1).max(200) })) {}
class DocDto extends createZodDto(z.object({ parent_id: idRule, name: z.string().trim().min(1).max(200), kind: z.enum(['writer', 'sheet', 'show']) })) {}
class SendDto extends createZodDto(z.object({ file_id: z.string().uuid(), folder_id: idRule })) {}
class RenameDto extends createZodDto(z.object({ name: z.string().trim().min(1).max(200) })) {}
class WhereDto extends createZodDto(z.object({ to: idRule })) {}
class ShareDto extends createZodDto(z.object({ allow_download: z.boolean().optional(), expires: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })) {}
class InviteDto extends createZodDto(z.object({ email: z.string().email().max(200), role: z.enum(['view', 'edit']), note: z.string().max(300).optional() })) {}
class RulesDto extends createZodDto(z.object({ name: z.string().trim().min(1).max(200), rules: z.array(z.object({ kind: z.enum(['role', 'department', 'user']), target_id: z.string().trim().min(1).max(80), level: z.enum(['view', 'upload', 'manage']) })).max(60) })) {}
const VIEWABLE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Zoho WorkDrive inside Tri-OP (Workspace). One Zoho account is connected for the company; the Workspace permission and each folder's access rules decide who may do what. */
@ApiTags('Workspace (Zoho)') @ApiBearerAuth() @Controller('zoho')
export class ZohoController {
  constructor(private svc: ZohoService, private policy: PolicyService, private access: WorkspaceAccessService) {}

  @Get('status') @Can('workspace', 'view')
  status(@CurrentUser() u: AuthUser) { return this.svc.status(this.policy.can(u, 'workspace', 'connect')); }

  @Post('connect') @Can('workspace', 'connect')
  connect(@Body() dto: ConnectDto, @CurrentUser() u: AuthUser) { return this.svc.connect(dto, u.id); }

  @Post('disconnect') @Can('workspace', 'connect')
  disconnect(@CurrentUser() u: AuthUser) { return this.svc.disconnect(u.id); }

  /** Where to start: the team folders and the connected person's own folders, only those the person may open. */
  @Get('roots') @Can('workspace', 'view')
  async roots(@CurrentUser() u: AuthUser) {
    const r = await this.svc.roots();
    return { ...r, roots: await this.access.filterRoots(u, r.roots) };
  }

  @Get('folders/:id') @Can('workspace', 'view')
  async list(@Param('id') id: string, @CurrentUser() u: AuthUser, @Query('offset') offset?: string) {
    const folder = zid.parse(id);
    await this.access.require(u, folder, 'view');
    const r = await this.svc.list(folder, Math.max(0, Number(offset) || 0));
    const f = await this.access.filterItems(u, folder, r.items);
    return { items: f.items, next_offset: r.next_offset, level: f.level };
  }

  @Get('items/:id') @Can('workspace', 'view')
  async info(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const i = zid.parse(id); const level = await this.access.require(u, i, 'view');
    return { ...(await this.svc.info(i)), level };
  }

  /** The file itself. Pictures and PDFs can be shown in the page with ?inline=1; everything else is a download. */
  @Get('items/:id/download') @Can('workspace', 'view')
  async download(@Param('id') id: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response, @Query('inline') inline?: string) {
    const i = zid.parse(id); await this.access.require(u, i, 'view');
    const f = await this.svc.download(i);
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
  async upload(@UploadedFile() file: Express.Multer.File, @Body('folder_id') folderId: string, @CurrentUser() u: AuthUser) {
    if (!file) throw new BadRequestException('Choose a file');
    const f = zid.parse(folderId); await this.access.require(u, f, 'upload');
    return this.svc.upload(f, { originalname: Buffer.from(file.originalname, 'latin1').toString('utf8'), buffer: file.buffer, mimetype: file.mimetype }, u.id);
  }

  @Post('folders') @Can('workspace', 'upload')
  async createFolder(@Body() dto: FolderDto, @CurrentUser() u: AuthUser) { await this.access.require(u, dto.parent_id, 'upload'); return this.svc.createFolder(dto.parent_id, dto.name, u.id); }

  /** A new Writer document, Sheet spreadsheet or Show presentation, made in Zoho. */
  @Post('documents') @Can('workspace', 'upload')
  async createDocument(@Body() dto: DocDto, @CurrentUser() u: AuthUser) { await this.access.require(u, dto.parent_id, 'upload'); return this.svc.createDocument(dto.parent_id, dto.name, dto.kind, u.id); }

  /** A file from Tri-OP (Documents, for example) sent into a Zoho folder. */
  @Post('send') @Can('workspace', 'upload')
  async send(@Body() dto: SendDto, @CurrentUser() u: AuthUser) { await this.access.require(u, dto.folder_id, 'upload'); return this.svc.sendFile(dto.file_id, dto.folder_id, u); }

  /** A Zoho file kept in Tri-OP's Documents. */
  @Post('items/:id/save-to-documents') @Can('workspace', 'view')
  async saveToDocuments(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    if (!this.policy.can(u, 'library', 'upload')) throw new BadRequestException('Your role cannot add documents');
    const i = zid.parse(id); await this.access.require(u, i, 'view');
    return this.svc.saveToDocuments(i, u);
  }

  /** Search across all of Workspace, showing only what the person may open. */
  @Get('search') @Can('workspace', 'view')
  async search(@Query('q') q: string, @CurrentUser() u: AuthUser, @Query('offset') offset?: string) {
    const text = String(q ?? '').trim(); if (text.length < 2) throw new BadRequestException('Type at least two letters to search');
    const r = await this.svc.search(text.slice(0, 100), Math.max(0, Number(offset) || 0));
    return { items: await this.access.filterFound(u, r.items), next_offset: r.next_offset };
  }

  /** What was moved to a folder's trash, for those who manage it. */
  @Get('folders/:id/trash') @Can('workspace', 'manage')
  async trashList(@Param('id') id: string, @CurrentUser() u: AuthUser) { const f = zid.parse(id); await this.access.require(u, f, 'manage'); return { items: await this.svc.trashed(f) }; }

  @Get('items/:id/versions') @Can('workspace', 'view')
  async versions(@Param('id') id: string, @CurrentUser() u: AuthUser) { const i = zid.parse(id); await this.access.require(u, i, 'view'); return { versions: await this.svc.versions(i) }; }

  @Post('items/:id/versions') @Can('workspace', 'upload')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } }))
  async newVersion(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @CurrentUser() u: AuthUser) {
    if (!file) throw new BadRequestException('Choose a file');
    const i = zid.parse(id); await this.access.require(u, i, 'upload');
    return this.svc.uploadVersion(i, { originalname: file.originalname, buffer: file.buffer, mimetype: file.mimetype }, u.id);
  }

  @Post('items/:id/invite') @Can('workspace', 'manage')
  async invite(@Param('id') id: string, @Body() dto: InviteDto, @CurrentUser() u: AuthUser) { const i = zid.parse(id); await this.access.require(u, i, 'manage'); return this.svc.invite(i, dto.email, dto.role, u.id, dto.note); }

  @Patch('items/:id') @Can('workspace', 'manage')
  async rename(@Param('id') id: string, @Body() dto: RenameDto, @CurrentUser() u: AuthUser) { const i = zid.parse(id); await this.access.require(u, i, 'manage'); return this.svc.rename(i, dto.name, u.id); }

  @Post('items/:id/move') @Can('workspace', 'manage')
  async move(@Param('id') id: string, @Body() dto: WhereDto, @CurrentUser() u: AuthUser) {
    const i = zid.parse(id); await this.access.require(u, i, 'manage'); await this.access.require(u, dto.to, 'upload');
    return this.svc.move(i, dto.to, u.id);
  }

  @Post('items/:id/copy') @Can('workspace', 'upload')
  async copy(@Param('id') id: string, @Body() dto: WhereDto, @CurrentUser() u: AuthUser) {
    const i = zid.parse(id); await this.access.require(u, i, 'view'); await this.access.require(u, dto.to, 'upload');
    return this.svc.copy(i, dto.to, u.id);
  }

  @Delete('items/:id') @Can('workspace', 'manage')
  async trash(@Param('id') id: string, @CurrentUser() u: AuthUser) { const i = zid.parse(id); await this.access.require(u, i, 'manage'); return this.svc.trash(i, u.id); }

  @Post('items/:id/restore') @Can('workspace', 'manage')
  async restore(@Param('id') id: string, @CurrentUser() u: AuthUser) { const i = zid.parse(id); await this.access.require(u, i, 'manage'); return this.svc.restore(i, u.id); }

  @Post('items/:id/share') @Can('workspace', 'manage')
  async share(@Param('id') id: string, @Body() dto: ShareDto, @CurrentUser() u: AuthUser) { const i = zid.parse(id); await this.access.require(u, i, 'manage'); return this.svc.shareLink(i, u.id, dto); }

  // Who may open what
  @Get('access/directory') @Can('workspace', 'manage')
  directory() { return this.access.directory(); }

  @Get('access/overview') @Can('workspace', 'connect')
  overview() { return this.access.overview(); }

  @Get('access/:folderId') @Can('workspace', 'manage')
  rules(@Param('folderId') id: string, @CurrentUser() u: AuthUser, @Query('name') name?: string) { return this.access.rules(u, zid.parse(id), name); }

  @Put('access/:folderId') @Can('workspace', 'manage')
  setRules(@Param('folderId') id: string, @Body() dto: RulesDto, @CurrentUser() u: AuthUser) { return this.access.setRules(u, zid.parse(id), dto.name, dto.rules as any); }
}
