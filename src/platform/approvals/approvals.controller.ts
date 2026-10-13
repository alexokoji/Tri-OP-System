import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser } from '../auth/decorators';
import { ApprovalsService } from './approvals.service';

class DecisionDto extends createZodDto(z.object({ comment: z.string().max(2000).optional() })) {}
class ChainDto extends createZodDto(z.object({
  doc_type: z.string().min(1),
  min_amount_kobo: z.number().int().min(0).default(0),
  max_amount_kobo: z.number().int().positive().nullable().default(null),
  steps: z.array(z.object({ name: z.string().min(1), role: z.string().min(1).optional(), line_manager: z.boolean().optional() })
    .refine((s) => s.role || s.line_manager, 'Each step needs a role or line_manager')).min(1),
  active: z.boolean().default(true),
})) {}
class DelegationDto extends createZodDto(z.object({
  delegate_id: z.string().uuid(), from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})) {}

@ApiTags('Approvals') @ApiBearerAuth() @Controller('approvals')
export class ApprovalsController {
  constructor(private svc: ApprovalsService, private db: DbService, private audit: AuditService) {}

  @Get('inbox') @Can('approvals', 'view')
  async inbox(@CurrentUser() u: AuthUser) { return { data: await this.svc.inbox(u) }; }

  @Get() @Can('approvals', 'view')
  async list(@Query('status') status?: string, @Query('doc_type') docType?: string) {
    const p: any[] = []; const w = ['TRUE'];
    if (status) { p.push(status); w.push(`a.status = $${p.length}`); }
    if (docType) { p.push(docType); w.push(`a.doc_type = $${p.length}`); }
    return { data: await this.db.rows(
      `SELECT a.*, u.full_name AS requester_name FROM approval_requests a JOIN users u ON u.id = a.requested_by
        WHERE ${w.join(' AND ')} ORDER BY a.created_at DESC LIMIT 200`, p) };
  }

  @Get('chains') @Can('admin', 'manage_approvals')
  async chains() { return { data: await this.db.rows(`SELECT * FROM approval_chains ORDER BY doc_type, min_amount_kobo`) }; }

  @Put('chains') @Can('admin', 'manage_approvals')
  async upsertChain(@Body() dto: ChainDto) {
    const row = await this.db.one(
      `INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, dto.doc_type, dto.min_amount_kobo, dto.max_amount_kobo, JSON.stringify(dto.steps), dto.active]);
    await this.audit.record({ action: 'approval_chain.created', entity: 'approval_chain', entityId: row.id, after: row });
    return row;
  }

  @Post('delegations') @Can('approvals', 'view')
  async delegate(@CurrentUser() u: AuthUser, @Body() dto: DelegationDto) {
    const row = await this.db.one(
      `INSERT INTO delegations (company_id, delegator_id, delegate_id, from_date, to_date) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [this.db.companyId, u.id, dto.delegate_id, dto.from_date, dto.to_date]);
    await this.audit.record({ action: 'delegation.created', entity: 'delegation', entityId: row.id, after: row });
    return row;
  }

  @Get(':id') @Can('approvals', 'view')
  async get(@Param('id') id: string) {
    const [req, actions] = await Promise.all([
      this.db.one(`SELECT * FROM approval_requests WHERE id = $1`, [id]),
      this.db.rows(`SELECT a.*, u.full_name AS actor_name FROM approval_actions a JOIN users u ON u.id = a.actor_id WHERE request_id = $1 ORDER BY a.id`, [id]),
    ]);
    return { ...req, actions };
  }

  @Post(':id/approve') @Can('approvals', 'view')
  approve(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() u: AuthUser) { return this.svc.decide(id, 'approve', dto.comment, u); }
  @Post(':id/reject') @Can('approvals', 'view')
  reject(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() u: AuthUser) { return this.svc.decide(id, 'reject', dto.comment, u); }
  @Post(':id/return') @Can('approvals', 'view')
  return(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() u: AuthUser) { return this.svc.decide(id, 'return', dto.comment, u); }
}
