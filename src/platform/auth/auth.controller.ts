import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthService } from './auth.service';
import { AuthUser } from './auth.types';
import { AllowLimited, CurrentUser, NoTx, Public } from './decorators';

class LoginDto extends createZodDto(z.object({ email: z.string().email(), password: z.string().min(1), totp: z.string().length(6).optional() })) {}
class RefreshDto extends createZodDto(z.object({ refresh_token: z.string().min(10) })) {}
class CodeDto extends createZodDto(z.object({ code: z.string().length(6) })) {}
class PasswordDto extends createZodDto(z.object({ current_password: z.string(), new_password: z.string() })) {}
class SwitchDto extends createZodDto(z.object({ company_id: z.string().uuid() })) {}

const ctxOf = (req: any) => ({ ip: req.ip, device: String(req.headers['user-agent'] ?? '').slice(0, 200) });

@ApiTags('Auth') @NoTx() @Controller()
export class AuthController {
  constructor(private auth: AuthService) {}

  /** Returns tokens, or `mfa_setup_required` with a short-lived setup token for roles that must use two-factor sign-in. */
  @Public() @Post('auth/login') @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: any) { return this.auth.login(dto.email, dto.password, dto.totp, ctxOf(req)); }

  @Public() @Post('auth/refresh') @HttpCode(200)
  refresh(@Body() dto: RefreshDto, @Req() req: any) { return this.auth.refresh(dto.refresh_token, ctxOf(req)); }

  @Public() @Post('auth/logout') @HttpCode(200)
  async logout(@Body() dto: RefreshDto) { await this.auth.logout(dto.refresh_token); return { ok: true }; }

  @ApiBearerAuth() @AllowLimited() @Post('auth/2fa/setup') @HttpCode(200)
  setup(@CurrentUser() u: AuthUser) { return this.auth.setup2fa(u); }

  @ApiBearerAuth() @AllowLimited() @Post('auth/2fa/verify') @HttpCode(200)
  verify(@CurrentUser() u: AuthUser, @Body() dto: CodeDto, @Req() req: any) { return this.auth.verify2fa(u, dto.code, ctxOf(req)); }

  @ApiBearerAuth() @Post('auth/change-password') @HttpCode(200)
  async change(@CurrentUser() u: AuthUser, @Body() dto: PasswordDto) { await this.auth.changePassword(u, dto.current_password, dto.new_password); return { ok: true }; }

  @ApiBearerAuth() @Post('auth/switch-company') @HttpCode(200)
  switch(@CurrentUser() u: AuthUser, @Body() dto: SwitchDto) { return this.auth.switchCompany(u, dto.company_id); }

  @ApiBearerAuth() @Get('me')
  me(@CurrentUser() u: AuthUser) {
    return { id: u.id, email: u.email, name: u.fullName, company_id: u.companyId, home_company_id: u.homeCompanyId, roles: u.roles, permissions: u.perms, group_wide: u.groupWide };
  }
}
