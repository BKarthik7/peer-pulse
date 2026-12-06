import { Body, Controller, Get, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { ProjectModule } from './project.controller.js';
import { MeetingRepository } from './meeting.repository.js';
import { MeetingService } from './meeting.service.js';
import { parseInput, uuidSchema } from './validation.js';
import { OutboxModule } from './outbox.module.js';
import { RubricModule } from './rubric.controller.js';

const revision = z.number().int().min(0).max(2_147_483_646);
const createInput = z.object({ id: uuidSchema, title: z.string().trim().min(1).max(200) }).strict();
const commandInput = z.object({ expectedRevision: revision, action: z.enum(['open_lobby', 'start_live', 'close']) }).strict();
const queueInput = z.object({ expectedRevision: revision, id: uuidSchema, teamId: uuidSchema, presentationSeconds: z.number().int().min(30).max(3600), evaluationSeconds: z.number().int().min(30).max(1800) }).strict();
const roundInput = z.object({ expectedRevision: revision, action: z.enum(['start', 'open_evaluation', 'complete']) }).strict();

@Controller('api/tenants/:tenantId')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('sessions.host')
export class MeetingController {
  constructor(@Inject(MeetingService) private readonly service: MeetingService) {}

  @Get('projects/:projectId/sessions')
  @RequirePermission('sessions.join')
  list(@Req() request: AuthenticatedRequest, @Param('projectId') id: string) {
    return this.service.list(request.authentication.principal, parseInput(uuidSchema, id));
  }

  @Post('projects/:projectId/sessions')
  create(@Req() request: AuthenticatedRequest, @Param('projectId') id: string, @Body() input: unknown) {
    return this.service.create(request.authentication.principal, parseInput(uuidSchema, id), parseInput(createInput, input));
  }

  @Get('sessions/:sessionId')
  @RequirePermission('sessions.join')
  snapshot(@Req() request: AuthenticatedRequest, @Param('sessionId') id: string) {
    return this.service.snapshot(request.authentication.principal, parseInput(uuidSchema, id));
  }

  @Post('sessions/:sessionId/commands')
  command(@Req() request: AuthenticatedRequest, @Param('sessionId') id: string, @Body() input: unknown) {
    const command = parseInput(commandInput, input);
    return this.service.command(request.authentication.principal, parseInput(uuidSchema, id), command.expectedRevision, command.action);
  }

  @Post('sessions/:sessionId/rounds')
  queue(@Req() request: AuthenticatedRequest, @Param('sessionId') id: string, @Body() input: unknown) {
    return this.service.queue(request.authentication.principal, parseInput(uuidSchema, id), parseInput(queueInput, input));
  }

  @Post('sessions/:sessionId/rounds/:roundId/commands')
  roundCommand(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, roundId } = parseInput(z.object({ sessionId: uuidSchema, roundId: uuidSchema }), params);
    const command = parseInput(roundInput, input);
    return this.service.roundCommand(request.authentication.principal, sessionId, roundId, command.expectedRevision, command.action);
  }
}

@Module({ imports: [AuthorizationModule, ProjectModule, OutboxModule, RubricModule], controllers: [MeetingController], providers: [MeetingRepository, MeetingService], exports: [MeetingRepository, MeetingService] })
export class MeetingModule {}
