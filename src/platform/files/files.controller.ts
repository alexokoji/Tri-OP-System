import { Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { cfg } from '../../config';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser } from '../auth/decorators';
import { FilesService } from './files.service';
import { INLINE_TYPES } from './sniff';

@ApiTags('Files') @ApiBearerAuth() @Controller('files')
export class FilesController {
  constructor(private svc: FilesService) {}

  /** Upload first, then give the returned `ref` to the record that should keep the file. Files nobody takes within 24 hours are deleted. */
  @Post() @Can('files', 'upload')
  @ApiConsumes('multipart/form-data') @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, purpose: { type: 'string' } }, required: ['file'] } })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } }))
  upload(@UploadedFile() file: Express.Multer.File, @CurrentUser() u: AuthUser, @Query('purpose') purpose?: string) {
    return this.svc.upload(u, file ? { originalname: file.originalname, buffer: file.buffer, size: file.size } : undefined, purpose);
  }

  @Get('admin/usage') @Can('files', 'manage')
  usage() { return this.svc.usage(); }

  @Get(':id') @Can('files', 'upload')
  meta(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.meta(u, id); }

  /** Sent as a download. Images and PDFs can be shown in the page with ?inline=1; nothing else is ever rendered by the browser. */
  @Get(':id/download') @Can('files', 'upload')
  async download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response, @Query('inline') inline?: string) {
    const f = await this.svc.download(u, id);
    const show = inline === '1' && INLINE_TYPES.has(f.contentType);
    res.set({
      'Content-Type': f.contentType,
      'Content-Length': String(f.data.length),
      'Content-Disposition': `${show ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(f.data);
  }

  @Delete(':id') @Can('files', 'upload')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.remove(u, id); }
}
