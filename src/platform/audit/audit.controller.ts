import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DbService } from '../../db/db.service';
import { pageOf } from '../../common/util';
import { Can } from '../auth/decorators';
import { AuditService } from './audit.service';

@ApiTags('Audit') @ApiBearerAuth() @Controller('audit')
export class AuditController {
  constructor(private db: DbService, private audit: AuditService) {}

  @Get() @Can('audit', 'view')
  async list(@Query() q: { entity?: string; entity_id?: string; actor_id?: string; action?: string; page?: string; page_size?: string }) {
    const { limit, offset } = pageOf({ page: Number(q.page) || 1, page_size: Number(q.page_size) || 50 });
    const where: string[] = ['TRUE']; const p: any[] = [];
    for (const [col, v] of [['entity', q.entity], ['entity_id', q.entity_id], ['actor_id', q.actor_id], ['action', q.action]] as const) {
      if (v) { p.push(v); where.push(`${col} = $${p.length}`); }
    }
    const rows = await this.db.rows(
      `SELECT a.id, a.actor_id, u.full_name AS actor_name, a.action, a.entity, a.entity_id, a.before, a.after, a.meta, a.at
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where.join(' AND ')}
         ORDER BY a.id DESC LIMIT ${limit} OFFSET ${offset}`, p);
    return { data: rows };
  }

  @Get('verify') @Can('audit', 'view')
  verify() { return this.audit.verifyChain(); }
}
