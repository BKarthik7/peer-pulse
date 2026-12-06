import { Body, Controller, Get, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { MediaModule } from './media.controller.js';
import { OutboxModule } from './outbox.module.js';
import { ProjectModule } from './project.controller.js';
import { MediaCapabilitiesService } from './media-capabilities.service.js';
import { MediaCapabilitiesWorker } from './media-capabilities.worker.js';
import { parseInput, uuidSchema } from './validation.js';

@Controller('api/tenants/:tenantId/sessions/:sessionId/media')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('sessions.join')
export class MediaCapabilitiesController {
  constructor(@Inject(MediaCapabilitiesService) private readonly capabilities: MediaCapabilitiesService) {}
  @Post(':connectionId/screen')
  set(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, connectionId } = parseInput(z.object({ sessionId: uuidSchema, connectionId: uuidSchema }), params);
    const { enabled } = parseInput(z.object({ enabled: z.boolean() }).strict(), input);
    return this.capabilities.screen(request.authentication, sessionId, connectionId, enabled);
  }

  @Post(':connectionId/stage')
  stage(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, connectionId } = parseInput(z.object({ sessionId: uuidSchema, connectionId: uuidSchema }), params);
    const { enabled } = parseInput(z.object({ enabled: z.boolean() }).strict(), input);
    return this.capabilities.stage(request.authentication, sessionId, connectionId, enabled);
  }

  @Post(':connectionId/screen/resume')
  resume(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, connectionId } = parseInput(z.object({ sessionId: uuidSchema, connectionId: uuidSchema }), params);
    const { leaseId } = parseInput(z.object({ leaseId: uuidSchema }).strict(), input);
    return this.capabilities.resumeScreen(request.authentication, sessionId, connectionId, leaseId);
  }

  @Post('stage/:connectionId')
  @RequirePermission('sessions.host')
  manage(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, connectionId } = parseInput(z.object({ sessionId: uuidSchema, connectionId: uuidSchema }), params);
    const { enabled } = parseInput(z.object({ enabled: z.boolean() }).strict(), input);
    return this.capabilities.stage(request.authentication, sessionId, connectionId, enabled, true);
  }

  @Post('screen-owner')
  @RequirePermission('sessions.host')
  handoff(@Req() request: AuthenticatedRequest, @Param('sessionId') id: string, @Body() input: unknown) {
    const { connectionId } = parseInput(z.object({ connectionId: uuidSchema.nullable() }).strict(), input);
    return this.capabilities.handoff(request.authentication, parseInput(uuidSchema, id), connectionId);
  }

  @Post(':connectionId/heartbeat')
  heartbeat(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, connectionId } = parseInput(z.object({ sessionId: uuidSchema, connectionId: uuidSchema }), params);
    const { leaseId, screen } = parseInput(z.object({ leaseId: uuidSchema, screen: z.boolean().default(false) }).strict(), input);
    return this.capabilities.heartbeat(request.authentication, sessionId, connectionId, leaseId, screen);
  }

  @Get('state')
  state(@Req() request: AuthenticatedRequest, @Param('sessionId') id: string) {
    return this.capabilities.state(request.authentication.principal, parseInput(uuidSchema, id));
  }
}

@Module({ imports: [AuthorizationModule, MediaModule, OutboxModule, ProjectModule], controllers: [MediaCapabilitiesController], providers: [MediaCapabilitiesService, MediaCapabilitiesWorker], exports: [MediaCapabilitiesService, MediaCapabilitiesWorker] })
export class MediaCapabilitiesModule {}
