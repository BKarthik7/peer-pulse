import { Inject, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { parseCookie } from 'cookie';
import type { Principal } from '@peer-pulse/contracts';
import { AppConfiguration } from './configuration.js';
import { LoginSessionRepository } from './login-session.repository.js';
import { ApiError } from './errors.js';
import { hashToken, randomToken, requireTenantId } from './security.js';

export interface SessionAuthentication {
  sessionId: string;
  principal: Principal;
  expiresAt: Date;
  authorizationVersion: number;
}

@Injectable()
export class LoginSessionService {
  constructor(
    @Inject(AppConfiguration) private readonly config: AppConfiguration,
    @Inject(LoginSessionRepository) private readonly sessions: LoginSessionRepository,
  ) {}

  cookieName(tenantId: string): string {
    return `${this.config.production ? '__Host-' : ''}pp-session-${requireTenantId(tenantId)}`;
  }

  tokenFromCookies(tenantId: string, header?: string): string | undefined {
    return parseCookie(header ?? '')[this.cookieName(tenantId)];
  }

  async create(principal: Principal) {
    const token = randomToken();
    const session = await this.sessions.create(principal, hashToken(token));
    return { ...session, token, csrfToken: this.csrf(principal.tenantId, token) };
  }

  async authenticate(tenantId: string, token?: string): Promise<SessionAuthentication> {
    const verifiedTenant = requireTenantId(tenantId);
    this.requireToken(token);
    const session = await this.sessions.resolve(verifiedTenant, hashToken(token));
    if (!session) throw new ApiError('AUTH_REQUIRED', 401, 'Sign in to your institution to continue.');
    return {
      sessionId: session.sessionId,
      expiresAt: session.expiresAt,
      authorizationVersion: session.authorizationVersion,
      principal: { tenantId: session.tenantId, userId: session.userId, role: session.role, displayName: session.displayName },
    };
  }

  csrf(tenantId: string, token: string): string {
    return createHmac('sha256', this.config.sessionSecret).update(`csrf:${requireTenantId(tenantId)}:${token}`).digest('base64url');
  }

  assertCsrf(tenantId: string, token: string | undefined, supplied: string | undefined, origin: string | undefined): void {
    this.requireToken(token);
    if (origin !== this.config.publicUrl || !supplied || supplied.length !== 43) {
      throw new ApiError('CSRF_INVALID', 403, 'The request could not be verified. Refresh and try again.');
    }
    const expected = Buffer.from(this.csrf(tenantId, token));
    const actual = Buffer.from(supplied);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new ApiError('CSRF_INVALID', 403, 'The request could not be verified. Refresh and try again.');
    }
  }

  async logout(tenantId: string, token: string | undefined, supplied: string | undefined, origin: string | undefined): Promise<void> {
    this.assertCsrf(tenantId, token, supplied, origin);
    await this.sessions.revoke(requireTenantId(tenantId), hashToken(token!));
  }

  private requireToken(token: string | undefined): asserts token is string {
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw new ApiError('AUTH_REQUIRED', 401, 'Sign in to your institution to continue.');
  }

}
