import { foreignKey, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { memberships, pulse } from './schema.js';

export const classes = pulse.table('classes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  term: text('term').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const classTeachers = pulse.table('class_teachers', {
  tenantId: uuid('tenant_id').notNull(),
  classId: uuid('class_id').notNull(),
  userId: uuid('user_id').notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.classId, table.userId] }),
  foreignKey({ columns: [table.tenantId, table.classId], foreignColumns: [classes.tenantId, classes.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.userId], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const classEnrollments = pulse.table('class_enrollments', {
  tenantId: uuid('tenant_id').notNull(),
  classId: uuid('class_id').notNull(),
  userId: uuid('user_id').notNull(),
  studentReference: text('student_reference'),
}, table => [
  primaryKey({ columns: [table.tenantId, table.classId, table.userId] }),
  foreignKey({ columns: [table.tenantId, table.classId], foreignColumns: [classes.tenantId, classes.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.userId], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);
