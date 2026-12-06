import { Inject, Injectable } from '@nestjs/common';
import { and, eq, ne, or } from 'drizzle-orm';
import { currentLogContext, StructuredLogger } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { MediaRepository } from './media.repository.js';
import { MediaControl, mediaIdentity, mediaRoomName } from './media-control.js';
import { mediaConnections, type MediaConnectionRecord } from './media.schema.js';
import { meetingSessions, presentationRounds } from './meeting.schema.js';
import { auditEvents } from './schema.js';
import type { SessionAuthentication } from './login-session.service.js';
import { ApiError } from './errors.js';
import type { ParticipantInfo } from 'livekit-server-sdk';

@Injectable()
export class MediaCapabilitiesService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(MediaRepository) private readonly media: MediaRepository, @Inject(MediaControl) private readonly control: MediaControl, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  async set(authentication: SessionAuthentication, sessionId: string, connectionId: string, enabled: boolean) {
    const { tenantId, userId } = authentication.principal;
    return this.database.tenant(tenantId, async db => {
      const session = (await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, tenantId), eq(meetingSessions.id, sessionId))).for('update'))[0];
      if (!session) throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.');
      const connection = (await db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.id, connectionId))).for('update'))[0];
      if (!connection || connection.sessionId !== sessionId || connection.loginSessionId !== authentication.sessionId || connection.userId !== userId) throw new ApiError('MEDIA_CONNECTION_NOT_FOUND', 404, 'The media connection was not found.');
      if (enabled) {
        if (session.status !== 'live' || !await this.allowedIn(db, connection)) throw new ApiError('SCREEN_FORBIDDEN', 403, 'Only the active presenting team or authorized staff can share a screen in a live session.');
        const owners = await db.select({ id: mediaConnections.id }).from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.sessionId, sessionId), eq(mediaConnections.screenRequested, true), ne(mediaConnections.id, connectionId)));
        if (owners.length) throw new ApiError('SCREEN_IN_USE', 409, 'Another participant is sharing. Wait for them to stop.');
      }
      // This meeting lock serializes SFU permission changes across API pods.
      await this.apply(tenantId, sessionId, connectionId, enabled);
      await db.update(mediaConnections).set({ screenRequested: enabled }).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.id, connectionId)));
      if (connection.screenRequested !== enabled) await db.insert(auditEvents).values({ tenantId, actorId: userId, subjectId: connectionId, event: enabled ? 'media.screen_started' : 'media.screen_stopped', traceId: currentLogContext()?.traceId, details: { sessionId } });
      return { connectionId, enabled };
    });
  }

  async reconcileTenant(tenantId: string): Promise<void> {
    const sessions = await this.database.tenant(tenantId, db => db.selectDistinct({ id: mediaConnections.sessionId }).from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), or(eq(mediaConnections.connected, true), eq(mediaConnections.screenRequested, true)))));
    for (const { id: sessionId } of sessions) {
      await this.database.tenant(tenantId, async db => {
        const session = (await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, tenantId), eq(meetingSessions.id, sessionId))).for('update', { skipLocked: true }))[0];
        if (!session) return;
        const owner = (await db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.sessionId, sessionId), eq(mediaConnections.screenRequested, true))).for('update'))[0];
        let participants: ParticipantInfo[];
        try { participants = await this.control.rooms.listParticipants(mediaRoomName(tenantId, sessionId)); }
        catch (error) { if (error instanceof Error && 'code' in error && error.code === 'not_found') participants = []; else throw error; }
        const desired = owner && session.status === 'live' && await this.allowedIn(db, owner) && participants.some(participant => participant.identity === mediaIdentity(owner.id)) ? owner.id : undefined;
        for (const participant of participants) {
          if (participant.permission?.canPublish && participant.identity !== (desired ? mediaIdentity(desired) : undefined)) {
            await this.control.rooms.updateParticipant(mediaRoomName(tenantId, sessionId), participant.identity, { permission: { canPublish: false, canPublishData: false, canSubscribe: true, canPublishSources: [] } });
          }
        }
        if (owner && !desired) await db.update(mediaConnections).set({ screenRequested: false }).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.id, owner.id)));
      });
    }
  }

  private async allowedIn(db: TenantDatabase, connection: MediaConnectionRecord): Promise<boolean> {
    const principal = await this.media.authorizeIn(db, connection);
    if (!principal) return false;
    if (principal.role !== 'peer') return true;
    const rounds = await db.select({ presenterIds: presentationRounds.presenterIds }).from(presentationRounds).where(and(eq(presentationRounds.tenantId, connection.tenantId), eq(presentationRounds.sessionId, connection.sessionId), or(eq(presentationRounds.status, 'presenting'), eq(presentationRounds.status, 'evaluating'))));
    return rounds.some(round => round.presenterIds.includes(principal.userId));
  }

  private async apply(tenantId: string, sessionId: string, connectionId: string, enabled: boolean) {
    try { await this.control.screen(tenantId, sessionId, connectionId, enabled); }
    catch (error) {
      this.logger.failure(error, { dependency: 'livekit', operation: 'screen.permission' });
      throw new ApiError('MEDIA_UNAVAILABLE', 503, 'Screen sharing is temporarily unavailable. Try again.');
    }
  }
}
