import { Controller, Get, Global, Inject, Module, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppConfiguration } from './configuration.js';
import { ApiError } from './errors.js';
import { TelemetryService } from './telemetry.service.js';

@Controller('internal/metrics')
export class MetricsController {
  constructor(@Inject(TelemetryService) private readonly telemetry: TelemetryService) {}
  @Get()
  async scrape(@Req() request: Request, @Res() response: Response): Promise<void> {
    if (!this.telemetry.authorized(request.get('authorization'))) throw new ApiError('FORBIDDEN', 403, 'Metrics access is restricted.');
    response.type(this.telemetry.contentType).send(await this.telemetry.metrics());
  }
}

@Global()
@Module({
  controllers: [MetricsController],
  providers: [{ provide: TelemetryService, inject: [AppConfiguration], useFactory: (config: AppConfiguration) => new TelemetryService(Object.freeze({ endpoint: config.telemetryEndpoint, secret: config.telemetrySecret, sampleRatio: config.telemetrySampleRatio })) }],
  exports: [TelemetryService],
})
export class TelemetryModule {}
