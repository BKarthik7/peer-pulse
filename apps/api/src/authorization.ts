import { CanActivate, ExecutionContext, Global, Inject, Injectable, Module, SetMetadata, type NestInterceptor, type CallHandler } from '@nestjs/common';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { createHmac } from 'node:crypto';
import { createLogContext, currentLogContext, withLogContext } from '@peer-pulse/logging';
import type { Principal, TenantPermission, TenantRole } from '@peer-pulse/contracts';
import type { Request, Response } from 'express';
import { AuthModule } from './auth.controller.js';
import { LoginSessionService, type SessionAuthentication } from './login-session.service.js';
import { AppConfiguration } from './configuration.js';
import { ApiError } from './errors.js';
import { requireTenantId } from './security.js';

export interface AuthenticatedRequest extends Request {
  authentication: SessionAuthentication;
}

const permissions: Readonly<Record<TenantRole, readonly TenantPermission[]>> = {
  admin: ['tenant.configure', 'members.manage', 'classes.manage', 'teams.manage', 'sessions.host', 'sessions.join', 'results.read'],
  lab_instructor: ['members.manage', 'classes.manage', 'teams.manage', 'sessions.host', 'sessions.join', 'results.read'],
  teacher: ['classes.manage', 'teams.manage', 'sessions.host', 'sessions.join', 'results.read'],
  peer: ['teams.manage', 'sessions.join', 'evaluations.submit'],
};

const permissionKey = 'peer-pulse.permission';
export const RequirePermission = (permission: TenantPermission) => SetMetadata(permissionKey, permission);

@Injectable()
export class AuthorizationPolicy {
  allows(principal: Principal, permission: TenantPermission): boolean {
    return permissions[principal.role].includes(permission);
  }

  require(principal: Principal, permission: TenantPermission): void {
    if (!this.allows(principal, permission)) throw new ApiError('FORBIDDEN', 403, 'Your institution role does not permit this action.');
  }
}

@Injectable()
export class TenantAuthGuard implements CanActivate {
  constructor(
    @Inject(LoginSessionService) private readonly sessions: LoginSessionService,
    @Inject(AppConfiguration) private readonly config: AppConfiguration,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const parameter = request.params.tenantId;
    if (typeof parameter !== 'string') throw new ApiError('INVALID_TENANT', 400, 'An institution identifier is required.');
    const tenantId = requireTenantId(parameter);
    request.params.tenantId = tenantId;
    const token = this.sessions.tokenFromCookies(tenantId, request.headers.cookie);
    request.authentication = await this.sessions.authenticate(tenantId, token);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      this.sessions.assertCsrf(tenantId, token, request.get('x-csrf-token'), request.get('origin'));
    }
    const response = context.switchToHttp().getResponse<Response>();
    response.locals.authLogContext = {
      tenantId,
      actorHash: createHmac('sha256', this.config.sessionSecret).update(`actor:${tenantId}:${request.authentication.principal.userId}`).digest('hex').slice(0, 24),
    };
    return true;
  }
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = this.reflector.getAllAndOverride<TenantPermission>(permissionKey, [context.getHandler(), context.getClass()]);
    if (!permission) throw new ApiError('FORBIDDEN', 403, 'This action requires an explicit permission.');
    this.policy.require(context.switchToHttp().getRequest<AuthenticatedRequest>().authentication.principal, permission);
    return true;
  }
}

@Injectable()
export class TenantLogInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const response = context.switchToHttp().getResponse<Response>();
    if (!response.locals.authLogContext) return next.handle();
    const logContext = { ...(currentLogContext() ?? createLogContext()), ...response.locals.authLogContext };
    return new Observable(subscriber => withLogContext(logContext, () => next.handle().subscribe(subscriber)));
  }
}

@Global()
@Module({
  imports: [AuthModule],
  providers: [AuthorizationPolicy, TenantAuthGuard, PermissionGuard, { provide: APP_INTERCEPTOR, useClass: TenantLogInterceptor }],
  exports: [AuthModule, AuthorizationPolicy, TenantAuthGuard, PermissionGuard],
})
export class AuthorizationModule {}
