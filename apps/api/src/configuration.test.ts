import { expect, it } from 'vitest';
import { AppConfiguration } from './configuration.js';

it.each(['NaN', '0', '-1', '65536', '12.5'])('rejects invalid server port %s', port => {
  expect(() => new AppConfiguration({ PORT: port })).toThrow('PORT');
});

it('requires explicit production configuration and HTTPS', () => {
  expect(() => new AppConfiguration({ NODE_ENV: 'production' })).toThrow('PUBLIC_URL');
  expect(() => new AppConfiguration({ NODE_ENV: 'production', PUBLIC_URL: 'http://example.test' })).toThrow('HTTPS');
});

it('rejects mismatched dependency protocols without disclosing credentials', () => {
  expect(() => new AppConfiguration({ DATABASE_URL: 'https://user:secret@example.test' })).toThrow('DATABASE_URL uses an unsupported protocol');
});

it('creates immutable process configuration', () => {
  const config = new AppConfiguration({ NODE_ENV: 'test' });
  expect(config.port).toBe(3001);
  expect(config.publicUrl).toBe('http://localhost:5173');
  expect(Object.isFrozen(config)).toBe(true);
  expect(config.outboxWorkerEnabled).toBe(false);
  expect(config.realtimeEnabled).toBe(false);
});

it('validates explicit worker configuration', () => {
  expect(() => new AppConfiguration({ OUTBOX_WORKER_ENABLED: 'yes' })).toThrow('OUTBOX_WORKER_ENABLED');
  expect(new AppConfiguration({ NODE_ENV: 'test', OUTBOX_WORKER_ENABLED: 'true' }).outboxWorkerEnabled).toBe(true);
  expect(new AppConfiguration({ NODE_ENV: 'development' }).outboxWorkerEnabled).toBe(true);
  expect(() => new AppConfiguration({ REALTIME_ENABLED: 'yes' })).toThrow('REALTIME_ENABLED');
  expect(new AppConfiguration({ NODE_ENV: 'test', REALTIME_ENABLED: 'true' }).realtimeEnabled).toBe(true);
});

it('limits identity providers to explicitly trusted HTTP origins', () => {
  expect(() => new AppConfiguration({ OIDC_ALLOWED_ORIGINS: 'ftp://example.test' })).toThrow('OIDC_ALLOWED_ORIGINS');
  expect(() => new AppConfiguration({ OIDC_ALLOWED_ORIGINS: 'https://example.test/realm' })).toThrow('OIDC_ALLOWED_ORIGINS');
  const config = new AppConfiguration({ OIDC_ALLOWED_ORIGINS: 'https://sso.example.test' });
  expect(config.oidcAllowedOrigins).toEqual(['https://sso.example.test']);
  expect(Object.isFrozen(config.oidcAllowedOrigins)).toBe(true);
});
