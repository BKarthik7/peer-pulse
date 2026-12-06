import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool, escapeLiteral } from 'pg';
import { TenantBootstrap } from './bootstrap.js';
import { DevelopmentSeed } from './seed-development.js';
import { MigrationRunner } from './migrate.js';

let owner: Pool;
const tenantIds: string[] = [];
const issuers: string[] = [];
beforeAll(() => {
  owner = new Pool({ connectionString: inject('databaseUrl') });
});
afterAll(async () => {
  await owner.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [tenantIds]);
  await owner.query('DELETE FROM pulse.identities WHERE issuer=ANY($1)', [issuers]);
  await owner.end();
});
function input() {
  const id = randomUUID();
  const issuer = `https://bootstrap-${id}.test`;
  tenantIds.push(id);
  issuers.push(issuer);
  return {
    id,
    slug: `bootstrap-${id}`,
    name: 'Bootstrap institution',
    issuer,
    clientId: 'peerpulse',
    adminSubject: randomUUID(),
    adminDisplayName: 'Administrator',
  };
}

it('serializes institution bootstrap and creates its initial administrator and audit exactly once', async () => {
  const config = input();
  const bootstrap = new TenantBootstrap(owner);
  const results = await Promise.all([bootstrap.initialize(config), bootstrap.initialize(config)]);
  expect(results.map((result) => result.created).sort()).toEqual([false, true]);
  expect(results[0]!.adminUserId).toBe(results[1]!.adminUserId);
  expect(
    (await owner.query('SELECT role,active FROM pulse.memberships WHERE tenant_id=$1', [config.id]))
      .rows,
  ).toEqual([{ role: 'admin', active: true }]);
  expect(
    (
      await owner.query(
        "SELECT id FROM pulse.audit_events WHERE tenant_id=$1 AND event='tenant.bootstrapped'",
        [config.id],
      )
    ).rowCount,
  ).toBe(1);
  await expect(
    bootstrap.initialize({ ...config, issuer: 'https://different.test' }),
  ).rejects.toThrow('cannot overwrite');
  expect(
    (await owner.query('SELECT oidc_issuer FROM pulse.tenants WHERE id=$1', [config.id])).rows[0]
      .oidc_issuer,
  ).toBe(config.issuer);
});

it('does not restore revoked bootstrap access or add an administrator on replay', async () => {
  const config = input();
  const bootstrap = new TenantBootstrap(owner);
  const created = await bootstrap.initialize(config);
  await owner.query('UPDATE pulse.memberships SET active=false WHERE tenant_id=$1 AND user_id=$2', [
    config.id,
    created.adminUserId,
  ]);
  await expect(bootstrap.initialize(config)).rejects.toThrow('cannot restore');
  await expect(bootstrap.initialize({ ...config, adminSubject: randomUUID() })).rejects.toThrow(
    'cannot restore',
  );
  expect(
    (await owner.query('SELECT active FROM pulse.memberships WHERE tenant_id=$1', [config.id]))
      .rows,
  ).toEqual([{ active: false }]);
  expect(
    (await owner.query('SELECT id FROM pulse.identities WHERE issuer=$1', [config.issuer]))
      .rowCount,
  ).toBe(1);
});

it('seeds explicit development members once and preserves later role and access changes', async () => {
  const config = input();
  const peerSubject = randomUUID();
  const manifest = {
    tenants: [
      {
        id: config.id,
        slug: config.slug,
        name: config.name,
        issuer: config.issuer,
        clientId: config.clientId,
        members: [
          { subject: config.adminSubject, displayName: config.adminDisplayName, role: 'admin' },
          { subject: peerSubject, displayName: 'Peer', role: 'peer' },
        ],
      },
    ],
  };
  const seed = new DevelopmentSeed(owner);
  await seed.run(manifest);
  await owner.query(
    "UPDATE pulse.memberships SET role='teacher',active=false WHERE tenant_id=$1 AND role='peer'",
    [config.id],
  );
  await owner.query(
    "UPDATE pulse.memberships SET role='peer' WHERE tenant_id=$1 AND role='admin'",
    [config.id],
  );
  await seed.run(manifest);
  const rows = await owner.query(
    'SELECT role,active FROM pulse.memberships WHERE tenant_id=$1 ORDER BY role::text',
    [config.id],
  );
  expect(rows.rows).toEqual([
    { role: 'peer', active: true },
    { role: 'teacher', active: false },
  ]);
  expect(
    (
      await owner.query(
        "SELECT id FROM pulse.audit_events WHERE tenant_id=$1 AND event='development.seeded'",
        [config.id],
      )
    ).rowCount,
  ).toBe(1);
});

it('runs application queries through a separate login that cannot acquire owner or provisioning roles', async () => {
  const config = input();
  await new TenantBootstrap(owner).initialize(config);
  const role = `pp_runtime_${randomUUID().replaceAll('-', '')}`;
  const password = randomBytes(32).toString('base64url');
  await owner.query(
    `CREATE ROLE "${role}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${escapeLiteral(password)}`,
  );
  let runtime: Pool | undefined;
  try {
    await new MigrationRunner(owner).run(role);
    const url = new URL(inject('databaseUrl'));
    url.username = role;
    url.password = password;
    runtime = new Pool({ connectionString: url.href, max: 1 });
    expect(
      (
        await runtime.query(
          'SELECT rolsuper,rolcreaterole,rolbypassrls FROM pg_roles WHERE rolname=current_user',
        )
      ).rows,
    ).toEqual([{ rolsuper: false, rolcreaterole: false, rolbypassrls: false }]);
    await expect(runtime.query('SELECT id FROM pulse.tenants')).rejects.toMatchObject({
      code: '42501',
    });
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE peerpulse_app');
      expect((await client.query('SELECT user_id FROM pulse.memberships')).rowCount).toBe(0);
      await client.query("SELECT set_config('pulse.tenant_id',$1,true)", [config.id]);
      expect((await client.query('SELECT user_id FROM pulse.memberships')).rowCount).toBe(1);
      await expect(
        client.query('SET LOCAL ROLE peerpulse_identity_provisioner'),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  } finally {
    await runtime?.end();
    await owner.query(`DROP ROLE "${role}"`);
  }
  await expect(new MigrationRunner(owner).run('unsafe;role')).rejects.toThrow(
    'RUNTIME_DATABASE_ROLE',
  );
});
