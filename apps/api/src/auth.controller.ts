import { Controller, Get, HttpCode, Inject, Module, Param, Post, Query, Req, Res } from '@nestjs/common';
import { parseCookie } from 'cookie';
import type { Request, Response } from 'express';
import { OidcService } from './oidc.service.js';
import { OidcFlowRepository } from './oidc.repository.js';
import { TenantRepository } from './tenant.repository.js';
import { AppConfiguration } from './configuration.js';
import { LoginSessionRepository } from './login-session.repository.js';
import { LoginSessionService } from './login-session.service.js';
import { LoginSessionController } from './login-session.controller.js';
import { OutboxModule } from './outbox.module.js';

@Controller()
export class AuthController {
  constructor(
    @Inject(OidcService) private readonly oidc: OidcService,
    @Inject(AppConfiguration) private readonly config: AppConfiguration,
    @Inject(LoginSessionService) private readonly sessions: LoginSessionService,
  ) {}

  @Get('api/tenants/:slug')
  describeTenant(@Param('slug') slug: string) {
    return this.oidc.describeTenant(slug);
  }

  @Get('auth/:slug/start')
  async start(@Param('slug') slug: string, @Query('returnTo') returnTo: unknown, @Res() response: Response): Promise<void> {
    const login = await this.oidc.begin(slug, returnTo);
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
    const { principal, returnPath } = await this.oidc.finish(slug, currentUrl, cookies[name]);
    const session = await this.sessions.create(principal);
    response.cookie(this.sessions.cookieName(principal.tenantId), session.token, {
      httpOnly: true, secure: this.config.production, sameSite: 'lax', path: '/', expires: session.expiresAt,
    });
    response.redirect(returnPath);
  }

  @Post('auth/:slug/logout')
  @HttpCode(200)
  async logout(@Param('slug') slug: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    const tenant = await this.oidc.describeTenant(slug);
    const token = this.sessions.tokenFromCookies(tenant.id, request.headers.cookie);
    await this.sessions.logout(tenant.id, token, request.get('x-csrf-token'), request.get('origin'));
    response.clearCookie(this.sessions.cookieName(tenant.id), {
      httpOnly: true, secure: this.config.production, sameSite: 'lax', path: '/',
    });
    let logoutUrl: string | null = null;
    try { logoutUrl = await this.oidc.logoutUrl(slug); } catch { /* Local revocation still succeeds. */ }
    response.json({ logoutUrl });
  }
}

@Module({
  imports: [OutboxModule],
  controllers: [AuthController, LoginSessionController],
  providers: [OidcService, OidcFlowRepository, TenantRepository, LoginSessionRepository, LoginSessionService],
  exports: [TenantRepository, LoginSessionService],
})
export class AuthModule {}
