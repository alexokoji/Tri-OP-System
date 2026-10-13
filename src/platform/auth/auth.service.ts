import { ForbiddenException, Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import { authenticator } from 'otplib';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { AuthUser } from './auth.types';
import { hashPassword, passwordProblem, sha256, verifyPassword } from './password';
import { Scope, SCOPE_RANK } from '../rbac/catalog';

authenticator.options = { window: 1 };
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

export interface TokenPair { access_token: string; refresh_token: string; expires_in: number; token_type: 'Bearer' }

@Injectable()
export class AuthService {
  constructor(private db: DbService) {}

  private signAccess(userId: string, companyId: string, limited = false) {
    return jwt.sign({ cid: companyId, ...(limited ? { lim: true } : {}) }, cfg.jwtSecret, {
      subject: userId, expiresIn: limited ? 600 : cfg.accessTtlSeconds, issuer: 'tri-op',
    });
  }

  private async issue(userId: string, companyId: string, ctx: { ip?: string; device?: string }, familyId?: string): Promise<TokenPair> {
    const refresh = randomBytes(32).toString('base64url');
    await this.db.system(
      `INSERT INTO sessions (user_id, company_id, refresh_hash, family_id, device, ip, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6, now() + ($7 || ' days')::interval)`,
      [userId, companyId, sha256(refresh), familyId ?? randomUUID(), ctx.device ?? null, ctx.ip ?? null, String(cfg.refreshTtlDays)],
    );
    return { access_token: this.signAccess(userId, companyId), refresh_token: refresh, expires_in: cfg.accessTtlSeconds, token_type: 'Bearer' };
  }

  private async logEvent(email: string, userId: string | null, success: boolean, reason: string | null, ctx: { ip?: string; device?: string }) {
    await this.db.system(`INSERT INTO login_events (user_id,email,success,reason,ip,device) VALUES ($1,$2,$3,$4,$5,$6)`,
      [userId, email, success, reason, ctx.ip ?? null, ctx.device ?? null]);
  }

  async login(email: string, password: string, totp: string | undefined, ctx: { ip?: string; device?: string }) {
    const u = (await this.db.system(`SELECT * FROM users WHERE lower(email) = lower($1)`, [email])).rows[0];
    const fail = async (reason: string, status = 401): Promise<never> => {
      await this.logEvent(email, u?.id ?? null, false, reason, ctx);
      throw status === 403 ? new ForbiddenException(reason) : new UnauthorizedException('Invalid credentials');
    };
    if (!u) { await verifyPassword(password, 'scrypt$00$00'); return fail('unknown user'); }
    if (u.status !== 'active') return fail('Account disabled', 403);
    if (u.expires_at && new Date(u.expires_at) < new Date()) return fail('Access has expired', 403);
    if (u.locked_until && new Date(u.locked_until) > new Date()) return fail(`Account locked. Try again after ${new Date(u.locked_until).toISOString()}`, 403);

    if (!(await verifyPassword(password, u.password_hash))) {
      const fails = u.failed_logins + 1;
      await this.db.system(`UPDATE users SET failed_logins = $2::int, locked_until = CASE WHEN $2::int >= $3::int THEN now() + ($4::text || ' minutes')::interval END WHERE id = $1`,
        [u.id, fails, MAX_FAILS, String(LOCK_MINUTES)]);
      return fail('bad password');
    }

    const needsMfa = cfg.mfaEnforce && (await this.db.system(
      `SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.requires_mfa LIMIT 1`, [u.id])).rowCount > 0;

    if (u.totp_enabled) {
      if (!totp) throw new UnauthorizedException({ statusCode: 401, message: 'Two-factor code required', code: 'mfa_required' });
      if (!authenticator.check(totp, u.totp_secret)) return fail('bad totp');
    } else if (needsMfa) {
      await this.db.system(`UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1`, [u.id]);
      await this.logEvent(email, u.id, true, 'mfa enrolment required', ctx);
      return { status: 'mfa_setup_required' as const, setup_token: this.signAccess(u.id, u.company_id, true) };
    }
    await this.db.system(`UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1`, [u.id]);
    await this.logEvent(email, u.id, true, null, ctx);
    return { status: 'ok' as const, ...(await this.issue(u.id, u.company_id, ctx)) };
  }

  /** Rotating refresh tokens; presenting a used token revokes the whole family. */
  async refresh(token: string, ctx: { ip?: string; device?: string }): Promise<TokenPair> {
    const s = (await this.db.system(`SELECT * FROM sessions WHERE refresh_hash = $1`, [sha256(token)])).rows[0];
    if (!s) throw new UnauthorizedException('Invalid refresh token');
    if (s.revoked_at) {
      await this.db.system(`UPDATE sessions SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`, [s.family_id]);
      throw new UnauthorizedException('Refresh token reuse detected; session revoked');
    }
    if (new Date(s.expires_at) < new Date()) throw new UnauthorizedException('Refresh token expired');
    const u = (await this.db.system(`SELECT status, expires_at FROM users WHERE id = $1`, [s.user_id])).rows[0];
    if (!u || u.status !== 'active' || (u.expires_at && new Date(u.expires_at) < new Date())) throw new UnauthorizedException('Account unavailable');
    await this.db.system(`UPDATE sessions SET revoked_at = now() WHERE id = $1`, [s.id]);
    return this.issue(s.user_id, s.company_id, ctx, s.family_id);
  }

  async logout(token: string) {
    await this.db.system(`UPDATE sessions SET revoked_at = now() WHERE refresh_hash = $1`, [sha256(token)]);
  }

  async revokeAllSessions(userId: string) {
    await this.db.system(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
  }

  async setup2fa(user: AuthUser) {
    const secret = authenticator.generateSecret();
    await this.db.system(`UPDATE users SET totp_secret = $2, totp_enabled = false WHERE id = $1`, [user.id, secret]);
    return { secret, otpauth_url: authenticator.keyuri(user.email, 'Tri-OP', secret) };
  }

  async verify2fa(user: AuthUser, code: string, ctx: { ip?: string; device?: string }) {
    const u = (await this.db.system(`SELECT totp_secret FROM users WHERE id = $1`, [user.id])).rows[0];
    if (!u?.totp_secret) throw new BadRequestException('Start 2FA setup first');
    if (!authenticator.check(code, u.totp_secret)) throw new UnauthorizedException('Invalid code');
    await this.db.system(`UPDATE users SET totp_enabled = true WHERE id = $1`, [user.id]);
    return this.issue(user.id, user.homeCompanyId, ctx);
  }

  async changePassword(user: AuthUser, current: string, next: string) {
    const u = (await this.db.system(`SELECT password_hash FROM users WHERE id = $1`, [user.id])).rows[0];
    if (!(await verifyPassword(current, u.password_hash))) throw new UnauthorizedException('Current password is incorrect');
    const problem = passwordProblem(next);
    if (problem) throw new BadRequestException(problem);
    await this.db.system(`UPDATE users SET password_hash = $2 WHERE id = $1`, [user.id, await hashPassword(next)]);
    await this.revokeAllSessions(user.id);
  }

  /** Group-wide roles may act in another company; the new token carries that company id. */
  async switchCompany(user: AuthUser, companyId: string): Promise<TokenPair> {
    if (!user.groupWide && companyId !== user.homeCompanyId) throw new ForbiddenException('Switching companies is not permitted for your role');
    const c = (await this.db.system(`SELECT id FROM companies WHERE id = $1`, [companyId])).rows[0];
    if (!c) throw new BadRequestException('Unknown company');
    return this.issue(user.id, companyId, {});
  }

  verifyAccess(token: string): { sub: string; cid: string; lim?: boolean } {
    try {
      return jwt.verify(token, cfg.jwtSecret, { issuer: 'tri-op' }) as any;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }

  /** Loads the acting user with merged permissions (widest scope across roles) and team ids. */
  async loadUser(userId: string, companyId: string, limited = false): Promise<AuthUser> {
    const u = (await this.db.system(`SELECT * FROM users WHERE id = $1`, [userId])).rows[0];
    if (!u || u.status !== 'active') throw new UnauthorizedException('Account unavailable');
    if (u.expires_at && new Date(u.expires_at) < new Date()) throw new UnauthorizedException('Access has expired');
    const roles = (await this.db.system(
      `SELECT r.id, r.key, r.group_wide FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`, [userId])).rows;
    const groupWide = roles.some((r: any) => r.group_wide);
    if (companyId !== u.company_id && !groupWide) throw new ForbiddenException('No access to this company');
    const perms: AuthUser['perms'] = {};
    if (roles.length) {
      const rows = (await this.db.system(
        `SELECT module, action, scope FROM role_permissions WHERE role_id = ANY($1::uuid[])`, [roles.map((r: any) => r.id)])).rows;
      for (const p of rows) {
        const cur = perms[p.module]?.[p.action] as Scope | undefined;
        (perms[p.module] ??= {})[p.action] = !cur || SCOPE_RANK[p.scope as Scope] > SCOPE_RANK[cur] ? p.scope : cur;
      }
    }
    const team = (await this.db.system(
      `WITH RECURSIVE t AS (SELECT id FROM users WHERE id = $1
         UNION SELECT u.id FROM users u JOIN t ON u.line_manager_id = t.id) SELECT id FROM t`, [userId])).rows.map((r: any) => r.id);
    return {
      id: u.id, companyId, homeCompanyId: u.company_id, email: u.email, fullName: u.full_name,
      departmentId: u.department_id, roles: roles.map((r: any) => r.key), perms, teamIds: team, groupWide, mfaPending: limited,
    };
  }
}
