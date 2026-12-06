import { timingSafeEqual } from 'node:crypto';
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { AlwaysOffSampler, BatchSpanProcessor, TraceIdRatioBasedSampler, TracerProvider, type SpanProcessor } from '@opentelemetry/sdk-trace';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';
import { currentLogContext, processLogSink, withLogContext } from '@peer-pulse/logging';

export interface TelemetryOptions {
  endpoint?: string;
  secret?: string;
  sampleRatio?: number;
}

/** One bounded, self-hosted telemetry pipeline per application process. */
export class TelemetryService {
  private readonly contexts = new AsyncLocalStorageContextManager().enable();
  private readonly provider: TracerProvider;
  private readonly registry = new Registry();
  private readonly routes = new Set<string>();
  private readonly requests: Counter<'method' | 'route' | 'status_class'>;
  private readonly duration: Histogram<'method' | 'route'>;

  constructor(private readonly options: Readonly<TelemetryOptions>, processor?: SpanProcessor) {
    const processors = processor ? [processor] : options.endpoint ? [new BatchSpanProcessor({
      exporter: new OTLPTraceExporter({
        url: options.endpoint,
        headers: options.secret ? { Authorization: `Basic ${Buffer.from(`pulse:${options.secret}`).toString('base64')}` } : {},
        timeoutMillis: 2000,
        concurrencyLimit: 1,
      }),
      maxQueueSize: 1024,
      maxExportBatchSize: 128,
      scheduledDelayMillis: 1000,
      exportTimeoutMillis: 3000,
    })] : [];
    this.provider = new TracerProvider({
      resource: resourceFromAttributes({ 'service.name': 'peer-pulse-api' }),
      sampler: processors.length ? new TraceIdRatioBasedSampler(options.sampleRatio ?? 0.25) : new AlwaysOffSampler(),
      spanLimits: { attributeCountLimit: 16, attributeValueLengthLimit: 160, eventCountLimit: 0, linkCountLimit: 0 },
      spanProcessors: processors,
    });
    this.requests = new Counter({ name: 'peer_pulse_http_requests_total', help: 'Completed HTTP requests.', labelNames: ['method', 'route', 'status_class'], registers: [this.registry] });
    this.duration = new Histogram({ name: 'peer_pulse_http_duration_seconds', help: 'HTTP request latency.', labelNames: ['method', 'route'], buckets: [0.005, 0.025, 0.1, 0.5, 1, 5, 15], registers: [this.registry] });
    new Gauge({ name: 'peer_pulse_log_queued_bytes', help: 'Bytes waiting behind stdout backpressure.', registers: [this.registry], collect() { this.set(processLogSink.statistics.queuedBytes); } });
    new Gauge({ name: 'peer_pulse_log_dropped_records', help: 'Cumulative records dropped by the bounded process log sink.', registers: [this.registry], collect() { this.set(processLogSink.statistics.droppedRecords); } });
    collectDefaultMetrics({ register: this.registry, prefix: 'peer_pulse_' });
  }

  startRequest(traceparent?: string): Span {
    const parent = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/.exec(traceparent ?? '');
    const remote = parent && parent[1] !== '0'.repeat(32) && parent[2] !== '0'.repeat(16)
      ? trace.setSpanContext(ROOT_CONTEXT, { traceId: parent[1]!, spanId: parent[2]!, traceFlags: Number.parseInt(parent[3]!, 16) & 1, isRemote: true }) : ROOT_CONTEXT;
    return this.provider.getTracer('peer-pulse-http').startSpan('HTTP', { kind: SpanKind.SERVER }, remote);
  }

  run<T>(span: Span, operation: () => T): T {
    const log = currentLogContext();
    const { traceId, spanId } = span.spanContext();
    return this.contexts.with(trace.setSpan(this.contexts.active(), span), () =>
      log ? withLogContext({ ...log, traceId, spanId }, operation) : operation());
  }

  async database<T>(operation: () => Promise<T>): Promise<T> {
    const span = this.provider.getTracer('peer-pulse-database').startSpan('postgresql.transaction', {
      kind: SpanKind.CLIENT, attributes: { 'db.system.name': 'postgresql' },
    }, this.contexts.active());
    try { return await this.run(span, operation); }
    catch (error) { span.setStatus({ code: SpanStatusCode.ERROR }); throw error; }
    finally { span.end(); }
  }

  complete(span: Span, method: string, template: unknown, status: number, seconds: number): void {
    const safeMethod = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) ? method : 'OTHER';
    let route = typeof template === 'string' && template.startsWith('/') && template.length <= 160 ? template : 'unmatched';
    if (!this.routes.has(route)) {
      if (this.routes.size >= 200) route = 'other';
      else this.routes.add(route);
    }
    const labels = { method: safeMethod, route };
    this.requests.inc({ ...labels, status_class: status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'aborted' });
    this.duration.observe(labels, Math.max(0, seconds));
    span.updateName(`${safeMethod} ${route}`);
    span.setAttributes({ 'http.request.method': safeMethod, 'http.route': route, 'http.response.status_code': status });
    if (status === 0 || status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
  }

  authorized(header?: string): boolean {
    const expected = Buffer.from(this.options.secret ? `Bearer ${this.options.secret}` : '');
    const supplied = Buffer.from(header ?? '');
    return expected.length > 0 && expected.length === supplied.length && timingSafeEqual(expected, supplied);
  }

  metrics(): Promise<string> { return this.registry.metrics(); }
  get contentType(): string { return this.registry.contentType; }
  flush(): Promise<void> { return this.provider.forceFlush({ timeoutMillis: 3000 }); }
  async onApplicationShutdown(): Promise<void> {
    try { await this.provider.shutdown(); }
    finally { this.contexts.disable(); this.registry.clear(); }
  }
}
