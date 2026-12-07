import { expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';
import { MigrationRunner } from '../apps/api/src/migrate.js';
import { freePort } from './livekit-server.js';

it('audits real restored-role boundaries and invalidates backed-up sessions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-restore-audit-'));
  const port = await freePort();
  const password = randomBytes(24).toString('base64url');
  const postgres = new EmbeddedPostgres({ databaseDir: directory, user: 'restore_owner', password, port, persistent: false, authMethod: 'scram-sha-256', initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1', '-k', directory], onLog: () => {}, onError: () => {} });
  let pool: Pool | undefined;
  try {
    await postgres.initialise();
    await postgres.start();
    await postgres.createDatabase('peerpulse');
    pool = new Pool({ host: '127.0.0.1', port, user: 'restore_owner', password, database: 'peerpulse' });
    await new MigrationRunner(pool).run();
    await pool.query('CREATE ROLE peerpulse_owner SUPERUSER; CREATE ROLE keycloak LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS; CREATE ROLE peerpulse_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT peerpulse_app TO peerpulse_runtime;');
    await pool.query('CREATE DATABASE keycloak OWNER keycloak');
    await pool.query('REVOKE ALL ON DATABASE keycloak FROM PUBLIC');
    const user = randomUUID();
    await pool.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://restore.test',$2,'Restore admin')", [user, user]);
    for (const tenant of [randomUUID(), randomUUID()]) {
      await pool.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Restore institution','https://restore.test','peerpulse')", [tenant, tenant]);
      await pool.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [tenant, user]);
      await pool.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Restored class','2026',$3)", [tenant, randomUUID(), user]);
      await pool.query('INSERT INTO pulse.login_sessions(tenant_id,user_id,token_hash) VALUES($1,$2,$3)', [tenant, user, tenant]);
    }
    const audit = (await readFile('tests/restore-audit.sql', 'utf8')).replace('\\set ON_ERROR_STOP on', '');
    const client = await pool.connect();
    try { await client.query(audit); } finally { client.release(); }
    expect((await pool.query('SELECT count(*)::int AS active FROM pulse.login_sessions WHERE revoked_at IS NULL')).rows[0].active).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS rows FROM pulse.classes')).rows[0].rows).toBe(2);
    await pool.query('GRANT peerpulse_owner TO peerpulse_runtime');
    await expect(pool.query(audit)).rejects.toThrow('privileged restored role');
  } finally {
    await pool?.end();
    await postgres.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
