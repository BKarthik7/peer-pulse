export interface HealthResponse {
  status: 'ok';
  service: 'peer-pulse-api';
}

export type * from './workspace.js';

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

export interface RosterRow {
  row: number;
  subject: string;
  displayName: string;
  studentReference?: string;
}

export interface RosterPreview {
  digest: string;
  rowCount: number;
  rows: Array<RosterRow & { userId?: string; action: 'enroll' | 'provision' }>;
  errors: Array<{ row: number; message: string }>;
}

export type MeetingStatus = 'draft' | 'lobby' | 'live' | 'closed';
export type PresentationStatus = 'queued' | 'presenting' | 'evaluating' | 'completed';

export interface PresentationRoundView {
  tenantId: string; id: string; sessionId: string; projectId: string; teamId: string;
  position: number; status: PresentationStatus; presentationSeconds: number; evaluationSeconds: number;
  startedAt: string | null; presentationDeadline: string | null; evaluationStartedAt: string | null;
  evaluationDeadline: string | null; completedAt: string | null; presenterIds: string[]; canEvaluate: boolean; rubricVersionId: string | null;
}

export interface MeetingSnapshotView {
  tenantId: string; id: string; projectId: string; title: string; status: MeetingStatus; revision: number;
  createdBy: string; createdAt: string; closedAt: string | null; serverTime: string; rounds: PresentationRoundView[];
}

export interface PresenceView { connections: number; participants: number }
export interface LiveSessionSnapshot { snapshot: MeetingSnapshotView; presence: PresenceView; connectionId: string }
export interface LiveSessionEvent { id: string; tenantId: string; aggregateId: string; revision: number; type: string; traceId: string | null; createdAt: string }
export type LiveSyncReply = { ok: true; data: { snapshot: MeetingSnapshotView; presence: PresenceView; resync: boolean } } | { ok: false; error: ApiErrorResponse['error'] };

export interface MediaAccessGrant {
  connectionId: string; roomName: string; participantIdentity: string; token: string; serverUrl: string; expiresAt: string;
}

export interface StageParticipantView {
  connectionId: string; userId: string; displayName: string; slot: number; leaseId: string; expiresAt: string; cameraEnabled: boolean; screenEnabled: boolean;
}

export interface MediaCapabilitiesView {
  sessionId: string; revision: number; serverTime: string; participants: StageParticipantView[]; screenOwnerConnectionId: string | null;
}
