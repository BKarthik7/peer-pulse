import { Global, Inject, Injectable, Module, type LoggerService } from '@nestjs/common';
import { StructuredLogger, processLogSink } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';

@Injectable()
export class ApplicationLogger implements LoggerService {
  constructor(@Inject(StructuredLogger) readonly structured: StructuredLogger) {}

  log(_message: unknown, context?: string): void {
    this.structured.info('framework.message', this.fields(context));
  }

  error(message: unknown, stack?: string, context?: string): void {
    this.structured.failure(message instanceof Error ? message : new Error('Framework failure'), this.fields(context));
  }

  warn(_message: unknown, context?: string): void {
    this.structured.warn('framework.warning', this.fields(context));
  }

  debug(_message: unknown, context?: string): void {
    this.structured.debug('framework.debug', this.fields(context));
  }

  verbose(message: unknown, context?: string): void {
    this.debug(message, context);
  }

  private fields(context?: string): Record<string, unknown> {
    // Framework messages can embed a raw request or provider response. Preserve
    // source identity and hashed error references without copying that payload.
    return context && /^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/.test(context) ? { context } : {};
  }
}

@Global()
@Module({
  providers: [
    { provide: AppConfiguration, useFactory: () => new AppConfiguration() },
    { provide: StructuredLogger, inject: [AppConfiguration], useFactory: (config: AppConfiguration) => new StructuredLogger('peer-pulse-api', processLogSink, config.logLevel, config.sensitiveLogMessages) },
    ApplicationLogger,
  ],
  exports: [AppConfiguration, StructuredLogger, ApplicationLogger],
})
export class LoggingModule {}
