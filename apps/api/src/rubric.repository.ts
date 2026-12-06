import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { currentLogContext } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ProjectRepository } from './project.repository.js';
import { projectRubrics, rubricVersions } from './rubric.schema.js';
import { presentationRounds } from './meeting.schema.js';
import { auditEvents } from './schema.js';
import { Rubric } from './rubric-definition.js';
import { ApiError } from './errors.js';

@Injectable()
export class RubricRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ProjectRepository) private readonly projects: ProjectRepository) {}

  list(principal: Principal, projectId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.projects.getIn(db, principal, projectId);
      const versions = await db.select().from(rubricVersions).where(and(eq(rubricVersions.tenantId, principal.tenantId), eq(rubricVersions.projectId, projectId))).orderBy(desc(rubricVersions.version));
      const active = await this.activeIn(db, principal.tenantId, projectId);
      return { currentVersionId: active?.id ?? null, versions };
    });
  }

  publish(principal: Principal, projectId: string, id: string, rubric: Rubric, expectedVersion: number) {
    return this.database.tenant(principal.tenantId, async db => {
      // The project lock serializes version allocation and round-start snapshots across pods.
      await this.projects.getIn(db, principal, projectId, true);
      const existing = await db.select().from(rubricVersions).where(and(eq(rubricVersions.tenantId, principal.tenantId), eq(rubricVersions.id, id)));
      if (existing[0]) {
        if (existing[0].projectId !== projectId || existing[0].createdBy !== principal.userId || existing[0].definitionHash !== rubric.hash) throw new ApiError('CREATE_CONFLICT', 409, 'This rubric identifier belongs to another publication request.');
        return existing[0];
      }
      const active = await this.activeIn(db, principal.tenantId, projectId);
      if ((active?.version ?? 0) !== expectedVersion) throw new ApiError('RUBRIC_VERSION_CONFLICT', 409, 'The rubric changed. Reload its latest version before publishing.');
      const [created] = await db.insert(rubricVersions).values({ tenantId: principal.tenantId, projectId, id, version: expectedVersion + 1, definition: rubric.definition, definitionHash: rubric.hash, createdBy: principal.userId }).returning();
      await db.insert(projectRubrics).values({ tenantId: principal.tenantId, projectId, rubricVersionId: id }).onConflictDoUpdate({ target: [projectRubrics.tenantId, projectRubrics.projectId], set: { rubricVersionId: id } });
      await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: id, event: 'rubric.published', traceId: currentLogContext()?.traceId, details: { projectId, version: created!.version, definitionHash: rubric.hash } });
      return created!;
    });
  }

  round(principal: Principal, sessionId: string, roundId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      const [round] = await db.select().from(presentationRounds).where(and(eq(presentationRounds.tenantId, principal.tenantId), eq(presentationRounds.sessionId, sessionId), eq(presentationRounds.id, roundId)));
      if (!round) throw new ApiError('ROUND_NOT_FOUND', 404, 'The presentation round was not found.');
      await this.projects.getIn(db, principal, round.projectId);
      if (!round.rubricVersionId) throw new ApiError('RUBRIC_NOT_FROZEN', 409, 'This round does not have a frozen rubric. Start a configured round first.');
      const [rubric] = await db.select().from(rubricVersions).where(and(eq(rubricVersions.tenantId, principal.tenantId), eq(rubricVersions.id, round.rubricVersionId)));
      return rubric!;
    });
  }

  async activeIn(db: TenantDatabase, tenantId: string, projectId: string) {
    const rows = await db.select({ rubric: rubricVersions }).from(projectRubrics).innerJoin(rubricVersions, and(eq(rubricVersions.tenantId, projectRubrics.tenantId), eq(rubricVersions.id, projectRubrics.rubricVersionId), eq(rubricVersions.projectId, projectRubrics.projectId))).where(and(eq(projectRubrics.tenantId, tenantId), eq(projectRubrics.projectId, projectId)));
    return rows[0]?.rubric;
  }
}
