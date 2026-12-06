import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Pool } from 'pg';

/** Serializes migrations across release jobs and records immutable checksums. */
export class MigrationRunner {
  constructor(
    private readonly pool: Pool,
    private readonly directory = fileURLToPath(new URL('../db/migrations/', import.meta.url)),
  ) {}

  async run(runtimeRole?: string): Promise<void> {
    if (runtimeRole && !/^[a-z][a-z0-9_]{0,62}$/.test(runtimeRole)) throw new Error('RUNTIME_DATABASE_ROLE must be a valid deployment role name');
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(hashtext('peer-pulse-migrations'))");
      await client.query('CREATE TABLE IF NOT EXISTS public.peer_pulse_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
      const files = (await readdir(this.directory)).filter(name => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
      for (const name of files) {
        const statement = await readFile(resolve(this.directory, name), 'utf8');
        const checksum = createHash('sha256').update(statement).digest('hex');
        const existing = await client.query<{ checksum: string }>('SELECT checksum FROM public.peer_pulse_migrations WHERE name = $1', [name]);
        if (existing.rows[0]) {
          if (existing.rows[0].checksum !== checksum) throw new Error(`Applied migration ${name} has changed`);
          continue;
        }
        await client.query('BEGIN');
        try {
          await client.query(statement);
          await client.query('INSERT INTO public.peer_pulse_migrations(name, checksum) VALUES ($1, $2)', [name, checksum]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      await client.query('GRANT SELECT ON public.peer_pulse_migrations TO peerpulse_app');
      if (runtimeRole) await client.query(`GRANT peerpulse_app TO "${runtimeRole}"`);
    } finally {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext('peer-pulse-migrations'))");
      } finally {
        client.release();
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is required');
  const pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    await new MigrationRunner(pool).run(process.env.RUNTIME_DATABASE_ROLE);
    console.log('Database migrations completed');
  } finally {
    await pool.end();
  }
}
