import { Global, Inject, Injectable, Module, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { StructuredLogger, createLogContext, currentLogContext, withLogContext } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { requireTenantId } from './security.js';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { TelemetryService } from './telemetry.service.js';

export type TenantDatabase = NodePgDatabase;

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly pool: Pool;
  private readonly requiredMigration: { name: string; checksum: string };

  constructor(
    @Inject(AppConfiguration) config: AppConfiguration,
    @Inject(StructuredLogger) logger: StructuredLogger,
    @Optional() @Inject(TelemetryService) private readonly telemetry?: TelemetryService,
  ) {
    const directory = new URL('../db/migrations/', import.meta.url);
    const name = readdirSync(directory).filter(name => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort().at(-1);
    if (!name) throw new Error('The application image must contain its database migrations');
    this.requiredMigration = { name, checksum: createHash('sha256').update(readFileSync(new URL(name, directory))).digest('hex') };
    this.pool = new Pool({ connectionString: config.databaseUrl, max: 10, connectionTimeoutMillis: 2000, idleTimeoutMillis: 30000, statement_timeout: 10000, idle_in_transaction_session_timeout: 15000 });
    this.pool.on('error', error => logger.failure(error, { dependency: 'postgresql' }));
  }

  tenant<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>): Promise<T> {
    return this.scoped(tenantId, operation, false);
  }

  /** Stable, read-only view for reports and bounded streaming exports. */
  snapshot<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>): Promise<T> {
    return this.scoped(tenantId, operation, true);
  }

  private scoped<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>, readOnly: boolean): Promise<T> {
    const verifiedTenantId = requireTenantId(tenantId);
    return withLogContext({ ...(currentLogContext() ?? createLogContext()), tenantId: verifiedTenantId }, () => this.transaction(verifiedTenantId, operation, readOnly));
  }

  control<T>(operation: (database: TenantDatabase) => Promise<T>): Promise<T> {
    return this.transaction('', operation);
  }

  async ready(): Promise<void> {
    const result = await this.control(db => db.execute(sql`select checksum from public.peer_pulse_migrations where name=${this.requiredMigration.name}`));
    if (result.rows[0]?.checksum !== this.requiredMigration.checksum) throw new Error('The application is waiting for its required database migration');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  private async transaction<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>, readOnly = false): Promise<T> {
    const execute = () => this.executeTransaction(tenantId, operation, readOnly);
    return this.telemetry ? this.telemetry.database(execute) : execute();
  }

  private async executeTransaction<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>, readOnly: boolean): Promise<T> {
    const client = await this.pool.connect();
    let failed = false;
    try {
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      await client.query('SET LOCAL ROLE peerpulse_app');
      await client.query("SELECT set_config('pulse.tenant_id', $1, true)", [tenantId]);
      if (readOnly) {
        await client.query("SET LOCAL statement_timeout='10s'");
        await client.query("SET LOCAL idle_in_transaction_session_timeout='15s'");
      }
      const result = await operation(drizzle(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        failed = true;
      }
      throw error;
    } finally {
      client.release(failed);
    }
  }
}

@Global()
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
