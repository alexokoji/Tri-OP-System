import { Controller, Get, Param, ParseUUIDPipe, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Can } from '../../platform/auth/decorators';
import { ClientDocsService } from './client-docs.service';

/** Payment vouchers (specification 9.3): a PDF for each payment to a supplier and for each bank payment, with its PV number and signature lines. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting')
export class VouchersController {
  constructor(private docs: ClientDocsService) {}

  @Get('bill-payments/:id/voucher.pdf') @Can('accounting', 'view')
  async billVoucher(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.docs.billPaymentVoucherPdf(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(f.buf.length), 'Content-Disposition': `attachment; filename="${f.name}"` }); return new StreamableFile(f.buf);
  }

  @Get('bank/payments/:id/voucher.pdf') @Can('accounting', 'view')
  async bankVoucher(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.docs.bankPaymentVoucherPdf(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(f.buf.length), 'Content-Disposition': `attachment; filename="${f.name}"` }); return new StreamableFile(f.buf);
  }
}
