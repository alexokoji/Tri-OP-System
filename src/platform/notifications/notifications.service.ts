import { Body, Controller, Get, Injectable, Param, Post, Put, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { normalizePhone } from '../../common/util';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DbService } from '../../db/db.service';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators';

export interface NotifyInput { type: string; title: string; body?: string; link?: Record<string, unknown>; critical?: boolean }

/**
 * Event → recipient → channel. In-app notifications are stored here; email/SMS/push dispatch
 * plugs in behind the same call when the providers are chosen (see docs/backend-plan.md §5).
 */
@Injectable()
export class NotificationsService {
  constructor(private db: DbService) {}

  async notify(userIds: (string | null | undefined)[], n: NotifyInput) {
    const ids = [...new Set(userIds.filter((x): x is string => !!x))];
    for (const id of ids) {
      await this.db.query(
        `INSERT INTO notifications (company_id, user_id, type, title, body, link, critical) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [this.db.companyId, id, n.type, n.title, n.body ?? null, n.link ? JSON.stringify(n.link) : null, n.critical ?? false]);
    }
    if (ids.length) await this.fanOut(ids, n);
  }

  /**
   * Copies a notification to email and SMS for people who want it. Without a saved preference, critical notifications go by email,
   * and by SMS only if the company has switched that on (settings.sms_critical). A preference row overrides both defaults.
   * The message joins the delivery queue in the same transaction as the notification.
   */
  private async fanOut(ids: string[], n: NotifyInput) {
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = (co?.settings ?? {}) as any;
    if (s.external_notifications === false) return;
    const users = await this.db.rows<{ id: string; email: string; phone: string | null }>(`SELECT id, email, phone FROM users WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids]);
    const prefs = await this.db.rows<{ user_id: string; type_prefix: string; email: boolean; sms: boolean; whatsapp: boolean }>(`SELECT user_id, type_prefix, email, sms, whatsapp FROM notification_preferences WHERE user_id = ANY($1::uuid[])`, [ids]);
    for (const u of users) {
      const mine = prefs.filter((p) => p.user_id === u.id && (p.type_prefix === '*' || n.type.startsWith(p.type_prefix))).sort((a, b) => b.type_prefix.length - a.type_prefix.length)[0];
      // Critical alerts cannot be switched off (PLT-02): whatever is saved, they still go by email
      const wantEmail = mine ? mine.email || !!n.critical : !!n.critical, wantSms = mine ? mine.sms : !!n.critical && s.sms_critical === true, wantWhatsapp = !!mine?.whatsapp;
      const body = n.body ?? '';
      if (wantEmail && u.email) {
        await this.db.query(`INSERT INTO outbound_messages (company_id, channel, to_address, subject, body, user_id, related_type) VALUES ($1,'email',$2,$3,$4,$5,'notification')`, [this.db.companyId, u.email, n.title, body || n.title, u.id]);
      }
      const phone = normalizePhone(u.phone);
      if (wantSms && phone) {
        await this.db.query(`INSERT INTO outbound_messages (company_id, channel, to_address, body, user_id, related_type) VALUES ($1,'sms',$2,$3,$4,'notification')`, [this.db.companyId, phone, (n.title + (body ? `: ${body}` : '')).slice(0, 300), u.id]);
      }
      if (wantWhatsapp && phone) {
        // Delivered by the WhatsApp service (src/platform/channels): free text if the person wrote to us in the last 24 hours, else the company's alert template
        await this.db.query(`INSERT INTO outbound_messages (company_id, channel, to_address, subject, body, user_id, related_type) VALUES ($1,'whatsapp',$2,$3,$4,$5,'notification')`, [this.db.companyId, phone, n.title.slice(0, 200), (n.title + (body ? `: ${body}` : '')).slice(0, 1000), u.id]);
      }
    }
  }

  async notifyRole(roleKey: string, n: NotifyInput) {
    const rows = await this.db.rows<{ user_id: string }>(
      `SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
        WHERE r.key = $1 AND u.status = 'active'`, [roleKey]);
    await this.notify(rows.map((r) => r.user_id), n);
  }
}

class PrefsDto extends createZodDto(z.object({ preferences: z.array(z.object({ type_prefix: z.string().min(1).max(60).regex(/^(\*|[a-z0-9_.]+)$/), email: z.boolean(), sms: z.boolean(), whatsapp: z.boolean().optional() })).max(50) })) {}

@ApiTags('Notifications') @ApiBearerAuth() @Controller('notifications')
export class NotificationsController {
  constructor(private db: DbService) {}

  @Get()
  async mine(@CurrentUser() u: AuthUser, @Query('unread') unread?: string) {
    const rows = await this.db.rows(
      `SELECT id, type, title, body, link, critical, read_at, created_at FROM notifications
        WHERE user_id = $1 ${unread === 'true' ? 'AND read_at IS NULL' : ''} ORDER BY created_at DESC LIMIT 100`, [u.id]);
    return { data: rows };
  }

  /** Which notifications also come by email or SMS. A row for '*' covers everything; a longer prefix such as 'task.' overrides it for that kind. */
  @Get('preferences')
  async preferences(@CurrentUser() u: AuthUser) {
    return { data: await this.db.rows(`SELECT type_prefix, email, sms, whatsapp FROM notification_preferences WHERE user_id = $1 ORDER BY type_prefix`, [u.id]), defaults: { email: 'critical notifications only', sms: 'off unless the company enables SMS for critical notifications', whatsapp: 'off' }, critical: 'Critical alerts are always sent by email and cannot be switched off' };
  }

  @Put('preferences')
  async setPreferences(@CurrentUser() u: AuthUser, @Body() dto: PrefsDto) {
    await this.db.query(`DELETE FROM notification_preferences WHERE user_id = $1`, [u.id]);
    for (const p of dto.preferences) await this.db.query(`INSERT INTO notification_preferences (user_id, company_id, type_prefix, email, sms, whatsapp) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id, type_prefix) DO UPDATE SET email = EXCLUDED.email, sms = EXCLUDED.sms, whatsapp = EXCLUDED.whatsapp`, [u.id, this.db.companyId, p.type_prefix, p.email, p.sms, p.whatsapp ?? false]);
    return this.preferences(u);
  }

  @Post(':id/read')
  async read(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.db.query(`UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL`, [id, u.id]);
    return { ok: true };
  }

  @Post('read-all')
  async readAll(@CurrentUser() u: AuthUser) {
    const r = await this.db.query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [u.id]);
    return { marked: r.rowCount };
  }
}
