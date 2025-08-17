import { Controller, Get, Module } from '@nestjs/common';
import type { HealthResponse } from '@peer-pulse/contracts';
import { LoggingModule } from './logging.js';

@Controller('api/health')
export class HealthController {
  @Get()
  health(): HealthResponse {
    return { status: 'ok', service: 'peer-pulse-api' };
  }
}

@Module({
  controllers: [HealthController],
  imports: [LoggingModule],
})
export class AppModule {}
