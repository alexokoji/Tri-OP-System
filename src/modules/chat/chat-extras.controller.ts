import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ChatService } from './chat.service';
import { SlackImportService } from './slack-import.service';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, for example 22:00');
class DndDto extends createZodDto(z.object({
  enabled: z.boolean(), until: z.string().datetime().nullable().optional(), minutes: z.number().int().min(1).max(60 * 24 * 14).optional(),
  quiet_from: hhmm.nullable().optional(), quiet_to: hhmm.nullable().optional(),
})) {}
const fileRef = z.string().min(10).max(80);
class SlackPreviewDto extends createZodDto(z.object({ file: fileRef })) {}
class SlackImportDto extends createZodDto(z.object({
  file: fileRef, channels: z.array(z.object({ id: z.string().min(1).max(100), as: z.string().min(2).max(60).optional() })).min(1).max(100),
  user_map: z.record(z.string().uuid().nullable()).optional(),
})) {}

/** Do-not-disturb (CHAT-06) and the Slack history import (CHAT-10). */
@ApiTags('Chat') @ApiBearerAuth() @Controller('chat')
export class ChatExtrasController {
  constructor(private chat: ChatService, private slack: SlackImportService) {}

  @Get('dnd') @Can('chat', 'view')
  dnd(@CurrentUser() u: AuthUser) { return this.chat.getDnd(u); }

  @Put('dnd') @Can('chat', 'view')
  setDnd(@Body() dto: DndDto, @CurrentUser() u: AuthUser) { return this.chat.setDnd(u, dto); }

  /** Upload Slack's export with POST /files first, then give its ref here. */
  @Post('admin/slack/preview') @Can('chat', 'manage')
  preview(@Body() dto: SlackPreviewDto, @CurrentUser() u: AuthUser) { return this.slack.preview(u, dto.file); }

  @Post('admin/slack/import') @Can('chat', 'manage')
  import(@Body() dto: SlackImportDto, @CurrentUser() u: AuthUser) { return this.slack.import(u, dto.file, dto.channels, dto.user_map); }
}
