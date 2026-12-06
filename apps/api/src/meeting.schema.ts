import { foreignKey, integer, jsonb, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { memberships, pulse } from './schema.js';
import { projects, teams } from './academic.schema.js';
import { rubricVersions } from './rubric.schema.js';

export const meetingStatus = pulse.enum('meeting_status', ['draft', 'lobby', 'live', 'closed']);
export const roundStatus = pulse.enum('round_status', ['queued', 'presenting', 'evaluating', 'completed']);

export const meetingSessions = pulse.table('meeting_sessions', {
  tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull(), projectId: uuid('project_id').notNull(),
  title: text('title').notNull(), status: meetingStatus('status').notNull().default('draft'), revision: integer('revision').notNull().default(0),
  createdBy: uuid('created_by').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), closedAt: timestamp('closed_at', { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }), unique().on(table.tenantId, table.id, table.projectId),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const presentationRounds = pulse.table('presentation_rounds', {
  tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull(), sessionId: uuid('session_id').notNull(), projectId: uuid('project_id').notNull(), teamId: uuid('team_id').notNull(),
  position: integer('position').notNull(), status: roundStatus('status').notNull().default('queued'),
  presentationSeconds: integer('presentation_seconds').notNull(), evaluationSeconds: integer('evaluation_seconds').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }), presentationDeadline: timestamp('presentation_deadline', { withTimezone: true }),
  evaluationStartedAt: timestamp('evaluation_started_at', { withTimezone: true }), evaluationDeadline: timestamp('evaluation_deadline', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  rubricVersionId: uuid('rubric_version_id'),
  presenterIds: jsonb('presenter_ids').$type<string[]>().notNull().default([]), eligiblePeerIds: jsonb('eligible_peer_ids').$type<string[]>().notNull().default([]),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }), unique().on(table.tenantId, table.sessionId, table.position), unique().on(table.tenantId, table.id, table.rubricVersionId),
  foreignKey({ columns: [table.tenantId, table.sessionId, table.projectId], foreignColumns: [meetingSessions.tenantId, meetingSessions.id, meetingSessions.projectId] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.projectId, table.teamId], foreignColumns: [teams.tenantId, teams.projectId, teams.id] }),
  foreignKey({ columns: [table.tenantId, table.rubricVersionId, table.projectId], foreignColumns: [rubricVersions.tenantId, rubricVersions.id, rubricVersions.projectId] }),
]);

export type MeetingRecord = typeof meetingSessions.$inferSelect;
export type RoundRecord = typeof presentationRounds.$inferSelect;
