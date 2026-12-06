import { Global, Inject, Injectable, Module, type LoggerService } from '@nestjs/common';
import { StructuredLogger, processLogSink } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';

@Injectable()
export class ApplicationLogger implements LoggerService {
  constructor(@Inject(StructuredLogger) readonly structured: StructuredLogger) {}

  log(message: unknown, context?: string): void {
    this.structured.info('framework.message', { message, context });
  }

  error(message: unknown, stack?: string, context?: string): void {
    this.structured.failure(message instanceof Error ? message : new Error('Framework failure'), { context });
  }

  warn(message: unknown, context?: string): void {
    this.structured.warn('framework.warning', { message, context });
  }

  debug(message: unknown, context?: string): void {
    this.structured.debug('framework.debug', { message, context });
  }

  verbose(message: unknown, context?: string): void {
    this.debug(message, context);
  }
}

@Global()
@Module({
  providers: [
    { provide: AppConfiguration, useFactory: () => new AppConfiguration() },
    { provide: StructuredLogger, inject: [AppConfiguration], useFactory: (config: AppConfiguration) => new StructuredLogger('peer-pulse-api', processLogSink, config.logLevel) },
    ApplicationLogger,
  ],
  exports: [AppConfiguration, StructuredLogger, ApplicationLogger],
})
export class LoggingModule {}
