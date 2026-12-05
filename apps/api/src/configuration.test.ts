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
});
