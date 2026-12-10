import { Body, Controller, Headers, HttpCode, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, PermissionGuard, RequirePermission, TenantAuthGuard, type AuthenticatedRequest } from './authorization.js';
import { ProjectModule } from './project.controller.js';
import { MeetingModule } from './meeting.controller.js';
import { OutboxModule } from './outbox.module.js';
import { MediaControl } from './media-control.js';
import { MediaRepository } from './media.repository.js';
import { MediaService } from './media.service.js';
import { MediaWorker } from './media.worker.js';
import { parseInput, uuidSchema } from './validation.js';
import { ApiError } from './errors.js';
import { MediaGatewayController } from './media-gateway.controller.js';
import { MediaGatewayService } from './media-gateway.service.js';
import { MediaGatewayRepository } from './media-gateway.repository.js';
import { MediaInventoryService } from './media-inventory.service.js';
import { MediaRemovalService } from './media-removal.service.js';

@Controller('api/tenants/:tenantId/sessions/:sessionId/media')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('sessions.join')
export class MediaController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}

  @Post('access')
  access(@Req() request: AuthenticatedRequest, @Param('sessionId') id: string, @Body() input: unknown) {
    const body = parseInput(z.object({ connectionId: uuidSchema }).strict(), input);
    return this.media.access(request.authentication, parseInput(uuidSchema, id), body.connectionId);
  }
}

@Controller('api/media/webhook')
export class MediaWebhookController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}

  @Post()
  @HttpCode(202)
  async receive(@Body() body: unknown, @Headers('authorization') authorization?: string): Promise<void> {
    if (!Buffer.isBuffer(body)) throw new ApiError('WEBHOOK_INVALID', 415, 'The media webhook needs an unmodified JSON body.');
    await this.media.webhook(body, authorization);
  }
}

@Module({ imports: [AuthorizationModule, ProjectModule, MeetingModule, OutboxModule], controllers: [MediaController, MediaWebhookController, MediaGatewayController], providers: [MediaControl, MediaRepository, MediaService, MediaWorker, MediaGatewayService, MediaGatewayRepository, MediaInventoryService, MediaRemovalService], exports: [MediaService, MediaControl, MediaRepository, MediaWorker] })
export class MediaModule {}
