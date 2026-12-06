import { Body, Controller, Delete, Get, HttpCode, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { AcademicModule } from './class.controller.js';
import { ProjectRepository } from './project.repository.js';
import { TeamRepository } from './team.repository.js';
import { ProjectService } from './project.service.js';
import { parseInput, uuidSchema } from './validation.js';

const projectInput = z.object({ id: uuidSchema, title: z.string().trim().min(1).max(200), description: z.string().trim().max(10_000).default(''), maxTeamSize: z.number().int().min(1).max(500) }).strict();
const teamInput = z.object({ id: uuidSchema, name: z.string().trim().min(1).max(120), memberIds: z.array(uuidSchema).max(500).optional() }).strict();
const teamPath = z.object({ projectId: uuidSchema, teamId: uuidSchema });

@Controller('api/tenants/:tenantId')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('sessions.join')
export class ProjectController {
  constructor(@Inject(ProjectService) private readonly service: ProjectService) {}

  @Get('classes/:classId/projects')
  list(@Req() request: AuthenticatedRequest, @Param('classId') id: string) {
    return this.service.list(request.authentication.principal, parseInput(uuidSchema, id));
  }

  @Post('classes/:classId/projects')
  @RequirePermission('classes.manage')
  create(@Req() request: AuthenticatedRequest, @Param('classId') id: string, @Body() input: unknown) {
    return this.service.create(request.authentication.principal, parseInput(uuidSchema, id), parseInput(projectInput, input));
  }

  @Get('projects/:projectId')
  get(@Req() request: AuthenticatedRequest, @Param('projectId') id: string) {
    return this.service.get(request.authentication.principal, parseInput(uuidSchema, id));
  }
}

@Controller('api/tenants/:tenantId/projects/:projectId/teams')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('teams.manage')
export class TeamController {
  constructor(@Inject(ProjectService) private readonly service: ProjectService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest, @Param('projectId') id: string) {
    return this.service.listTeams(request.authentication.principal, parseInput(uuidSchema, id));
  }

  @Post()
  create(@Req() request: AuthenticatedRequest, @Param('projectId') id: string, @Body() input: unknown) {
    return this.service.createTeam(request.authentication.principal, parseInput(uuidSchema, id), parseInput(teamInput, input));
  }

  @Post(':teamId/members')
  join(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { projectId, teamId } = parseInput(teamPath, params);
    const { userId } = parseInput(z.object({ userId: uuidSchema.optional() }).strict(), input);
    return this.service.join(request.authentication.principal, projectId, teamId, userId);
  }

  @Delete(':teamId/members/:userId')
  @HttpCode(204)
  leave(@Req() request: AuthenticatedRequest, @Param() params: unknown) {
    const { projectId, teamId, userId } = parseInput(teamPath.extend({ userId: uuidSchema }), params);
    return this.service.leave(request.authentication.principal, projectId, teamId, userId);
  }
}

@Module({ imports: [AuthorizationModule, AcademicModule], controllers: [ProjectController, TeamController], providers: [ProjectRepository, TeamRepository, ProjectService], exports: [ProjectRepository, TeamRepository] })
export class ProjectModule {}
