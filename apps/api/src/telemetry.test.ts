import 'reflect-metadata';
import { expect, inject, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { TelemetryService } from './telemetry.service.js';
import { createApplication } from './application.js';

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

it('exports OTLP JSON and serves protected metrics through real API requests', async () => {
  const received: Array<{ authorization?: string; path?: string; body: string }> = [];
  const collector = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    received.push({ authorization: request.headers.authorization, path: request.url, body: Buffer.concat(chunks).toString() });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise<void>(accept => collector.listen(0, '127.0.0.1', accept));
  const address = collector.address();
  if (!address || typeof address === 'string') throw new Error('Expected test collector listener');
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('TELEMETRY_SECRET', 't'.repeat(43));
  vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', `http://127.0.0.1:${address.port}/v1/traces`);
  vi.stubEnv('OTEL_TRACES_SAMPLE_RATIO', '1');
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  try {
    app = await createApplication(true);
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    const traceId = 'c'.repeat(32);
    const ready = await fetch(`${url}/api/ready?token=do-not-export`, { headers: { traceparent: `00-${traceId}-${'d'.repeat(16)}-01` } });
    expect(ready.status).toBe(200);
    expect(ready.headers.get('x-trace-id')).toBe(traceId);
    expect((await fetch(`${url}/internal/metrics`)).status).toBe(403);
    expect((await fetch(`${url}/internal/metrics`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(403);
    const scrape = await fetch(`${url}/internal/metrics`, { headers: { authorization: `Bearer ${'t'.repeat(43)}` } });
    expect(scrape.status).toBe(200);
    expect(scrape.headers.get('content-type')).toContain('text/plain');
    expect(await scrape.text()).toContain('route="/api/ready",status_class="2xx"} 1');
    await app.get(TelemetryService).flush();
    expect(received.length).toBeGreaterThan(0);
    expect(received.every(entry => entry.path === '/v1/traces' && entry.authorization === `Basic ${Buffer.from(`pulse:${'t'.repeat(43)}`).toString('base64')}`)).toBe(true);
    const payload = received.map(entry => entry.body).join('');
    expect(payload).toContain(traceId);
    expect(payload).toContain('GET /api/ready');
    expect(payload).toContain('postgresql.transaction');
    expect(payload).not.toContain('do-not-export');
    expect(payload).not.toContain('Bearer');
  } finally {
    await app?.close();
    await new Promise<void>((accept, reject) => collector.close(error => error ? reject(error) : accept()));
    vi.unstubAllEnvs();
  }
});
