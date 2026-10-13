import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, Observable } from 'rxjs';
import { Reflector } from '@nestjs/core';
import { DbService } from '../../db/db.service';
import { NO_TX_KEY } from './decorators';

/** Runs each authenticated request in a single transaction bound to the caller's company (RLS applies). */
@Injectable()
export class TenantInterceptor implements NestInterceptor {
  constructor(private db: DbService, private reflector: Reflector) {}
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const req = ctx.switchToHttp().getRequest();
    if (!req.user || this.reflector.getAllAndOverride<boolean>(NO_TX_KEY, [ctx.getHandler(), ctx.getClass()])) return next.handle();
    return from(this.db.runInTenant(req.user.companyId, req.user.id, () => lastValueFrom(next.handle(), { defaultValue: undefined })));
  }
}
