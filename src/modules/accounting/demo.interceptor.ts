import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { from, Observable, switchMap } from 'rxjs';
import { cfg } from '../../config';
import { AccountingSeedService } from '../../seed/accounting.seed';

/** The accounting screens this area owns (the older ledger routes are left alone). */
const OWN = /^\/accounting\/(vendors|bills|bill-payments|receivables|payables|bank-|cash-flow|consolidation|period-close|reopen-requests|tax|payroll|asset)/;

/**
 * Demo mode only: the first time someone opens an accounting screen, the company gets its demo vendors, bank statement, assets and so on
 * (see src/seed/accounting.seed.ts). It runs before the request's own transaction opens, so it must stay ahead of TenantInterceptor.
 */
@Injectable()
export class AccountingDemoInterceptor implements NestInterceptor {
  constructor(private seed: AccountingSeedService) {}
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if (!cfg.demoMode) return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const path: string = req.path ?? req.url ?? '';
    if (req.method !== 'GET' || !req.user?.perms?.accounting?.view || !OWN.test(path)) return next.handle();
    return from(this.seed.ensure(req.user.companyId)).pipe(switchMap(() => next.handle()));
  }
}
