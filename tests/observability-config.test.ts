import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
// @ts-expect-error Configuration runs directly as an operator JavaScript module.
import { configureObservability } from '../scripts/observability-config.mjs';
// @ts-expect-error Operator configuration is a directly executable JavaScript module.
import { observabilitySecrets } from '../scripts/observability-cluster.mjs';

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
      await promisify(execFile)('openssl', ['verify', '-CAfile', join(directory, 'ca.crt'), '-verify_hostname', `${name}.peer-pulse-observability.svc`, join(directory, name, 'tls.crt')]);
    }
    const manifests = await observabilitySecrets(first, 'peer-pulse', directory);
    const application = manifests.items.filter((item: { metadata: { namespace: string } }) => item.metadata.namespace === 'peer-pulse');
    expect(application).toHaveLength(2);
    expect(JSON.stringify(application)).not.toContain(first.elasticPassword);
    expect(JSON.stringify(application)).not.toContain(first.writerPassword);
    expect(JSON.stringify(application)).not.toContain('PRIVATE KEY');
    const logstash = manifests.items.find((item: { metadata: { name: string } }) => item.metadata.name === 'pulse-observability-logstash');
    expect(Object.keys(logstash.stringData).sort()).toEqual(['LOGSTASH_WRITER_PASSWORD', 'TELEMETRY_SECRET']);
    const caPrivateKey = await readFile(join(directory, 'ca.key'), 'utf8');
    for (const item of manifests.items) expect(Object.values(item.stringData)).not.toContain(caPrivateKey);
    await rm(join(directory, 'ca.key'));
    await expect(configureObservability(directory)).rejects.toThrow('Incomplete observability CA');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('runs provisioning through a ConfigMap-style symlink while ordinary imports remain inert', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-projected-entry-'));
  try {
    const source = resolve('deploy/observability/bootstrap.mjs');
    const entry = join(directory, 'bootstrap.mjs');
    await symlink(source, entry);
    const options = { cwd: directory, env: { ...process.env, ELASTIC_PASSWORD: 'private-canary', OBSERVABILITY_CA_FILE: join(directory, 'missing-ca.crt') }, encoding: 'utf8' as const };
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(source).href)})`], options);
    expect(imported.status).toBe(0);
    const executed = spawnSync(process.execPath, [entry, '--storage-only'], options);
    expect(executed.status).not.toBe(0);
    expect(executed.stderr).toContain('ENOENT');
    expect(executed.stderr).not.toContain('private-canary');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
