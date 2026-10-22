import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { ChatService } from './chat.service';

const uuid = z.string().uuid();
class ChannelDto extends createZodDto(z.object({ kind: z.enum(['public', 'private']), name: z.string().min(2).max(60), topic: z.string().max(250).optional(), member_ids: z.array(uuid).max(500).optional() })) {}
class ConversationDto extends createZodDto(z.object({ user_ids: z.array(uuid).min(1).max(8) })) {}
class ChannelPatchDto extends createZodDto(z.object({ name: z.string().min(2).max(60), topic: z.string().max(250), retention_days: z.number().int().min(1).max(3650).nullable() }).partial()) {}
class MembersDto extends createZodDto(z.object({ user_ids: z.array(uuid).min(1).max(500) })) {}
class RoleDto extends createZodDto(z.object({ role: z.enum(['member', 'admin']) })) {}
class MuteDto extends createZodDto(z.object({ muted: z.boolean() })) {}
class ReadDto extends createZodDto(z.object({ up_to_seq: z.number().int().min(0).optional() })) {}
const attachment = z.object({ file_id: uuid.optional(), name: z.string().min(1).max(200).optional(), url: z.string().url().optional(), size_bytes: z.number().int().min(0).optional(), content_type: z.string().max(100).optional() })
  .refine((a) => a.file_id || (a.name && a.url), 'Attach an uploaded file (file_id) or give a name and link');
class PostDto extends createZodDto(z.object({
  body: z.string().max(4000), parent_id: uuid.optional(), mentions: z.array(uuid).max(50).optional(), mention_all: z.boolean().optional(), attachments: z.array(attachment).max(5).optional(),
  link: z.object({ entity_type: z.enum(['task', 'project', 'ticket', 'lead', 'client', 'sale']), entity_id: uuid }).optional(),
})) {}
class EditDto extends createZodDto(z.object({ body: z.string().max(4000), mentions: z.array(uuid).max(50).optional() })) {}
class EmojiDto extends createZodDto(z.object({ emoji: z.string().min(1).max(16) })) {}
class TaskDto extends createZodDto(z.object({ title: z.string().min(3).max(200).optional(), assignee_id: uuid.optional(), due_at: z.string().datetime().optional(), project_id: uuid.optional() })) {}
class RetentionDto extends createZodDto(z.object({ default_days: z.number().int().min(1).max(3650).nullable() })) {}

@ApiTags('Chat') @ApiBearerAuth() @Controller('chat')
export class ChatController {
  constructor(private svc: ChatService) {}

  // Channels and conversations
  @Get('channels') @Can('chat', 'view')
  async channels(@CurrentUser() u: AuthUser) { return { data: await this.svc.listChannels(u) }; }

  @Get('channels/discover') @Can('chat', 'view')
  async discover(@CurrentUser() u: AuthUser) { return { data: await this.svc.discover(u) }; }

  @Post('channels') @Can('chat', 'view')
  create(@Body() dto: ChannelDto, @CurrentUser() u: AuthUser) { return this.svc.createChannel(u, dto); }

  @Post('conversations') @Can('chat', 'view')
  conversation(@Body() dto: ConversationDto, @CurrentUser() u: AuthUser) { return this.svc.openConversation(u, dto.user_ids); }

  @Get('channels/:id') @Can('chat', 'view')
  channel(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.getChannel(u, id); }

  @Patch('channels/:id') @Can('chat', 'view')
  update(@Param('id') id: string, @Body() dto: ChannelPatchDto, @CurrentUser() u: AuthUser) { return this.svc.updateChannel(u, id, dto); }

  @Post('channels/:id/archive') @Can('chat', 'view')
  archive(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.setArchived(u, id, true); }

  @Post('channels/:id/restore') @Can('chat', 'view')
  restore(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.setArchived(u, id, false); }

  @Post('channels/:id/join') @Can('chat', 'view')
  join(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.joinChannel(u, id); }

  @Post('channels/:id/members') @Can('chat', 'view')
  addMembers(@Param('id') id: string, @Body() dto: MembersDto, @CurrentUser() u: AuthUser) { return this.svc.addMembers(u, id, dto.user_ids); }

  @Delete('channels/:id/members/:userId') @Can('chat', 'view')
  removeMember(@Param('id') id: string, @Param('userId') userId: string, @CurrentUser() u: AuthUser) { return this.svc.removeMember(u, id, userId); }

  @Put('channels/:id/members/:userId/role') @Can('chat', 'view')
  setRole(@Param('id') id: string, @Param('userId') userId: string, @Body() dto: RoleDto, @CurrentUser() u: AuthUser) { return this.svc.setRole(u, id, userId, dto.role); }

  @Put('channels/:id/mute') @Can('chat', 'view')
  mute(@Param('id') id: string, @Body() dto: MuteDto, @CurrentUser() u: AuthUser) { return this.svc.setMuted(u, id, dto.muted); }

  @Post('channels/:id/read') @Can('chat', 'view')
  read(@Param('id') id: string, @Body() dto: ReadDto, @CurrentUser() u: AuthUser) { return this.svc.markRead(u, id, dto.up_to_seq); }

  // Messages
  @Get('channels/:id/messages') @Can('chat', 'view')
  messages(@Param('id') id: string, @Query() q: Record<string, string>, @CurrentUser() u: AuthUser) { return this.svc.messages(u, id, q); }

  @Post('channels/:id/messages') @Can('chat', 'view')
  post(@Param('id') id: string, @Body() dto: PostDto, @CurrentUser() u: AuthUser) { return this.svc.post(u, id, dto); }

  @Get('channels/:id/pins') @Can('chat', 'view')
  async pins(@Param('id') id: string, @CurrentUser() u: AuthUser) { return { data: await this.svc.pins(u, id) }; }

  @Patch('messages/:id') @Can('chat', 'view')
  edit(@Param('id') id: string, @Body() dto: EditDto, @CurrentUser() u: AuthUser) { return this.svc.edit(u, id, dto); }

  @Delete('messages/:id') @Can('chat', 'view')
  remove(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.remove(u, id); }

  @Post('messages/:id/reactions') @Can('chat', 'view')
  react(@Param('id') id: string, @Body() dto: EmojiDto, @CurrentUser() u: AuthUser) { return this.svc.react(u, id, dto.emoji, true); }

  @Delete('messages/:id/reactions') @Can('chat', 'view')
  unreact(@Param('id') id: string, @Body() dto: EmojiDto, @CurrentUser() u: AuthUser) { return this.svc.react(u, id, dto.emoji, false); }

  @Post('messages/:id/pin') @Can('chat', 'view')
  pin(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.pin(u, id, true); }

  @Delete('messages/:id/pin') @Can('chat', 'view')
  unpin(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.pin(u, id, false); }

  @Post('messages/:id/task') @Can('chat', 'view')
  toTask(@Param('id') id: string, @Body() dto: TaskDto, @CurrentUser() u: AuthUser) { return this.svc.toTask(u, id, dto); }

  @Get('search') @Can('chat', 'view')
  async search(@Query() q: any, @CurrentUser() u: AuthUser) { return { data: await this.svc.search(u, q) }; }

  // Presence
  @Post('presence') @Can('chat', 'view')
  ping(@CurrentUser() u: AuthUser) { return this.svc.ping(u); }

  @Get('presence') @Can('chat', 'view')
  async presence(@Query('user_ids') ids?: string) { return { data: await this.svc.presence((ids ?? '').split(',').filter(Boolean).slice(0, 200)) }; }

  // Administration
  @Get('admin/channels') @Can('chat', 'manage')
  async adminChannels() { return { data: await this.svc.adminChannels() }; }

  @Get('admin/channels/:id/export') @Can('chat', 'manage')
  export(@Param('id') id: string, @Query('format') format: string, @CurrentUser() u: AuthUser) { return this.svc.exportChannel(u, id, format === 'csv' ? 'csv' : 'json'); }

  @Put('admin/retention') @Can('chat', 'manage')
  retention(@Body() dto: RetentionDto, @CurrentUser() u: AuthUser) { return this.svc.setCompanyRetention(dto.default_days, u); }

  @Post('admin/users/:userId/revoke') @Can('chat', 'manage')
  revoke(@Param('userId') userId: string, @CurrentUser() u: AuthUser) { return this.svc.revokeAccess(u, userId); }

  @Post('admin/sync') @Can('chat', 'manage')
  sync() { return this.svc.syncMemberships(); }
}
