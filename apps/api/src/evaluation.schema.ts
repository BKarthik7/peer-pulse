import { foreignKey, jsonb, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { memberships, pulse } from './schema.js';
import { presentationRounds } from './meeting.schema.js';
import { rubricVersions } from './rubric.schema.js';
import type { EvaluationAnswer } from './evaluation-answers.js';

export const evaluationSubmissions = pulse.table('evaluation_submissions', {
  tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull(), roundId: uuid('round_id').notNull(),
  userId: uuid('user_id').notNull(), rubricVersionId: uuid('rubric_version_id').notNull(),
  answers: jsonb('answers').$type<EvaluationAnswer[]>().notNull(), answerHash: text('answer_hash').notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }), unique().on(table.tenantId, table.roundId, table.userId),
  foreignKey({ columns: [table.tenantId, table.roundId], foreignColumns: [presentationRounds.tenantId, presentationRounds.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.rubricVersionId], foreignColumns: [rubricVersions.tenantId, rubricVersions.id] }),
  foreignKey({ columns: [table.tenantId, table.userId], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);
