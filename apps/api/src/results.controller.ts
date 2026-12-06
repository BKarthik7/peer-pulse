import { Controller, Get, Inject, Module, Param, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { StructuredLogger } from '@peer-pulse/logging';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { ProjectModule } from './project.controller.js';
import { ResultsRepository } from './results.repository.js';
import { parseInput, uuidSchema } from './validation.js';
import { writeCsvChunk } from './csv-stream.js';

const path = z.object({ sessionId: uuidSchema, roundId: uuidSchema });
const pagination = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), after: uuidSchema.optional() }).strict();

@Controller('api/tenants/:tenantId/sessions/:sessionId/rounds/:roundId')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('results.read')
export class ResultsController {
  constructor(@Inject(ResultsRepository) private readonly results: ResultsRepository, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  @Get('results')
  get(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    const { sessionId, roundId } = parseInput(path, params);
    const { limit, after } = parseInput(pagination, query);
    response.setHeader('Cache-Control', 'private, no-store');
    return this.results.get(request.authentication.principal, sessionId, roundId, limit, after);
  }

  @Get('results.csv')
  async csv(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Res() response: Response) {
    const { sessionId, roundId } = parseInput(path, params);
    try {
      await this.results.export(request.authentication.principal, sessionId, roundId, async chunk => {
        if (!response.headersSent) {
          response.setHeader('Content-Type', 'text/csv; charset=utf-8');
          response.setHeader('Content-Disposition', `attachment; filename="evaluation-${roundId}.csv"`);
          response.setHeader('Cache-Control', 'private, no-store');
          response.setHeader('X-Content-Type-Options', 'nosniff');
        }
        await writeCsvChunk(response, chunk);
      });
      response.end();
    } catch (error) {
      if (response.headersSent || response.destroyed) {
        this.logger.failure(error, { operation: 'results.export', roundId });
        response.destroy();
        return;
      }
      response.removeHeader('Content-Disposition');
      response.removeHeader('Content-Type');
      throw error;
    }
  }
}

@Module({ imports: [AuthorizationModule, ProjectModule], controllers: [ResultsController], providers: [ResultsRepository], exports: [ResultsRepository] })
export class ResultsModule {}
