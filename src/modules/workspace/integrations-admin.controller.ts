import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { API_SCOPES, ApiKeysService } from './api-keys.service';
import { WEBHOOK_EVENTS, WebhooksService } from './webhooks.service';

class KeyDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(80), scopes: z.array(z.string()).min(1).max(20), expires_in_days: z.number().int().min(1).max(3650).optional() })) {}
class KeyPatchDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(80), scopes: z.array(z.string()).min(1).max(20) }).partial()) {}
class HookDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(80), url: z.string().url().max(500), events: z.array(z.string()).min(1).max(60) })) {}
class HookPatchDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(80), url: z.string().url().max(500), events: z.array(z.string()).min(1).max(60), active: z.boolean() }).partial()) {}

/** Admin: the keys other systems use to call the integration API, and the webhooks Tri-OP calls when things change. */
@ApiTags('Integrations: API keys and webhooks') @ApiBearerAuth() @Controller('integrations')
export class IntegrationsAdminController {
  constructor(private keys: ApiKeysService, private hooks: WebhooksService) {}

  @Get('api-scopes') @Can('integrations', 'view')
  scopes() { return { data: API_SCOPES }; }

  @Get('api-keys') @Can('integrations', 'view')
  async listKeys() { return { data: await this.keys.list() }; }
  @Post('api-keys') @Can('integrations', 'manage')
  createKey(@Body() dto: KeyDto, @CurrentUser() u: AuthUser) { return this.keys.create(dto, u); }
  @Patch('api-keys/:id') @Can('integrations', 'manage')
  updateKey(@Param('id', ParseUUIDPipe) id: string, @Body() dto: KeyPatchDto) { return this.keys.update(id, dto); }
  @Delete('api-keys/:id') @Can('integrations', 'manage')
  revokeKey(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.keys.revoke(id, u); }

  @Get('webhook-events') @Can('integrations', 'view')
  events() { return { data: WEBHOOK_EVENTS }; }
  @Get('webhooks') @Can('integrations', 'view')
  async listHooks() { return { data: await this.hooks.list() }; }
  @Post('webhooks') @Can('integrations', 'manage')
  createHook(@Body() dto: HookDto, @CurrentUser() u: AuthUser) { return this.hooks.create(dto, u); }
  @Patch('webhooks/:id') @Can('integrations', 'manage')
  updateHook(@Param('id', ParseUUIDPipe) id: string, @Body() dto: HookPatchDto) { return this.hooks.update(id, dto); }
  @Delete('webhooks/:id') @Can('integrations', 'manage')
  removeHook(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.hooks.remove(id, u); }
  @Post('webhooks/:id/test') @Can('integrations', 'manage')
  testHook(@Param('id', ParseUUIDPipe) id: string) { return this.hooks.test(id); }
  @Post('webhooks/:id/rotate-secret') @Can('integrations', 'manage')
  rotate(@Param('id', ParseUUIDPipe) id: string) { return this.hooks.rotateSecret(id); }
  @Get('webhooks/:id/deliveries') @Can('integrations', 'view')
  async deliveries(@Param('id', ParseUUIDPipe) id: string) { return { data: await this.hooks.deliveries(id) }; }
  @Get('webhook-deliveries/:id') @Can('integrations', 'view')
  delivery(@Param('id', ParseUUIDPipe) id: string) { return this.hooks.delivery(id); }
  @Post('webhook-deliveries/:id/redeliver') @Can('integrations', 'manage')
  redeliver(@Param('id', ParseUUIDPipe) id: string) { return this.hooks.redeliver(id); }
}
