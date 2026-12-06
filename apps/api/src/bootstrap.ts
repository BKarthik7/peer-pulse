import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { z } from 'zod';
import { StructuredLogger, createLogContext, withLogContext } from '@peer-pulse/logging';
import { oidcSubjectSchema, parseInput, uuidSchema } from './validation.js';

const issuer = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  });
export const tenantBootstrapInput = z
  .object({
    id: uuidSchema.optional(),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    name: z.string().trim().min(1).max(200),
    issuer,
    clientId: z.string().trim().min(1).max(200),
    adminSubject: oidcSubjectSchema,
    adminDisplayName: z.string().trim().min(1).max(200),
  })
  .strict();
export type TenantBootstrapInput = z.infer<typeof tenantBootstrapInput>;

/** Operator-only initialization with an owner connection, never application credentials. */
export class TenantBootstrap {
  constructor(private readonly pool: Pool) {}

  async initialize(input: unknown) {
    const value = parseInput(tenantBootstrapInput, input);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `tenant-bootstrap:${value.slug}`,
      ]);
      const existing = await client.query<{
        id: string;
        name: string;
        oidc_issuer: string;
        oidc_client_id: string;
      }>('SELECT id,name,oidc_issuer,oidc_client_id FROM pulse.tenants WHERE slug=$1 FOR UPDATE', [
        value.slug,
      ]);
      let tenantId = existing.rows[0]?.id;
      if (existing.rows[0]) {
        const tenant = existing.rows[0];
        if (
          (value.id && value.id !== tenant.id) ||
          tenant.name !== value.name ||
          tenant.oidc_issuer !== value.issuer ||
          tenant.oidc_client_id !== value.clientId
        )
          throw new Error(
            'Existing institution configuration differs; bootstrap cannot overwrite it.',
          );
      } else {
        tenantId = value.id ?? randomUUID();
        await client.query(
          'INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,$3,$4,$5)',
          [tenantId, value.slug, value.name, value.issuer, value.clientId],
        );
      }
      const identity = await client.query<{ id: string }>(
        'INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4) ON CONFLICT(issuer,subject) DO UPDATE SET subject=excluded.subject RETURNING id',
        [randomUUID(), value.issuer, value.adminSubject, value.adminDisplayName],
      );
      const userId = identity.rows[0]!.id;
      const membership = await client.query<{ role: string; active: boolean }>(
        'SELECT role,active FROM pulse.memberships WHERE tenant_id=$1 AND user_id=$2',
        [tenantId, userId],
      );
      const initialized = await client.query(
        "SELECT 1 FROM pulse.audit_events WHERE tenant_id=$1 AND event='tenant.bootstrapped' LIMIT 1",
        [tenantId],
      );
      if (initialized.rows.length || membership.rows.length) {
        if (membership.rows[0]?.role !== 'admin' || !membership.rows[0].active)
          throw new Error(
            'Bootstrap cannot restore or elevate an initialized membership. Use audited operator recovery.',
          );
        await client.query('COMMIT');
        return { tenantId: tenantId!, adminUserId: userId, created: false };
      }
      const otherMembers = await client.query(
        'SELECT 1 FROM pulse.memberships WHERE tenant_id=$1 LIMIT 1',
        [tenantId],
      );
      if (otherMembers.rows.length)
        throw new Error(
          'The institution already has members. Manage access through an administrator.',
        );
      await client.query(
        "INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')",
        [tenantId, userId],
      );
      await client.query(
        "INSERT INTO pulse.audit_events(tenant_id,actor_id,subject_id,event) VALUES($1,$2,$1,'tenant.bootstrapped')",
        [tenantId, userId],
      );
      await client.query('COMMIT');
      return { tenantId: tenantId!, adminUserId: userId, created: true };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await withLogContext(createLogContext(), async () => {
    const logger = new StructuredLogger('peer-pulse-bootstrap');
    let pool: Pool | undefined;
    try {
      const { values } = parseArgs({ options: { input: { type: 'string' } } });
      if (!values.input || !process.env.MIGRATION_DATABASE_URL)
        throw new Error('Input file and owner connection are required');
      pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 1 });
      const result = await new TenantBootstrap(pool).initialize(
        JSON.parse(await readFile(values.input, 'utf8')),
      );
      logger.info('tenant.bootstrap_completed', {
        tenantId: result.tenantId,
        created: result.created,
      });
    } catch (error) {
      const reference = logger.failure(error, { operation: 'tenant.bootstrap' });
      process.stderr.write(`Institution bootstrap failed. Error reference: ${reference.errorId}\n`);
      process.exitCode = 1;
    } finally {
      await pool?.end();
    }
  });
}
