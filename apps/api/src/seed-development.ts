import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { z } from 'zod';
import { TENANT_ROLES } from '@peer-pulse/contracts';
import { StructuredLogger, createLogContext, withLogContext } from '@peer-pulse/logging';
import { TenantBootstrap } from './bootstrap.js';
import { oidcSubjectSchema, parseInput, uuidSchema } from './validation.js';

const manifest = z
  .object({
    tenants: z
      .array(
        z
          .object({
            id: uuidSchema,
            slug: z.string(),
            name: z.string(),
            issuer: z.string().url(),
            clientId: z.string(),
            members: z
              .array(
                z
                  .object({
                    subject: oidcSubjectSchema,
                    displayName: z.string().min(1).max(200),
                    role: z.enum(TENANT_ROLES),
                  })
                  .strict(),
              )
              .min(1)
              .max(100),
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict();

/** Explicit local-demo accounts only; existing user choices are never reseeded. */
export class DevelopmentSeed {
  constructor(private readonly pool: Pool) {}
  async run(input: unknown) {
    const config = parseInput(manifest, input);
    for (const tenant of config.tenants) {
      const done = await this.pool.query(
        "SELECT 1 FROM pulse.audit_events WHERE tenant_id=$1 AND event='development.seeded' LIMIT 1",
        [tenant.id],
      );
      if (done.rows.length) continue;
      const admin = tenant.members.find((member) => member.role === 'admin');
      if (!admin) throw new Error('Development institution needs an administrator');
      const bootstrap = await new TenantBootstrap(this.pool).initialize({
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        issuer: tenant.issuer,
        clientId: tenant.clientId,
        adminSubject: admin.subject,
        adminDisplayName: admin.displayName,
      });
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `development-seed:${tenant.id}`,
        ]);
        const initialized = await client.query(
          "SELECT 1 FROM pulse.audit_events WHERE tenant_id=$1 AND event='development.seeded' LIMIT 1",
          [tenant.id],
        );
        if (!initialized.rows.length) {
          for (const member of tenant.members) {
            const identity = await client.query<{ id: string }>(
              'INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4) ON CONFLICT(issuer,subject) DO UPDATE SET subject=excluded.subject RETURNING id',
              [randomUUID(), tenant.issuer, member.subject, member.displayName],
            );
            await client.query(
              'INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(tenant_id,user_id) DO NOTHING',
              [tenant.id, identity.rows[0]!.id, member.role],
            );
          }
          await client.query(
            "INSERT INTO pulse.audit_events(tenant_id,actor_id,subject_id,event) VALUES($1,$2,$1,'development.seeded')",
            [tenant.id, bootstrap.adminUserId],
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await withLogContext(createLogContext(), async () => {
    const logger = new StructuredLogger('peer-pulse-bootstrap');
    let pool: Pool | undefined;
    try {
      if (
        process.env.NODE_ENV !== 'development' ||
        !process.env.MIGRATION_DATABASE_URL ||
        !process.env.DEVELOPMENT_SEED_FILE
      )
        throw new Error(
          'Local development mode, owner connection and explicit seed file are required',
        );
      pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 2 });
      await new DevelopmentSeed(pool).run(
        JSON.parse(await readFile(process.env.DEVELOPMENT_SEED_FILE, 'utf8')),
      );
      logger.info('development.seed_completed');
    } catch (error) {
      const reference = logger.failure(error, { operation: 'development.seed' });
      process.stderr.write(
        `Development initialization failed. Error reference: ${reference.errorId}\n`,
      );
      process.exitCode = 1;
    } finally {
      await pool?.end();
    }
  });
}
