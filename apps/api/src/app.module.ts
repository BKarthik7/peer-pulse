import { Controller, Get, Inject, Module, RequestMethod, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import type { HealthResponse } from '@peer-pulse/contracts';
import { LoggingModule } from './logging.js';
import { ApiError, ApiExceptionFilter } from './errors.js';
import { RequestContextMiddleware } from './request-context.js';
import { DatabaseModule, DatabaseService } from './database.js';
import { AuthModule } from './auth.controller.js';
import { AuthorizationModule } from './authorization.js';
import { MembershipModule } from './membership.controller.js';
import { AcademicModule } from './class.controller.js';
import { json, raw } from 'express';
import { RosterModule } from './roster.controller.js';
import { ProjectModule } from './project.controller.js';
import { MeetingModule } from './meeting.controller.js';
import { WorkerModule } from './outbox.worker.js';
import { RealtimeModule } from './realtime.gateway.js';
import { MediaModule } from './media.controller.js';
import { MediaCapabilitiesModule } from './media-capabilities.controller.js';
import { EvaluationModule } from './evaluation.controller.js';
import { ResultsModule } from './results.controller.js';
import { TelemetryModule } from './telemetry.module.js';

@Controller('api/health')
export class HealthController {
  @Get()
  health(): HealthResponse {
    return { status: 'ok', service: 'peer-pulse-api' };
  }
}

@Controller('api/ready')
export class ReadinessController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}
  @Get()
  async ready() {
    try { await this.database.ready(); }
    catch (cause) { throw new ApiError('DEPENDENCY_UNAVAILABLE', 503, 'The application database is unavailable. Try again shortly.', { cause }); }
    return { status: 'ready', service: 'peer-pulse-api' };
  }
}

@Module({
  controllers: [HealthController, ReadinessController],
  imports: [LoggingModule, TelemetryModule, DatabaseModule, AuthModule, AuthorizationModule, MembershipModule, AcademicModule, RosterModule, ProjectModule, MeetingModule, WorkerModule, RealtimeModule, MediaModule, MediaCapabilitiesModule, EvaluationModule, ResultsModule],
  providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('{*path}');
    consumer.apply(raw({ type: ['application/webhook+json', 'application/json'], limit: '64kb' })).forRoutes({ path: 'api/media/webhook', method: RequestMethod.POST });
    consumer.apply(json({ limit: '1mb' })).forRoutes('{*path}');
  }
}
