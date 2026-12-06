import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { currentLogContext } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ProjectRepository } from './project.repository.js';
import { classEnrollments } from './academic.schema.js';
import { auditEvents, memberships, tenants } from './schema.js';
import { meetingSessions, presentationRounds } from './meeting.schema.js';
import { rubricVersions } from './rubric.schema.js';
import { evaluationSubmissions } from './evaluation.schema.js';
import { EvaluationAnswers, type EvaluationInput } from './evaluation-answers.js';
import { ApiError } from './errors.js';

type Submission = typeof evaluationSubmissions.$inferSelect;

@Injectable()
export class EvaluationRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ProjectRepository) private readonly projects: ProjectRepository) {}

  own(principal: Principal, sessionId: string, roundId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.contextIn(db, principal, sessionId, roundId, false);
      const [existing] = await db.select().from(evaluationSubmissions).where(this.ownWhere(principal, roundId));
      return { submission: existing ? this.receipt(existing) : null };
    });
  }

  submit(principal: Principal, sessionId: string, roundId: string, input: EvaluationInput) {
    return this.database.tenant(principal.tenantId, async db => {
      const { project, round } = await this.contextIn(db, principal, sessionId, roundId, true);
      const members = await db.select({ id: memberships.userId }).from(memberships)
        .innerJoin(classEnrollments, and(eq(classEnrollments.tenantId, memberships.tenantId), eq(classEnrollments.userId, memberships.userId), eq(classEnrollments.classId, project.classId)))
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.tenantId, principal.tenantId), eq(memberships.userId, principal.userId), eq(memberships.active, true), eq(memberships.role, 'peer'), eq(tenants.enabled, true))).for('share');
      if (!members.length || !round.eligiblePeerIds.includes(principal.userId) || round.presenterIds.includes(principal.userId)) throw new ApiError('EVALUATION_NOT_ELIGIBLE', 403, 'You are not eligible to evaluate this presentation.');
      if (!round.rubricVersionId) throw new ApiError('RUBRIC_NOT_FROZEN', 409, 'This presentation does not have a frozen rubric.');
      const [rubric] = await db.select().from(rubricVersions).where(and(eq(rubricVersions.tenantId, principal.tenantId), eq(rubricVersions.id, round.rubricVersionId)));
      const answers = new EvaluationAnswers(rubric!.definition, input);
      const [claimed] = await db.select().from(evaluationSubmissions).where(and(eq(evaluationSubmissions.tenantId, principal.tenantId), eq(evaluationSubmissions.id, input.id)));
      if (claimed && (claimed.roundId !== roundId || claimed.userId !== principal.userId)) throw new ApiError('CREATE_CONFLICT', 409, 'This submission identifier belongs to another request.');
      const [existing] = await db.select().from(evaluationSubmissions).where(this.ownWhere(principal, roundId));
      if (existing) {
        if (existing.answerHash !== answers.hash) throw new ApiError('EVALUATION_ALREADY_SUBMITTED', 409, 'Your evaluation was already submitted and cannot be changed.');
        return this.receipt(existing);
      }
      // Evaluate the deadline in the insertion statement, after waiting for host/peer locks.
      const inserted = await db.execute<{ id: string }>(sql`
        INSERT INTO pulse.evaluation_submissions(tenant_id,id,round_id,user_id,rubric_version_id,answers,answer_hash,submitted_at)
        SELECT ${principal.tenantId}::uuid,${input.id}::uuid,r.id,${principal.userId}::uuid,r.rubric_version_id,${JSON.stringify(answers.answers)}::jsonb,${answers.hash},clock_timestamp()
        FROM pulse.presentation_rounds r JOIN pulse.meeting_sessions s ON s.tenant_id=r.tenant_id AND s.id=r.session_id
        WHERE r.tenant_id=${principal.tenantId}::uuid AND r.id=${roundId}::uuid AND s.status='live' AND r.status='evaluating' AND r.evaluation_deadline>clock_timestamp()
        ON CONFLICT DO NOTHING
        RETURNING id`);
      if (!inserted.rows.length) {
        const [collision] = await db.select({ id: evaluationSubmissions.id }).from(evaluationSubmissions).where(and(eq(evaluationSubmissions.tenantId, principal.tenantId), eq(evaluationSubmissions.id, input.id)));
        if (collision) throw new ApiError('CREATE_CONFLICT', 409, 'This submission identifier belongs to another request.');
        throw new ApiError('EVALUATION_CLOSED', 409, 'This presentation is not accepting evaluations.');
      }
      await db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: input.id, event: 'evaluation.submitted', traceId: currentLogContext()?.traceId, details: { roundId, rubricVersionId: rubric!.id } });
      const [created] = await db.select().from(evaluationSubmissions).where(this.ownWhere(principal, roundId));
      return this.receipt(created!);
    });
  }

  private async contextIn(db: TenantDatabase, principal: Principal, sessionId: string, roundId: string, lock: boolean) {
    const query = db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, principal.tenantId), eq(meetingSessions.id, sessionId)));
    const [session] = await (lock ? query.for('update') : query);
    if (!session) throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.');
    const project = await this.projects.getIn(db, principal, session.projectId);
    const [round] = await db.select().from(presentationRounds).where(and(eq(presentationRounds.tenantId, principal.tenantId), eq(presentationRounds.sessionId, sessionId), eq(presentationRounds.id, roundId)));
    if (!round) throw new ApiError('ROUND_NOT_FOUND', 404, 'The presentation round was not found.');
    return { project, round };
  }

  private ownWhere(principal: Principal, roundId: string) { return and(eq(evaluationSubmissions.tenantId, principal.tenantId), eq(evaluationSubmissions.roundId, roundId), eq(evaluationSubmissions.userId, principal.userId)); }
  private receipt(row: Submission) { return { id: row.id, roundId: row.roundId, rubricVersionId: row.rubricVersionId, submittedAt: row.submittedAt, answers: row.answers }; }
}
