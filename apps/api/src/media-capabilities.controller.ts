import { Body, Controller, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { MediaModule } from './media.controller.js';
import { OutboxModule } from './outbox.module.js';
import { MediaCapabilitiesService } from './media-capabilities.service.js';
import { MediaCapabilitiesWorker } from './media-capabilities.worker.js';
import { parseInput, uuidSchema } from './validation.js';

@Controller('api/tenants/:tenantId/sessions/:sessionId/media/:connectionId/screen')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('sessions.join')
export class ScreenShareController {
  constructor(@Inject(MediaCapabilitiesService) private readonly screen: MediaCapabilitiesService) {}
  @Post()
  set(@Req() request: AuthenticatedRequest, @Param() params: unknown, @Body() input: unknown) {
    const { sessionId, connectionId } = parseInput(z.object({ sessionId: uuidSchema, connectionId: uuidSchema }), params);
    const { enabled } = parseInput(z.object({ enabled: z.boolean() }).strict(), input);
    return this.screen.set(request.authentication, sessionId, connectionId, enabled);
  }
}

@Module({ imports: [AuthorizationModule, MediaModule, OutboxModule], controllers: [ScreenShareController], providers: [MediaCapabilitiesService, MediaCapabilitiesWorker], exports: [MediaCapabilitiesService, MediaCapabilitiesWorker] })
export class MediaCapabilitiesModule {}
