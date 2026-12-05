import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { DatabaseService } from './database.js';
import { TenantRepository } from './tenant.repository.js';

const alpha = randomUUID();
const beta = randomUUID();
const userId = randomUUID();
const issuer = `https://sso.example.test/${randomUUID()}`;
const subject = randomUUID();
let owner: Pool;
let database: DatabaseService;
let repository: TenantRepository;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  database = new DatabaseService(new AppConfiguration({ NODE_ENV: 'test', DATABASE_URL: databaseUrl }), new StructuredLogger('test', { write: () => {} }));
  repository = new TenantRepository(database);
  await owner.query('INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES ($1,$2,$2,$3,$4),($5,$6,$6,$3,$4)', [alpha, `alpha-${alpha}`, issuer, 'peerpulse', beta, `beta-${beta}`]);
  await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES ($1,$2,$3,$4)', [userId, issuer, subject, 'Shared person']);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES ($1,$2,'teacher'),($3,$2,'peer')", [alpha, userId, beta]);
});

afterAll(async () => {
  await owner.query('DELETE FROM pulse.tenants WHERE id = ANY($1)', [[alpha, beta]]);
  await owner.query('DELETE FROM pulse.identities WHERE id = $1', [userId]);
  await owner.end();
  await database.onApplicationShutdown();
});

it('resolves the same identity to different roles in separate tenants', async () => {
  expect(await repository.principal(alpha, issuer, subject)).toMatchObject({ tenantId: alpha, userId, role: 'teacher' });
  expect(await repository.principal(beta, issuer, subject)).toMatchObject({ tenantId: beta, userId, role: 'peer' });
});

it('requires the exact issuer and subject and handles untrusted slug input safely', async () => {
  expect(await repository.principal(alpha, issuer, 'unknown')).toBeUndefined();
  expect(await repository.principal(alpha, `${issuer}/other`, subject)).toBeUndefined();
  expect(await repository.findBySlug("' OR 1=1 --")).toBeUndefined();
});

it('rejects inactive memberships and disabled institutions', async () => {
  await owner.query('UPDATE pulse.memberships SET active = false WHERE tenant_id = $1', [beta]);
  expect(await repository.principal(beta, issuer, subject)).toBeUndefined();
  await owner.query('UPDATE pulse.tenants SET enabled = false WHERE id = $1', [beta]);
  expect(await repository.findBySlug(`beta-${beta}`)).toBeUndefined();
});
