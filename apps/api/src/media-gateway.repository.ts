import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, or, sql } from 'drizzle-orm';
import { DatabaseService } from './database.js';
import { MediaRepository } from './media.repository.js';
import { mediaConnections } from './media.schema.js';
import { meetingSessions, presentationRounds } from './meeting.schema.js';
import { stageSlots } from './stage.schema.js';
import type { SessionAuthentication } from './login-session.service.js';

/** Fresh authorization for each signaling handshake; no cached permission result. */
@Injectable()
export class MediaGatewayRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(MediaRepository) private readonly media: MediaRepository) {}

  allowed(authentication: SessionAuthentication, sessionId: string, connectionId: string, sources: readonly string[]): Promise<boolean> {
    const { tenantId, userId } = authentication.principal;
    return this.database.tenant(tenantId, async db => {
      // Follow the meeting -> connection lock order used by stage commands.
      const meeting = (await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, tenantId), eq(meetingSessions.id, sessionId))).for('share'))[0];
      if (!meeting || !['lobby', 'live'].includes(meeting.status)) return false;
      const connection = (await db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.id, connectionId), eq(mediaConnections.sessionId, sessionId))))[0];
      if (!connection || connection.userId !== userId || connection.loginSessionId !== authentication.sessionId || connection.authorizationVersion !== authentication.authorizationVersion) return false;
      const principal = await this.media.authorizeIn(db, connection);
      if (!principal) return false;
      if (!sources.length) return true;
      if (meeting.status !== 'live') return false;
      if (principal.role === 'peer') {
        const rounds = await db.select({ presenters: presentationRounds.presenterIds }).from(presentationRounds).where(and(eq(presentationRounds.tenantId, tenantId), eq(presentationRounds.sessionId, sessionId), or(eq(presentationRounds.status, 'presenting'), eq(presentationRounds.status, 'evaluating'))));
        if (!rounds.some(round => round.presenters.includes(userId))) return false;
      }
      const lease = (await db.select().from(stageSlots).where(and(eq(stageSlots.tenantId, tenantId), eq(stageSlots.sessionId, sessionId), eq(stageSlots.connectionId, connectionId), gt(stageSlots.expiresAt, sql`clock_timestamp()`))))[0];
      if (!lease) return false;
      const permitted = new Set([
        ...(lease.cameraRequested ? ['camera', 'microphone'] : []),
        ...(connection.screenRequested ? ['screen_share', 'screen_share_audio'] : []),
      ]);
      return sources.every(source => permitted.has(source));
    });
  }
}
