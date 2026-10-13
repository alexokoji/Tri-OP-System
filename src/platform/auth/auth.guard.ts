import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from './auth.service';
import { ALLOW_LIMITED, CAN_KEY, PUBLIC_KEY } from './decorators';
import { PolicyService } from '../rbac/policy.service';

/** Global guard: authenticates the bearer token, then enforces @Can(module, action...) (default-deny for unlisted actions). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private auth: AuthService, private policy: PolicyService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing bearer token');
    const claims = this.auth.verifyAccess(header.slice(7));
    const user = await this.auth.loadUser(claims.sub, claims.cid, !!claims.lim);
    if (user.mfaPending && !this.reflector.getAllAndOverride<boolean>(ALLOW_LIMITED, targets)) {
      throw new ForbiddenException('Complete two-factor setup first');
    }
    req.user = user;
    const need = this.reflector.getAllAndOverride<{ module: string; actions: string[] }>(CAN_KEY, targets);
    if (need && !need.actions.some((a) => this.policy.can(user, need.module, a))) {
      throw new ForbiddenException(`Missing permission ${need.module}.${need.actions.join('|')}`);
    }
    return true;
  }
}
