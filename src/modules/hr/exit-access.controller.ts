import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { today } from '../../common/util';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PeopleDemoService } from '../../seed/people.seed';
import { CLEARANCE_ITEMS, ExitAccessService } from './exit-access.service';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
class IssueDto extends createZodDto(z.object({ employee_id: z.string().uuid(), last_day: date, reason: z.string().max(300).optional(), cards: z.enum(['issued', 'returned', 'not_applicable']).optional() })) {}
class ClearDto extends createZodDto(z.object({ item: z.enum(CLEARANCE_ITEMS), done: z.boolean() })) {}
class CardsDto extends createZodDto(z.object({ state: z.enum(['issued', 'returned', 'not_applicable']) })) {}
class CardDto extends createZodDto(z.object({ card_type: z.string().max(60).optional(), card_no: z.string().max(60).optional() })) {}
class ReturnDto extends createZodDto(z.object({ lost: z.boolean().optional(), note: z.string().max(300).optional() })) {}
class AccessDto extends createZodDto(z.object({ access: z.enum(['active', 'revoked']) })) {}
class CancelDto extends createZodDto(z.object({ reason: z.string().min(3).max(300) })) {}
class ExceptionDto extends createZodDto(z.object({ who: z.string().min(2).max(160), reason: z.string().min(3).max(500), slip_id: z.string().uuid().optional(), employee_id: z.string().uuid().optional(), occurred_on: date.optional() })) {}
class CloseDto extends createZodDto(z.object({ note: z.string().max(300).optional() })) {}

/** HR-08 Exit access control. Reading needs exit_access.view; HR (exit_access.manage) issues, clears and completes; IT may revoke access. */
@ApiTags('HR exit access') @ApiBearerAuth() @Controller('hr')
export class ExitAccessController {
  constructor(private svc: ExitAccessService, private demo: PeopleDemoService) {}

  @Get('exit-slips') @Can('exit_access', 'view')
  async list(@Query('status') status?: string, @Query('month') m?: string) { await this.demo.ensure(); return { data: await this.svc.list({ status, month: m }) }; }

  @Get('exit-slips/report') @Can('exit_access', 'view')
  report(@Query('month') m = today().slice(0, 7)) { return this.svc.report(m); }

  @Get('exit-slips/report.csv') @Can('exit_access', 'view') @Header('content-type', 'text/csv; charset=utf-8')
  reportCsv(@Query('month') m = today().slice(0, 7)) { return this.svc.reportCsv(m); }

  @Get('exit-slips/:id') @Can('exit_access', 'view')
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.svc.detail(id); }

  @Post('exit-slips') @Can('exit_access', 'manage')
  issue(@Body() dto: IssueDto, @CurrentUser() u: AuthUser) { return this.svc.issue(dto, u); }

  @Post('exit-slips/:id/clearance') @Can('exit_access', 'manage')
  clearance(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ClearDto, @CurrentUser() u: AuthUser) { return this.svc.setClearance(id, dto.item, dto.done, u); }

  @Post('exit-slips/:id/cards/state') @Can('exit_access', 'manage')
  cardsState(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CardsDto, @CurrentUser() u: AuthUser) { return this.svc.setCards(id, dto.state, u); }

  @Post('exit-slips/:id/cards') @Can('exit_access', 'manage')
  addCard(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CardDto, @CurrentUser() u: AuthUser) { return this.svc.addCard(id, dto, u); }

  @Post('exit-slips/:id/cards/:cardId/return') @Can('exit_access', 'manage')
  returnCard(@Param('id', ParseUUIDPipe) id: string, @Param('cardId', ParseUUIDPipe) cardId: string, @Body() dto: ReturnDto, @CurrentUser() u: AuthUser) { return this.svc.returnCard(id, cardId, dto, u); }

  @Post('exit-slips/:id/access') @Can('exit_access', 'revoke_access')
  access(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AccessDto, @CurrentUser() u: AuthUser) { return this.svc.setAccess(id, dto.access, u); }

  @Post('exit-slips/:id/complete') @Can('exit_access', 'manage')
  complete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.complete(id, u); }

  @Post('exit-slips/:id/cancel') @Can('exit_access', 'manage')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto, @CurrentUser() u: AuthUser) { return this.svc.cancel(id, dto.reason, u); }

  @Get('exit-exceptions') @Can('exit_access', 'view')
  async exceptions(@Query('status') status?: string) { return { data: await this.svc.exceptions({ status }) }; }

  @Post('exit-exceptions') @Can('exit_access', 'manage')
  logException(@Body() dto: ExceptionDto, @CurrentUser() u: AuthUser) { return this.svc.logException(dto, u); }

  @Post('exit-exceptions/:id/close') @Can('exit_access', 'manage')
  closeException(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseDto, @CurrentUser() u: AuthUser) { return this.svc.closeException(id, dto.note, u); }
}
