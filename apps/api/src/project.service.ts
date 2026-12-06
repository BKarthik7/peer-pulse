import { Inject, Injectable } from '@nestjs/common';
import type { Principal } from '@peer-pulse/contracts';
import { AuthorizationPolicy } from './authorization.js';
import { ProjectRepository, type CreateProject } from './project.repository.js';
import { TeamRepository, type CreateTeam } from './team.repository.js';
import { ApiError } from './errors.js';

@Injectable()
export class ProjectService {
  constructor(@Inject(ProjectRepository) private readonly projects: ProjectRepository, @Inject(TeamRepository) private readonly teams: TeamRepository, @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy) {}

  list(principal: Principal, classId: string) {
    this.policy.require(principal, 'sessions.join');
    return this.projects.list(principal, classId);
  }

  get(principal: Principal, projectId: string) {
    this.policy.require(principal, 'sessions.join');
    return this.projects.get(principal, projectId);
  }

  create(principal: Principal, classId: string, input: CreateProject) {
    this.policy.require(principal, 'classes.manage');
    return this.projects.create(principal, classId, input);
  }

  listTeams(principal: Principal, projectId: string) {
    this.policy.require(principal, 'teams.manage');
    return this.teams.list(principal, projectId);
  }

  createTeam(principal: Principal, projectId: string, input: Omit<CreateTeam, 'memberIds'> & { memberIds?: string[] }) {
    this.policy.require(principal, 'teams.manage');
    const memberIds = input.memberIds ?? (principal.role === 'peer' ? [principal.userId] : []);
    if (new Set(memberIds).size !== memberIds.length) throw new ApiError('DUPLICATE_MEMBER', 400, 'Select each student only once.');
    if (principal.role === 'peer' && (memberIds.length !== 1 || memberIds[0] !== principal.userId)) throw new ApiError('FORBIDDEN', 403, 'Peers can create teams with themselves and let classmates join.');
    return this.teams.create(principal, projectId, { ...input, memberIds });
  }

  join(principal: Principal, projectId: string, teamId: string, userId = principal.userId) {
    this.requireMemberAction(principal, userId);
    return this.teams.join(principal, projectId, teamId, userId);
  }

  leave(principal: Principal, projectId: string, teamId: string, userId: string) {
    this.requireMemberAction(principal, userId);
    return this.teams.leave(principal, projectId, teamId, userId);
  }

  private requireMemberAction(principal: Principal, userId: string) {
    this.policy.require(principal, 'teams.manage');
    if (principal.role === 'peer' && userId !== principal.userId) throw new ApiError('FORBIDDEN', 403, 'Peers can change only their own team membership.');
  }
}
