import { afterAll, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const directories: string[] = [];
afterAll(async () => { await Promise.all(directories.map(directory => rm(directory, { recursive: true, force: true }))); });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

it('provisions stable private cluster secrets while keeping owner credentials out of application pods and Helm values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-kubernetes-config-'));
  directories.push(directory);
  const execute = (name: string, args: string[] = []) => spawnSync(process.execPath, [resolve(`scripts/${name}.mjs`), ...args], { cwd: directory, encoding: 'utf8' });
  expect(execute('stack-config').status).toBe(0);
  expect(execute('kubernetes-config').status).toBe(0);
  const base = join(directory, '.local/kubernetes');
  const state = JSON.parse(await readFile(join(directory, '.local/stack/state.json'), 'utf8'));
  const secrets = JSON.parse(await readFile(join(base, 'secrets.json'), 'utf8'));
  const find = (name: string) => secrets.items.find((item: { metadata: { name: string } }) => item.metadata.name === `peer-pulse-${name}`).stringData;
  const api = find('api');
  expect(JSON.stringify(api).includes(state.postgresPassword)).toBe(false);
  expect('MIGRATION_DATABASE_URL' in api).toBe(false);
  expect(api.DATABASE_URL.includes('peerpulse_runtime:')).toBe(true);
  expect(api.DATABASE_URL.includes('@local-peer-pulse-postgres:5432/peerpulse')).toBe(true);
  expect(find('operator').RUNTIME_DATABASE_ROLE).toBe('peerpulse_runtime');
  expect(Object.keys(find('media-proxy'))).toEqual(['MEDIA_GATEWAY_SECRET']);
  expect(find('media-proxy').MEDIA_GATEWAY_SECRET === api.MEDIA_GATEWAY_SECRET).toBe(true);
  const media = JSON.parse(find('livekit')['livekit.json']);
  expect(media.rtc).toMatchObject({ tcp_port: 30881, udp_port: 30882, enable_loopback_candidate: false, advertise_internal_ip: true });
  expect(media.turn.tls_port).toBe(30549);
  expect(media.turn.domain).toBe('127.0.0.1');
  expect(spawnSync('openssl', ['verify', '-CAfile', join(base, 'ca.crt'), '-verify_ip', '127.0.0.1', join(base, 'tls.crt')], { stdio: 'ignore' }).status).toBe(0);
  expect(spawnSync('openssl', ['verify', '-CAfile', join(base, 'ca.crt'), '-verify_hostname', 'turn.localhost', join(base, 'tls.crt')], { stdio: 'ignore' }).status).toBe(0);
  expect(media.turn.allow_restricted_peer_cidrs).toEqual(['__PEERPULSE_MEDIA_LOCAL_IP__/32']);
  const seed = JSON.parse(find('seed')['seed.json']);
  expect(seed.tenants[0].issuer).toBe('https://localhost:8443/sso/realms/northlab');
  const realm = JSON.parse(find('realms')['northlab-realm.json']);
  expect(realm.sslRequired).toBe('all');
  expect(realm.clients[0].redirectUris).toEqual(['https://localhost:8443/auth/northlab/callback']);
  const values = await readFile(join(base, 'values.json'), 'utf8');
  for (const secret of [state.postgresPassword, state.sessionSecret, state.livekitSecret]) expect(values.includes(secret)).toBe(false);
  const first = digest(await readFile(join(base, 'secrets.json'), 'utf8'));
  expect(execute('kubernetes-config').status).toBe(0);
  expect(digest(await readFile(join(base, 'secrets.json'), 'utf8'))).toBe(first);
  const ca = digest(await readFile(join(base, 'ca.crt'), 'utf8'));
  const key = digest(await readFile(join(base, 'tls.key'), 'utf8'));
  await writeFile(join(base, 'legacy.ext'), (await readFile(join(base, 'certificate.ext'), 'utf8')).replace(',DNS:turn.localhost', ''), { mode: 0o600 });
  expect(spawnSync('openssl', ['x509', '-req', '-in', join(base, 'tls.csr'), '-CA', join(base, 'ca.crt'), '-CAkey', join(base, 'ca.key'), '-CAcreateserial', '-out', join(base, 'tls.crt'), '-days', '365', '-extfile', join(base, 'legacy.ext')], { stdio: 'ignore' }).status).toBe(0);
  expect(execute('kubernetes-config').status).toBe(0);
  expect(digest(await readFile(join(base, 'ca.crt'), 'utf8'))).toBe(ca);
  expect(digest(await readFile(join(base, 'tls.key'), 'utf8'))).toBe(key);
  expect(spawnSync('openssl', ['verify', '-CAfile', join(base, 'ca.crt'), '-verify_hostname', 'turn.localhost', join(base, 'tls.crt')], { stdio: 'ignore' }).status).toBe(0);
  expect(execute('kubernetes-config', ['--release', 'other']).status).not.toBe(0);
  for (const name of ['secrets.json', 'tls.key', 'ca.key', 'values.json']) expect((await stat(join(base, name))).mode & 0o077).toBe(0);
  expect((await stat(base)).mode & 0o077).toBe(0);
});

it('rejects nonlocal or non-HTTPS origins and unsafe cluster names before generating credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-kubernetes-invalid-'));
  directories.push(directory);
  for (const args of [['--public-url', 'http://localhost:8443'], ['--public-url', 'https://remote.test'], ['--public-url', 'https://localhost:8443/sso'], ['--namespace', '../escape'], ['--node-ip', 'not-an-ip']]) {
    const result = spawnSync(process.execPath, [resolve('scripts/kubernetes-config.mjs'), ...args], { cwd: directory, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
  }
});
