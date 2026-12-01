import { Body, Controller, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser, NoTx } from '../auth/decorators';
import { UserPurgeService } from './user-purge.service';

class PreviewDto extends createZodDto(z.object({ user_ids: z.array(z.string().uuid()).min(1).max(200) })) {}
class PurgeDto extends createZodDto(z.object({ user_ids: z.array(z.string().uuid()).min(1).max(200), confirm: z.string().max(60) })) {}

/** Permanently deleting users with everything they created. Only the main administrator; the main administrator's own account can never be deleted. */
@ApiTags('Admin') @ApiBearerAuth() @Controller('admin')
export class UserPurgeController {
  constructor(private svc: UserPurgeService) {}

  /** What would be deleted. Nothing is changed. */
  @Post('users/purge/preview') @Can('admin', 'manage_users') @NoTx()
  preview(@Body() dto: PreviewDto, @CurrentUser() u: AuthUser) { return this.svc.preview(u, dto.user_ids); }

  /** Deletes the users and everything they created. `confirm` is `DELETE 1 USER` or `DELETE n USERS`. */
  @Post('users/purge') @Can('admin', 'manage_users') @NoTx()
  purge(@Body() dto: PurgeDto, @CurrentUser() u: AuthUser) { return this.svc.purge(u, dto.user_ids, dto.confirm); }
}
