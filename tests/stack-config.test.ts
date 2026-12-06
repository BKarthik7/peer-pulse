import { afterAll, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

it('creates private stable local credentials without placing owner credentials in the application environment', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-stack-config-'));
  directories.push(directory);
  const command = resolve('scripts/stack-config.mjs');
  const run = () => spawnSync(process.execPath, [command], { cwd: directory, encoding: 'utf8' });
  expect(run().status).toBe(0);
  const base = join(directory, '.local/stack');
  const first = await readFile(join(base, 'state.json'), 'utf8');
  const state = JSON.parse(first);
  const application = await readFile(join(base, 'application.env'), 'utf8');
  expect(application.includes(state.postgresPassword)).toBe(false);
  expect(application).not.toContain('MIGRATION_DATABASE_URL');
  expect(application).toContain('peerpulse_runtime:');
  for (const file of [
    'state.json',
    'compose.env',
    'operator.env',
    'application.env',
    'accounts.txt',
  ])
    expect((await stat(join(base, file))).mode & 0o077).toBe(0);
  expect((await stat(base)).mode & 0o077).toBe(0);
  expect(state.tenants).toHaveLength(2);
  const passwords = state.tenants.flatMap((tenant: { users: Array<{ password: string }> }) =>
    tenant.users.map((user) => user.password),
  );
  expect(new Set(passwords).size).toBe(passwords.length);
  const realm = JSON.parse(await readFile(join(base, 'keycloak/northlab-realm.json'), 'utf8'));
  expect(realm.clients[0]).toMatchObject({
    publicClient: true,
    directAccessGrantsEnabled: false,
    attributes: { 'pkce.code.challenge.method': 'S256' },
  });
  expect(
    realm.users.every(
      (user: { email: string; emailVerified: boolean }) =>
        user.email.endsWith('.example.test') && user.emailVerified,
    ),
  ).toBe(true);
  const media = JSON.parse(await readFile(join(base, 'livekit.json'), 'utf8'));
  expect(media.rtc.stun_servers).toEqual(['127.0.0.1:3478']);
  expect(media.turn).toMatchObject({ enabled: true, udp_port: 3478 });
  expect(run().status).toBe(0);
  expect(digest(await readFile(join(base, 'state.json'), 'utf8'))).toBe(digest(first));
});

it('preserves an existing application environment and rejects accidental origin changes or path escapes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-stack-config-'));
  directories.push(directory);
  await writeFile(join(directory, '.env'), 'EXISTING_CONFIGURATION=yes\n');
  const command = resolve('scripts/stack-config.mjs');
  const run = (args: string[] = []) =>
    spawnSync(process.execPath, [command, ...args], { cwd: directory, encoding: 'utf8' });
  expect(run().status).toBe(0);
  expect(await readFile(join(directory, '.env'), 'utf8')).toBe('EXISTING_CONFIGURATION=yes\n');
  expect(run(['--public-url', 'http://localhost:6000']).status).not.toBe(0);
  const path = join(directory, '.local/stack/state.json');
  const state = JSON.parse(await readFile(path, 'utf8'));
  state.tenants[0].slug = '../../../escape';
  await writeFile(path, JSON.stringify(state));
  expect(run().status).not.toBe(0);
  await expect(access(join(directory, 'escape-realm.json'))).rejects.toThrow();
});
