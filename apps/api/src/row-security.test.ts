import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { DatabaseService } from './database.js';

const alpha = randomUUID();
const beta = randomUUID();
const alphaUser = randomUUID();
const betaUser = randomUUID();
let owner: Pool;
let database: DatabaseService;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  database = new DatabaseService(new AppConfiguration({ NODE_ENV: 'test', DATABASE_URL: databaseUrl }), new StructuredLogger('test', { write: () => {} }));
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES ($1,$2,'Alpha','https://issuer.test','peerpulse'),($3,$4,'Beta','https://issuer.test','peerpulse')", [alpha, `alpha-${alpha}`, beta, `beta-${beta}`]);
  await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES ($1::uuid,'https://issuer.test',$1::text,'Same name'),($2::uuid,'https://issuer.test',$2::text,'Same name')", [alphaUser, betaUser]);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES ($1,$2,'admin'),($3,$4,'admin')", [alpha, alphaUser, beta, betaUser]);
});

afterAll(async () => {
  await owner.query('DELETE FROM pulse.tenants WHERE id = ANY($1)', [[alpha, beta]]);
  await owner.query('DELETE FROM pulse.identities WHERE id = ANY($1)', [[alphaUser, betaUser]]);
  await owner.end();
  await database.onApplicationShutdown();
});

it('isolates reads even when a repository omits its tenant predicate', async () => {
  const memberships = await database.tenant(alpha, db => db.execute(sql`select tenant_id from pulse.memberships`));
  expect(memberships.rows.length).toBeGreaterThan(0);
  expect(memberships.rows.every(row => row.tenant_id === alpha)).toBe(true);
  const identities = await database.tenant(alpha, db => db.execute(sql`select id from pulse.identities`));
  expect(identities.rows).toEqual([{ id: alphaUser }]);
  const outside = await database.control(db => db.execute(sql`select * from pulse.memberships`));
  expect(outside.rows).toHaveLength(0);
});

it('blocks cross-tenant inserts, updates, and deletes through the runtime role', async () => {
  await expect(database.tenant(alpha, db => db.execute(sql`insert into pulse.memberships(tenant_id,user_id,role) values (${beta},${alphaUser},'peer')`))).rejects.toThrow();
  await expect(database.tenant(alpha, db => db.execute(sql`update pulse.memberships set tenant_id=${beta} where user_id=${alphaUser}`))).rejects.toThrow();
  const deletion = await database.tenant(alpha, db => db.execute(sql`delete from pulse.memberships where tenant_id=${beta}`));
  expect(deletion.rowCount).toBe(0);
  const retained = await owner.query('SELECT user_id FROM pulse.memberships WHERE tenant_id=$1', [beta]);
  expect(retained.rows).toEqual([{ user_id: betaUser }]);
});

it('keeps tenant context isolated across concurrent reused pool connections', async () => {
  await Promise.all(Array.from({ length: 40 }, async (_, index) => {
    const tenantId = index % 2 ? alpha : beta;
    const result = await database.tenant(tenantId, db => db.execute(sql`select tenant_id from pulse.memberships`));
    expect(result.rows).toEqual([{ tenant_id: tenantId }]);
  }));
  const context = await database.control(db => db.execute(sql`select current_setting('pulse.tenant_id', true) as tenant`));
  expect(context.rows).toEqual([{ tenant: '' }]);
});

it('enforces forced RLS on tenant-owned records and keeps the app role unprivileged', async () => {
  const tables = await owner.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid IN ('pulse.memberships'::regclass,'pulse.identities'::regclass)");
  expect(tables.rows.every(row => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
  const role = await owner.query("SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname='peerpulse_app'");
  expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
});
