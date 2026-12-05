export interface HealthResponse {
  status: 'ok';
  service: 'peer-pulse-api';
}

export interface ApiErrorResponse {
  error: { code: string; message: string; errorId: string; traceId: string };
}

export const TENANT_ROLES = ['admin', 'lab_instructor', 'teacher', 'peer'] as const;
export type TenantRole = typeof TENANT_ROLES[number];

export interface Principal {
  tenantId: string;
  userId: string;
  role: TenantRole;
  displayName: string;
}

export interface LoginSessionView {
  sessionId: string;
  principal: Principal;
  expiresAt: string;
  csrfToken: string;
}

export const TENANT_PERMISSIONS = [
  'tenant.configure', 'members.manage', 'classes.manage', 'teams.manage',
  'sessions.host', 'sessions.join', 'evaluations.submit', 'results.read',
] as const;
export type TenantPermission = typeof TENANT_PERMISSIONS[number];
