import { integer, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { pulse, tenants } from './schema.js';

export const eventOutbox = pulse.table('event_outbox', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), id: uuid('id').notNull().defaultRandom(),
  aggregateId: uuid('aggregate_id').notNull(), revision: integer('revision').notNull(), eventType: text('event_type').notNull(), traceId: text('trace_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0), leaseToken: uuid('lease_token'), leasedUntil: timestamp('leased_until', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }), errorFingerprint: text('error_fingerprint'),
}, table => [primaryKey({ columns: [table.tenantId, table.id] }), unique().on(table.tenantId, table.aggregateId, table.revision, table.eventType)]);

export type OutboxRecord = typeof eventOutbox.$inferSelect;
