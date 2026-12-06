import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { currentLogContext, StructuredLogger } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { MediaRepository } from './media.repository.js';
import { MediaControl } from './media-control.js';
import { mediaConnections, type MediaConnectionRecord } from './media.schema.js';
import { meetingSessions, presentationRounds, type MeetingRecord } from './meeting.schema.js';
import { stageSlots } from './stage.schema.js';
import { auditEvents, identities } from './schema.js';
import { ProjectRepository } from './project.repository.js';
import { OutboxRepository } from './outbox.repository.js';
import { AuthorizationPolicy } from './authorization.js';
import type { SessionAuthentication } from './login-session.service.js';
import { ApiError } from './errors.js';

interface CapabilityContext { db: TenantDatabase; session: MeetingRecord; now: Date }

@Injectable()
export class MediaCapabilitiesService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(MediaRepository) private readonly media: MediaRepository, @Inject(MediaControl) private readonly control: MediaControl, @Inject(ProjectRepository) private readonly projects: ProjectRepository, @Inject(OutboxRepository) private readonly outbox: OutboxRepository, @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  screen(authentication: SessionAuthentication, sessionId: string, connectionId: string, enabled: boolean) {
    return this.change(authentication, sessionId, connectionId, 'screen', async context => {
      const connection = await this.ownedIn(context, authentication, connectionId);
      if (enabled) {
        await this.requireEligible(context, connection);
        const owner = (await context.db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, connection.tenantId), eq(mediaConnections.sessionId, sessionId), eq(mediaConnections.screenRequested, true))))[0];
        if (owner && owner.id !== connectionId) throw new ApiError('SCREEN_IN_USE', 409, 'Another participant is sharing. Wait for them to stop.');
        await this.allocate(context, connection, false, authentication.principal.userId);
      }
      await context.db.update(mediaConnections).set({ screenRequested: enabled }).where(this.connectionWhere(connection.tenantId, connectionId));
      if (!enabled) {
        const lease = (await context.db.select().from(stageSlots).where(this.leaseWhere(connection.tenantId, connectionId)))[0];
        if (lease && !lease.cameraRequested) await context.db.delete(stageSlots).where(this.leaseWhere(connection.tenantId, connectionId));
      }
    });
  }

  resumeScreen(authentication: SessionAuthentication, sessionId: string, connectionId: string, leaseId: string) {
    return this.change(authentication, sessionId, connectionId, 'screen_resumed', async context => {
      const connection = await this.ownedIn(context, authentication, connectionId);
      await this.requireEligible(context, connection);
      const lease = (await context.db.select().from(stageSlots).where(this.leaseWhere(connection.tenantId, connectionId)))[0];
      if (!lease || lease.leaseId !== leaseId || !connection.screenRequested || lease.expiresAt <= context.now) throw new ApiError('SCREEN_LEASE_ENDED', 409, 'Your screen permission ended. Share again after the host allows it.');
      await context.db.update(stageSlots).set({ expiresAt: new Date(context.now.getTime() + 20_000) }).where(this.leaseWhere(connection.tenantId, connectionId));
    });
  }

  stage(authentication: SessionAuthentication, sessionId: string, connectionId: string, enabled: boolean, manage = false) {
    if (manage) this.policy.require(authentication.principal, 'sessions.host');
    return this.change(authentication, sessionId, connectionId, 'stage', async context => {
      const connection = manage ? await this.connectionIn(context, connectionId) : await this.ownedIn(context, authentication, connectionId);
      if (enabled) {
        await this.requireEligible(context, connection);
        await this.allocate(context, connection, true, authentication.principal.userId);
      } else {
        await context.db.update(mediaConnections).set({ screenRequested: false }).where(this.connectionWhere(connection.tenantId, connectionId));
        await context.db.delete(stageSlots).where(this.leaseWhere(connection.tenantId, connectionId));
      }
    });
  }

  handoff(authentication: SessionAuthentication, sessionId: string, connectionId: string | null) {
    this.policy.require(authentication.principal, 'sessions.host');
    return this.change(authentication, sessionId, connectionId, 'screen_handoff', async context => {
      const tenantId = authentication.principal.tenantId;
      const owners = await context.db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.sessionId, sessionId), eq(mediaConnections.screenRequested, true)));
      for (const owner of owners) {
        await context.db.update(mediaConnections).set({ screenRequested: false }).where(this.connectionWhere(tenantId, owner.id));
        await context.db.delete(stageSlots).where(and(this.leaseWhere(tenantId, owner.id), eq(stageSlots.cameraRequested, false)));
      }
      if (connectionId) {
        const connection = await this.connectionIn(context, connectionId);
        await this.requireEligible(context, connection);
        await this.allocate(context, connection, false, authentication.principal.userId);
        await context.db.update(mediaConnections).set({ screenRequested: true }).where(this.connectionWhere(tenantId, connectionId));
      }
    });
  }

  heartbeat(authentication: SessionAuthentication, sessionId: string, connectionId: string, leaseId: string, screen = false) {
    return this.database.tenant(authentication.principal.tenantId, async db => {
      const context = await this.contextIn(db, authentication.principal.tenantId, sessionId);
      const connection = await this.ownedIn(context, authentication, connectionId);
      await this.requireEligible(context, connection);
      const lease = (await db.select().from(stageSlots).where(this.leaseWhere(connection.tenantId, connectionId)))[0];
      if (!lease || lease.leaseId !== leaseId || lease.expiresAt <= context.now) throw new ApiError('STAGE_LEASE_EXPIRED', 409, 'Your publishing permission expired. Join the stage again.');
      if (screen && !connection.screenRequested) throw new ApiError('SCREEN_LEASE_ENDED', 409, 'Your screen permission ended. Share again after the host allows it.');
      const expiresAt = new Date(context.now.getTime() + 20_000);
      await db.update(stageSlots).set({ expiresAt }).where(this.leaseWhere(connection.tenantId, connectionId));
      return { leaseId, expiresAt, serverTime: context.now };
    });
  }

  state(principal: Principal, sessionId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      const rows = await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, principal.tenantId), eq(meetingSessions.id, sessionId)));
      if (!rows[0]) throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.');
      await this.projects.getIn(db, principal, rows[0].projectId);
      return this.viewIn({ db, session: rows[0], now: await this.timeIn(db) });
    });
  }

  async reconcileTenant(tenantId: string): Promise<void> {
    const sessions = await this.database.tenant(tenantId, db => db.selectDistinct({ id: mediaConnections.sessionId }).from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), or(eq(mediaConnections.connected, true), eq(mediaConnections.screenRequested, true), sql`exists(select 1 from pulse.stage_slots s where s.tenant_id=${mediaConnections.tenantId} and s.connection_id=${mediaConnections.id})`))));
    for (const { id } of sessions) {
      await this.database.tenant(tenantId, async db => {
        const context = await this.contextIn(db, tenantId, id, true);
        if (!context) return;
        const before = await this.fingerprint(context);
        await this.prune(context);
        await this.synchronize(context);
        await this.recordChange(context, before, 'reconciled');
      });
    }
  }

  private change(authentication: SessionAuthentication, sessionId: string, connectionId: string | null, action: string, operation: (context: CapabilityContext) => Promise<void>) {
    return this.database.tenant(authentication.principal.tenantId, async db => {
      const context = await this.contextIn(db, authentication.principal.tenantId, sessionId);
      await this.projects.getIn(db, authentication.principal, context.session.projectId);
      const before = await this.fingerprint(context);
      await this.prune(context);
      await operation(context);
      await this.synchronize(context);
      await this.recordChange(context, before, action, authentication.principal.userId);
      const view = await this.viewIn(context);
      const lease = view.participants.find(participant => participant.connectionId === connectionId);
      return { ...view, connectionId, leaseId: lease?.leaseId, expiresAt: lease?.expiresAt };
    });
  }

  private contextIn(db: TenantDatabase, tenantId: string, sessionId: string, skipLocked: true): Promise<CapabilityContext | undefined>;
  private contextIn(db: TenantDatabase, tenantId: string, sessionId: string, skipLocked?: false): Promise<CapabilityContext>;
  private async contextIn(db: TenantDatabase, tenantId: string, sessionId: string, skipLocked = false): Promise<CapabilityContext | undefined> {
    const rows = await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, tenantId), eq(meetingSessions.id, sessionId))).for('update', skipLocked ? { skipLocked: true } : undefined);
    if (!rows[0]) { if (skipLocked) return; throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.'); }
    return { db, session: rows[0], now: await this.timeIn(db) };
  }

  private async connectionIn(context: CapabilityContext, connectionId: string) {
    const connection = (await context.db.select().from(mediaConnections).where(and(this.connectionWhere(context.session.tenantId, connectionId), eq(mediaConnections.sessionId, context.session.id))).for('update'))[0];
    if (!connection) throw new ApiError('MEDIA_CONNECTION_NOT_FOUND', 404, 'The media connection was not found.');
    return connection;
  }

  private async ownedIn(context: CapabilityContext, authentication: SessionAuthentication, connectionId: string) {
    const connection = await this.connectionIn(context, connectionId);
    if (connection.loginSessionId !== authentication.sessionId || connection.userId !== authentication.principal.userId) throw new ApiError('MEDIA_CONNECTION_NOT_FOUND', 404, 'The media connection was not found.');
    return connection;
  }

  private async eligible(context: CapabilityContext, connection: MediaConnectionRecord, knownPrincipal?: Principal): Promise<boolean> {
    if (context.session.status !== 'live') return false;
    const principal = knownPrincipal ?? await this.media.authorizeIn(context.db, connection);
    if (!principal) return false;
    if (principal.role !== 'peer') return true;
    const rounds = await context.db.select({ presenterIds: presentationRounds.presenterIds }).from(presentationRounds).where(and(eq(presentationRounds.tenantId, context.session.tenantId), eq(presentationRounds.sessionId, context.session.id), or(eq(presentationRounds.status, 'presenting'), eq(presentationRounds.status, 'evaluating'))));
    return rounds.some(round => round.presenterIds.includes(principal.userId));
  }

  private async requireEligible(context: CapabilityContext, connection: MediaConnectionRecord) {
    const principal = await this.media.authorizeIn(context.db, connection);
    if (!principal) throw new ApiError('MEDIA_ACCESS_DENIED', 403, 'Reconnect to refresh your media authorization.');
    if (!await this.eligible(context, connection, principal)) throw new ApiError('PUBLISH_FORBIDDEN', 403, 'Only the active presenting team or authorized staff can publish in a live session.');
  }

  private async allocate(context: CapabilityContext, connection: MediaConnectionRecord, camera: boolean, grantedBy: string) {
    const leases = await context.db.select().from(stageSlots).where(and(eq(stageSlots.tenantId, context.session.tenantId), eq(stageSlots.sessionId, context.session.id)));
    const existing = leases.find(lease => lease.connectionId === connection.id);
    const expiresAt = new Date(context.now.getTime() + 20_000);
    if (existing) {
      await context.db.update(stageSlots).set({ cameraRequested: existing.cameraRequested || camera, expiresAt }).where(this.leaseWhere(context.session.tenantId, connection.id));
      return;
    }
    const slot = Array.from({ length: 12 }, (_, index) => index + 1).find(number => !leases.some(lease => lease.slot === number));
    if (!slot) throw new ApiError('STAGE_FULL', 409, 'All twelve publishing places are occupied. Ask the host to free a place.');
    await context.db.insert(stageSlots).values({ tenantId: context.session.tenantId, sessionId: context.session.id, slot, connectionId: connection.id, expiresAt, cameraRequested: camera, grantedBy });
  }

  private async prune(context: CapabilityContext) {
    const leases = await context.db.select().from(stageSlots).where(and(eq(stageSlots.tenantId, context.session.tenantId), eq(stageSlots.sessionId, context.session.id)));
    for (const lease of leases) {
      const connection = await this.connectionIn(context, lease.connectionId);
      if (lease.expiresAt > context.now && (lease.cameraRequested || connection.screenRequested) && await this.eligible(context, connection)) continue;
      await context.db.update(mediaConnections).set({ screenRequested: false }).where(this.connectionWhere(context.session.tenantId, connection.id));
      await context.db.delete(stageSlots).where(this.leaseWhere(context.session.tenantId, connection.id));
    }
    // Clear an ownership request whose connection no longer has a live publishing lease.
    await context.db.update(mediaConnections).set({ screenRequested: false }).where(and(eq(mediaConnections.tenantId, context.session.tenantId), eq(mediaConnections.sessionId, context.session.id), eq(mediaConnections.screenRequested, true), sql`not exists(select 1 from pulse.stage_slots s where s.tenant_id=${mediaConnections.tenantId} and s.connection_id=${mediaConnections.id})`));
  }

  private async synchronize(context: CapabilityContext) {
    const profiles = await context.db.select({ connectionId: stageSlots.connectionId, camera: stageSlots.cameraRequested, screen: mediaConnections.screenRequested }).from(stageSlots).innerJoin(mediaConnections, and(eq(mediaConnections.tenantId, stageSlots.tenantId), eq(mediaConnections.id, stageSlots.connectionId))).where(and(eq(stageSlots.tenantId, context.session.tenantId), eq(stageSlots.sessionId, context.session.id)));
    try { await this.control.synchronize(context.session.tenantId, context.session.id, profiles); }
    catch (error) { this.logger.failure(error, { dependency: 'livekit', operation: 'media.permissions' }); throw new ApiError('MEDIA_UNAVAILABLE', 503, 'Publishing is temporarily unavailable. Try again.'); }
  }

  private async viewIn(context: CapabilityContext) {
    const participants = await context.db.select({ connectionId: stageSlots.connectionId, userId: mediaConnections.userId, displayName: identities.displayName, slot: stageSlots.slot, leaseId: stageSlots.leaseId, expiresAt: stageSlots.expiresAt, cameraEnabled: stageSlots.cameraRequested, screenEnabled: mediaConnections.screenRequested }).from(stageSlots).innerJoin(mediaConnections, and(eq(mediaConnections.tenantId, stageSlots.tenantId), eq(mediaConnections.id, stageSlots.connectionId))).innerJoin(identities, eq(identities.id, mediaConnections.userId)).where(and(eq(stageSlots.tenantId, context.session.tenantId), eq(stageSlots.sessionId, context.session.id))).orderBy(asc(stageSlots.slot));
    return { sessionId: context.session.id, revision: context.session.revision, serverTime: context.now, participants, screenOwnerConnectionId: participants.find(participant => participant.screenEnabled)?.connectionId ?? null };
  }

  private async fingerprint(context: CapabilityContext) {
    return JSON.stringify((await this.viewIn(context)).participants.map(({ connectionId, leaseId, cameraEnabled, screenEnabled, slot }) => ({ connectionId, leaseId, cameraEnabled, screenEnabled, slot })));
  }

  private async recordChange(context: CapabilityContext, before: string, action: string, actorId?: string) {
    if (before === await this.fingerprint(context)) return;
    context.session = (await context.db.update(meetingSessions).set({ revision: context.session.revision + 1 }).where(and(eq(meetingSessions.tenantId, context.session.tenantId), eq(meetingSessions.id, context.session.id))).returning())[0]!;
    await context.db.insert(auditEvents).values({ tenantId: context.session.tenantId, actorId, subjectId: context.session.id, event: 'media.capabilities_changed', traceId: currentLogContext()?.traceId, details: { action, revision: context.session.revision } });
    await this.outbox.append(context.db, context.session.tenantId, context.session.id, context.session.revision, 'session.media_changed');
  }

  private async timeIn(db: TenantDatabase) { return new Date((await db.execute<{ now: string }>(sql`select clock_timestamp() as now`)).rows[0]!.now); }
  private connectionWhere(tenantId: string, id: string) { return and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.id, id)); }
  private leaseWhere(tenantId: string, connectionId: string) { return and(eq(stageSlots.tenantId, tenantId), eq(stageSlots.connectionId, connectionId)); }
}
