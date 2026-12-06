import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import type { TenantRole } from '@peer-pulse/contracts';
import { DatabaseService, type TenantDatabase } from './database.js';
import { auditEvents, identities, memberships } from './schema.js';
import { currentLogContext } from '@peer-pulse/logging';
import { OutboxRepository } from './outbox.repository.js';

export interface MembershipPatch { role?: TenantRole; active?: boolean }
export interface MembershipChange {
  actorRole?: TenantRole;
  target?: { userId: string; role: TenantRole; active: boolean };
  activeAdminCount: number;
}

@Injectable()
export class MembershipRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(OutboxRepository) private readonly outbox: OutboxRepository) {}

  async list(tenantId: string, limit: number, after?: string) {
    return this.database.tenant(tenantId, async db => {
      const rows = await db.select({ userId: memberships.userId, displayName: identities.displayName, subject: identities.subject, role: memberships.role, active: memberships.active })
        .from(memberships).innerJoin(identities, eq(identities.id, memberships.userId))
        .where(and(eq(memberships.tenantId, tenantId), after ? gt(memberships.userId, after) : undefined))
        .orderBy(asc(memberships.userId)).limit(limit + 1);
      return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1]!.userId : null };
    });
  }

  async change(tenantId: string, actorId: string, userId: string, patch: MembershipPatch, authorize: (change: MembershipChange) => void) {
    return this.database.tenant(tenantId, async db => {
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'membership:' + tenantId}))`);
      const actors = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, actorId), eq(memberships.active, true)));
      const targets = await db.select({ userId: memberships.userId, role: memberships.role, active: memberships.active }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)));
      const admins = await db.select({ count: sql<number>`count(*)::int` }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'admin'), eq(memberships.active, true)));
      const change = { actorRole: actors[0]?.role, target: targets[0], activeAdminCount: admins[0]!.count };
      authorize(change);
      const rows = await db.update(memberships).set({ ...patch, authorizationVersion: sql`${memberships.authorizationVersion}+1` }).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))).returning();
      await db.insert(auditEvents).values({ tenantId, actorId, subjectId: userId, event: 'membership.updated', traceId: currentLogContext()?.traceId, details: { previousRole: change.target!.role, previousActive: change.target!.active, ...patch } });
      await this.outbox.append(db, tenantId, userId, rows[0]!.authorizationVersion, 'auth.membership_changed');
      return rows[0]!;
    });
  }

  async provision(tenantId: string, actorId: string, input: { subject: string; displayName: string; role: TenantRole }, authorize: (role?: TenantRole) => void) {
    return this.database.tenant(tenantId, async db => {
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'membership:' + tenantId}))`);
      const actors = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, actorId), eq(memberships.active, true)));
      authorize(actors[0]?.role);
      return this.provisionIn(db, tenantId, actorId, input);
    });
  }

  async provisionIn(db: TenantDatabase, tenantId: string, actorId: string, input: { subject: string; displayName: string; role: TenantRole }) {
    const result = await db.execute<{ user_id: string }>(sql`select pulse.provision_member(${actorId}::uuid, ${input.subject}, ${input.displayName}, ${input.role}::pulse.tenant_role) as user_id`);
    const userId = result.rows[0]!.user_id;
    await db.insert(auditEvents).values({ tenantId, actorId, subjectId: userId, event: 'membership.provisioned', traceId: currentLogContext()?.traceId, details: { requestedRole: input.role } });
    const rows = await db.select().from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)));
    return rows[0]!;
  }

  async audit(tenantId: string) {
    return this.database.tenant(tenantId, db => db.select().from(auditEvents).where(eq(auditEvents.tenantId, tenantId)).orderBy(desc(auditEvents.createdAt), desc(auditEvents.id)).limit(100));
  }
}
