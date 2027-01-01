import { Catch, HttpException, Inject, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { StructuredLogger, currentLogContext, createLogContext } from '@peer-pulse/logging';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { AppConfiguration } from './configuration.js';

export class ApiError extends Error {
  constructor(readonly code: string, readonly status: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApiError';
  }
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(@Inject(StructuredLogger) private readonly logger: StructuredLogger, @Inject(AppConfiguration) private readonly config: AppConfiguration) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred. Use the error reference when reporting this problem.';
    if (error instanceof ApiError) {
      status = error.status;
      code = error.code;
      message = error.message;
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      code = status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST';
      message = status === 404 ? 'The requested resource was not found.' : 'The request could not be processed.';
    } else if (error instanceof Error && 'type' in error && error.type === 'entity.too.large') {
      status = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'The request exceeds the upload limit for this endpoint.';
    }
    const cause = error instanceof ApiError && error.cause !== undefined ? error.cause : error;
    const errorId = status >= 500 ? this.logger.failure(cause, { ...response.locals.authLogContext, statusCode: status }).errorId : randomUUID();
    if (status < 500) this.logger.warn('request.rejected', {
      ...response.locals.authLogContext, statusCode: status, code, errorId,
      ...(this.config.sensitiveLogMessages && error instanceof Error ? { diagnosticMessage: error.message } : {}),
    });
    response.status(status).json({
      error: { code, message, errorId, traceId: (currentLogContext() ?? createLogContext()).traceId },
    });
  }
}
