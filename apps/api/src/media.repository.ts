import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { DatabaseService, type TenantDatabase } from './database.js';
import { identities, loginSessions, memberships, tenants } from './schema.js';
import { meetingSessions } from './meeting.schema.js';
import { mediaConnections, mediaRemovals, mediaWebhookReceipts, type MediaConnectionRecord } from './media.schema.js';
import { ProjectRepository } from './project.repository.js';
import type { SessionAuthentication } from './login-session.service.js';
import { ApiError } from './errors.js';
import { mediaIdentity } from './media-control.js';
import { uuidSchema } from './validation.js';

export interface MediaWebhookInput { eventId: string; bodyHash: string; type: string; createdAt: Date; sessionId: string; roomSid: string; identity?: string; connectionId?: string; participantSid?: string }

@Injectable()
export class MediaRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ProjectRepository) private readonly projects: ProjectRepository) {}

  bind(authentication: SessionAuthentication, sessionId: string, connectionId: string) {
    const { tenantId, userId } = authentication.principal;
    return this.database.tenant(tenantId, async db => {
      await db.insert(mediaConnections).values({ tenantId, id: connectionId, sessionId, userId, loginSessionId: authentication.sessionId, authorizationVersion: authentication.authorizationVersion }).onConflictDoNothing();
      const rows = await db.select().from(mediaConnections).where(this.connectionWhere(tenantId, connectionId)).for('update');
      const connection = rows[0]!;
      if (connection.sessionId !== sessionId || connection.loginSessionId !== authentication.sessionId || connection.userId !== userId) throw new ApiError('CREATE_CONFLICT', 409, 'This media connection belongs to a different request.');
      const principal = await this.authorizeIn(db, connection);
      if (!principal) throw new ApiError('MEDIA_ACCESS_DENIED', 403, 'This media connection is no longer authorized. Create a new connection after signing in.');
      await db.update(mediaConnections).set({ issuedAt: sql`clock_timestamp()` }).where(this.connectionWhere(tenantId, connectionId));
      return principal;
    });
  }

  webhook(tenantId: string, input: MediaWebhookInput) {
    return this.database.tenant(tenantId, async db => {
      const institution = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
      if (!institution.length) return;
      const inserted = await db.insert(mediaWebhookReceipts).values({ tenantId, eventId: input.eventId, bodyHash: input.bodyHash, eventType: input.type }).onConflictDoNothing().returning();
      if (!inserted.length) {
        const receipt = (await db.select().from(mediaWebhookReceipts).where(and(eq(mediaWebhookReceipts.tenantId, tenantId), eq(mediaWebhookReceipts.eventId, input.eventId))))[0]!;
        if (receipt.bodyHash !== input.bodyHash) throw new ApiError('WEBHOOK_CONFLICT', 409, 'This event identifier was already used with another payload.');
        return;
      }
      if (input.type === 'room_finished') {
        await db.update(mediaConnections).set({ connected: false, lastEventAt: input.createdAt }).where(and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.sessionId, input.sessionId), eq(mediaConnections.roomSid, input.roomSid)));
        return;
      }
      if (!['participant_joined', 'participant_left'].includes(input.type) || !input.identity || !input.participantSid) return;
      const rows = input.connectionId ? await db.select().from(mediaConnections).where(this.connectionWhere(tenantId, input.connectionId)).for('update') : [];
      const connection = rows[0];
      if (!connection || connection.sessionId !== input.sessionId) {
        if (input.type === 'participant_joined') await this.queueRemovalIn(db, tenantId, input.sessionId, input.identity);
        return;
      }
      if (input.type === 'participant_left') {
        if (connection.participantSid && (connection.participantSid !== input.participantSid || connection.roomSid !== input.roomSid)) return;
        if (connection.lastEventAt && connection.lastEventAt > input.createdAt) return;
        await db.update(mediaConnections).set({ connected: false, participantSid: input.participantSid, roomSid: input.roomSid, lastEventAt: input.createdAt }).where(this.connectionWhere(tenantId, connection.id));
        return;
      }
      if (connection.lastEventAt && (connection.lastEventAt > input.createdAt || (connection.lastEventAt.getTime() === input.createdAt.getTime() && !connection.connected && connection.participantSid === input.participantSid))) return;
      const principal = await this.authorizeIn(db, connection);
      await db.update(mediaConnections).set({ connected: true, participantSid: input.participantSid, roomSid: input.roomSid, lastEventAt: input.createdAt, ...(!principal ? { revokedAt: sql`coalesce(revoked_at,clock_timestamp())` } : {}) }).where(this.connectionWhere(tenantId, connection.id));
      if (!principal) await this.queueRemovalIn(db, tenantId, input.sessionId, input.identity);
    });
  }

  presenceSnapshot(tenantId: string, sessionId?: string) {
    return this.database.tenant(tenantId, db => db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), sessionId ? eq(mediaConnections.sessionId, sessionId) : eq(mediaConnections.connected, true))));
  }

  /** Compare the state captured before SFU I/O so a webhook always wins a race. */
  private samePresence(current: MediaConnectionRecord, before: MediaConnectionRecord) {
    return current.connected === before.connected && current.participantSid === before.participantSid && current.roomSid === before.roomSid && current.lastEventAt?.getTime() === before.lastEventAt?.getTime() && current.issuedAt.getTime() === before.issuedAt.getTime();
  }

  clearAbsentPresence(before: MediaConnectionRecord) {
    return this.database.tenant(before.tenantId, async db => {
      const current = (await db.select().from(mediaConnections).where(this.connectionWhere(before.tenantId, before.id)).for('update'))[0];
      if (current && this.samePresence(current, before)) await db.update(mediaConnections).set({ connected: false }).where(this.connectionWhere(before.tenantId, before.id));
    });
  }

  reviewRemoteParticipant(tenantId: string, sessionId: string, identity: string, presence?: { before: MediaConnectionRecord; roomSid: string; participantSid: string; joinedAt: Date }): Promise<string | undefined> {
    return this.database.tenant(tenantId, async db => {
      if (!identity) return;
      const id = uuidSchema.safeParse(/^pc_([a-f0-9-]{36})$/.exec(identity)?.[1]);
      const connection = id.success ? (await db.select().from(mediaConnections).where(this.connectionWhere(tenantId, id.data)).for('update'))[0] : undefined;
      if (!connection || connection.sessionId !== sessionId) {
        await this.queueRemovalIn(db, tenantId, sessionId, identity);
        return;
      }
      if (!await this.authorizeIn(db, connection)) {
        await db.update(mediaConnections).set({ revokedAt: sql`coalesce(revoked_at,clock_timestamp())` }).where(this.connectionWhere(tenantId, connection.id));
        await this.queueRemovalIn(db, tenantId, sessionId, identity);
      } else if (presence && this.samePresence(connection, presence.before)) {
        const lastEventAt = connection.lastEventAt && connection.lastEventAt > presence.joinedAt ? connection.lastEventAt : presence.joinedAt;
        await db.update(mediaConnections).set({ connected: true, participantSid: presence.participantSid, roomSid: presence.roomSid, lastEventAt }).where(this.connectionWhere(tenantId, connection.id));
      }
      return connection.id;
    });
  }

  async review(tenantId: string, alreadyReviewed: ReadonlySet<string> = new Set()): Promise<void> {
    const candidates = await this.database.tenant(tenantId, db => db.select().from(mediaConnections).where(and(eq(mediaConnections.tenantId, tenantId), or(eq(mediaConnections.connected, true), gt(mediaConnections.issuedAt, sql`clock_timestamp()-interval '75 seconds'`)))));
    for (const candidate of candidates) {
      if (alreadyReviewed.has(candidate.id)) continue;
      await this.database.tenant(tenantId, async db => {
        const connection = (await db.select().from(mediaConnections).where(this.connectionWhere(tenantId, candidate.id)).for('update'))[0];
        if (!connection || await this.authorizeIn(db, connection)) return;
        await db.update(mediaConnections).set({ revokedAt: sql`coalesce(revoked_at,clock_timestamp())` }).where(this.connectionWhere(tenantId, connection.id));
        await this.queueRemovalIn(db, tenantId, connection.sessionId, mediaIdentity(connection.id));
      });
    }
  }

  removals(tenantId: string, after?: { sessionId: string; identity: string }) {
    return this.database.tenant(tenantId, db => db.select().from(mediaRemovals).where(and(eq(mediaRemovals.tenantId, tenantId), after ? or(gt(mediaRemovals.sessionId, after.sessionId), and(eq(mediaRemovals.sessionId, after.sessionId), gt(mediaRemovals.identity, after.identity))) : undefined)).orderBy(asc(mediaRemovals.sessionId), asc(mediaRemovals.identity)).limit(20));
  }

  removed(tenantId: string, sessionId: string, identity: string) {
    return this.database.tenant(tenantId, async db => {
      await db.delete(mediaRemovals).where(and(eq(mediaRemovals.tenantId, tenantId), eq(mediaRemovals.sessionId, sessionId), eq(mediaRemovals.identity, identity)));
      const connectionId = uuidSchema.safeParse(/^pc_(.+)$/.exec(identity)?.[1]);
      if (connectionId.success) await db.update(mediaConnections).set({ connected: false }).where(and(this.connectionWhere(tenantId, connectionId.data), eq(mediaConnections.sessionId, sessionId)));
    });
  }

  private queueRemovalIn(db: TenantDatabase, tenantId: string, sessionId: string, identity: string) {
    return db.insert(mediaRemovals).values({ tenantId, sessionId, identity }).onConflictDoNothing();
  }

  async authorizeIn(db: TenantDatabase, connection: MediaConnectionRecord): Promise<Principal | null> {
    if (connection.revokedAt) return null;
    const rows = await db.select({ role: memberships.role, displayName: identities.displayName }).from(loginSessions)
      .innerJoin(memberships, and(eq(memberships.tenantId, loginSessions.tenantId), eq(memberships.userId, loginSessions.userId)))
      .innerJoin(identities, eq(identities.id, memberships.userId)).innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(and(eq(loginSessions.tenantId, connection.tenantId), eq(loginSessions.id, connection.loginSessionId), eq(loginSessions.userId, connection.userId), isNull(loginSessions.revokedAt), gt(loginSessions.expiresAt, sql`clock_timestamp()`), gt(loginSessions.lastSeenAt, sql`clock_timestamp()-interval '30 minutes'`), eq(memberships.active, true), eq(memberships.authorizationVersion, connection.authorizationVersion), eq(tenants.enabled, true)));
    if (!rows[0]) return null;
    const session = (await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, connection.tenantId), eq(meetingSessions.id, connection.sessionId))))[0];
    if (!session || !['lobby', 'live'].includes(session.status)) return null;
    const principal = { tenantId: connection.tenantId, userId: connection.userId, ...rows[0] };
    try { await this.projects.getIn(db, principal, session.projectId); } catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
    return principal;
  }

  private connectionWhere(tenantId: string, id: string) { return and(eq(mediaConnections.tenantId, tenantId), eq(mediaConnections.id, id)); }
}
