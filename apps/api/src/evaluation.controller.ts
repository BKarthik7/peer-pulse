import { Body, Controller, Get, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { ProjectModule } from './project.controller.js';
import { EvaluationRepository } from './evaluation.repository.js';
import { evaluationInput } from './evaluation-answers.js';
import { parseInput, uuidSchema } from './validation.js';

const path = z.object({ sessionId: uuidSchema, roundId: uuidSchema });

@Controller('api/tenants/:tenantId/sessions/:sessionId/rounds/:roundId/evaluation')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('evaluations.submit')
export class EvaluationController {
  constructor(@Inject(EvaluationRepository) private readonly evaluations: EvaluationRepository) {}

  @Get()
  own(@Req() request: AuthenticatedRequest, @Param() params: unknown) {
    const { sessionId, roundId } = parseInput(path, params);
    return this.evaluations.own(request.authentication.principal, sessionId, roundId);
  }

  @Post()
  submit(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, roundId } = parseInput(path, params);
    return this.evaluations.submit(request.authentication.principal, sessionId, roundId, parseInput(evaluationInput, input));
  }
}

@Module({ imports: [AuthorizationModule, ProjectModule], controllers: [EvaluationController], providers: [EvaluationRepository] })
export class EvaluationModule {}
