import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { createLogContext, StructuredLogger, withLogContext } from '@peer-pulse/logging';
import type { NextFunction, Request, Response } from 'express';
import { TelemetryService } from './telemetry.service.js';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(@Inject(StructuredLogger) private readonly logger: StructuredLogger, @Inject(TelemetryService) private readonly telemetry: TelemetryService) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const span = this.telemetry.startRequest(request.get('traceparent'));
    const spanContext = span.spanContext();
    const context = { ...createLogContext(), traceId: spanContext.traceId, spanId: spanContext.spanId };
    const started = performance.now();
    response.setHeader('x-request-id', context.operationId);
    response.setHeader('x-trace-id', context.traceId);
    response.setHeader('traceparent', `00-${context.traceId}-${context.spanId}-${spanContext.traceFlags.toString(16).padStart(2, '0')}`);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('cache-control', 'no-store');
    withLogContext(context, () => this.telemetry.run(span, () => {
      let completed = false;
      const finish = (status: number) => {
        if (completed) return;
        completed = true;
        const seconds = (performance.now() - started) / 1000;
        this.telemetry.complete(span, request.method, request.route?.path, status, seconds);
        withLogContext({ ...context, ...response.locals.authLogContext }, () => {
          this.logger.info('http.completed', {
            method: request.method,
            route: request.route?.path ?? 'unmatched',
            statusCode: status,
            durationMs: Math.round(seconds * 100_000) / 100,
          });
        });
      };
      response.once('finish', () => finish(response.statusCode));
      response.once('close', () => finish(response.writableFinished ? response.statusCode : 0));
      next();
    }));
  }
}
