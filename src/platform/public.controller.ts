import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { cfg } from '../config';
import { DbService } from '../db/db.service';
import { CrmService } from '../modules/crm/crm.service';
import { leadShape } from '../modules/crm/crm.controller';
import { Public } from './auth/decorators';

class WebLeadDto extends createZodDto(leadShape.omit({ assigned_to: true, realtor_ref: true })) {}
const hits = new Map<string, number[]>();

@ApiTags('Public') @Controller()
export class PublicController {
  constructor(private db: DbService, private crm: CrmService) {}

  @Public() @Get('health')
  async health() {
    const t = Date.now();
    const r = (await this.db.system(`SELECT count(*)::int AS n FROM schema_migrations`)).rows[0];
    return { status: 'ok', migrations: r.n, db_ms: Date.now() - t, demo_mode: cfg.demoMode, embedded_db: this.db.isEmbedded, time: new Date().toISOString() };
  }

  /** CRM-01 website lead form. Authenticated by the per-company form key (header `x-form-key`); rate-limited per IP. */
  @Public() @Post('public/leads') @HttpCode(201)
  async webLead(@Body() dto: WebLeadDto, @Headers('x-form-key') key: string, @Req() req: any) {
    if (!key) throw new UnauthorizedException('Missing form key');
    const now = Date.now(); const ip = req.ip ?? 'unknown';
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 20) throw new BadRequestException('Too many submissions; try again in a minute');
    hits.set(ip, [...recent, now]);
    const company = (await this.db.system(`SELECT id FROM companies WHERE settings->>'web_form_key' = $1`, [key])).rows[0];
    if (!company) throw new UnauthorizedException('Invalid form key');
    const lead = await this.db.runInTenant(company.id, undefined, () => this.crm.capture({ ...dto, source: dto.source ?? 'website' }, null));
    return { id: lead.id, received: true };
  }
}
