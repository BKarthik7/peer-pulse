import { foreignKey, integer, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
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

export const projects = pulse.table('projects', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  classId: uuid('class_id').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  maxTeamSize: integer('max_team_size').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.id] }),
  unique().on(table.tenantId, table.id, table.classId),
  foreignKey({ columns: [table.tenantId, table.classId], foreignColumns: [classes.tenantId, classes.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const teams = pulse.table('teams', {
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  name: text('name').notNull(),
  creationHash: text('creation_hash').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.projectId, table.id] }),
  unique().on(table.tenantId, table.projectId, table.name),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [memberships.tenantId, memberships.userId] }),
]);

export const teamMembers = pulse.table('team_members', {
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  classId: uuid('class_id').notNull(),
  teamId: uuid('team_id').notNull(),
  userId: uuid('user_id').notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.projectId, table.userId] }),
  foreignKey({ columns: [table.tenantId, table.projectId, table.teamId], foreignColumns: [teams.tenantId, teams.projectId, teams.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.projectId, table.classId], foreignColumns: [projects.tenantId, projects.id, projects.classId] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.classId, table.userId], foreignColumns: [classEnrollments.tenantId, classEnrollments.classId, classEnrollments.userId] }).onDelete('cascade'),
]);
