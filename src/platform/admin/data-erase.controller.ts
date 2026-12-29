import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser, NoTx } from '../auth/decorators';
import { DataEraseService } from './data-erase.service';

class EraseDto extends createZodDto(z.object({ password: z.string().min(1).max(200), confirm: z.string().max(60) })) {}

/** Erasing all of the company's data, leaving the main administrator. Only the main administrator, who must confirm with their password. */
@ApiTags('Admin') @ApiBearerAuth() @Controller('admin/erase')
export class DataEraseController {
  constructor(private svc: DataEraseService) {}

  /** What would be erased and what stays. Nothing is changed. */
  @Get('preview') @Can('admin', 'manage_settings') @NoTx()
  preview(@CurrentUser() u: AuthUser) { return this.svc.preview(u); }

  @Post() @Can('admin', 'manage_settings') @NoTx()
  erase(@Body() dto: EraseDto, @CurrentUser() u: AuthUser) { return this.svc.erase(u, dto); }
}
