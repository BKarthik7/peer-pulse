import { Controller, Get, HttpCode, Inject, Req } from '@nestjs/common';
import type { Request } from 'express';
import { MediaGatewayService } from './media-gateway.service.js';

/** Reachable only by the private media proxy, using its separately provisioned secret. */
@Controller('internal/media/authorize')
export class MediaGatewayController {
  constructor(@Inject(MediaGatewayService) private readonly gateway: MediaGatewayService) {}
  @Get()
  @HttpCode(204)
  authorize(@Req() request: Request): Promise<void> {
    return this.gateway.authorize({
      secret: request.get('x-media-gateway-secret'), token: request.get('x-media-token'),
      cookie: request.get('cookie'), origin: request.get('x-media-origin'),
      path: request.get('x-media-path'), upgrade: request.get('x-media-upgrade'),
    });
  }
}
