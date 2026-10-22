import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser } from '../auth/decorators';
import { LINK_CATEGORIES, LINK_TYPES, LinkedDocsService } from './linked-docs.service';

const type = z.enum(LINK_TYPES);
class AddDto extends createZodDto(z.object({ entity_type: type, entity_id: z.string().uuid(), url: z.string().min(10).max(2000), title: z.string().min(2).max(150), note: z.string().max(500).optional(), category: z.enum(LINK_CATEGORIES).optional() })) {}
class PatchDto extends createZodDto(z.object({ title: z.string().min(2).max(150), note: z.string().max(500).nullable(), category: z.enum(LINK_CATEGORIES) }).partial()) {}
class TestDto extends createZodDto(z.object({ url: z.string().min(10).max(2000) })) {}

/** Google Drive links on a record. Access follows the record: whoever may see (or change) the client, plot, sale, document, project or ticket may see (or change) its links. */
@ApiTags('Channels: Google Drive') @ApiBearerAuth() @Controller()
export class LinkedDocsController {
  constructor(private svc: LinkedDocsService) {}

  @Get('linked-documents')
  async list(@CurrentUser() u: AuthUser, @Query('entity_type') t: string, @Query('entity_id') id: string) {
    const p = z.object({ t: type, id: z.string().uuid() }).safeParse({ t, id });
    if (!p.success) throw new BadRequestException('Give a valid entity_type and entity_id');
    return { data: await this.svc.list(u, p.data.t, p.data.id) };
  }

  @Post('linked-documents')
  add(@CurrentUser() u: AuthUser, @Body() dto: AddDto) { return this.svc.add(u, dto); }

  @Patch('linked-documents/:id')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchDto) { return this.svc.update(u, id, dto); }

  @Delete('linked-documents/:id')
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(u, id); }

  @Post('linked-documents/:id/open') @HttpCode(200)
  opened(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.opened(u, id); }

  @Post('linked-documents/:id/check') @HttpCode(200)
  check(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.recheck(u, id); }

  @Get('admin/channels/drive/status') @Can('admin', 'manage_settings')
  status() { return this.svc.status(); }

  @Post('admin/channels/drive/test') @Can('admin', 'manage_settings') @HttpCode(200)
  test(@Body() dto: TestDto) { return this.svc.test(dto.url); }
}
