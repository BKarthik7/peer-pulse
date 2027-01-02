import { expect, it } from 'vitest';
import { createLogContext, StructuredLogger, withLogContext } from './index.js';

it('propagates valid trace context and rejects zero or malformed identifiers', () => {
  const incoming = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
  expect(createLogContext(incoming).traceId).toBe('a'.repeat(32));
  expect(createLogContext(`00-${'0'.repeat(32)}-${'b'.repeat(16)}-01`).traceId).not.toBe('0'.repeat(32));
  expect(createLogContext('untrusted\nheader').traceId).toMatch(/^[a-f0-9]{32}$/);
});

it('isolates context across concurrent operations and redacts nested credentials', async () => {
  const lines: string[] = [];
  const logger = new StructuredLogger('test', { write: line => lines.push(line) });
  await Promise.all(['tenant-a', 'tenant-b'].map(tenantId => withLogContext({ ...createLogContext(), tenantId }, async () => {
    await new Promise(resolve => setTimeout(resolve, 1));
    logger.info('request.completed', { expectedTenant: tenantId, nested: { password: 'sensitive', accessToken: 'sensitive', answers: [{ value: 'sensitive' }], comments: 'sensitive' } });
  })));
  for (const line of lines) {
    const entry = JSON.parse(line);
    expect(entry.tenantId).toBe(entry.expectedTenant);
    expect(line).not.toContain('sensitive');
    expect(entry.nested.password).toBe('[REDACTED]');
    expect(entry.nested.answers).toBe('[REDACTED]');
    expect(entry.nested.comments).toBe('[REDACTED]');
  }
});

it('groups failures without logging raw error messages and generates unique support references', () => {
  const lines: string[] = [];
  const logger = new StructuredLogger('test', { write: line => lines.push(line) });
  const error = new Error('password=never-log-this');
  const first = logger.failure(error);
  const second = logger.failure(error);
  expect(first.fingerprint).toBe(second.fingerprint);
  expect(first.errorId).not.toBe(second.errorId);
  expect(lines.join('')).not.toContain('never-log-this');
});

it('includes exception text only when sensitive diagnostics are explicitly enabled', () => {
  const lines: string[] = [];
  const logger = new StructuredLogger('test', { write: line => lines.push(line) }, 'info', true);
  logger.failure(new Error('provider rejected password=diagnostic-only'));
  const entry = JSON.parse(lines[0]!);
  expect(entry.diagnosticMessage).toBe('provider rejected password=diagnostic-only');
  expect(entry.event).toBe('application.failure');
});

it('records the application file and line without copying arbitrary stack text into the site', () => {
  const lines: string[] = [];
  const error = new Error('private detail');
  error.stack = 'Error: private detail\n    at Database.query (/app/apps/api/dist/database.js:29:7)\n    at secret (/tmp/password=private)';
  new StructuredLogger('test', { write: line => lines.push(line) }).failure(error);
  const entry = JSON.parse(lines[0]!);
  expect(entry.failureSite).toBe('apps/api/dist/database.js:29:7');
  expect(entry.diagnosticMessage).toBeUndefined();
});

it('tolerates failed sinks and cyclic fields', () => {
  const broken = new StructuredLogger('test', { write: () => { throw new Error('sink unavailable'); } });
  expect(() => broken.info('operation.completed')).not.toThrow();
  const fields: Record<string, unknown> = {};
  fields.self = fields;
  const lines: string[] = [];
  new StructuredLogger('test', { write: line => lines.push(line) }).info('operation.completed', fields);
  expect(lines[0]).toContain('[Circular]');
});
