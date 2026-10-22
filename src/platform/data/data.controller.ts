import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser } from '../auth/decorators';
import { assertFormat, ExportService } from './export.service';
import { ImportService } from './import.service';
import { MaintenanceService } from './maintenance.service';
import { MigrationService } from './migration.service';

class MergeDto extends createZodDto(z.object({ keep_id: z.string().uuid(), merge_ids: z.array(z.string().uuid()).min(1).max(10), reason: z.string().max(300).optional() })) {}

const send = (res: Response, f: { data: Buffer; name: string; type: string }) => {
  res.set({ 'Content-Type': f.type, 'Content-Length': String(f.data.length), 'Content-Disposition': `attachment; filename="${f.name}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  return new StreamableFile(f.data);
};

/** PLT-06: data administration. */
@ApiTags('Data administration') @ApiBearerAuth() @Controller('data')
export class DataController {
  constructor(private imp: ImportService, private exp: ExportService, private maint: MaintenanceService, private migration: MigrationService) {}

  // Import
  @Get('import/kinds') @Can('data', 'import', 'migrate')
  kinds() { return { data: this.imp.kinds() }; }

  @Get('import/:kind/template') @Can('data', 'import', 'migrate')
  async template(@Param('kind') kind: string, @Query('format') format: string, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.imp.template(kind, format === 'xlsx' ? 'xlsx' : 'csv'));
  }

  /** Dry run by default: checks the file and reports row by row. Add dry_run=false to import; skip_errors=true imports the valid rows when others fail. */
  @Post('import/:kind') @Can('data', 'import', 'migrate') @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: cfg.maxUploadBytes, files: 1 } }))
  importFile(@Param('kind') kind: string, @UploadedFile() file: Express.Multer.File, @Query('dry_run') dry: string, @Query('skip_errors') skip: string, @CurrentUser() u: AuthUser) {
    return this.imp.run(u, kind, file ? { originalname: file.originalname, buffer: file.buffer } : undefined, { commit: dry === 'false', skipErrors: skip === 'true' });
  }

  @Get('imports') @Can('data', 'import', 'migrate')
  async imports() { return { data: await this.imp.runs() }; }

  @Get('imports/:id') @Can('data', 'import', 'migrate')
  importDetail(@Param('id', ParseUUIDPipe) id: string) { return this.imp.runDetail(id); }

  @Get('migration/reconciliation') @Can('data', 'migrate')
  reconciliation() { return this.migration.reconciliation(); }

  // Export and backup
  @Get('export') @Can('data', 'export')
  exportKinds(@CurrentUser() u: AuthUser) { return { data: this.exp.entities(u) }; }

  @Get('export/:entity') @Can('data', 'export')
  async exportTable(@Param('entity') entity: string, @Query('format') format: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.exp.table(u, entity, assertFormat(format)));
  }

  @Get('snapshot') @Can('data', 'backup')
  async snapshot(@CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    const f = await this.exp.snapshot(u);
    res.set('X-Snapshot-SHA256', f.sha);
    return send(res, f);
  }

  @Get('exports') @Can('data', 'export', 'backup')
  async exportHistory() { return { data: await this.exp.history() }; }

  // Checks, recycle bin, merge
  @Get('integrity') @Can('data', 'integrity')
  integrity() { return this.maint.integrity(); }

  @Get('bin') @Can('data', 'bin')
  async bin() { return { data: await this.maint.bin() }; }

  @Post('bin/:entity/:id/restore') @Can('data', 'bin') @HttpCode(200)
  restore(@Param('entity') entity: string, @Param('id', ParseUUIDPipe) id: string) { return this.maint.restore(entity, id); }

  @Delete('bin/:entity/:id') @Can('data', 'bin')
  purge(@Param('entity') entity: string, @Param('id', ParseUUIDPipe) id: string) { return this.maint.purge(entity, id); }

  @Get('duplicates/clients') @Can('data', 'merge')
  async duplicates() { return { data: await this.maint.duplicates() }; }

  @Post('merge/clients') @Can('data', 'merge') @HttpCode(200)
  merge(@Body() dto: MergeDto, @CurrentUser() u: AuthUser) { return this.maint.mergeClients(u, dto.keep_id, dto.merge_ids, dto.reason); }

  @Get('merges') @Can('data', 'merge')
  async merges() { return { data: await this.maint.merges() }; }
}
