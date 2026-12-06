import { foreignKey, integer, jsonb, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { memberships, pulse } from './schema.js';
import { projects } from './academic.schema.js';
import type { RubricDefinition } from './rubric-definition.js';

export const rubricVersions = pulse.table('rubric_versions', {
  tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull(), projectId: uuid('project_id').notNull(),
  version: integer('version').notNull(), definition: jsonb('definition').$type<RubricDefinition>().notNull(),
  definitionHash: text('definition_hash').notNull(), createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }), unique().on(table.tenantId, table.projectId, table.version), unique().on(table.tenantId, table.id, table.projectId),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const projectRubrics = pulse.table('project_rubrics', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), rubricVersionId: uuid('rubric_version_id').notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.projectId] }),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.rubricVersionId, table.projectId], foreignColumns: [rubricVersions.tenantId, rubricVersions.id, rubricVersions.projectId] }),
]);
