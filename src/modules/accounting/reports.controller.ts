import { Body, Controller, Get, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { AccountingFoundationService } from './foundation.service';
import { PACK_SECTIONS, PackService } from './pack.service';
import { Frame, renderPdf, renderXlsx } from './report-doc';
import { ClientDocsService } from './client-docs.service';
import { REPORT_CATALOG, ReportParams, ReportsService } from './reports.service';
import { DbService } from '../../db/db.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
class PackDto extends createZodDto(z.object({
  period: z.object({ kind: z.enum(['month', 'quarter', 'ytd', 'custom']), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), quarter: z.string().optional(), from: date.optional(), to: date.optional() }),
  compare: z.enum(['none', 'previous', 'last_year']).optional(), estate_id: z.string().uuid().optional(), include: z.array(z.string()).optional(), comments: z.string().max(3000).optional(), format: z.enum(['pdf', 'xlsx', 'both']).optional(),
})) {}
class EmailReportDto extends createZodDto(z.object({ to: z.string().email('Enter a full email address'), note: z.string().max(1000).optional() })) {}
class CloseYearDto extends createZodDto(z.object({ fy: z.number().int().min(2000).max(2200) })) {}

/** Reports (specification sections 19 to 21): every report as a document, as a PDF or Excel download, the management pack, and the year-end close. */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting')
export class ReportsController {
  constructor(private reports: ReportsService, private pack: PackService, private foundation: AccountingFoundationService, private db: DbService, private docs: ClientDocsService) {}

  @Get('reports/catalog') @Can('accounting', 'view')
  catalog() { return { data: REPORT_CATALOG, pack_sections: PACK_SECTIONS.map((s) => ({ key: s.key, label: s.label, default: s.key !== 'general_ledger' })) }; }

  private params(q: Record<string, string>): ReportParams { return { from: q.from, to: q.to, as_at: q.as_at, compare: q.compare as any, estate_id: q.estate_id, department_id: q.department_id, bank_code: q.bank_code, account: q.account, client_id: q.client_id, vendor_id: q.vendor_id, sale_id: q.sale_id, month: q.month, hide_zero: q.hide_zero !== 'false' }; }

  @Get('reports/doc/:key') @Can('accounting', 'view')
  doc(@Param('key') key: string, @Query() q: Record<string, string>) { return this.reports.build(key, this.params(q)); }

  @Get('reports/doc/:key/download') @Can('accounting', 'export')
  async download(@Param('key') key: string, @Query() q: Record<string, string>, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) {
    const format = q.format === 'xlsx' ? 'xlsx' : 'pdf'; const doc = await this.reports.build(key, this.params(q));
    const company = (await this.db.one<any>(`SELECT name FROM companies WHERE id = $1`, [this.db.companyId]))!.name; const frame: Frame = { company, generatedBy: u.fullName ?? 'TriOp', generatedAt: new Date() };
    const buf = format === 'pdf' ? await renderPdf([doc], frame) : await renderXlsx([doc], frame);
    res.set({ 'Content-Type': format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Length': String(buf.length), 'Content-Disposition': `attachment; filename="${doc.filename.replace('{ext}', format)}"` });
    return new StreamableFile(buf);
  }

  /** Email a report as a PDF. The report's own filters go in the query, the address in the body. */
  @Post('reports/doc/:key/email') @Can('accounting', 'export')
  async emailDoc(@Param('key') key: string, @Query() q: Record<string, string>, @Body() dto: EmailReportDto, @CurrentUser() u: AuthUser) {
    const doc = await this.reports.build(key, this.params(q));
    const company = (await this.db.one<any>(`SELECT name FROM companies WHERE id = $1`, [this.db.companyId]))!.name; const frame: Frame = { company, generatedBy: u.fullName ?? 'TriOp', generatedAt: new Date() };
    return this.docs.emailReport(doc, await renderPdf([doc], frame), dto.to, dto.note, u);
  }

  @Post('reports/pack') @Can('accounting', 'export')
  buildPack(@Body() dto: PackDto, @CurrentUser() u: AuthUser) { return this.pack.build(dto as any, u); }
  @Get('reports/packs') @Can('accounting', 'view')
  async packs() { return { data: await this.pack.list() }; }

  @Get('year-end') @Can('accounting', 'view')
  async years() { return { closed: await this.foundation.closedYears(), years: await this.foundation.years() }; }
  @Post('year-end/close') @Can('accounting', 'close')
  closeYear(@Body() dto: CloseYearDto, @CurrentUser() u: AuthUser) { return this.foundation.closeYear(dto.fy, u.id); }
}
void today;
