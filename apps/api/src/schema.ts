import { boolean, foreignKey, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { TENANT_ROLES } from '@peer-pulse/contracts';

export const pulse = pgSchema('pulse');
export const tenantRole = pulse.enum('tenant_role', TENANT_ROLES);

export const tenants = pulse.table('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  oidcIssuer: text('oidc_issuer').notNull(),
  oidcClientId: text('oidc_client_id').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const identities = pulse.table('identities', {
  id: uuid('id').primaryKey().defaultRandom(),
  issuer: text('issuer').notNull(),
  subject: text('subject').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex('identity_issuer_subject').on(table.issuer, table.subject)]);

export const memberships = pulse.table('memberships', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => identities.id, { onDelete: 'cascade' }),
  role: tenantRole('role').notNull(),
  active: boolean('active').notNull().default(true),
  authorizationVersion: integer('authorization_version').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.tenantId, table.userId] })]);

export const oidcFlows = pulse.table('oidc_flows', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  stateHash: text('state_hash').notNull(),
  browserHash: text('browser_hash').notNull(),
  codeVerifier: text('code_verifier').notNull(),
  nonce: text('nonce').notNull(),
  issuer: text('issuer').notNull(),
  clientId: text('client_id').notNull(),
  returnPath: text('return_path'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [primaryKey({ columns: [table.tenantId, table.stateHash] })]);

export const loginSessions = pulse.table('login_sessions', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  foreignKey({ columns: [table.tenantId, table.userId], foreignColumns: [memberships.tenantId, memberships.userId] }).onDelete('cascade'),
]);

export const auditEvents = pulse.table('audit_events', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  id: uuid('id').notNull().defaultRandom(),
  actorId: uuid('actor_id'),
  subjectId: uuid('subject_id'),
  event: text('event').notNull(),
  traceId: text('trace_id'),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.tenantId, table.id] })]);
