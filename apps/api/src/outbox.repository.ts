import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { currentLogContext } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { tenants } from './schema.js';
import { eventOutbox, type OutboxRecord } from './outbox.schema.js';

@Injectable()
export class OutboxRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  append(db: TenantDatabase, tenantId: string, aggregateId: string, revision: number, eventType: string) {
    return db.insert(eventOutbox).values({ tenantId, aggregateId, revision, eventType, traceId: currentLogContext()?.traceId }).onConflictDoNothing();
  }

  tenantIds() {
    return this.database.control(async db => (await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.enabled, true)).orderBy(asc(tenants.id))).map(tenant => tenant.id));
  }

  claim(tenantId: string, limit = 10) {
    return this.database.tenant(tenantId, async db => {
      const pending = await db.select({ id: eventOutbox.id }).from(eventOutbox).where(and(eq(eventOutbox.tenantId, tenantId), isNull(eventOutbox.deliveredAt), lte(eventOutbox.availableAt, sql`clock_timestamp()`), or(isNull(eventOutbox.leasedUntil), lte(eventOutbox.leasedUntil, sql`clock_timestamp()`)))).orderBy(asc(eventOutbox.createdAt), asc(eventOutbox.id)).limit(limit).for('update', { skipLocked: true });
      if (!pending.length) return [];
      return db.update(eventOutbox).set({ leaseToken: randomUUID(), leasedUntil: sql`clock_timestamp()+interval '30 seconds'`, attempts: sql`${eventOutbox.attempts}+1` }).where(and(eq(eventOutbox.tenantId, tenantId), inArray(eventOutbox.id, pending.map(event => event.id)))).returning();
    });
  }

  acknowledge(event: OutboxRecord) {
    return this.database.tenant(event.tenantId, db => db.update(eventOutbox).set({ deliveredAt: sql`clock_timestamp()`, leaseToken: null, leasedUntil: null, errorFingerprint: null }).where(this.owned(event)).returning({ id: eventOutbox.id }));
  }

  retry(event: OutboxRecord, fingerprint: string) {
    const delay = Math.min(60_000, 250 * 2 ** Math.min(event.attempts, 8)) + Math.floor(Math.random() * 250);
    return this.database.tenant(event.tenantId, db => db.update(eventOutbox).set({ availableAt: sql`clock_timestamp()+${delay}*interval '1 millisecond'`, leaseToken: null, leasedUntil: null, errorFingerprint: fingerprint }).where(this.owned(event)).returning({ id: eventOutbox.id }));
  }

  private owned(event: OutboxRecord) {
    return and(eq(eventOutbox.tenantId, event.tenantId), eq(eventOutbox.id, event.id), eq(eventOutbox.leaseToken, event.leaseToken!), isNull(eventOutbox.deliveredAt));
  }
}
