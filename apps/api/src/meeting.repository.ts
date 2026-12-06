import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { currentLogContext } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ProjectRepository } from './project.repository.js';
import { classEnrollments, teamMembers, teams } from './academic.schema.js';
import { auditEvents, memberships } from './schema.js';
import { meetingSessions, presentationRounds, type MeetingRecord, type RoundRecord } from './meeting.schema.js';
import { MeetingState, type MeetingAction, type RoundAction } from './meeting-state.js';
import { ApiError } from './errors.js';
import { OutboxRepository } from './outbox.repository.js';
import { RubricRepository } from './rubric.repository.js';

export interface CreateMeeting { id: string; title: string }
export interface QueueRound { id: string; teamId: string; presentationSeconds: number; evaluationSeconds: number; expectedRevision: number }
interface CurrentMeeting { session: MeetingRecord; rounds: RoundRecord[]; now: Date }

@Injectable()
export class MeetingRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ProjectRepository) private readonly projects: ProjectRepository, @Inject(OutboxRepository) private readonly outbox: OutboxRepository, @Inject(RubricRepository) private readonly rubrics: RubricRepository) {}

  list(principal: Principal, projectId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.projects.getIn(db, principal, projectId);
      return db.select().from(meetingSessions).where(and(eq(meetingSessions.tenantId, principal.tenantId), eq(meetingSessions.projectId, projectId))).orderBy(desc(meetingSessions.createdAt), asc(meetingSessions.id));
    });
  }

  create(principal: Principal, projectId: string, input: CreateMeeting) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.projects.getIn(db, principal, projectId);
      const inserted = await db.insert(meetingSessions).values({ tenantId: principal.tenantId, projectId, createdBy: principal.userId, ...input }).onConflictDoNothing().returning();
      if (!inserted.length) {
        const current = await this.currentIn(db, principal, input.id);
        if (current.session.projectId !== projectId || current.session.createdBy !== principal.userId || current.session.title !== input.title) throw new ApiError('CREATE_CONFLICT', 409, 'This session identifier belongs to a different creation request.');
        return this.view(current, principal);
      }
      await this.audit(db, inserted[0]!, 'session.created', principal.userId);
      return this.view({ session: inserted[0]!, rounds: [], now: await this.databaseTime(db) }, principal);
    });
  }

  snapshot(principal: Principal, sessionId: string) {
    return this.database.tenant(principal.tenantId, async db => this.view(await this.currentIn(db, principal, sessionId), principal));
  }

  access(principal: Principal, sessionId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      const rows = await db.select().from(meetingSessions).where(this.sessionWhere(principal.tenantId, sessionId));
      if (!rows[0]) throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.');
      await this.projects.getIn(db, principal, rows[0].projectId);
      return rows[0];
    });
  }

  command(principal: Principal, sessionId: string, expectedRevision: number, action: MeetingAction) {
    return this.database.tenant(principal.tenantId, async db => {
      const current = await this.currentIn(db, principal, sessionId);
      const state = new MeetingState(current.session, current.rounds);
      state.requireRevision(expectedRevision);
      const status = state.meeting(action);
      if (status === 'closed') {
        for (const round of current.rounds.filter(item => ['presenting', 'evaluating'].includes(item.status))) {
          const patch = { status: 'completed' as const, completedAt: current.now };
          await db.update(presentationRounds).set(patch).where(this.roundWhere(principal.tenantId, sessionId, round.id));
          Object.assign(round, patch);
        }
      }
      current.session = (await db.update(meetingSessions).set({ status, closedAt: status === 'closed' ? current.now : null, revision: current.session.revision + 1 }).where(this.sessionWhere(principal.tenantId, sessionId)).returning())[0]!;
      await this.audit(db, current.session, `session.${status}`, principal.userId);
      return this.view(current, principal);
    });
  }

  queue(principal: Principal, sessionId: string, input: QueueRound) {
    return this.database.tenant(principal.tenantId, async db => {
      const current = await this.currentIn(db, principal, sessionId);
      const state = new MeetingState(current.session, current.rounds);
      state.requireRevision(input.expectedRevision);
      state.requireQueueable();
      const found = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.tenantId, principal.tenantId), eq(teams.projectId, current.session.projectId), eq(teams.id, input.teamId)));
      if (!found.length) throw new ApiError('TEAM_NOT_FOUND', 404, 'Choose a team from this session project.');
      const inserted = await db.insert(presentationRounds).values({ tenantId: principal.tenantId, id: input.id, sessionId, projectId: current.session.projectId, teamId: input.teamId, position: current.rounds.length + 1, presentationSeconds: input.presentationSeconds, evaluationSeconds: input.evaluationSeconds }).onConflictDoNothing().returning();
      if (!inserted.length) throw new ApiError('CREATE_CONFLICT', 409, 'This presentation identifier is already in use. Refresh the session.');
      current.rounds.push(inserted[0]!);
      await this.bump(db, current, 'round.queued', principal.userId, input.id);
      return this.view(current, principal);
    });
  }

  roundCommand(principal: Principal, sessionId: string, roundId: string, expectedRevision: number, action: RoundAction) {
    return this.database.tenant(principal.tenantId, async db => {
      const current = await this.currentIn(db, principal, sessionId);
      const state = new MeetingState(current.session, current.rounds);
      state.requireRevision(expectedRevision);
      const round = state.round(roundId, action);
      let patch: Partial<RoundRecord>;
      if (action === 'start') {
        const project = await this.projects.getIn(db, principal, current.session.projectId, true);
        const rubric = await this.rubrics.activeIn(db, principal.tenantId, project.id);
        if (!rubric) throw new ApiError('RUBRIC_REQUIRED', 409, 'Publish a project rubric before starting this round.');
        const enrolled = await db.select({ userId: memberships.userId }).from(memberships).innerJoin(classEnrollments, and(eq(classEnrollments.tenantId, memberships.tenantId), eq(classEnrollments.userId, memberships.userId), eq(classEnrollments.classId, project.classId))).where(and(eq(memberships.tenantId, principal.tenantId), eq(memberships.active, true), eq(memberships.role, 'peer'))).orderBy(asc(memberships.userId)).for('share');
        const members = await db.select({ userId: teamMembers.userId }).from(teamMembers).where(and(eq(teamMembers.tenantId, principal.tenantId), eq(teamMembers.projectId, project.id), eq(teamMembers.teamId, round.teamId)));
        const memberIds = new Set(members.map(member => member.userId));
        const presenterIds = enrolled.map(member => member.userId).filter(id => memberIds.has(id));
        if (!presenterIds.length) throw new ApiError('PRESENTERS_REQUIRED', 409, 'The presenting team needs at least one active enrolled peer.');
        current.now = await this.databaseTime(db);
        patch = { status: 'presenting', rubricVersionId: rubric.id, startedAt: current.now, presentationDeadline: new Date(current.now.getTime() + round.presentationSeconds * 1000), presenterIds, eligiblePeerIds: enrolled.map(member => member.userId).filter(id => !memberIds.has(id)) };
      } else if (action === 'open_evaluation') {
        patch = { status: 'evaluating', evaluationStartedAt: current.now, evaluationDeadline: new Date(current.now.getTime() + round.evaluationSeconds * 1000) };
      } else {
        patch = { status: 'completed', completedAt: current.now };
      }
      await db.update(presentationRounds).set(patch).where(this.roundWhere(principal.tenantId, sessionId, roundId));
      Object.assign(round, patch);
      await this.bump(db, current, `round.${action === 'start' ? 'started' : action === 'open_evaluation' ? 'evaluation_opened' : 'completed'}`, principal.userId, roundId);
      return this.view(current, principal);
    });
  }

  private async currentIn(db: TenantDatabase, principal: Principal, sessionId: string): Promise<CurrentMeeting> {
    const rows = await db.select().from(meetingSessions).where(this.sessionWhere(principal.tenantId, sessionId)).for('update');
    if (!rows[0]) throw new ApiError('SESSION_NOT_FOUND', 404, 'The session was not found.');
    await this.projects.getIn(db, principal, rows[0].projectId);
    return this.advanceIn(db, rows[0]);
  }

  async advanceDue(tenantId: string): Promise<void> {
    const due = await this.database.tenant(tenantId, db => db.select({ id: meetingSessions.id }).from(meetingSessions).where(and(eq(meetingSessions.tenantId, tenantId), eq(meetingSessions.status, 'live'), sql`exists(select 1 from pulse.presentation_rounds r where r.tenant_id=${meetingSessions.tenantId} and r.session_id=${meetingSessions.id} and ((r.status='presenting' and r.presentation_deadline<=clock_timestamp()) or (r.status='evaluating' and r.evaluation_deadline<=clock_timestamp())))`)).orderBy(asc(meetingSessions.id)).limit(20));
    for (const { id } of due) {
      await this.database.tenant(tenantId, async db => {
        const rows = await db.select().from(meetingSessions).where(this.sessionWhere(tenantId, id)).for('update', { skipLocked: true });
        if (rows[0]) await this.advanceIn(db, rows[0]);
      });
    }
  }

  private async advanceIn(db: TenantDatabase, session: MeetingRecord): Promise<CurrentMeeting> {
    const rounds = await db.select().from(presentationRounds).where(and(eq(presentationRounds.tenantId, session.tenantId), eq(presentationRounds.sessionId, session.id))).orderBy(asc(presentationRounds.position));
    const current = { session, rounds, now: await this.databaseTime(db) };
    for (const change of new MeetingState(current.session, rounds).due(current.now)) {
      await db.update(presentationRounds).set(change.patch).where(this.roundWhere(session.tenantId, session.id, change.roundId));
      Object.assign(rounds.find(round => round.id === change.roundId)!, change.patch);
      await this.bump(db, current, change.event, undefined, change.roundId);
    }
    return current;
  }

  private async bump(db: TenantDatabase, current: CurrentMeeting, event: string, actorId?: string, roundId?: string) {
    current.session = (await db.update(meetingSessions).set({ revision: current.session.revision + 1 }).where(this.sessionWhere(current.session.tenantId, current.session.id)).returning())[0]!;
    await this.audit(db, current.session, event, actorId, roundId);
  }

  private async audit(db: TenantDatabase, session: MeetingRecord, event: string, actorId?: string, roundId?: string) {
    await db.insert(auditEvents).values({ tenantId: session.tenantId, actorId, subjectId: session.id, event, traceId: currentLogContext()?.traceId, details: { revision: session.revision, roundId } });
    await this.outbox.append(db, session.tenantId, session.id, session.revision, event);
  }

  private async databaseTime(db: TenantDatabase): Promise<Date> {
    const result = await db.execute<{ now: string }>(sql`select clock_timestamp() as now`);
    return new Date(result.rows[0]!.now);
  }

  private sessionWhere(tenantId: string, sessionId: string) { return and(eq(meetingSessions.tenantId, tenantId), eq(meetingSessions.id, sessionId)); }
  private roundWhere(tenantId: string, sessionId: string, roundId: string) { return and(eq(presentationRounds.tenantId, tenantId), eq(presentationRounds.sessionId, sessionId), eq(presentationRounds.id, roundId)); }

  private view(current: CurrentMeeting, principal: Principal) {
    return { ...current.session, serverTime: current.now, rounds: current.rounds.map(({ eligiblePeerIds, ...round }) => ({ ...round, canEvaluate: principal.role === 'peer' && current.session.status === 'live' && round.status === 'evaluating' && eligiblePeerIds.includes(principal.userId) })) };
  }
}
