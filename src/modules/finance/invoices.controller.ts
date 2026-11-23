import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { InvoicesService } from './invoices.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const line = z.object({ description: z.string().trim().min(1, 'Describe the line').max(300), quantity: z.number().positive().max(1_000_000).default(1), unit_price_kobo: z.number().int().min(0), tax_code: z.string().trim().min(2).max(40).optional() });
const base = {
  customer_name: z.string().trim().min(2, 'Enter the customer').max(200), customer_ref: z.string().trim().max(120).nullish(),
  income_type: z.enum(['facility_management', 'consultancy', 'rent', 'other']), description: z.string().max(2000).nullish(),
  terms_days: z.number().int().min(0).max(365).optional(), due_date: date.optional(), add_vat: z.boolean().optional(),
  lines: z.array(line).min(1, 'An invoice needs at least one line').max(50),
};
class CreateInvoiceDto extends createZodDto(z.object(base)) {}
class UpdateInvoiceDto extends createZodDto(z.object(base).partial()) {}
class IssueDto extends createZodDto(z.object({ issue_date: date.optional() })) {}
class PaymentDto extends createZodDto(z.object({
  amount_kobo: z.number().int().positive(), method: z.enum(['bank_transfer', 'cash', 'cheque', 'pos']).optional(), paid_on: date.optional(),
  reference: z.string().max(120).optional(), note: z.string().max(1000).optional(), proof_file: z.string().regex(/^file:[0-9a-f-]{36}$/i, 'Upload the evidence first and pass the returned ref').optional(),
})) {}
class VoidDto extends createZodDto(z.object({ reason: z.string().trim().min(5, 'A reason is required') })) {}

@ApiTags('Finance: invoices') @ApiBearerAuth() @Controller('invoices')
export class InvoicesController {
  constructor(private svc: InvoicesService) {}

  @Get() @Can('invoices', 'view')
  list(@Query('status') status?: string, @Query('income_type') incomeType?: string, @Query('q') q?: string, @Query('overdue') overdue?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.list({ status, income_type: incomeType, q, overdue: overdue === 'true', from, to });
  }

  @Get('aging') @Can('invoices', 'view')
  aging(@Query('as_of') asOf?: string) { return this.svc.aging(asOf); }

  @Get(':id') @Can('invoices', 'view')
  get(@Param('id', ParseUUIDPipe) id: string) { return this.svc.get(id); }

  @Get(':id/pdf') @Can('invoices', 'view')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.pdf(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${f.name}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(f.data);
  }

  @Get(':id/payments/:paymentId/receipt') @Can('invoices', 'view')
  async receipt(@Param('id', ParseUUIDPipe) id: string, @Param('paymentId', ParseUUIDPipe) paymentId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.svc.receiptPdf(id, paymentId);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${f.name}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(f.data);
  }

  @Post() @Can('invoices', 'create')
  create(@Body() dto: CreateInvoiceDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto as any, u); }

  @Put(':id') @Can('invoices', 'create')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInvoiceDto) { return this.svc.update(id, dto as any); }

  @Delete(':id') @Can('invoices', 'create')
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.svc.deleteDraft(id); }

  @Post(':id/issue') @Can('invoices', 'issue')
  issue(@Param('id', ParseUUIDPipe) id: string, @Body() dto: IssueDto, @CurrentUser() u: AuthUser) { return this.svc.issue(id, u, dto.issue_date); }

  @Post(':id/payments') @Can('invoices', 'pay')
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PaymentDto, @CurrentUser() u: AuthUser) { return this.svc.recordPayment(id, dto, u); }

  @Post(':id/void') @Can('invoices', 'void')
  voidIt(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @CurrentUser() u: AuthUser) { return this.svc.void(id, dto.reason, u); }
}
