import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BoundedLogSink } from './bounded-sink.js';

export { BoundedLogSink } from './bounded-sink.js';
export const processLogSink = new BoundedLogSink(process.stdout);

export interface LogContext {
  traceId: string;
  spanId: string;
  operationId: string;
  tenantId?: string;
  connectionId?: string;
  actorHash?: string;
}

export interface LogSink {
  write(line: string): unknown;
}

export interface ErrorReference {
  errorId: string;
  fingerprint: string;
}

type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const weights: Record<string, number> = { trace: 0, debug: 10, info: 20, warn: 30, error: 40, fatal: 50, silent: 100 };
const contexts = new AsyncLocalStorage<LogContext>();
const sensitiveKey = /password|secret|token|authorization|cookie|sdp|candidate|email|feedback|responses|answers|comments/i;

export function createLogContext(traceparent?: string): LogContext {
  const match = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/.exec(traceparent ?? '');
  const valid = match && match[1] !== '0'.repeat(32) && match[2] !== '0'.repeat(16);
  return {
    traceId: valid ? match[1]! : randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    operationId: randomUUID(),
  };
}

export function withLogContext<T>(context: LogContext, operation: () => T): T {
  return contexts.run(Object.freeze({ ...context }), operation);
}

export function currentLogContext(): Readonly<LogContext> | undefined {
  return contexts.getStore();
}

function sanitize(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (depth > 8) return '[Depth limit]';
  if (typeof value === 'string') return value.slice(0, 2048);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitize(item, seen, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key, sensitiveKey.test(key) ? '[REDACTED]' : sanitize(entry, seen, depth + 1),
  ]));
}

/** One logger per process, with request context carried by AsyncLocalStorage. */
export class StructuredLogger {
  constructor(
    private readonly service: string,
    private readonly sink: LogSink = processLogSink,
    private readonly minimumLevel = 'info',
    private readonly sensitiveMessages = false,
  ) {}

  debug(event: string, fields: Record<string, unknown> = {}): void {
    this.write('debug', event, fields);
  }

  info(event: string, fields: Record<string, unknown> = {}): void {
    this.write('info', event, fields);
  }

  warn(event: string, fields: Record<string, unknown> = {}): void {
    this.write('warn', event, fields);
  }

  failure(error: unknown, fields: Record<string, unknown> = {}): ErrorReference {
    const exception = error instanceof Error ? error : new Error('Unknown failure');
    const stackFrames = (exception.stack ?? '').split('\n').filter(line => /^\s+at /.test(line)).join('\n');
    const failureSite = /\b((?:apps\/api|packages\/[A-Za-z0-9_-]+)\/(?:src|dist)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:[.-][A-Za-z0-9_-]+)*\.[cm]?[jt]s:\d{1,6}:\d{1,4})\b/.exec(stackFrames)?.[1];
    const code = 'code' in exception && typeof exception.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(exception.code)
      ? exception.code : 'INTERNAL_ERROR';
    const fingerprint = createHash('sha256').update(`${code}\n${exception.name}\n${stackFrames}`).digest('hex').slice(0, 24);
    const reference = { errorId: randomUUID(), fingerprint };
    this.write('error', 'application.failure', {
      ...fields, ...reference, code, errorType: exception.name, stackFrames, failureSite,
      ...(this.sensitiveMessages ? { diagnosticMessage: exception.message } : {}),
    });
    return reference;
  }

  private write(level: LogLevel, event: string, fields: Record<string, unknown>): void {
    if (weights[level]! < (weights[this.minimumLevel] ?? weights.info!)) return;
    try {
      this.sink.write(JSON.stringify({
        '@timestamp': new Date().toISOString(),
        ...sanitize(fields) as Record<string, unknown>,
        ...currentLogContext(),
        service: this.service,
        level,
        event,
      }) + '\n');
    } catch {
      // A failed telemetry sink must preserve the application operation.
    }
  }
}
