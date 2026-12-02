import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ClientDocsService } from './client-docs.service';
import { ReceivablesService } from './receivables.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-31');
class ModeDto extends createZodDto(z.object({ sale_recognition: z.enum(['contract', 'allocation', 'full_payment']) })) {}
class AllocateDto extends createZodDto(z.object({ date: date.optional() })) {}
class StatementMailDto extends createZodDto(z.object({ client_id: z.string().uuid().optional(), sale_id: z.string().uuid().optional(), from: date.optional(), to: date.optional() }).refine((v) => v.client_id || v.sale_id, 'Choose a client or a contract')) {}
class TermsDto extends createZodDto(z.object({ commission_pct: z.number().min(0).max(100).nullable() })) {}

/** Receivables (specification section 10): contracts, receipts, the statement of account and the aging. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting/receivables')
export class ReceivablesController {
  constructor(private svc: ReceivablesService, private docs: ClientDocsService) {}

  @Get('settings') @Can('accounting', 'view')
  settings() { return this.svc.settings(); }
  @Put('settings') @Can('accounting', 'close')
  setMode(@Body() dto: ModeDto, @CurrentUser() u: AuthUser) { return this.svc.setMode(dto.sale_recognition, u.id); }

  @Get('contracts') @Can('accounting', 'view')
  async contracts(@Query('status') status?: string, @Query('recognised') recognised?: string) { return { data: await this.svc.contracts({ status, recognised }) }; }
  @Get('contracts/:id/schedule') @Can('accounting', 'view')
  schedule(@Param('id', ParseUUIDPipe) id: string) { return this.svc.schedule(id); }
  @Post('contracts/:id/allocate') @Can('accounting', 'post')
  allocate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AllocateDto, @CurrentUser() u: AuthUser) { return this.svc.allocate(id, dto, u.id); }
  @Patch('contracts/:id/terms') @Can('accounting', 'post')
  terms(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TermsDto, @CurrentUser() u: AuthUser) { return this.svc.setTerms(id, dto, u.id); }

  @Get('receipts') @Can('accounting', 'view')
  async receipts(@Query('from') from?: string, @Query('to') to?: string) { return { data: await this.svc.receipts({ from, to }) }; }

  /** The official receipt as a PDF, and by email to the client. */
  @Get('receipts/:id/pdf') @Can('accounting', 'view')
  async receiptPdf(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    const f = await this.docs.receiptPdf(id, u);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(f.buf.length), 'Content-Disposition': `attachment; filename="${f.name}"` }); return new StreamableFile(f.buf);
  }
  @Post('receipts/:id/email') @Can('accounting', 'post')
  emailReceipt(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.docs.emailReceipt(id, u); }
  @Post('statement/email') @Can('accounting', 'post')
  emailStatement(@Body() dto: StatementMailDto, @CurrentUser() u: AuthUser) { return this.docs.emailStatement(dto, u); }

  @Get('statement') @Can('accounting', 'view')
  statement(@Query('client_id') clientId?: string, @Query('sale_id') saleId?: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.statement({ client_id: clientId, sale_id: saleId, from, to }); }

  @Get('aging') @Can('accounting', 'view')
  aging(@Query('as_at') asAt = today()) { return this.svc.aging(asAt); }
}
