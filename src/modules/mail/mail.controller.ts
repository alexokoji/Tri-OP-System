import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthUser } from '../../platform/auth/auth.types';
import { Can, CurrentUser } from '../../platform/auth/decorators';
import { MailService } from './mail.service';

const uuid = z.string().uuid();
const host = z.object({ host: z.string().max(200), port: z.number().int().min(1).max(65535), secure: z.boolean() });
const ownServer = z.object({ smtp: host.partial({ port: true, secure: true }).optional(), imap: host.partial({ port: true, secure: true }).optional() }).nullable();
const members = z.array(z.object({ user_id: uuid, can_send: z.boolean().default(true) })).max(200);
class ServerDto extends createZodDto(z.object({ smtp: host, imap: host })) {}
class MailboxDto extends createZodDto(z.object({
  address: z.string().trim().min(5).max(200), display_name: z.string().trim().max(100).optional(), login: z.string().trim().max(200).optional(), password: z.string().max(300).optional(),
  signature: z.string().max(2000).optional(), server: ownServer.optional(), members: members.optional(),
})) {}
class MailboxPatchDto extends createZodDto(z.object({
  address: z.string().trim().min(5).max(200), display_name: z.string().trim().max(100), login: z.string().trim().max(200), password: z.string().max(300), signature: z.string().max(2000),
  server: ownServer, active: z.boolean(), members,
}).partial()) {}
class SendDto extends createZodDto(z.object({
  mailbox_id: uuid, to: z.array(z.string().max(300)).max(50).optional(), cc: z.array(z.string().max(300)).max(50).optional(), bcc: z.array(z.string().max(300)).max(50).optional(),
  subject: z.string().max(500).optional(), body: z.string().max(200_000), attachments: z.array(z.object({ file_id: uuid })).max(10).optional(),
  in_reply_to_id: uuid.optional(), draft_id: uuid.optional(), template_id: uuid.optional(), save_only: z.boolean().optional(),
})) {}
class MessagePatchDto extends createZodDto(z.object({ is_read: z.boolean(), is_starred: z.boolean(), folder: z.enum(['inbox', 'trash']) }).partial()) {}
class TemplateDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(120), category: z.string().trim().max(60).optional(), subject: z.string().max(300).optional(), body: z.string().max(20_000).optional(), active: z.boolean().optional() })) {}
class TemplatePatchDto extends createZodDto(z.object({ name: z.string().trim().min(2).max(120), category: z.string().trim().max(60), subject: z.string().max(300), body: z.string().max(20_000), active: z.boolean() }).partial()) {}

/** Mail: the company's email addresses, read and sent from inside Tri-OP. */
@ApiTags('Mail') @ApiBearerAuth() @Controller('mail')
export class MailController {
  constructor(private svc: MailService) {}

  // The mail server and the mailboxes (set up by an administrator)
  @Get('server') @Can('mail', 'manage')
  server() { return this.svc.server(); }

  @Put('server') @Can('mail', 'manage')
  saveServer(@Body() dto: ServerDto) { return this.svc.saveServer(dto); }

  @Get('mailboxes') @Can('mail', 'view')
  async mailboxes(@CurrentUser() u: AuthUser) { return { data: await this.svc.mine(u) }; }

  @Get('mailboxes/all') @Can('mail', 'manage')
  async allMailboxes() { return { data: await this.svc.all() }; }

  @Post('mailboxes') @Can('mail', 'manage')
  create(@Body() dto: MailboxDto, @CurrentUser() u: AuthUser) { return this.svc.create(dto as any, u); }

  @Patch('mailboxes/:id') @Can('mail', 'manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MailboxPatchDto) { return this.svc.update(id, dto as any); }

  @Delete('mailboxes/:id') @Can('mail', 'manage')
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(id); }

  @Post('mailboxes/:id/test') @Can('mail', 'manage')
  test(@Param('id', ParseUUIDPipe) id: string) { return this.svc.test(id); }

  @Post('mailboxes/:id/sync') @Can('mail', 'view')
  sync(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.syncMine(u, id); }

  // Reading
  @Get('messages') @Can('mail', 'view')
  async list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return { data: await this.svc.list(u, q) }; }

  @Get('messages/:id') @Can('mail', 'view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.get(u, id); }

  @Patch('messages/:id') @Can('mail', 'view')
  patch(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MessagePatchDto, @CurrentUser() u: AuthUser) { return this.svc.patch(u, id, dto); }

  @Delete('messages/:id') @Can('mail', 'view')
  removeMessage(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.svc.removeMessage(u, id); }

  @Get('messages/:id/attachments/:index') @Can('mail', 'view')
  async attachment(@Param('id', ParseUUIDPipe) id: string, @Param('index') index: string, @CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: any) {
    const a = await this.svc.attachment(u, id, parseInt(index, 10) || 0);
    res.setHeader('content-type', a.type); res.setHeader('content-disposition', `attachment; filename="${a.name.replace(/[^\w.\- ]/g, '_')}"`); res.setHeader('x-content-type-options', 'nosniff');
    return new StreamableFile(a.data);
  }

  // Writing
  @Post('send') @Can('mail', 'send')
  send(@Body() dto: SendDto, @CurrentUser() u: AuthUser) { return this.svc.send(u, dto as any); }

  // Templates
  @Get('templates') @Can('mail', 'view')
  async templates(@Query('all') all: string, @CurrentUser() u: AuthUser) { return { data: await this.svc.templates(all === 'true' && u.perms?.mail?.manage != null) }; }

  @Post('templates') @Can('mail', 'manage')
  createTemplate(@Body() dto: TemplateDto, @CurrentUser() u: AuthUser) { return this.svc.saveTemplate(null, dto, u); }

  @Patch('templates/:id') @Can('mail', 'manage')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TemplatePatchDto, @CurrentUser() u: AuthUser) { return this.svc.saveTemplate(id, dto, u); }

  @Delete('templates/:id') @Can('mail', 'manage')
  removeTemplate(@Param('id', ParseUUIDPipe) id: string) { return this.svc.removeTemplate(id); }
}
