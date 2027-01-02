import 'reflect-metadata';
import { expect, it } from 'vitest';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { ApplicationLogger } from './logging.js';

it('retains framework source and error references without copying arbitrary message payloads', () => {
  const lines: string[] = [];
  const logger = new ApplicationLogger(new StructuredLogger('test', { write: line => lines.push(line) }, 'debug'));
  logger.log('password=private-canary', 'NestApplication');
  logger.warn({ feedback: 'private-canary' }, 'ProviderClient');
  logger.debug('token=private-canary', 'token=private-canary');
  logger.error(new Error('private-canary'), undefined, 'ProviderClient');
  expect(lines).toHaveLength(4);
  expect(lines.join('')).not.toContain('private-canary');
  expect(JSON.parse(lines[0]!).context).toBe('NestApplication');
  expect(JSON.parse(lines[3]!).errorId).toMatch(/^[a-f0-9-]{36}$/);
  expect(JSON.parse(lines[3]!).fingerprint).toMatch(/^[a-f0-9]{24}$/);
});

it('includes framework text in explicitly enabled local diagnostics', () => {
  const lines: string[] = [];
  const config = new AppConfiguration({ NODE_ENV: 'development', SENSITIVE_LOG_MESSAGES: 'true' });
  const logger = new ApplicationLogger(new StructuredLogger('test', { write: line => lines.push(line) }, 'debug', true), config);
  logger.warn('provider rejected password=diagnostic-only', 'ProviderClient');
  logger.error('database refused connection', undefined, 'DatabaseClient');
  expect(JSON.parse(lines[0]!).diagnosticMessage).toBe('provider rejected password=diagnostic-only');
  expect(JSON.parse(lines[1]!).diagnosticMessage).toBe('database refused connection');
});
