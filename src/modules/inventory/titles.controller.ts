import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { InventoryBackground } from './inventory-demo.service';
import { titleDocShape, TitlesService } from './titles.service';

class TitlesDto extends createZodDto(z.object({ survey: titleDocShape.optional(), deed: titleDocShape.optional(), cofo: titleDocShape.optional() })
  .refine((v) => Object.values(v).some(Boolean), 'Give at least one document to update')) {}

/** INV-08: title documentation per plot. Viewing needs inventory.view; changing a document needs inventory.edit. */
@ApiTags('Inventory') @ApiBearerAuth() @Controller()
export class TitlesController {
  constructor(private svc: TitlesService, private bg: InventoryBackground) {}

  @Get('title-documents') @Can('inventory', 'view')
  async list(@Query() q: Record<string, string>) { await this.bg.ensureDemo(); return { data: await this.svc.list(q) }; }

  @Get('plots/:id/titles') @Can('inventory', 'view')
  forPlot(@Param('id') id: string) { return this.svc.forPlot(id); }

  @Put('plots/:id/titles') @Can('inventory', 'edit')
  update(@Param('id') id: string, @Body() dto: TitlesDto, @CurrentUser() u: AuthUser) { return this.svc.update(id, dto, u.id); }
}
