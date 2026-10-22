import { BadRequestException, Body, Controller, Delete, Get, Injectable, Logger, NotFoundException, Param, Post } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createHash, randomBytes } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { Can } from '../auth/decorators';
import { hashPassword } from '../auth/password';

const TOKEN_PREFIX = 'trp_';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

class TokenDto extends createZodDto(z.object({
  name: z.string().trim().min(3).max(80), role_key: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/), expires_in_days: z.number().int().min(1).max(3650).optional(),
})) {}

/**
 * Brief 8.2, the open API: named tokens for other systems. Each token is shown once, stored only as a hash, acts with one role
 * (through a service user that cannot sign in) and can be revoked. Present it as `Authorization: Bearer trp_...`; a small
 * middleware swaps it for a short-lived session token before the normal checks run, so every rule and every audit entry applies.
 */
@Injectable()
export class ApiTokensService {
  private log = new Logger('ApiTokens');
  constructor(private db: DbService, private audit: AuditService, host: HttpAdapterHost) {
    // Registered while the application is being built, so it runs before the routes and their guards.
    host.httpAdapter?.getInstance?.()?.use?.((req: any, res: any, next: any) => {
      this.swap(req, res).then((go) => { if (go) next(); }, (e) => { this.log.error(e?.message); next(); });
    });
  }

  /** Returns false when the request has been answered (a bad token) and must not go on. */
  private async swap(req: any, res: any): Promise<boolean> {
    const h: string | undefined = req.headers?.authorization;
    if (!h?.startsWith(`Bearer ${TOKEN_PREFIX}`)) return true;
    const t = (await this.db.system(
      `SELECT t.id, t.company_id, t.service_user_id, t.expires_at, t.revoked_at, u.status FROM api_tokens t JOIN users u ON u.id = t.service_user_id WHERE t.token_hash = $1`, [sha256(h.slice(7))])).rows[0];
    if (!t || t.revoked_at || t.status !== 'active' || (t.expires_at && new Date(t.expires_at) < new Date())) {
      res.status(401).json({ statusCode: 401, message: 'This API token is invalid, expired or revoked' });
      return false;
    }
    await this.db.system(`UPDATE api_tokens SET last_used_at = now(), use_count = use_count + 1 WHERE id = $1`, [t.id]);
    req.headers.authorization = 'Bearer ' + jwt.sign({ cid: t.company_id }, cfg.jwtSecret, { subject: t.service_user_id, expiresIn: 300, issuer: 'tri-op' });
    return true;
  }

  async list() {
    return this.db.rows(
      `SELECT t.id, t.name, t.token_prefix, t.role_key, t.created_at, t.expires_at, t.last_used_at, t.use_count, t.revoked_at, cu.full_name AS created_by_name
         FROM api_tokens t LEFT JOIN users cu ON cu.id = t.created_by ORDER BY t.created_at DESC`);
  }

  async create(dto: { name: string; role_key: string; expires_in_days?: number }) {
    const role = await this.db.one(`SELECT id, key, group_wide FROM roles WHERE key = $1`, [dto.role_key]);
    if (!role) throw new BadRequestException('That role does not exist');
    if (role.key === 'super_admin' || role.group_wide) throw new BadRequestException('A token cannot hold an administrator or group-wide role. Choose a narrower role.');
    const secret = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const id = (await this.db.one<{ id: string }>(`SELECT gen_random_uuid() AS id`))!.id;
    const user = await this.db.one(
      `INSERT INTO users (company_id, email, full_name, password_hash, is_service) VALUES ($1,$2,$3,$4,true) RETURNING id`,
      [this.db.companyId, `api-${id.slice(0, 8)}@service.tri-op.invalid`, `API: ${dto.name}`, await hashPassword(randomBytes(24).toString('base64url') + 'aA1!')]);
    await this.db.query(`INSERT INTO user_roles (user_id, role_id, company_id) VALUES ($1,$2,$3)`, [user.id, role.id, this.db.companyId]);
    const row = await this.db.one(
      `INSERT INTO api_tokens (id, company_id, name, token_hash, token_prefix, role_key, service_user_id, created_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $9::int IS NULL THEN NULL ELSE now() + ($9::int || ' days')::interval END)
       RETURNING id, name, token_prefix, role_key, created_at, expires_at`,
      [id, this.db.companyId, dto.name, sha256(secret), secret.slice(0, 10), dto.role_key, user.id, this.db.userId || null, dto.expires_in_days ?? null]);
    await this.audit.record({ action: 'api_token.created', entity: 'api_token', entityId: id, after: { name: dto.name, role_key: dto.role_key, expires_at: row.expires_at } });
    return { ...row, token: secret, note: 'Copy this token now. It is not shown again.' };
  }

  async revoke(id: string) {
    const t = await this.db.one(`SELECT * FROM api_tokens WHERE id = $1`, [id]);
    if (!t) throw new NotFoundException('Token not found');
    if (t.revoked_at) return { id, revoked: true };
    await this.db.query(`UPDATE api_tokens SET revoked_at = now(), revoked_by = $2 WHERE id = $1`, [id, this.db.userId || null]);
    await this.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [t.service_user_id]);
    await this.audit.record({ action: 'api_token.revoked', entity: 'api_token', entityId: id, meta: { name: t.name } });
    return { id, revoked: true };
  }
}

@ApiTags('Integrations') @ApiBearerAuth() @Controller('admin/api-tokens')
export class ApiTokensController {
  constructor(private svc: ApiTokensService) {}

  @Get() @Can('integrations', 'manage')
  async list() { return { data: await this.svc.list() }; }

  @Post() @Can('integrations', 'manage')
  create(@Body() dto: TokenDto) { return this.svc.create(dto); }

  @Delete(':id') @Can('integrations', 'manage')
  revoke(@Param('id') id: string) { return this.svc.revoke(id); }
}
