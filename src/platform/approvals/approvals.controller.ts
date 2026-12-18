import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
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
  steps: z.array(z.object({ name: z.string().min(1), role: z.string().min(1).optional(), perm: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(), line_manager: z.boolean().optional() })
    .refine((s) => s.role || s.line_manager, 'Each step needs a role or line_manager')).min(1),
  active: z.boolean().default(true),
})) {}
class ChainPatchDto extends createZodDto(z.object({
  min_amount_kobo: z.number().int().min(0),
  max_amount_kobo: z.number().int().positive().nullable(),
  steps: z.array(z.object({ name: z.string().min(1), role: z.string().min(1).optional(), perm: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(), line_manager: z.boolean().optional() })
    .refine((s) => s.role || s.line_manager, 'Each step needs a role or line_manager')).min(1),
  active: z.boolean(),
}).partial()) {}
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

  /** Changes one band of a chain in place (requests already raised keep the chain they were raised with). */
  @Patch('chains/:id') @Can('admin', 'manage_approvals')
  async patchChain(@Param('id') id: string, @Body() dto: ChainPatchDto) {
    const before = await this.db.one(`SELECT * FROM approval_chains WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Approval chain not found');
    const row = await this.db.one(
      `UPDATE approval_chains SET min_amount_kobo = coalesce($2, min_amount_kobo), max_amount_kobo = CASE WHEN $3::boolean THEN $4::bigint ELSE max_amount_kobo END,
              steps = coalesce($5::jsonb, steps), active = coalesce($6, active) WHERE id = $1 RETURNING *`,
      [id, dto.min_amount_kobo ?? null, dto.max_amount_kobo !== undefined, dto.max_amount_kobo ?? null, dto.steps ? JSON.stringify(dto.steps) : null, dto.active ?? null]);
    await this.audit.record({ action: 'approval_chain.updated', entity: 'approval_chain', entityId: id, before, after: row });
    return row;
  }

  /** Delegations the caller gave or received that have not ended yet. */
  @Get('delegations') @Can('approvals', 'view')
  async delegations(@CurrentUser() u: AuthUser) {
    return { data: await this.db.rows(
      `SELECT d.*, a.full_name AS delegator_name, b.full_name AS delegate_name FROM delegations d JOIN users a ON a.id = d.delegator_id JOIN users b ON b.id = d.delegate_id
        WHERE (d.delegator_id = $1 OR d.delegate_id = $1) AND d.to_date >= current_date ORDER BY d.from_date`, [u.id]) };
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
