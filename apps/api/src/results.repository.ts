import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ProjectRepository } from './project.repository.js';
import { meetingSessions, presentationRounds } from './meeting.schema.js';
import { rubricVersions } from './rubric.schema.js';
import { evaluationSubmissions } from './evaluation.schema.js';
import { identities } from './schema.js';
import { ApiError } from './errors.js';
import { EvaluationResults } from './evaluation-results.js';
import { CsvEncoder } from './csv.js';
import type { RubricDefinition } from './rubric-definition.js';

@Injectable()
export class ResultsRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ProjectRepository) private readonly projects: ProjectRepository) {}

  get(principal: Principal, sessionId: string, roundId: string, limit: number, after?: string) {
    return this.database.snapshot(principal.tenantId, async db => {
      const { round, rubric } = await this.contextIn(db, principal, sessionId, roundId);
      const summary = await this.aggregateIn(db, principal.tenantId, roundId, rubric.definition);
      const rows = await this.pageIn(db, principal.tenantId, roundId, limit + 1, after);
      const calculator = new EvaluationResults(rubric.definition);
      const responses = rows.slice(0, limit).map(row => ({ ...row, scorePercent: calculator.score(row.answers) }));
      return { roundId, rubric, counts: { eligible: round.eligiblePeerIds.length, submitted: summary.submitted, pending: Math.max(0, round.eligiblePeerIds.length - summary.submitted) }, averageScorePercent: summary.averageScorePercent, criteria: summary.criteria, responses, nextCursor: rows.length > limit ? responses.at(-1)!.id : null };
    });
  }

  export(principal: Principal, sessionId: string, roundId: string, consume: (chunk: string) => Promise<void>) {
    return this.database.snapshot(principal.tenantId, async db => {
      const { rubric } = await this.contextIn(db, principal, sessionId, roundId);
      const encoder = new CsvEncoder();
      const calculator = new EvaluationResults(rubric.definition);
      const deadline = Date.now() + 30_000;
      await consume('\uFEFF' + encoder.row(['submission_id', 'peer_id', 'display_name', 'submitted_at', 'rubric_version', 'score_percent', ...rubric.definition.criteria.map(criterion => `${criterion.label} (${criterion.id})`)]));
      let after: string | undefined;
      for (;;) {
        if (Date.now() > deadline) throw new ApiError('EXPORT_TIMEOUT', 503, 'The export took too long. Try again.');
        const rows = await this.pageIn(db, principal.tenantId, roundId, 100, after);
        if (!rows.length) break;
        let chunk = '';
        for (const row of rows) {
          const answers = new Map(row.answers.map(answer => [answer.criterionId, answer.value]));
          chunk += encoder.row([row.id, row.userId, row.displayName, row.submittedAt.toISOString(), rubric.version, calculator.score(row.answers), ...rubric.definition.criteria.map(criterion => answers.get(criterion.id))]);
        }
        await consume(chunk);
        after = rows.at(-1)!.id;
      }
    });
  }

  private async contextIn(db: TenantDatabase, principal: Principal, sessionId: string, roundId: string) {
    const [session] = await db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, principal.tenantId), eq(meetingSessions.id, sessionId)));
    if (!session) throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.');
    await this.projects.getIn(db, principal, session.projectId);
    const [round] = await db.select().from(presentationRounds).where(and(eq(presentationRounds.tenantId, principal.tenantId), eq(presentationRounds.sessionId, sessionId), eq(presentationRounds.id, roundId)));
    if (!round) throw new ApiError('ROUND_NOT_FOUND', 404, 'The presentation round was not found.');
    if (!round.rubricVersionId) throw new ApiError('RUBRIC_NOT_FROZEN', 409, 'This presentation does not have a frozen rubric.');
    const [rubric] = await db.select().from(rubricVersions).where(and(eq(rubricVersions.tenantId, principal.tenantId), eq(rubricVersions.id, round.rubricVersionId)));
    return { round, rubric: rubric! };
  }

  private pageIn(db: TenantDatabase, tenantId: string, roundId: string, limit: number, after?: string) {
    return db.select({ id: evaluationSubmissions.id, userId: evaluationSubmissions.userId, displayName: identities.displayName, submittedAt: evaluationSubmissions.submittedAt, answers: evaluationSubmissions.answers })
      .from(evaluationSubmissions).innerJoin(identities, eq(identities.id, evaluationSubmissions.userId))
      .where(and(eq(evaluationSubmissions.tenantId, tenantId), eq(evaluationSubmissions.roundId, roundId), after ? gt(evaluationSubmissions.id, after) : undefined)).orderBy(asc(evaluationSubmissions.id)).limit(limit);
  }

  private async aggregateIn(db: TenantDatabase, tenantId: string, roundId: string, definition: RubricDefinition) {
    const criteria = JSON.stringify(definition.criteria);
    const totals = await db.execute<{ submitted: number; average: string | null }>(sql`
      SELECT count(*)::int submitted,avg(scores.percent) average
      FROM pulse.evaluation_submissions e
      CROSS JOIN LATERAL (
        SELECT 100*sum((c.value->>'weight')::numeric*((a.value->>'value')::numeric-(c.value->>'min')::numeric)/((c.value->>'max')::numeric-(c.value->>'min')::numeric))/nullif(sum((c.value->>'weight')::numeric),0) percent
        FROM jsonb_array_elements(e.answers) a(value)
        JOIN jsonb_array_elements(${criteria}::jsonb) c(value) ON c.value->>'id'=a.value->>'criterionId'
        WHERE c.value->>'type'='rating'
      ) scores
      WHERE e.tenant_id=${tenantId}::uuid AND e.round_id=${roundId}::uuid`);
    const fields = await db.execute<{ criterion_id: string; answered: number; average: string | null }>(sql`
      SELECT c.value->>'id' criterion_id,count(a.value)::int answered,
        avg(CASE WHEN c.value->>'type'='rating' THEN (a.value->>'value')::numeric END) average
      FROM jsonb_array_elements(${criteria}::jsonb) c(value)
      LEFT JOIN (SELECT jsonb_array_elements(answers) value FROM pulse.evaluation_submissions WHERE tenant_id=${tenantId}::uuid AND round_id=${roundId}::uuid) a ON a.value->>'criterionId'=c.value->>'id'
      GROUP BY c.value`);
    const total = totals.rows[0]!;
    return { submitted: total.submitted, averageScorePercent: total.average === null ? null : EvaluationResults.round(Number(total.average)), criteria: definition.criteria.map(criterion => {
      const field = fields.rows.find(row => row.criterion_id === criterion.id)!;
      return { ...criterion, answered: field.answered, average: field.average === null ? null : EvaluationResults.round(Number(field.average)) };
    }) };
  }
}
