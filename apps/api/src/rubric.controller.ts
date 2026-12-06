import { Body, Controller, Get, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, AuthorizationPolicy, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { ProjectModule } from './project.controller.js';
import { RubricRepository } from './rubric.repository.js';
import { Rubric, rubricDefinitionSchema } from './rubric-definition.js';
import { parseInput, uuidSchema } from './validation.js';

const publication = z.object({ id: uuidSchema, expectedVersion: z.number().int().min(0).max(2_147_483_646), definition: rubricDefinitionSchema }).strict();

@Controller('api/tenants/:tenantId')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('sessions.join')
export class RubricController {
  constructor(@Inject(RubricRepository) private readonly rubrics: RubricRepository, @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy) {}

  @Get('projects/:projectId/rubrics')
  list(@Req() request: AuthenticatedRequest, @Param('projectId') id: string) {
    return this.rubrics.list(request.authentication.principal, parseInput(uuidSchema, id));
  }

  @Post('projects/:projectId/rubrics')
  @RequirePermission('sessions.host')
  publish(@Req() request: AuthenticatedRequest, @Param('projectId') id: string, @Body() input: unknown) {
    const principal = request.authentication.principal;
    this.policy.require(principal, 'sessions.host');
    const value = parseInput(publication, input);
    return this.rubrics.publish(principal, parseInput(uuidSchema, id), value.id, new Rubric(value.definition), value.expectedVersion);
  }

  @Get('sessions/:sessionId/rounds/:roundId/rubric')
  round(@Req() request: AuthenticatedRequest, @Param() params: unknown) {
    const { sessionId, roundId } = parseInput(z.object({ sessionId: uuidSchema, roundId: uuidSchema }), params);
    return this.rubrics.round(request.authentication.principal, sessionId, roundId);
  }
}

@Module({ imports: [AuthorizationModule, ProjectModule], controllers: [RubricController], providers: [RubricRepository], exports: [RubricRepository] })
export class RubricModule {}
