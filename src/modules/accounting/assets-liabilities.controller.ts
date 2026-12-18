import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { AccountingFoundationService } from './foundation.service';
import { InventoryCostService } from './inventory-cost.service';
import { LiabilitiesService } from './liabilities.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-31');
const code = z.string().regex(/^\d{4}$/);
const kobo = z.number().int().positive();
class AllocateDto extends createZodDto(z.object({ method: z.enum(['equal', 'size']).default('equal'), note: z.string().max(300).optional() })) {}
class CostDto extends createZodDto(z.object({ cost_kobo: z.number().int().min(0) })) {}
class LoanDto extends createZodDto(z.object({ lender: z.string().min(2).max(120), principal_kobo: kobo, start_date: date, annual_rate_pct: z.number().min(0).max(100), months: z.number().int().min(1).max(600), funding: z.enum(['bank', 'opening', 'none']).optional(), funded_to_code: code.optional(), note: z.string().max(300).optional() })) {}
class EstateTermsDto extends createZodDto(z.object({ base_price_kobo: z.number().int().min(0).nullable().optional(), agent_fee_kobo: z.number().int().min(0).nullable().optional(), landlord_name: z.string().trim().max(160).nullable().optional() })) {}
class RepayDto extends createZodDto(z.object({ paid_from_code: code, paid_on: date.optional() })) {}
class TaxRateDto extends createZodDto(z.object({ name: z.string().min(2).max(60), kind: z.enum(['vat', 'wht', 'other']), rate_pct: z.number().min(0).max(100), account_code: code, start_date: date })) {}

/** Assets overview, plot costing, liabilities, loans and tax codes (specification sections 12 to 14 and 17). */
@ApiTags('Accounting') @ApiBearerAuth() @Controller('accounting')
export class AssetsLiabilitiesController {
  constructor(private inv: InventoryCostService, private liab: LiabilitiesService, private foundation: AccountingFoundationService) {}

  @Get('assets-overview') @Can('accounting', 'view')
  overview(@Query('as_at') asAt = today()) { return this.foundation.assetsOverview(asAt); }

  @Get('inventory/estates') @Can('accounting', 'view')
  estatePosition() { return this.inv.estatePosition(); }
  @Put('inventory/estates/:id/terms') @Can('accounting', 'post')
  estateTerms(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EstateTermsDto) { return this.inv.setEstateTerms(id, dto); }
  @Get('inventory/plots') @Can('accounting', 'view')
  plots(@Query('estate_id') estate?: string) { return this.inv.plots({ estate_id: estate }); }
  @Get('inventory/development') @Can('accounting', 'view')
  development() { return this.inv.development(); }
  @Post('inventory/estates/:id/allocate') @Can('accounting', 'post')
  allocate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AllocateDto, @CurrentUser() u: AuthUser) { return this.inv.allocate(id, dto, u.id); }
  @Put('inventory/plots/:id/cost') @Can('accounting', 'post')
  setCost(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CostDto, @CurrentUser() u: AuthUser) { return this.inv.setCost(id, dto.cost_kobo, u.id); }

  @Get('liabilities') @Can('accounting', 'view')
  liabilities(@Query('as_at') asAt = today()) { return this.liab.page(asAt); }
  @Get('loans') @Can('accounting', 'view')
  async loans() { return { data: await this.liab.loans() }; }
  @Get('loans/:id') @Can('accounting', 'view')
  loan(@Param('id', ParseUUIDPipe) id: string) { return this.liab.loan(id); }
  @Post('loans') @Can('accounting', 'post')
  createLoan(@Body() dto: LoanDto, @CurrentUser() u: AuthUser) { return this.liab.createLoan(dto, u.id); }
  @Post('loans/:id/repay') @Can('accounting', 'post')
  repay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RepayDto, @CurrentUser() u: AuthUser) { return this.liab.repay(id, dto, u); }

  @Get('tax-codes') @Can('accounting', 'view')
  async taxCodes() { return { data: await this.liab.taxCodes() }; }
  @Post('tax-codes') @Can('accounting', 'close')
  taxRate(@Body() dto: TaxRateDto, @CurrentUser() u: AuthUser) { return this.liab.setTaxRate(dto, u.id); }
}
