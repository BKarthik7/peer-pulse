import EmbeddedPostgres from 'embedded-postgres';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import type { TestProject } from 'vitest/node';
import { Pool } from 'pg';
import { MigrationRunner } from '../apps/api/src/migrate.js';

declare module 'vitest' {
  export interface ProvidedContext { databaseUrl: string }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  let databaseUrl = process.env.TEST_DATABASE_URL;
  let postgres: EmbeddedPostgres | undefined;
  let directory: string | undefined;
  if (!databaseUrl) {
    directory = await mkdtemp(join(tmpdir(), 'peer-pulse-tests-'));
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') return reject(new Error('Unable to reserve a test port'));
        server.close(() => resolve(address.port));
      });
    });
    const password = randomBytes(24).toString('base64url');
    postgres = new EmbeddedPostgres({
      databaseDir: directory,
      user: 'peerpulse_owner',
      password,
      port,
      persistent: false,
      authMethod: 'scram-sha-256',
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      postgresFlags: ['-h', '127.0.0.1', '-k', directory],
      onLog: () => {},
      onError: () => {},
    });
    await postgres.initialise();
    await postgres.start();
    await postgres.createDatabase('peerpulse_tests');
    databaseUrl = `postgresql://peerpulse_owner:${password}@127.0.0.1:${port}/peerpulse_tests`;
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await new MigrationRunner(pool).run();
  } finally {
    await pool.end();
  }
  project.provide('databaseUrl', databaseUrl);
  return async () => {
    await postgres?.stop();
    if (directory) await rm(directory, { recursive: true, force: true });
  };
}
