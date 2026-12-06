import { boolean, foreignKey, integer, primaryKey, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { memberships, pulse } from './schema.js';
import { mediaConnections } from './media.schema.js';

export const stageSlots = pulse.table('stage_slots', {
  tenantId: uuid('tenant_id').notNull(), sessionId: uuid('session_id').notNull(), slot: integer('slot').notNull(),
  connectionId: uuid('connection_id').notNull(), leaseId: uuid('lease_id').notNull().defaultRandom(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  cameraRequested: boolean('camera_requested').notNull().default(false), grantedBy: uuid('granted_by').notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.sessionId, table.slot] }), unique().on(table.tenantId, table.connectionId),
  foreignKey({ columns: [table.tenantId, table.connectionId, table.sessionId], foreignColumns: [mediaConnections.tenantId, mediaConnections.id, mediaConnections.sessionId] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.grantedBy], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export type StageSlotRecord = typeof stageSlots.$inferSelect;
