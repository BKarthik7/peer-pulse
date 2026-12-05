import { Controller, Delete, Get, Inject, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LoginSessionService } from './login-session.service.js';
import { AppConfiguration } from './configuration.js';
import type { LoginSessionView } from '@peer-pulse/contracts';

@Controller('api/tenants/:tenantId/auth/session')
export class LoginSessionController {
  constructor(
    @Inject(LoginSessionService) private readonly sessions: LoginSessionService,
    @Inject(AppConfiguration) private readonly config: AppConfiguration,
  ) {}

  @Get()
  async current(@Param('tenantId') tenantId: string, @Req() request: Request): Promise<LoginSessionView> {
    const token = this.sessions.tokenFromCookies(tenantId, request.headers.cookie);
    const authentication = await this.sessions.authenticate(tenantId, token);
    return { ...authentication, expiresAt: authentication.expiresAt.toISOString(), csrfToken: this.sessions.csrf(tenantId, token!) };
  }

  @Delete()
  async logout(@Param('tenantId') tenantId: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    const token = this.sessions.tokenFromCookies(tenantId, request.headers.cookie);
    await this.sessions.logout(tenantId, token, request.get('x-csrf-token'), request.get('origin'));
    response.clearCookie(this.sessions.cookieName(tenantId), { httpOnly: true, secure: this.config.production, sameSite: 'lax', path: '/' });
    response.sendStatus(204);
  }
}
