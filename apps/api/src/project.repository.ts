import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ClassRepository } from './class.repository.js';
import { projects } from './academic.schema.js';
import { auditEvents } from './schema.js';
import { ApiError } from './errors.js';
import { currentLogContext } from '@peer-pulse/logging';

export interface CreateProject { id: string; title: string; description: string; maxTeamSize: number }

@Injectable()
export class ProjectRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ClassRepository) private readonly classes: ClassRepository) {}

  list(principal: Principal, classId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.classes.getIn(db, principal, classId);
      return db.select().from(projects).where(and(eq(projects.tenantId, principal.tenantId), eq(projects.classId, classId))).orderBy(asc(projects.title), asc(projects.id));
    });
  }

  get(principal: Principal, projectId: string) {
    return this.database.tenant(principal.tenantId, db => this.getIn(db, principal, projectId));
  }

  async getIn(db: TenantDatabase, principal: Principal, projectId: string, lock = false) {
    const query = db.select().from(projects).where(and(eq(projects.tenantId, principal.tenantId), eq(projects.id, projectId)));
    const rows = await (lock ? query.for('update') : query);
    const project = rows[0];
    if (!project) throw new ApiError('PROJECT_NOT_FOUND', 404, 'The project was not found.');
    await this.classes.getIn(db, principal, project.classId);
    return project;
  }

  create(principal: Principal, classId: string, input: CreateProject) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.classes.getIn(db, principal, classId);
      const created = await db.insert(projects).values({ tenantId: principal.tenantId, classId, createdBy: principal.userId, ...input }).onConflictDoNothing().returning();
      const rows = created.length ? created : await db.select().from(projects).where(and(eq(projects.tenantId, principal.tenantId), eq(projects.id, input.id)));
      const project = rows[0]!;
      if (project.createdBy !== principal.userId || project.classId !== classId || project.title !== input.title || project.description !== input.description || project.maxTeamSize !== input.maxTeamSize) throw new ApiError('CREATE_CONFLICT', 409, 'This project identifier belongs to a different creation request.');
      if (created.length) await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: project.id, event: 'project.created', traceId: currentLogContext()?.traceId });
      return project;
    });
  }
}
