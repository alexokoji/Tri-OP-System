import { BadRequestException, Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { AuthUser } from './auth/auth.types';
import { Can, CurrentUser } from './auth/decorators';
import { AuditService } from './audit/audit.service';
import { FilesService } from './files/files.service';

const key = z.string().regex(/^[a-z_]{2,24}$/);
class PrefsDto extends createZodDto(z.object({
  rail: z.array(key).max(40).optional(),     // modules shown in the icon bar, in order
  more: z.array(key).max(40).optional(),     // modules tucked under "More", in order
  nav_open: z.boolean().optional(),          // is the second sidebar (sections of the module) open
}).strict()) {}
class BannerDto extends createZodDto(z.object({ file_ref: z.string().min(10).nullable() })) {}

/** How the app looks for the signed-in person: their own menu layout, and the picture the company chose for the top of each module. */
@ApiTags('Interface') @ApiBearerAuth() @Controller('ui')
export class UiController {
  constructor(private db: DbService, private files: FilesService, private audit: AuditService) {
    this.files.registerOwner('module_banner', async () => true);   // every signed-in person sees the company's banners
  }

  @Get('settings')
  async settings(@CurrentUser() u: AuthUser) {
    const me: any = await this.db.one(`SELECT ui_prefs FROM users WHERE id = $1`, [u.id]);
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    return { prefs: me?.ui_prefs ?? {}, banners: co?.settings?.module_banners ?? {} };
  }

  @Put('prefs')
  async prefs(@CurrentUser() u: AuthUser, @Body() dto: PrefsDto) {
    if (dto.rail && dto.more && dto.rail.some((k) => dto.more!.includes(k))) throw new BadRequestException('A module cannot be in the icon bar and under More at once');
    const r: any = await this.db.one(`UPDATE users SET ui_prefs = ui_prefs || $2::jsonb WHERE id = $1 RETURNING ui_prefs`, [u.id, JSON.stringify(dto)]);
    return r.ui_prefs;
  }

  /** The picture at the top of a module. Send null to go back to the standard picture. */
  @Put('banners/:module') @Can('admin', 'manage_settings')
  async banner(@Param('module') module: string, @Body() dto: BannerDto, @CurrentUser() u: AuthUser) {
    if (!key.safeParse(module).success) throw new BadRequestException('Unknown module');
    const co: any = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const banners: Record<string, string> = { ...(co?.settings?.module_banners ?? {}) };
    if (dto.file_ref) {
      const f = await this.files.assertUsable(dto.file_ref, u);
      if (!/^image\/(png|jpeg|webp|gif)$/.test(f.content_type)) throw new BadRequestException('The banner must be a PNG, JPG, WebP or GIF picture');
      await this.files.attach(dto.file_ref, 'module_banner', this.db.companyId!, u);
      banners[module] = f.id;
    } else delete banners[module];
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ module_banners: banners })]);
    await this.audit.record({ action: 'ui.banner_changed', entity: 'company', entityId: this.db.companyId, meta: { module, by: u.email } });
    return { banners };
  }
}
