import { boolean, foreignKey, integer, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { loginSessions, memberships, pulse, tenants } from './schema.js';
import { meetingSessions } from './meeting.schema.js';

export const mediaConnections = pulse.table('media_connections', {
  tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull(), sessionId: uuid('session_id').notNull(), loginSessionId: uuid('login_session_id').notNull(), userId: uuid('user_id').notNull(),
  authorizationVersion: integer('authorization_version').notNull(), issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(), participantSid: text('participant_sid'), roomSid: text('room_sid'), connected: boolean('connected').notNull().default(false),
  lastEventAt: timestamp('last_event_at', { withTimezone: true }), revokedAt: timestamp('revoked_at', { withTimezone: true }),
  screenRequested: boolean('screen_requested').notNull().default(false),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  unique('media_connection_session').on(table.tenantId, table.id, table.sessionId),
  foreignKey({ columns: [table.tenantId, table.sessionId], foreignColumns: [meetingSessions.tenantId, meetingSessions.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.loginSessionId], foreignColumns: [loginSessions.tenantId, loginSessions.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.userId], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const mediaWebhookReceipts = pulse.table('media_webhook_receipts', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), eventId: text('event_id').notNull(), bodyHash: text('body_hash').notNull(), eventType: text('event_type').notNull(), receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.tenantId, table.eventId] })]);

export const mediaRemovals = pulse.table('media_removals', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), sessionId: uuid('session_id').notNull(), identity: text('identity').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.tenantId, table.sessionId, table.identity] })]);

export type MediaConnectionRecord = typeof mediaConnections.$inferSelect;
