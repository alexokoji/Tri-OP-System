import { ForbiddenException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { PolicyService } from '../../platform/rbac/policy.service';
import { PlotRequestsService } from './plot-requests.service';

const reason = z.string().min(3, 'A reason is required').max(1000);
class RequestDto extends createZodDto(z.object({
  type: z.enum(['transfer', 'restructure', 'revocation']), reason,
  to_client_id: z.string().uuid().optional(),                        // transfer
  plan_ref: z.string().min(1).optional(),                            // restructure
  refund_kobo: z.number().int().min(0).optional(),                    // revocation: left out, it is what was paid less the charges
  charges_kobo: z.number().int().min(0).default(0),                   // revocation: cancellation charges kept under the contract
  refund_from_code: z.string().regex(/^\d{4}$/).optional(),          // revocation: the bank the refund is paid from
  release_plot: z.boolean().default(true),                           // revocation: put the plot back on sale
}).superRefine((v, ctx) => {
  if (v.type === 'transfer' && !v.to_client_id) ctx.addIssue({ code: 'custom', path: ['to_client_id'], message: 'Choose the client the plot is transferred to' });
  if (v.type === 'restructure' && !v.plan_ref) ctx.addIssue({ code: 'custom', path: ['plan_ref'], message: 'Choose the new payment plan' });
})) {}
class LetterDto extends createZodDto(z.object({ code: z.string().min(3).max(60) })) {}

/** Plot transfer, restructure and revocation (workflow 3). Approval is decided in the approvals inbox; these routes raise and follow the requests. */
@ApiTags('Plot requests') @ApiBearerAuth() @Controller()
export class PlotRequestsController {
  constructor(private svc: PlotRequestsService, private policy: PolicyService) {}

  private scope(u: AuthUser, action = 'view') { return this.policy.scopeSql(u, this.policy.require(u, 'plot_requests', action), 's.officer_id', 1); }

  /** Sales raise any of the three. Finance may only ask for a revocation with its refund (specification 10.4: refunds and cancellations, from the contract). */
  @Post('sales/:id/requests') @Can('plot_requests', 'view')
  async create(@Param('id') id: string, @Body() dto: RequestDto, @CurrentUser() u: AuthUser) {
    const action = this.policy.can(u, 'plot_requests', 'create') ? 'create' : (dto.type === 'revocation' && this.policy.can(u, 'plot_requests', 'refund')) ? 'refund' : null;
    if (!action) throw new ForbiddenException('Missing permission plot_requests.create');
    await this.svc.assertSale(id, this.scope(u, action)); return this.svc.create(id, dto as any, u);
  }

  @Get('sale-requests') @Can('plot_requests', 'view')
  async list(@Query() q: { sale_id?: string; status?: string; type?: string }, @CurrentUser() u: AuthUser) { return { data: await this.svc.list(q, this.scope(u)) }; }

  @Get('sale-requests/:id') @Can('plot_requests', 'view')
  one(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.get(id, this.scope(u)); }

  /** Marks the letter as issued once it exists in the documents register (pass the code the register gave it). */
  @Post('sale-requests/:id/letter') @Can('plot_requests', 'create')
  async letter(@Param('id') id: string, @Body() dto: LetterDto, @CurrentUser() u: AuthUser) { await this.svc.get(id, this.scope(u)); return this.svc.recordLetter(id, dto.code); }
}
