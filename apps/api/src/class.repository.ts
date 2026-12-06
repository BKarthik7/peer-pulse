import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { DatabaseService, type TenantDatabase } from './database.js';
import { classes, classTeachers } from './academic.schema.js';
import { auditEvents, identities, memberships } from './schema.js';
import { ApiError } from './errors.js';
import { currentLogContext } from '@peer-pulse/logging';

export interface CreateClass { id: string; name: string; term: string }

@Injectable()
export class ClassRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  list(principal: Principal) {
    return this.database.tenant(principal.tenantId, db => db.select().from(classes).where(this.visibility(principal)).orderBy(asc(classes.name), asc(classes.id)));
  }

  get(principal: Principal, classId: string) {
    return this.database.tenant(principal.tenantId, db => this.getIn(db, principal, classId));
  }

  teachers(principal: Principal, classId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.getIn(db, principal, classId);
      return db.select({ userId: identities.id, displayName: identities.displayName }).from(classTeachers)
        .innerJoin(identities, eq(identities.id, classTeachers.userId))
        .where(and(eq(classTeachers.tenantId, principal.tenantId), eq(classTeachers.classId, classId))).orderBy(asc(identities.displayName));
    });
  }

  async getIn(db: TenantDatabase, principal: Principal, classId: string) {
    const rows = await db.select().from(classes).where(and(this.visibility(principal), eq(classes.id, classId)));
    if (!rows[0]) throw new ApiError('CLASS_NOT_FOUND', 404, 'The class was not found.');
    return rows[0];
  }

  create(principal: Principal, input: CreateClass) {
    return this.database.tenant(principal.tenantId, async db => {
      const inserted = await db.insert(classes).values({ tenantId: principal.tenantId, createdBy: principal.userId, ...input }).onConflictDoNothing().returning();
      const rows = inserted.length ? inserted : await db.select().from(classes).where(and(eq(classes.tenantId, principal.tenantId), eq(classes.id, input.id)));
      const row = rows[0]!;
      if (row.createdBy !== principal.userId || row.name !== input.name || row.term !== input.term) throw new ApiError('CREATE_CONFLICT', 409, 'This class identifier belongs to a different creation request.');
      if (!inserted.length) await this.getIn(db, principal, row.id);
      if (inserted.length && principal.role === 'teacher') await db.insert(classTeachers).values({ tenantId: principal.tenantId, classId: row.id, userId: principal.userId }).onConflictDoNothing();
      if (inserted.length) await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: row.id, event: 'class.created', traceId: currentLogContext()?.traceId });
      return row;
    });
  }

  assign(principal: Principal, classId: string, teacherId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.getIn(db, principal, classId);
      const teachers = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.tenantId, principal.tenantId), eq(memberships.userId, teacherId), eq(memberships.role, 'teacher'), eq(memberships.active, true)));
      if (!teachers[0]) throw new ApiError('TEACHER_REQUIRED', 400, 'Choose an active teacher from this institution.');
      const rows = await db.insert(classTeachers).values({ tenantId: principal.tenantId, classId, userId: teacherId }).onConflictDoNothing().returning();
      if (rows.length) await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: classId, event: 'class.teacher_assigned', traceId: currentLogContext()?.traceId, details: { teacherId } });
      return { classId, teacherId };
    });
  }

  unassign(principal: Principal, classId: string, teacherId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.getIn(db, principal, classId);
      const rows = await db.delete(classTeachers).where(and(eq(classTeachers.tenantId, principal.tenantId), eq(classTeachers.classId, classId), eq(classTeachers.userId, teacherId))).returning();
      if (rows.length) await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: classId, event: 'class.teacher_unassigned', traceId: currentLogContext()?.traceId, details: { teacherId } });
    });
  }

  private visibility(principal: Principal): SQL {
    let access: SQL = sql`true`;
    if (principal.role === 'teacher') access = sql`exists(select 1 from pulse.class_teachers t where t.tenant_id=${classes.tenantId} and t.class_id=${classes.id} and t.user_id=${principal.userId})`;
    if (principal.role === 'peer') access = sql`exists(select 1 from pulse.class_enrollments e where e.tenant_id=${classes.tenantId} and e.class_id=${classes.id} and e.user_id=${principal.userId})`;
    return and(eq(classes.tenantId, principal.tenantId), access)!;
  }
}
