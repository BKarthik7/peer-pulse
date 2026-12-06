import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
// @ts-expect-error Configuration runs directly as an operator JavaScript module.
import { configureObservability } from '../scripts/observability-config.mjs';

it('preserves private credentials and CA trust while issuing verifiable PKCS8 service keys', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-observability-'));
  try {
    const first = await configureObservability(directory);
    const ca = await readFile(join(directory, 'ca.crt'), 'utf8');
    const second = await configureObservability(directory);
    expect(second).toEqual(first);
    expect(await readFile(join(directory, 'ca.crt'), 'utf8')).toBe(ca);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(directory, 'compose.env'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(directory, 'ca.key'))).mode & 0o777).toBe(0o600);
    for (const name of ['elasticsearch', 'logstash', 'kibana']) {
      expect(await readFile(join(directory, name, 'tls.key'), 'utf8')).toContain('BEGIN PRIVATE KEY');
      expect((await stat(join(directory, name, 'tls.key'))).mode & 0o777).toBe(0o600);
      await promisify(execFile)('openssl', ['verify', '-CAfile', join(directory, 'ca.crt'), '-verify_hostname', name, join(directory, name, 'tls.crt')]);
    }
    await rm(join(directory, 'ca.key'));
    await expect(configureObservability(directory)).rejects.toThrow('Incomplete observability CA');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
