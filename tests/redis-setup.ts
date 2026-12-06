import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { TestProject } from 'vitest/node';

declare module 'vitest' { export interface ProvidedContext { redisUrl: string } }

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  if (process.env.TEST_REDIS_URL) {
    project.provide('redisUrl', process.env.TEST_REDIS_URL);
    return async () => {};
  }
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-redis-tests-'));
  const port = await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('Unable to reserve a Redis test port'));
      server.close(() => resolve(address.port));
    });
  });
  const password = randomBytes(24).toString('base64url');
  const child = spawn(process.env.REDIS_SERVER_BIN ?? 'redis-server', ['--bind', '127.0.0.1', '--port', String(port), '--requirepass', password, '--dir', directory, '--save', '', '--appendonly', 'no'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise<void>(resolve => { child.once('close', () => resolve()); });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Redis test server did not become ready')), 10_000);
      const finish = (error?: Error) => { clearTimeout(timeout); error ? reject(error) : resolve(); };
      child.once('error', () => finish(new Error('Redis tests require redis-server on PATH, REDIS_SERVER_BIN, or TEST_REDIS_URL. See README.md.')));
      child.once('exit', code => finish(new Error(`Redis test server exited with code ${code}`)));
      child.stdout.on('data', chunk => { if (String(chunk).includes('Ready to accept connections')) finish(); });
    });
  } catch (error) {
    child.kill('SIGTERM');
    await closed;
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  project.provide('redisUrl', `redis://:${password}@127.0.0.1:${port}`);
  return async () => {
    child.kill('SIGTERM');
    await closed;
    await rm(directory, { recursive: true, force: true });
  };
}
