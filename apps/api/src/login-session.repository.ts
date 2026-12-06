import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { DatabaseService } from './database.js';
import { identities, loginSessions, memberships, tenants } from './schema.js';
import { ApiError } from './errors.js';
import { OutboxRepository } from './outbox.repository.js';

@Injectable()
export class LoginSessionRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(OutboxRepository) private readonly outbox: OutboxRepository) {}

  async create(principal: Principal, tokenHash: string): Promise<{ sessionId: string; expiresAt: Date }> {
    return this.database.tenant(principal.tenantId, async db => {
      const membership = await db.select({ userId: memberships.userId }).from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.tenantId, principal.tenantId), eq(memberships.userId, principal.userId), eq(memberships.active, true), eq(tenants.enabled, true)));
      if (!membership[0]) throw new ApiError('MEMBERSHIP_REQUIRED', 403, 'An active institution membership is required.');
      const rows = await db.insert(loginSessions).values({
        tenantId: principal.tenantId,
        userId: principal.userId,
        tokenHash,
        expiresAt: sql`now() + interval '8 hours'`,
      }).returning({ sessionId: loginSessions.id, expiresAt: loginSessions.expiresAt });
      return rows[0]!;
    });
  }

  async resolve(tenantId: string, tokenHash: string) {
    return this.database.tenant(tenantId, async db => {
      const rows = await db.select({
        sessionId: loginSessions.id,
        tenantId: loginSessions.tenantId,
        userId: loginSessions.userId,
        role: memberships.role,
        authorizationVersion: memberships.authorizationVersion,
        displayName: identities.displayName,
        expiresAt: loginSessions.expiresAt,
      }).from(loginSessions)
        .innerJoin(memberships, and(eq(memberships.tenantId, loginSessions.tenantId), eq(memberships.userId, loginSessions.userId)))
        .innerJoin(identities, eq(identities.id, loginSessions.userId))
        .innerJoin(tenants, eq(tenants.id, loginSessions.tenantId))
        .where(and(
          eq(loginSessions.tenantId, tenantId), eq(loginSessions.tokenHash, tokenHash),
          isNull(loginSessions.revokedAt), gt(loginSessions.expiresAt, sql`now()`),
          gt(loginSessions.lastSeenAt, sql`now() - interval '30 minutes'`),
          eq(memberships.active, true), eq(tenants.enabled, true),
        ));
      const session = rows[0];
      if (session) {
        await db.update(loginSessions).set({ lastSeenAt: sql`now()` }).where(and(
          eq(loginSessions.tenantId, tenantId), eq(loginSessions.id, session.sessionId),
          lt(loginSessions.lastSeenAt, sql`now() - interval '1 minute'`),
        ));
      }
      return session;
    });
  }

  async revoke(tenantId: string, tokenHash: string): Promise<void> {
    await this.database.tenant(tenantId, async db => {
      const revoked = await db.update(loginSessions).set({ revokedAt: sql`now()` })
        .where(and(eq(loginSessions.tenantId, tenantId), eq(loginSessions.tokenHash, tokenHash), isNull(loginSessions.revokedAt))).returning({ id: loginSessions.id });
      for (const session of revoked) await this.outbox.append(db, tenantId, session.id, 0, 'auth.session_revoked');
    });
  }
}
