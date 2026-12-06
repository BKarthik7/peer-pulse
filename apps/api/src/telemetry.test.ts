import { expect, it } from 'vitest';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { TelemetryService } from './telemetry.service.js';

it('exports real parented spans without SQL, query strings, credentials or error messages', async () => {
  const exporter = new InMemorySpanExporter();
  const telemetry = new TelemetryService({ sampleRatio: 1 }, new SimpleSpanProcessor({ exporter }));
  try {
    const request = telemetry.startRequest(`00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`);
    await expect(telemetry.run(request, () => telemetry.database(async () => {
      throw new Error('password=private-feedback-and-sql');
    }))).rejects.toThrow();
    telemetry.complete(request, 'GET', '/api/tenants/:tenantId/meetings/:id', 503, 0.2);
    await telemetry.flush();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);
    expect(spans.every(span => span.spanContext().traceId === 'a'.repeat(32))).toBe(true);
    expect(spans[0]!.parentSpanContext?.spanId).toBe(request.spanContext().spanId);
    expect(spans[1]!.parentSpanContext?.spanId).toBe('b'.repeat(16));
    expect(JSON.stringify(spans.map(span => ({ name: span.name, attributes: span.attributes, events: span.events, status: span.status })))).not.toContain('private-feedback');
    expect(await telemetry.metrics()).toContain('route="/api/tenants/:tenantId/meetings/:id",status_class="5xx"} 1');
  } finally { await telemetry.onApplicationShutdown(); }
});

it('fails metrics access closed and bounds route cardinality even for unexpected instrumentation input', async () => {
  const telemetry = new TelemetryService({ secret: 'a'.repeat(43) });
  try {
    expect(telemetry.authorized()).toBe(false);
    expect(telemetry.authorized(`Bearer ${'b'.repeat(43)}`)).toBe(false);
    expect(telemetry.authorized(`Bearer ${'a'.repeat(43)}`)).toBe(true);
    for (let index = 0; index < 300; index++) telemetry.complete(telemetry.startRequest(), 'CUSTOM-VERB', `/unexpected/${index}`, 200, 0.01);
    const metrics = await telemetry.metrics();
    expect(metrics).toContain('method="OTHER",route="other",status_class="2xx"} 100');
    expect(metrics).not.toContain('/unexpected/299');
    expect(metrics).toContain('peer_pulse_log_dropped_records');
  } finally { await telemetry.onApplicationShutdown(); }
  const disabled = new TelemetryService({});
  try { expect(disabled.authorized('Bearer ')).toBe(false); }
  finally { await disabled.onApplicationShutdown(); }
});
