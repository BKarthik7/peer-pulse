import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { currentLogContext } from '@peer-pulse/logging';
import { DatabaseService, type TenantDatabase } from './database.js';
import { ProjectRepository } from './project.repository.js';
import { classEnrollments, teams, teamMembers } from './academic.schema.js';
import { auditEvents, identities, memberships } from './schema.js';
import { ApiError } from './errors.js';
import { hashToken } from './security.js';

export interface CreateTeam { id: string; name: string; memberIds: string[] }

@Injectable()
export class TeamRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService, @Inject(ProjectRepository) private readonly projects: ProjectRepository) {}

  list(principal: Principal, projectId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.projects.getIn(db, principal, projectId);
      return this.views(db, principal.tenantId, projectId);
    });
  }

  create(principal: Principal, projectId: string, input: CreateTeam) {
    return this.database.tenant(principal.tenantId, async db => {
      const project = await this.projects.getIn(db, principal, projectId, true);
      const memberIds = [...input.memberIds].sort();
      const creationHash = hashToken(JSON.stringify({ name: input.name, memberIds }));
      const existing = await db.select().from(teams).where(this.teamWhere(principal.tenantId, projectId, input.id));
      if (existing[0]) {
        if (existing[0].createdBy !== principal.userId || existing[0].creationHash !== creationHash) throw new ApiError('CREATE_CONFLICT', 409, 'This team identifier belongs to a different creation request.');
        return (await this.views(db, principal.tenantId, projectId, input.id))[0]!;
      }
      if (memberIds.length > project.maxTeamSize) throw new ApiError('TEAM_FULL', 409, 'The team exceeds the configured member limit.');
      const duplicateName = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.tenantId, principal.tenantId), eq(teams.projectId, projectId), eq(teams.name, input.name)));
      if (duplicateName.length) throw new ApiError('TEAM_NAME_TAKEN', 409, 'Choose another team name in this project.');
      await this.requireEligible(db, principal.tenantId, project.classId, memberIds);
      if (memberIds.length) {
        const assigned = await db.select({ userId: teamMembers.userId }).from(teamMembers).where(and(eq(teamMembers.tenantId, principal.tenantId), eq(teamMembers.projectId, projectId), inArray(teamMembers.userId, memberIds)));
        if (assigned.length) throw new ApiError('ALREADY_IN_TEAM', 409, 'A selected student already belongs to a team in this project.');
      }
      await db.insert(teams).values({ tenantId: principal.tenantId, projectId, id: input.id, name: input.name, creationHash, createdBy: principal.userId });
      if (memberIds.length) await db.insert(teamMembers).values(memberIds.map(userId => ({ tenantId: principal.tenantId, projectId, classId: project.classId, teamId: input.id, userId })));
      await this.audit(db, principal, input.id, 'team.created', { projectId, memberIds });
      return (await this.views(db, principal.tenantId, projectId, input.id))[0]!;
    });
  }

  join(principal: Principal, projectId: string, teamId: string, userId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      const project = await this.projects.getIn(db, principal, projectId, true);
      await this.requireTeam(db, principal.tenantId, projectId, teamId);
      await this.requireEligible(db, principal.tenantId, project.classId, [userId]);
      const assigned = await db.select().from(teamMembers).where(and(eq(teamMembers.tenantId, principal.tenantId), eq(teamMembers.projectId, projectId), eq(teamMembers.userId, userId)));
      if (assigned[0]?.teamId === teamId) return (await this.views(db, principal.tenantId, projectId, teamId))[0]!;
      if (assigned.length) throw new ApiError('ALREADY_IN_TEAM', 409, 'This student already belongs to a team in this project.');
      const current = await db.select({ userId: teamMembers.userId }).from(teamMembers).where(and(eq(teamMembers.tenantId, principal.tenantId), eq(teamMembers.projectId, projectId), eq(teamMembers.teamId, teamId)));
      if (current.length >= project.maxTeamSize) throw new ApiError('TEAM_FULL', 409, 'The team has reached its configured member limit.');
      await db.insert(teamMembers).values({ tenantId: principal.tenantId, projectId, classId: project.classId, teamId, userId });
      await this.audit(db, principal, teamId, 'team.member_joined', { projectId, userId });
      return (await this.views(db, principal.tenantId, projectId, teamId))[0]!;
    });
  }

  leave(principal: Principal, projectId: string, teamId: string, userId: string) {
    return this.database.tenant(principal.tenantId, async db => {
      await this.projects.getIn(db, principal, projectId, true);
      await this.requireTeam(db, principal.tenantId, projectId, teamId);
      const deleted = await db.delete(teamMembers).where(and(eq(teamMembers.tenantId, principal.tenantId), eq(teamMembers.projectId, projectId), eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId))).returning();
      if (deleted.length) await this.audit(db, principal, teamId, 'team.member_left', { projectId, userId });
    });
  }

  private async requireEligible(db: TenantDatabase, tenantId: string, classId: string, userIds: string[]) {
    if (!userIds.length) return;
    const eligible = await db.select({ userId: memberships.userId }).from(memberships).innerJoin(classEnrollments, and(eq(classEnrollments.tenantId, memberships.tenantId), eq(classEnrollments.userId, memberships.userId), eq(classEnrollments.classId, classId))).where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'peer'), eq(memberships.active, true), inArray(memberships.userId, userIds))).orderBy(asc(memberships.userId)).for('share');
    if (eligible.length !== userIds.length) throw new ApiError('ENROLLED_PEER_REQUIRED', 400, 'Every member must be an active peer enrolled in this class.');
  }

  private async requireTeam(db: TenantDatabase, tenantId: string, projectId: string, teamId: string) {
    const rows = await db.select({ id: teams.id }).from(teams).where(this.teamWhere(tenantId, projectId, teamId));
    if (!rows.length) throw new ApiError('TEAM_NOT_FOUND', 404, 'The team was not found.');
  }

  private teamWhere(tenantId: string, projectId: string, teamId?: string) {
    return and(eq(teams.tenantId, tenantId), eq(teams.projectId, projectId), teamId ? eq(teams.id, teamId) : undefined);
  }

  private async views(db: TenantDatabase, tenantId: string, projectId: string, teamId?: string) {
    const rows = await db.select({ id: teams.id, projectId: teams.projectId, name: teams.name, createdBy: teams.createdBy, createdAt: teams.createdAt }).from(teams).where(this.teamWhere(tenantId, projectId, teamId)).orderBy(asc(teams.name), asc(teams.id));
    const members = await db.select({ teamId: teamMembers.teamId, userId: teamMembers.userId, displayName: identities.displayName, active: memberships.active }).from(teamMembers).innerJoin(identities, eq(identities.id, teamMembers.userId)).innerJoin(memberships, and(eq(memberships.tenantId, teamMembers.tenantId), eq(memberships.userId, teamMembers.userId))).where(and(eq(teamMembers.tenantId, tenantId), eq(teamMembers.projectId, projectId), teamId ? eq(teamMembers.teamId, teamId) : undefined)).orderBy(asc(identities.displayName), asc(teamMembers.userId));
    const grouped = new Map<string, { userId: string; displayName: string; active: boolean }[]>();
    for (const { teamId: id, ...member } of members) {
      const group = grouped.get(id) ?? [];
      group.push(member);
      grouped.set(id, group);
    }
    return rows.map(row => ({ ...row, members: grouped.get(row.id) ?? [] }));
  }

  private audit(db: TenantDatabase, principal: Principal, teamId: string, event: string, details: Record<string, unknown>) {
    return db.insert(auditEvents).values({ tenantId: principal.tenantId, actorId: principal.userId, subjectId: teamId, event, traceId: currentLogContext()?.traceId, details });
  }
}
