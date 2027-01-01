import { Global, Inject, Injectable, Module, type LoggerService } from '@nestjs/common';
import { StructuredLogger, processLogSink } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';

@Injectable()
export class ApplicationLogger implements LoggerService {
  constructor(@Inject(StructuredLogger) readonly structured: StructuredLogger, @Inject(AppConfiguration) private readonly config: AppConfiguration = new AppConfiguration()) {}

  log(message: unknown, context?: string): void {
    this.structured.info('framework.message', this.fields(context, message));
  }

  error(message: unknown, stack?: string, context?: string): void {
    this.structured.failure(message instanceof Error ? message : new Error(this.config.sensitiveLogMessages ? String(message) : 'Framework failure'), this.fields(context));
  }

  warn(message: unknown, context?: string): void {
    this.structured.warn('framework.warning', this.fields(context, message));
  }

  debug(message: unknown, context?: string): void {
    this.structured.debug('framework.debug', this.fields(context, message));
  }

  verbose(message: unknown, context?: string): void {
    this.debug(message, context);
  }

  private fields(context?: string, message?: unknown): Record<string, unknown> {
    // Framework messages can embed a raw request or provider response. Preserve
    // source identity and hashed error references without copying that payload.
    const fields = context && /^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/.test(context) ? { context } : {};
    return this.config.sensitiveLogMessages && message !== undefined ? { ...fields, diagnosticMessage: String(message) } : fields;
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
