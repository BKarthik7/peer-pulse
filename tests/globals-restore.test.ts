import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';
import { freePort } from './livekit-server.js';
// @ts-expect-error Restore preparation runs directly as an operator module.
import { preparePeerPulseGlobals } from '../scripts/restore-globals.mjs';

// Relevant statements emitted by a real PostgreSQL 18.7 pg_dumpall archive.
const globals = `CREATE ROLE peerpulse_owner;
ALTER ROLE peerpulse_owner WITH SUPERUSER LOGIN;
CREATE ROLE peerpulse_app;
CREATE ROLE peerpulse_runtime;
ALTER ROLE peerpulse_runtime WITH NOSUPERUSER NOINHERIT LOGIN NOBYPASSRLS;
GRANT peerpulse_app TO peerpulse_runtime WITH INHERIT FALSE GRANTED BY peerpulse_owner;
`;

it.each(['restore_owner', 'peerpulse_owner'])('checks real GRANTED BY restoration with bootstrap %s', async bootstrap => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-globals-'));
  const port = await freePort(), password = randomBytes(24).toString('base64url');
  const postgres = new EmbeddedPostgres({ databaseDir: directory, user: bootstrap, password, port, persistent: false, authMethod: 'scram-sha-256', initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1', '-k', directory], onLog: () => {}, onError: () => {} });
  let pool: Pool | undefined;
  try {
    await postgres.initialise(); await postgres.start();
    pool = new Pool({ host: '127.0.0.1', port, user: bootstrap, password, database: 'postgres' });
    if (bootstrap === 'restore_owner') {
      await expect(pool.query(globals)).rejects.toMatchObject({ code: '42501' });
    } else {
      await pool.query(preparePeerPulseGlobals(Buffer.from(globals)).toString('utf8'));
      const membership = (await pool.query("SELECT grantor::regrole::text AS grantor, inherit_option, admin_option FROM pg_auth_members WHERE roleid='peerpulse_app'::regrole AND member='peerpulse_runtime'::regrole")).rows[0];
      expect(membership).toEqual({ grantor: 'peerpulse_owner', inherit_option: false, admin_option: false });
      expect((await pool.query("SELECT oid FROM pg_roles WHERE rolname='peerpulse_owner'")).rows[0].oid).toBe(10);
    }
    expect(() => preparePeerPulseGlobals('CREATE ROLE somebody_else;')).toThrow('exactly one');
    expect(() => preparePeerPulseGlobals(globals + 'CREATE ROLE peerpulse_owner;\n')).toThrow('exactly one');
  } finally { await pool?.end(); await postgres.stop(); await rm(directory, { recursive: true, force: true }); }
}, 30_000);
