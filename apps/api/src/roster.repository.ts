import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { currentLogContext } from '@peer-pulse/logging';
import type { Principal, RosterPreview, RosterRow } from '@peer-pulse/contracts';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ClassRepository } from './class.repository.js';
import { MembershipRepository } from './membership.repository.js';
import { auditEvents, identities, memberships, tenants } from './schema.js';
import { classEnrollments } from './academic.schema.js';
import { ApiError } from './errors.js';

export interface ParsedRoster { rowCount: number; rows: RosterRow[]; errors: RosterPreview['errors']; digest: string }

@Injectable()
export class RosterRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ClassRepository) private readonly classes: ClassRepository,
    @Inject(MembershipRepository) private readonly members: MembershipRepository,
  ) {}

  preview(principal: Principal, classId: string, parsed: ParsedRoster): Promise<RosterPreview> {
    return this.database.tenant(principal.tenantId, async db => {
      await this.classes.getIn(db, principal, classId);
      return this.inspect(db, principal, classId, parsed);
    });
  }

  save(principal: Principal, classId: string, parsed: ParsedRoster) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.classes.getIn(db, principal, classId);
      await db.execute(sql`select id from pulse.classes where tenant_id=${principal.tenantId} and id=${classId} for update`);
      const preview = await this.inspect(db, principal, classId, parsed);
      if (preview.errors.length) throw new ApiError('ROSTER_INVALID', 422, 'Resolve the roster preview errors before importing.');
      const ordered = [...preview.rows].sort((left, right) => left.subject.localeCompare(right.subject));
      for (const row of ordered) {
        const userId = row.userId ?? (await this.members.provisionIn(db, principal.tenantId, principal.userId, { subject: row.subject, displayName: row.displayName, role: 'peer' })).userId;
        await db.insert(classEnrollments).values({ tenantId: principal.tenantId, classId, userId, studentReference: row.studentReference ?? null })
          .onConflictDoUpdate({ target: [classEnrollments.tenantId, classEnrollments.classId, classEnrollments.userId], set: { studentReference: sql`coalesce(excluded.student_reference, class_enrollments.student_reference)` } });
      }
      await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: classId, event: 'roster.imported', traceId: currentLogContext()?.traceId, details: { count: preview.rows.length } });
      return { imported: preview.rows.length, digest: parsed.digest };
    });
  }

  list(principal: Principal, classId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.classes.getIn(db, principal, classId);
      return db.select({ userId: identities.id, displayName: identities.displayName, studentReference: classEnrollments.studentReference })
        .from(classEnrollments)
        .innerJoin(identities, eq(identities.id, classEnrollments.userId))
        .innerJoin(memberships, and(eq(memberships.tenantId, classEnrollments.tenantId), eq(memberships.userId, classEnrollments.userId)))
        .where(and(eq(classEnrollments.tenantId, principal.tenantId), eq(classEnrollments.classId, classId), eq(memberships.active, true)))
        .orderBy(asc(identities.displayName), asc(identities.id));
    });
  }

  private async inspect(db: TenantDatabase, principal: Principal, classId: string, parsed: ParsedRoster): Promise<RosterPreview> {
    const institution = await db.select({ issuer: tenants.oidcIssuer }).from(tenants).where(eq(tenants.id, principal.tenantId));
    const subjects = parsed.rows.map(row => row.subject);
    const records = subjects.length ? await db.select({ userId: identities.id, subject: identities.subject, displayName: identities.displayName, role: memberships.role, active: memberships.active })
      .from(memberships).innerJoin(identities, eq(identities.id, memberships.userId))
      .where(and(eq(memberships.tenantId, principal.tenantId), eq(identities.issuer, institution[0]!.issuer), inArray(identities.subject, subjects))) : [];
    const known = new Map(records.map(row => [row.subject, row]));
    const enrolled = await db.select().from(classEnrollments).where(and(eq(classEnrollments.tenantId, principal.tenantId), eq(classEnrollments.classId, classId)));
    const references = new Map(enrolled.filter(row => row.studentReference).map(row => [row.studentReference!, row.userId]));
    const errors = [...parsed.errors];
    const seenSubjects = new Set<string>();
    const seenReferences = new Set<string>();
    const rows: RosterPreview['rows'] = [];
    for (const row of parsed.rows) {
      const member = known.get(row.subject);
      if (seenSubjects.has(row.subject)) errors.push({ row: row.row, message: 'Duplicate identity subject in this import.' });
      seenSubjects.add(row.subject);
      if (row.studentReference) {
        if (seenReferences.has(row.studentReference)) errors.push({ row: row.row, message: 'Duplicate student reference in this import.' });
        seenReferences.add(row.studentReference);
        const existing = references.get(row.studentReference);
        if (existing && existing !== member?.userId) errors.push({ row: row.row, message: 'Student reference belongs to another enrolled student.' });
      }
      if (member && (!member.active || member.role !== 'peer')) errors.push({ row: row.row, message: 'Choose an active peer account for student enrollment.' });
      if (!member && principal.role === 'teacher') errors.push({ row: row.row, message: 'An institution administrator must provision this identity before enrollment.' });
      rows.push({ ...row, displayName: member?.displayName ?? row.displayName, userId: member?.userId, action: member ? 'enroll' : 'provision' });
    }
    return { digest: parsed.digest, rowCount: parsed.rowCount, rows, errors };
  }
}
