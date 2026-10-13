import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { AuthUser } from './auth.types';

export const PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export const CAN_KEY = 'can';
/** Requires `module.action` (any of several may be listed). */
export const Can = (module: string, ...actions: string[]) => SetMetadata(CAN_KEY, { module, actions });

/** Allows a limited (2FA-enrolment-only) token through. */
export const ALLOW_LIMITED = 'allowLimited';
export const AllowLimited = () => SetMetadata(ALLOW_LIMITED, true);

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user);

/** Skips the per-request tenant transaction (for handlers that manage their own transactions or use system queries). */
export const NO_TX_KEY = 'noTx';
export const NoTx = () => SetMetadata(NO_TX_KEY, true);
