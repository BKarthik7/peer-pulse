import { expect, it } from 'vitest';
import { AppConfiguration } from './configuration.js';

it.each(['NaN', '0', '-1', '65536', '12.5'])('rejects invalid server port %s', port => {
  expect(() => new AppConfiguration({ PORT: port })).toThrow('PORT');
});

it('requires explicit production configuration and HTTPS', () => {
  expect(() => new AppConfiguration({ NODE_ENV: 'production' })).toThrow('PUBLIC_URL');
  expect(() => new AppConfiguration({ NODE_ENV: 'production', PUBLIC_URL: 'http://example.test' })).toThrow('HTTPS');
});

it('requires an explicit local switch for sensitive exception messages', () => {
  expect(new AppConfiguration({ NODE_ENV: 'development' }).sensitiveLogMessages).toBe(false);
  expect(new AppConfiguration({ NODE_ENV: 'development', SENSITIVE_LOG_MESSAGES: 'true' }).sensitiveLogMessages).toBe(true);
  expect(() => new AppConfiguration({ SENSITIVE_LOG_MESSAGES: 'yes' })).toThrow('SENSITIVE_LOG_MESSAGES');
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

it('validates self-hosted media endpoints and signing secrets', () => {
  expect(() => new AppConfiguration({ LIVEKIT_URL: 'ftp://media.test' })).toThrow('LIVEKIT_URL');
  expect(() => new AppConfiguration({ LIVEKIT_PUBLIC_URL: 'ws://user:secret@media.test' })).toThrow('credentials');
  expect(() => new AppConfiguration({ LIVEKIT_API_SECRET: 'short' })).toThrow('at least 32');
  const config = new AppConfiguration({ LIVEKIT_URL: 'http://livekit:7880', LIVEKIT_PUBLIC_URL: 'wss://media.example.test' });
  expect(config.livekitPublicUrl).toBe('wss://media.example.test/');
});

it('accepts only explicit immutable internal mappings from trusted public OIDC origins', () => {
  const settings = { OIDC_ALLOWED_ORIGINS: 'https://sso.example.test' };
  const config = new AppConfiguration({ ...settings, OIDC_INTERNAL_ORIGINS: '{"https://sso.example.test":"http://keycloak:8080"}' });
  expect(config.oidcInternalOrigins).toEqual({ 'https://sso.example.test': 'http://keycloak:8080' });
  expect(Object.isFrozen(config.oidcInternalOrigins)).toBe(true);
  for (const value of ['[]', 'null', 'invalid', '{"https://untrusted.test":"http://keycloak:8080"}', '{"https://sso.example.test/realm":"http://keycloak:8080"}', '{"https://sso.example.test":"http://user:password@keycloak:8080"}', '{"https://sso.example.test":"file:///etc/passwd"}', '{"https://sso.example.test":"http://keycloak:8080/realm"}', '{"https://sso.example.test":"http://keycloak:8080?target=elsewhere"}', '{"https://sso.example.test":"http://keycloak:8080#fragment"}']) {
    expect(() => new AppConfiguration({ ...settings, OIDC_INTERNAL_ORIGINS: value })).toThrow('OIDC_INTERNAL_ORIGINS');
  }
});
