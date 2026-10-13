import { Controller, Get, Injectable, Param, Post, Query } from '@nestjs/common';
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
  }

  async notifyRole(roleKey: string, n: NotifyInput) {
    const rows = await this.db.rows<{ user_id: string }>(
      `SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
        WHERE r.key = $1 AND u.status = 'active'`, [roleKey]);
    await this.notify(rows.map((r) => r.user_id), n);
  }
}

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
