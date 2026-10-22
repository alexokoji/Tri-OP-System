import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { BiometricImportService } from './biometric-import.service';

const col = z.string().min(1).max(120);
class ImportDto extends createZodDto(z.object({
  file_ref: z.string().min(3), dry_run: z.boolean().optional(), mode: z.enum(['office', 'remote', 'field']).optional(),
  mapping: z.object({ employee: col.optional(), datetime: col.optional(), date: col.optional(), time: col.optional(), direction: col.optional(), device: col.optional() }).optional(),
})) {}

/** HR-06 Biometric device import: upload the log with POST /files, then post its reference here (dry_run first to see the report). */
@ApiTags('HR attendance import') @ApiBearerAuth() @Controller('hr/attendance')
export class BiometricImportController {
  constructor(private svc: BiometricImportService) {}

  @Post('import') @Can('hr', 'edit')
  run(@Body() dto: ImportDto, @CurrentUser() u: AuthUser) { return this.svc.run(u, dto); }

  @Get('imports') @Can('hr', 'edit')
  async history() { return { data: await this.svc.history() }; }

  @Get('imports/template.csv') @Can('hr', 'edit') @Header('content-type', 'text/csv; charset=utf-8')
  template() { return this.svc.template(); }

  @Get('imports/:id') @Can('hr', 'edit')
  one(@Param('id', ParseUUIDPipe) id: string) { return this.svc.one(id); }
}
