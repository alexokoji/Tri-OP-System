import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ReceivablesService } from './receivables.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-31');
class ModeDto extends createZodDto(z.object({ sale_recognition: z.enum(['contract', 'allocation', 'full_payment']) })) {}
class AllocateDto extends createZodDto(z.object({ date: date.optional() })) {}
class TermsDto extends createZodDto(z.object({ commission_pct: z.number().min(0).max(100).nullable() })) {}

/** Receivables (specification section 10): contracts, receipts, the statement of account and the aging. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting/receivables')
export class ReceivablesController {
  constructor(private svc: ReceivablesService) {}

  @Get('settings') @Can('accounting', 'view')
  settings() { return this.svc.settings(); }
  @Put('settings') @Can('accounting', 'close')
  setMode(@Body() dto: ModeDto, @CurrentUser() u: AuthUser) { return this.svc.setMode(dto.sale_recognition, u.id); }

  @Get('contracts') @Can('accounting', 'view')
  async contracts(@Query('status') status?: string, @Query('recognised') recognised?: string) { return { data: await this.svc.contracts({ status, recognised }) }; }
  @Post('contracts/:id/allocate') @Can('accounting', 'post')
  allocate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AllocateDto, @CurrentUser() u: AuthUser) { return this.svc.allocate(id, dto, u.id); }
  @Patch('contracts/:id/terms') @Can('accounting', 'post')
  terms(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TermsDto, @CurrentUser() u: AuthUser) { return this.svc.setTerms(id, dto, u.id); }

  @Get('receipts') @Can('accounting', 'view')
  async receipts(@Query('from') from?: string, @Query('to') to?: string) { return { data: await this.svc.receipts({ from, to }) }; }

  @Get('statement') @Can('accounting', 'view')
  statement(@Query('client_id') clientId?: string, @Query('sale_id') saleId?: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.statement({ client_id: clientId, sale_id: saleId, from, to }); }

  @Get('aging') @Can('accounting', 'view')
  aging(@Query('as_at') asAt = today()) { return this.svc.aging(asAt); }
}
