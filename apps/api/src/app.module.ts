import { Controller, Get, Module } from '@nestjs/common';
import type { HealthResponse } from '@peer-pulse/contracts';
import { AppConfiguration } from './configuration.js';

@Controller('api/health')
export class HealthController {
  @Get()
  health(): HealthResponse {
    return { status: 'ok', service: 'peer-pulse-api' };
  }
}

@Module({
  controllers: [HealthController],
  providers: [{ provide: AppConfiguration, useFactory: () => new AppConfiguration() }],
})
export class AppModule {}
