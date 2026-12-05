import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { createLogContext, StructuredLogger, withLogContext } from '@peer-pulse/logging';
import type { NextFunction, Request, Response } from 'express';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(@Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const context = createLogContext(request.get('traceparent'));
    const started = performance.now();
    response.setHeader('x-request-id', context.operationId);
    response.setHeader('x-trace-id', context.traceId);
    response.setHeader('traceparent', `00-${context.traceId}-${context.spanId}-01`);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('cache-control', 'no-store');
    withLogContext(context, () => {
      response.once('finish', () => withLogContext({ ...context, ...response.locals.authLogContext }, () => {
        this.logger.info('http.completed', {
          method: request.method,
          route: request.route?.path ?? 'unmatched',
          statusCode: response.statusCode,
          durationMs: Math.round((performance.now() - started) * 100) / 100,
        });
      }));
      next();
    });
  }
}
