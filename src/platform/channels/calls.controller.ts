import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { Can, CurrentUser } from '../auth/decorators';
import { CallsService } from './calls.service';

class StartDto extends createZodDto(z.object({ mode: z.enum(['video', 'voice']).optional(), meet_url: z.string().max(300).optional() })) {}

@ApiTags('Channels: calls') @ApiBearerAuth() @Controller()
export class CallsController {
  constructor(private svc: CallsService) {}

  /** Whether the server can make Meet links itself. */
  @Get('chat/calls/config') @Can('chat', 'view')
  config() { return this.svc.config(); }

  @Get('chat/channels/:id/calls') @Can('chat', 'view')
  async list(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return { data: await this.svc.list(u, id) }; }

  /** Starts a call. Without meet_url and without Google Calendar set up, the answer is {needs_link: true, create_url}. */
  @Post('chat/channels/:id/calls') @Can('chat', 'view') @HttpCode(200)
  start(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StartDto) { return this.svc.start(u, id, dto); }

  @Post('chat/calls/:id/join') @Can('chat', 'view') @HttpCode(200)
  join(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.join(u, id); }

  @Post('chat/calls/:id/end') @Can('chat', 'view') @HttpCode(200)
  end(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.end(u, id); }

  @Get('admin/channels/meet/status') @Can('admin', 'manage_settings')
  status() { return this.svc.status(); }
}
