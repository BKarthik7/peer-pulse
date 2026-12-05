import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { DatabaseService } from './database.js';
import { MigrationRunner } from './migrate.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let database: DatabaseService;
let owner: Pool;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  database = new DatabaseService(new AppConfiguration({ NODE_ENV: 'test', DATABASE_URL: databaseUrl }), new StructuredLogger('test', { write: () => {} }));
  owner = new Pool({ connectionString: databaseUrl });
  await owner.query('CREATE TABLE pulse.persistence_probe(id integer PRIMARY KEY)');
  await owner.query('GRANT SELECT, INSERT ON pulse.persistence_probe TO peerpulse_app');
});

afterAll(async () => {
  await owner.query('DROP TABLE pulse.persistence_probe');
  await owner.end();
  await database.onApplicationShutdown();
});

it('uses the restricted runtime role and resets transaction context', async () => {
  const tenantId = '10000000-0000-0000-0000-000000000001';
  const first = await database.tenant(tenantId, db => db.execute(sql`select current_user as role, current_setting('pulse.tenant_id') as tenant`));
  expect(first.rows[0]).toMatchObject({ role: 'peerpulse_app', tenant: tenantId });
  const second = await database.control(db => db.execute(sql`select current_setting('pulse.tenant_id', true) as tenant`));
  expect(second.rows[0]).toMatchObject({ tenant: '' });
});

it('rolls back partial work when an operation fails', async () => {
  await expect(database.control(async db => {
    await db.execute(sql`insert into pulse.persistence_probe(id) values (1)`);
    throw new Error('deliberate failure');
  })).rejects.toThrow('deliberate failure');
  const result = await owner.query('SELECT * FROM pulse.persistence_probe');
  expect(result.rowCount).toBe(0);
});

it('runs concurrent migrations idempotently against real PostgreSQL', async () => {
  await Promise.all([new MigrationRunner(owner).run(), new MigrationRunner(owner).run()]);
  const result = await owner.query("SELECT count(*)::int AS count FROM public.peer_pulse_migrations WHERE name = '0001_runtime_role.sql'");
  expect(result.rows[0].count).toBe(1);
});

it('rolls back a failed migration without recording or retaining partial schema', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-migration-'));
  try {
    await writeFile(join(directory, '9000_failed_probe.sql'), 'CREATE TABLE pulse.rollback_probe(id integer); SELECT nonexistent_migration_function();');
    await expect(new MigrationRunner(owner, directory).run()).rejects.toThrow();
    const relation = await owner.query("SELECT to_regclass('pulse.rollback_probe') AS relation");
    expect(relation.rows[0].relation).toBeNull();
    const ledger = await owner.query("SELECT name FROM public.peer_pulse_migrations WHERE name = '9000_failed_probe.sql'");
    expect(ledger.rowCount).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('rejects edits to an already applied migration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-migration-'));
  const name = '9001_checksum_probe.sql';
  try {
    await writeFile(join(directory, name), 'SELECT 1;');
    await new MigrationRunner(owner, directory).run();
    await writeFile(join(directory, name), 'SELECT 2;');
    await expect(new MigrationRunner(owner, directory).run()).rejects.toThrow('has changed');
  } finally {
    await owner.query('DELETE FROM public.peer_pulse_migrations WHERE name = $1', [name]);
    await rm(directory, { recursive: true, force: true });
  }
});
