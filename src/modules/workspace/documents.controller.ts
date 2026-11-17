import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { DocumentsService } from './documents.service';

const shares = { department_ids: z.array(z.string().uuid()).max(100).optional(), user_ids: z.array(z.string().uuid()).max(300).optional() };
class DocumentDto extends createZodDto(z.object({
  title: z.string().trim().min(2).max(200), description: z.string().max(2000).optional(), category: z.string().trim().max(60).optional(),
  file_ref: z.string().min(3).max(100), access: z.enum(['restricted', 'company']).default('restricted'), ...shares,
})) {}
class DocumentPatchDto extends createZodDto(z.object({
  title: z.string().trim().min(2).max(200), description: z.string().max(2000), category: z.string().trim().max(60),
  file_ref: z.string().min(3).max(100), access: z.enum(['restricted', 'company']), ...shares,
}).partial()) {}

/** Documents: upload a file, choose who can open it (departments, named people, or everyone), find it again. */
@ApiTags('Documents') @ApiBearerAuth() @Controller('library')
export class DocumentsController {
  constructor(private svc: DocumentsService) {}

  @Get() @Can('library', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.list(u, q) }; }

  @Post() @Can('library', 'upload')
  create(@Body() dto: DocumentDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto as any, u); }

  @Get(':id') @Can('library', 'view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.get(u, id); }

  @Patch(':id') @Can('library', 'view')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DocumentPatchDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto as any, u); }

  @Delete(':id') @Can('library', 'view')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.remove(id, u); }
}
