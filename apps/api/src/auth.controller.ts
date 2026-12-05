import { Controller, Get, Inject, Module, Param, Req, Res } from '@nestjs/common';
import { parseCookie } from 'cookie';
import type { Request, Response } from 'express';
import { OidcService } from './oidc.service.js';
import { OidcFlowRepository } from './oidc.repository.js';
import { TenantRepository } from './tenant.repository.js';
import { AppConfiguration } from './configuration.js';

@Controller()
export class AuthController {
  constructor(
    @Inject(OidcService) private readonly oidc: OidcService,
    @Inject(AppConfiguration) private readonly config: AppConfiguration,
  ) {}

  @Get('api/tenants/:slug')
  describeTenant(@Param('slug') slug: string) {
    return this.oidc.describeTenant(slug);
  }

  @Get('auth/:slug/start')
  async start(@Param('slug') slug: string, @Res() response: Response): Promise<void> {
    const login = await this.oidc.begin(slug);
    response.cookie(this.oidc.cookieName(login.state), login.browserToken, {
      httpOnly: true, secure: this.config.production, sameSite: 'lax', path: '/', maxAge: 600_000,
    });
    response.redirect(login.url);
  }

  @Get('auth/:slug/callback')
  async callback(@Param('slug') slug: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    const currentUrl = new URL(request.originalUrl, this.config.publicUrl);
    const state = currentUrl.searchParams.get('state') ?? '';
    const name = this.oidc.cookieName(state);
    const cookies = parseCookie(request.headers.cookie ?? '');
    response.clearCookie(name, { httpOnly: true, secure: this.config.production, sameSite: 'lax', path: '/' });
    response.json(await this.oidc.finish(slug, currentUrl, cookies[name]));
  }
}

@Module({ controllers: [AuthController], providers: [OidcService, OidcFlowRepository, TenantRepository], exports: [TenantRepository] })
export class AuthModule {}
